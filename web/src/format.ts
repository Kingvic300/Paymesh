export function formatUnits(amount: bigint, decimals: number, maxFraction = decimals): string {
  const base = 10n ** BigInt(decimals);
  const whole = amount / base;
  let fraction = (amount % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
}

export function parseAmount(input: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(input.trim());
  if (!match) throw new Error("Enter an amount like 10 or 2.5");
  const [, whole, fraction = ""] = match;
  if (fraction.length > decimals) throw new Error(`At most ${decimals} decimal places`);
  const amount = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
  if (amount === 0n) throw new Error("Amount must be greater than zero");
  return amount;
}

export function shortAddress(value: string): string {
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

let clockSkewSecs = 0;

// Expiry is judged by the chain clock, which can drift from this machine's (Surfpool often does).
export function syncChainClock(chainSecs: number) {
  clockSkewSecs = chainSecs - Math.floor(Date.now() / 1000);
}

export function chainNow(): number {
  return Math.floor(Date.now() / 1000) + clockSkewSecs;
}

/** expires_at of a session that lasts until it is settled or its owner ends it. */
export const NO_EXPIRY = 2n ** 63n - 1n;

export function timeLeft(expiresAtSecs: bigint | number): string {
  if (BigInt(expiresAtSecs) === NO_EXPIRY) return "No end date";
  const remaining = Number(expiresAtSecs) - chainNow();
  if (remaining <= 0) return "expired";
  const h = Math.floor(remaining / 3600);
  const m = Math.floor((remaining % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h left`;
  return h > 0 ? `${h}h ${m}m left` : `${m}m ${remaining % 60}s left`;
}

/** A key lives as long as its session, so a bare "13m left" beside it would not say what ends. */
export function keyLife(expiresAtSecs: bigint | number): string {
  if (BigInt(expiresAtSecs) === NO_EXPIRY) return "Works until you end the session";
  const left = timeLeft(expiresAtSecs);
  return left === "expired" ? "Key has stopped" : `Key stops in ${left.replace(/ left$/, "")}`;
}

/** Per-million rate in base units to a dollar string for a 6-decimal stablecoin. */
export function ratePerMillion(rate: number, decimals = 6): string {
  return `$${(rate / 10 ** decimals).toFixed(2)}`;
}

// Relayer error codes in words that fit the app, instead of the relayer's CLI-oriented hints.
const RELAYER_ERRORS: Record<string, string> = {
  no_active_session: "This session has ended. Open a new session and create a key for it.",
  session_expired: "This session has ended. Open a new session and create a key for it.",
  session_cap_exhausted: "This session's cap is used up. Open a new session to keep going.",
  model_not_allowed: "That model is not part of this session.",
  model_not_found: "That model is not available right now.",
  upstream_error: "The model provider could not serve this request, so nothing was charged. Try again or pick another model.",
  chat_limit_reached: "That is today's limit for Chat. It opens up again as your older messages pass 24 hours.",
  pictures_not_supported: "That model can't see pictures. Pick one that can.",
  prompt_too_long: "This chat is too long for that model. Start a new chat or pick another model.",
  rate_limit_exceeded: "Too many requests at once. Wait a moment and try again.",
  chain_unavailable: "Solana is busy right now, so nothing was charged. Try again in a few seconds.",
  invalid_api_key: "This API key no longer works. Create a new one.",
  key_revoked: "This API key was revoked. Create a new one.",
  topups_off: "Klyro top-ups are not open on this network yet.",
  klyro_unavailable: "Klyro is not reachable right now. Nothing was charged.",
  not_sent: "Solana did not take it in time, so nothing moved. Try again, and approve within a minute.",
  popup_blocked: "Your browser blocked the Klyro window. Allow pop-ups for this site and try again.",
  cancelled: "The Klyro window was closed. If you already paid, press Check payment.",
  klyro_closed: "The Klyro window was closed, so nothing was signed.",
  declined: "You said no in Klyro, so nothing happened.",
};

/** Solana's server, not Paymesh, could not answer: too many requests, down, or the network dropped. Worth trying again. */
export function isBusy(error: unknown): boolean {
  let current: unknown = error;
  while (current instanceof Error) {
    const status = (current as { context?: { statusCode?: unknown } }).context?.statusCode;
    if (typeof status === "number" && (status === 429 || status >= 500)) return true;
    if (/HTTP error \((429|5\d\d)\)|failed to fetch|networkerror|load failed/i.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

export function errorMessage(error: unknown): string {
  const relayerCode = (error as { code?: unknown } | null)?.code;
  if (typeof relayerCode === "string" && RELAYER_ERRORS[relayerCode]) return RELAYER_ERRORS[relayerCode];
  if (isBusy(error)) return "Solana is busy right now. Wait a few seconds and try again.";
  let current: unknown = error;
  while (current instanceof Error) {
    const code = (current as { context?: { code?: unknown } }).context?.code;
    if (typeof code === "number" && code >= 6000 && code < 7000) return `Program error ${code}: ${current.message}`;
    if (!current.cause) break;
    current = current.cause;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/rejected|denied|cancel/i.test(message)) return "You cancelled the request in your wallet.";
  return message;
}
