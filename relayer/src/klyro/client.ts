import { createHmac, timingSafeEqual } from "node:crypto";

/** The parts of a Klyro payment request that top-ups rely on. */
export type KlyroRequest = {
  id: string;
  status: "open" | "pending" | "paid" | "failed" | "expired" | "refunded";
  to: string;
  asset: string;
  /** What reached `to`, as a decimal string; null until paid. */
  receivedAmount: string | null;
  refundedAmount: string;
};

export interface Klyro {
  /** Stellar network this Klyro deployment moves money on. */
  network(): Promise<string>;
  createRequest(input: { amount: string; idempotencyKey: string; expiresInSecs: number }): Promise<KlyroRequest>;
  getRequest(id: string): Promise<KlyroRequest>;
}

const TIMEOUT_MS = 15_000;

/** Error text carries a status and code only, never Klyro's message or the API key. */
export class KlyroError extends Error {}

export function createKlyro(options: { apiUrl: string; apiKey: string; settleTo: string }): Klyro {
  const base = options.apiUrl.replace(/\/+$/, "");

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", "x-klyro-key": options.apiKey },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new KlyroError("klyro unreachable");
    }
    if (!response.ok) throw new KlyroError(`klyro answered ${response.status}`);
    return (await response.json()) as T;
  }

  return {
    network: async () => (await call<{ network: string }>("GET", "/v1/stellar/config")).network,
    createRequest: ({ amount, idempotencyKey, expiresInSecs }) =>
      call("POST", "/v1/connect/payment-requests", {
        to: options.settleTo,
        asset: "USDC",
        amount,
        memo: "Paymesh top-up",
        // The payer covers Klyro's fee, so the vault gets exactly what the user typed.
        feePaidBy: "payer",
        expiresInSecs,
        idempotencyKey,
        metadata: { topupId: idempotencyKey },
      }),
    getRequest: (id) => call("GET", `/v1/connect/payment-requests/${encodeURIComponent(id)}`),
  };
}

/** Checks `X-Klyro-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">` against the raw body. */
export function verifyKlyroWebhook(rawBody: string, header: string | undefined, secret: string, nowSecs: number, toleranceSecs = 300): boolean {
  if (!header) return false;
  const parts = new Map(header.split(",").map((part) => part.trim().split("=", 2) as [string, string]));
  const timestamp = Number(parts.get("t"));
  if (!timestamp || Math.abs(nowSecs - timestamp) > toleranceSecs) return false;
  const expected = createHmac("sha256", secret).update(`${parts.get("t")}.${rawBody}`).digest();
  const given = Buffer.from(parts.get("v1") ?? "", "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Decimal string to 6-decimal base units, rounding down (Stellar USDC has 7 decimals). */
export function toBaseUnits(amount: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) throw new KlyroError("klyro sent an unreadable amount");
  return BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").slice(0, 6).padEnd(6, "0"));
}

export function fromBaseUnits(units: bigint): string {
  const fraction = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${units / 1_000_000n}${fraction ? `.${fraction}` : ""}`;
}
