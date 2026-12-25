import { rateLimited } from "./errors";
import type { Store } from "./store";

const WINDOW_SECS = 60;

// Fixed one-minute windows, counted in the database so every process sees the same count.
export class RateLimiter {
  constructor(
    private readonly store: Store,
    private readonly limitPerMinute: number,
  ) {}

  /** Throws a 429 if any of the keys is over its limit; keys after the first full one are not counted. */
  async check(keys: string[], nowSecs: number): Promise<void> {
    const wait = await this.store.countRequest(keys, this.limitPerMinute, nowSecs, WINDOW_SECS);
    if (wait !== null) throw rateLimited(wait);
  }
}
