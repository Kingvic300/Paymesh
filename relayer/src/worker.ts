import type { Chain, ModelState, SessionState, UsageLine } from "./chain/types";
import type { Config } from "./config";
import { type Ledger, worstCaseRates } from "./ledger";
import { charge, type Rates } from "./pricing";
import type { Redactor } from "./redact";
import type { ModelUsageRecord, Store, UsageRecord } from "./store";

const BPS = 10_000n;
const RATE_DENOMINATOR = 1_000_000n;
/** How long one worker keeps a session to itself. Longer than any function may run, so a claim never lapses mid-settlement. */
const CLAIM_SECS = 900;
const RATE_WINDOW_SECS = 60;

export type SettleOutcome =
  | { status: "settled"; signature: string; lines: UsageLine[] }
  | { status: "unbillable"; reason: string }
  | { status: "waiting" | "skipped" }
  | { status: "failed"; error: string };

type Trigger = "close" | "threshold" | "expiry" | "interval";

// Settlement closes the session on-chain, so each session settles exactly once.
export class SettlementWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly deps: {
      config: Config;
      chain: Chain;
      store: Store;
      ledger: Ledger;
      nowSecs: () => number;
      redact?: Redactor;
    },
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.deps.config.workerTickSecs * 1_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<Map<string, SettleOutcome>> {
    const outcomes = new Map<string, SettleOutcome>();
    if (this.running) return outcomes;
    this.running = true;
    try {
      await this.deps.store.sweep(this.deps.nowSecs(), RATE_WINDOW_SECS);
      for (const usage of await this.deps.store.unsettled()) {
        outcomes.set(usage.sessionPubkey, await this.attempt(usage));
      }
    } finally {
      this.running = false;
    }
    return outcomes;
  }

  /** One session now, if it is due, without waiting for the next tick. */
  async settle(session: string): Promise<SettleOutcome> {
    const usage = await this.deps.store.getUsage(session);
    return usage && usage.settledAt === null ? this.attempt(usage) : { status: "skipped" };
  }

  /** A session whose chain reads fail is tried again next tick. It must not stop the others, or the relayer. */
  private async attempt(usage: UsageRecord): Promise<SettleOutcome> {
    try {
      return await this.process(usage);
    } catch (error) {
      const kind = error instanceof Error ? error.name : typeof error;
      console.error(JSON.stringify({ event: "check_failed", session: usage.sessionPubkey, kind }));
      return { status: "failed", error: kind };
    }
  }

  private trigger(usage: UsageRecord, session: SessionState, pending: bigint, now: bigint): Trigger | null {
    const { config } = this.deps;
    if (session.expiresAt - now <= expiryWindow(config, session, usage)) return "expiry";
    if (usage.closeRequested) return "close";
    if (pending * BPS >= session.reservedAmount * BigInt(config.settleThresholdBps)) return "threshold";
    if (config.settleIntervalSecs > 0 && this.deps.nowSecs() - usage.firstUsageAt >= config.settleIntervalSecs) {
      return "interval";
    }
    return null;
  }

  private async process(usage: UsageRecord): Promise<SettleOutcome> {
    const { chain, store, ledger } = this.deps;
    const key = usage.sessionPubkey;
    const hasUsage = usage.models.some((line) => line.promptTokens > 0n || line.completionTokens > 0n);
    if (!hasUsage && !usage.closeRequested) return { status: "skipped" };

    const session = await chain.getSession(key as SessionState["address"]);
    if (!session) {
      return this.unbillable(key, "session closed on-chain before settlement (reclaimed or settled elsewhere)");
    }
    const now = await chain.now();
    if (session.expiresAt < now) {
      return this.unbillable(key, "session expired before settlement; the user can reclaim it");
    }
    const models = await ledger.fetchModels(usage.models.map((line) => line.modelId));
    const priceable = { ...usage, models: usage.models.filter((line) => models.has(line.modelId)) };
    const pending = ledger.pendingCharge(priceable, models);
    const trigger = this.trigger(usage, session, pending, now);
    if (!trigger) return { status: "skipped" };

    const until = this.deps.nowSecs() + CLAIM_SECS;
    // Another worker may have it already, or have settled it since the list was read.
    if (!(await store.claimSettle(key, this.deps.nowSecs(), until))) return { status: "skipped" };
    let waiting = false;
    try {
      const outcome = await this.settleClaimed(usage, session, trigger);
      waiting = outcome.status === "waiting";
      return outcome;
    } finally {
      // Without this a session whose settlement failed would take no more requests.
      await store.releaseSettle(key, until, waiting);
    }
  }

  private async settleClaimed(usage: UsageRecord, session: SessionState, trigger: Trigger): Promise<SettleOutcome> {
    const { chain, store, ledger } = this.deps;
    const key = usage.sessionPubkey;
    const { usage: latest, held } = await store.account(key, this.deps.nowSecs());
    // Let in-flight requests record their usage first, unless expiry is close.
    if (held > 0n && trigger !== "expiry") return { status: "waiting" };

    const final = latest ?? usage;
    const finalModels = await ledger.fetchModels(final.models.map((line) => line.modelId));
    const unbillableLines = final.models.filter((line) => !finalModels.get(line.modelId)?.isActive);
    if (unbillableLines.length > 0) {
      // The program rejects inactive or removed models; settle the rest rather than nothing.
      console.error(
        JSON.stringify({ event: "lines_dropped", session: key, model_ids: unbillableLines.map((line) => line.modelId) }),
      );
    }
    const lines = fitToReservation(
      final.models.filter((line) => finalModels.get(line.modelId)?.isActive),
      session.reservedAmount,
      finalModels,
    );
    try {
      const signature = await chain.settle({ session, lines });
      await store.markSettled(key, signature, this.deps.nowSecs());
      console.log(
        JSON.stringify({
          event: "settled",
          session: key,
          trigger,
          signature,
          lines: lines.map((line) => ({
            model_id: line.modelId,
            prompt_tokens: line.promptTokens.toString(),
            completion_tokens: line.completionTokens.toString(),
          })),
        }),
      );
      return { status: "settled", signature, lines };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const message = this.deps.redact ? this.deps.redact(raw) : raw;
      await store.recordSettleError(key, message);
      console.error(JSON.stringify({ event: "settle_failed", session: key, trigger, error: message }));
      return { status: "failed", error: message };
    }
  }

  private async unbillable(key: string, reason: string): Promise<SettleOutcome> {
    // Gone from the chain can also mean that another worker is settling it this moment.
    if (!(await this.deps.store.markUnbillable(key, reason, this.deps.nowSecs()))) return { status: "skipped" };
    console.error(JSON.stringify({ event: "unbillable", session: key, reason }));
    return { status: "unbillable", reason };
  }
}

