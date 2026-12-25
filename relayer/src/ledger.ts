import type { Chain, ModelState, SessionState } from "./chain/types";
import type { ModelAlias } from "./config";
import {
  allowanceUnavailable,
  modelNotAllowed,
  modelNotFound,
  noActiveSession,
  sessionExpired,
  sessionSettled,
} from "./errors";
import { charge, type Rates } from "./pricing";
import type { ApiKeyRecord, ModelUsageRecord, Store, UsageRecord } from "./store";

export type ActiveSession = {
  session: SessionState;
  /** On-chain state of every model the session allows that is still registered. */
  models: Map<number, ModelState>;
  usage: UsageRecord | null;
  /** Money set aside for replies still being written. */
  held: bigint;
};

export type ModelChoice = { alias: ModelAlias; model: ModelState };

const max = (a: bigint, b: bigint) => (a > b ? a : b);

// Settlement prices usage at whatever rate is live when it lands, so budget against the
// higher of the current and any pending (timelocked) rate.
export function worstCaseRates(model: ModelState): Rates {
  if (model.effectiveAt === 0n) {
    return { promptRate: model.promptRate, completionRate: model.completionRate };
  }
  return {
    promptRate: max(model.promptRate, model.pendingPromptRate),
    completionRate: max(model.completionRate, model.pendingCompletionRate),
  };
}

export class Ledger {
  constructor(
    private readonly store: Store,
    private readonly chain: Chain,
    private readonly models: ModelAlias[],
    private readonly nowSecs: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  aliasFor(modelId: number): ModelAlias | undefined {
    return this.models.find((model) => model.id === modelId);
  }

  /** Resolves the live session bound to a key, or throws the error the client should see. */
  async resolve(key: ApiKeyRecord): Promise<ActiveSession> {
    const { usage, held } = await this.store.account(key.sessionPubkey, this.nowSecs());
    if (usage && (usage.settling || usage.settledAt !== null)) throw sessionSettled();

    const session = await this.chain.getSession(key.sessionPubkey as SessionState["address"]);
    if (!session) throw noActiveSession();
    if (session.payerKind !== "vault") throw allowanceUnavailable();
    if (session.expiresAt <= (await this.chain.now())) throw sessionExpired(session.expiresAt);

    return { session, models: await this.fetchModels(session.allowedModels), usage, held };
  }

  fetchModels(ids: readonly number[]): Promise<Map<number, ModelState>> {
    return this.chain.getModels(ids);
  }

  /** The model a request asks for, if this session may use it. */
  choose(active: ActiveSession, requested: string): ModelChoice {
    const alias = this.models.find((model) => model.alias === requested);
    if (!alias || !alias.available) throw modelNotFound(requested);
    if (!active.session.allowedModels.includes(alias.id)) {
      throw modelNotAllowed(requested, this.allowedAliases(active));
    }
    const model = active.models.get(alias.id);
    if (!model || !model.isActive) throw modelNotFound(requested);
    return { alias, model };
  }

  allowedAliases(active: ActiveSession): string[] {
    return active.session.allowedModels.map((id) => this.aliasFor(id)?.alias ?? `model ${id}`);
  }

  // Each line is floored on its own, exactly as settlement prices it on-chain.
  pendingCharge(usage: UsageRecord | null, models: Map<number, ModelState>): bigint {
    if (!usage) return 0n;
    return usage.models.reduce((total, line) => total + lineCharge(line, models), 0n);
  }

  remaining(active: ActiveSession): bigint {
    const left = active.session.reservedAmount - this.pendingCharge(active.usage, active.models) - active.held;
    return left > 0n ? left : 0n;
  }

  /** The same session with its usage and holds read again. */
  async refresh(active: ActiveSession): Promise<ActiveSession> {
    const account = await this.store.account(active.session.address, this.nowSecs());
    if (account.usage?.settling || (account.usage && account.usage.settledAt !== null)) throw sessionSettled();
    return { ...active, ...account };
  }
}

/** expires_at of a session that only ends when it is settled or its owner ends it. */
export const NO_EXPIRY = 2n ** 63n - 1n;

/** Null for a session with no expiry. */
export const expiryJson = (expiresAt: bigint) => (expiresAt === NO_EXPIRY ? null : jsonInt(expiresAt));

/** JSON-safe integer: a number when exact, otherwise a decimal string. */
export function jsonInt(value: bigint): number | string {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
}

export function lineCharge(line: ModelUsageRecord, models: Map<number, ModelState>): bigint {
  const model = models.get(line.modelId);
  // A used model that has since been removed still has to be paid for; treat it as unpriceable.
  if (!model) throw modelNotFound(`model ${line.modelId}`);
  return charge(line.promptTokens, line.completionTokens, worstCaseRates(model));
}
