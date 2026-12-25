import type { ModelAlias, UpstreamConfig } from "../config";
import { connect, networkCode } from "./openai";
import { UpstreamStatusError } from "./types";

const CHECK_MS = 60_000;
const RETRY_MS = 3_000;
const TIMEOUT_MS = 30_000;
/** One missed check can be a network blip, so a model is only hidden after this many in a row. */
const MISSES = 3;
/** Statuses that mean the next request would fail as well: bad key, no credit, no access, no such model. */
const REFUSALS = new Set([401, 402, 403, 404]);
const REFUSED_MS = 120_000;

/** What a model can do beyond reading and writing text. */
export type Skills = { sees: boolean; draws: boolean; /** Takes reasoning_effort. */ thinks: boolean };

/** Which models can be served right now. Checks read the provider's model list, which costs nothing. */
export class ModelStatus {
  private timer: NodeJS.Timeout | null = null;
  private checkedAt = -Infinity;
  private readonly misses = new Map<string, number>();
  private readonly listed = new Map<string, Set<string>>();
  private readonly skills = new Map<string, Skills>();
  private readonly unregistered: Set<number>;
  private readonly refusedUntil = new Map<string, number>();

  constructor(
    private readonly models: ModelAlias[],
    private readonly providers: Record<string, UpstreamConfig>,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    /** Which of these models the program has. One that is configured but not registered yet stays hidden until it is. */
    private readonly registered: ((ids: number[]) => Promise<Set<number>>) | null = null,
  ) {
    this.unregistered = new Set(registered ? models.map((model) => model.id) : []);
  }

  start(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), CHECK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  available(): ModelAlias[] {
    return this.models.filter((model) => {
      if (!model.available || this.unregistered.has(model.id)) return false;
      if ((this.refusedUntil.get(model.alias) ?? 0) > this.now()) return false;
      if (model.provider === null) return true;
      if ((this.misses.get(model.provider) ?? 0) >= MISSES) return false;
      return this.listed.get(model.provider)?.has(model.upstream) ?? true;
    });
  }

  /** Providers that do not say are taken to be text only. */
  skillsOf({ provider, upstream }: ModelAlias): Skills {
    return this.skills.get(`${provider}/${upstream}`) ?? { sees: false, draws: false, thinks: false };
  }

  /** A real request was served, which proves more than any check. */
  worked({ alias, provider }: ModelAlias): void {
    this.refusedUntil.delete(alias);
    if (provider !== null) this.misses.set(provider, 0);
  }

  /** A real request failed. Only refusals count: anything else may be about that one request. */
  failed(alias: string, error: unknown): void {
    if (error instanceof UpstreamStatusError && REFUSALS.has(error.status)) this.refusedUntil.set(alias, this.now() + REFUSED_MS);
  }

  /**
   * For a relayer with no timer: checks again when the last one is old. Nothing can be served before the first
   * check, so that one is waited for; later ones go to `background`.
   */
  async refresh(background: (work: Promise<unknown>) => void): Promise<void> {
    const age = this.now() - this.checkedAt;
    if (this.available().length === 0 && age > RETRY_MS) await this.check();
    else if (age > CHECK_MS) background(this.check());
  }

  async check(): Promise<void> {
    this.checkedAt = this.now();
    await Promise.all([
      this.checkChain(),
      ...Object.entries(this.providers).map(([id, provider]) => this.checkProvider(id, provider)),
    ]);
  }

  // Models are never removed from the program.
  private async checkChain(): Promise<void> {
    if (this.unregistered.size === 0) return;
    try {
      for (const id of await this.registered!([...this.unregistered])) this.unregistered.delete(id);
    } catch {
      // Read again at the next check.
    }
  }

  private async checkProvider(id: string, { baseUrl, apiKey }: UpstreamConfig): Promise<void> {
    try {
      const response = await connect(this.fetchImpl, `${baseUrl.replace(/\/$/, "")}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Some providers have no model list. They answered, so they are up.
      if (response.status === 404 || response.status === 405) {
        this.misses.set(id, 0);
        return;
      }
      if (!response.ok) throw new UpstreamStatusError(response.status);
      const { data } = (await response.json()) as {
        data?: { id?: unknown; architecture?: { input_modalities?: unknown; output_modalities?: unknown }; supported_parameters?: unknown }[];
      };
      if (Array.isArray(data) && data.length > 0) this.listed.set(id, new Set(data.map((entry) => String(entry.id))));
      for (const { id: model, architecture, supported_parameters: options } of Array.isArray(data) ? data : []) {
        const has = (list: unknown, item = "image") => Array.isArray(list) && list.includes(item);
        this.skills.set(`${id}/${model}`, { sees: has(architecture?.input_modalities), draws: has(architecture?.output_modalities), thinks: has(options, "reasoning_effort") });
      }
      this.misses.set(id, 0);
    } catch (error) {
      const misses = (this.misses.get(id) ?? 0) + 1;
      this.misses.set(id, misses);
      // Kinds only: network errors can carry URLs or credentials.
      if (misses === MISSES) console.error(JSON.stringify({ event: "provider_down", provider: id, kind: error instanceof Error ? error.name : typeof error, code: networkCode(error) }));
    }
  }
}