// The program rejects a charge above the reservation, so overrun usage is billed line by line up to
// the reservation and the rest is absorbed. Never more than was used.
export function fitToReservation(
  lines: ModelUsageRecord[],
  reservedAmount: bigint,
  models: Map<number, ModelState>,
): UsageLine[] {
  let budget = reservedAmount;
  const fitted: UsageLine[] = [];
  for (const line of lines) {
    const model = models.get(line.modelId);
    if (!model) continue;
    const rates = worstCaseRates(model);
    const fit = fitLine(line.promptTokens, line.completionTokens, rates, budget);
    budget -= charge(fit.promptTokens, fit.completionTokens, rates);
    fitted.push({ modelId: line.modelId, ...fit });
  }
  return fitted;
}

function fitLine(
  promptTokens: bigint,
  completionTokens: bigint,
  rates: Rates,
  budget: bigint,
): { promptTokens: bigint; completionTokens: bigint } {
  if (charge(promptTokens, completionTokens, rates) <= budget) return { promptTokens, completionTokens };
  // Largest raw value whose floored charge still fits the budget.
  const limit = (budget + 1n) * RATE_DENOMINATOR - 1n;
  const promptCost = promptTokens * rates.promptRate;
  if (promptCost > limit) {
    return { promptTokens: rates.promptRate === 0n ? promptTokens : limit / rates.promptRate, completionTokens: 0n };
  }
  const fit = rates.completionRate === 0n ? completionTokens : (limit - promptCost) / rates.completionRate;
  return { promptTokens, completionTokens: fit < completionTokens ? fit : completionTokens };
}

// The configured window, capped at a quarter of the session's life at first use so short sessions
// are not settled on their first request, but never shorter than the worker needs to settle.
export function expiryWindow(config: Config, session: SessionState, usage: UsageRecord): bigint {
  const floor = BigInt(config.workerTickSecs * 2 + 30);
  const lifetimeAtFirstUse = session.expiresAt - BigInt(usage.firstUsageAt);
  const quarter = lifetimeAtFirstUse > 0n ? lifetimeAtFirstUse / 4n : 0n;
  const window = BigInt(config.settleBeforeExpirySecs);
  const scaled = quarter < window ? quarter : window;
  return scaled > floor ? scaled : floor;
}
