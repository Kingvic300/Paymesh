import { randomUUID } from "node:crypto";
import type { Address } from "@solana/kit";

import { ApiError, invalidRequest } from "../errors";
import type { Store, TopUpRecord } from "../store";
import { fromBaseUnits, type Klyro, toBaseUnits } from "./client";
import type { Treasury } from "./treasury";

export const MIN_TOPUP = 1_000_000n;
export const MAX_TOPUP = 500_000_000n;
const MAX_WAITING = 5;
const REQUEST_TTL_SECS = 1_800;

/**
 * Klyro top-ups: the user pays USDC on Stellar, and once Klyro reports it paid the treasury sends the
 * same USDC on Solana to the user's own wallet. The vault deposit stays theirs to sign.
 *
 * waiting -> paid -> sending -> delivered, or waiting -> closed.
 */
export class TopUps {
  private readonly busy = new Set<string>();

  constructor(
    private readonly deps: {
      klyro: Klyro;
      treasury: Treasury;
      store: Store;
      settleTo: string;
      /** Stellar network that matches the relayer's Solana cluster. */
      network: "testnet" | "mainnet";
      nowSecs: () => number;
    },
  ) {}

  async create(wallet: Address, amount: bigint): Promise<TopUpRecord> {
    const { klyro, store, network, nowSecs } = this.deps;
    if (amount < MIN_TOPUP || amount > MAX_TOPUP) {
      throw invalidRequest(`amount must be from ${fromBaseUnits(MIN_TOPUP)} to ${fromBaseUnits(MAX_TOPUP)} USDC`);
    }
    if ((await store.topUpsFor(wallet)).filter((topUp) => topUp.status === "waiting").length >= MAX_WAITING) {
      throw new ApiError(429, "rate_limit_error", "too_many_topups", "too many unpaid top-ups. Pay one or let it expire");
    }
    // Asked of Klyro itself, not read from config: real dollars must never buy test tokens.
    const actual = await klyro.network().catch(() => null);
    if (actual === null) throw klyroDown();
    if (actual !== network) throw topUpsOff();

    const id = `topup-${randomUUID()}`;
    const request = await klyro
      .createRequest({ amount: fromBaseUnits(amount), idempotencyKey: id, expiresInSecs: REQUEST_TTL_SECS })
      .catch(() => null);
    if (!request) throw klyroDown();
    await store.insertTopUp({ id, requestId: request.id, ownerPubkey: wallet, amount, createdAt: nowSecs() });
    return (await store.getTopUp(id))!;
  }

  /** Moves every unfinished top-up as far as it can go. */
  async tick(): Promise<void> {
    for (const topUp of await this.deps.store.unfinishedTopUps()) await this.advance(topUp.id);
  }

  async advance(id: string): Promise<TopUpRecord | null> {
    const { store } = this.deps;
    // One worker per top-up: a webhook, a poll, and the timer can all arrive together.
    if (!this.busy.has(id)) {
      this.busy.add(id);
      try {
        await this.step(id);
      } catch (error) {
        await store.setTopUpError(id, error instanceof Error ? error.name : "error");
        console.error(JSON.stringify({ event: "topup_failed", topup: id, kind: error instanceof Error ? error.name : typeof error }));
      } finally {
        this.busy.delete(id);
      }
    }
    return await store.getTopUp(id);
  }

  private async step(id: string): Promise<void> {
    const { klyro, treasury, store, settleTo, nowSecs } = this.deps;
    let topUp = await store.getTopUp(id);

    if (topUp?.status === "waiting") {
      const request = await klyro.getRequest(topUp.requestId);
      if (request.status === "failed" || request.status === "expired" || request.status === "refunded") {
        await store.closeTopUp(id, request.status);
        return;
      }
      if (request.status !== "paid") return;
      const received = toBaseUnits(request.receivedAmount ?? "0");
      const refunded = toBaseUnits(request.refundedAmount || "0");
      if (request.asset !== "USDC" || request.to !== settleTo || refunded > 0n || received < topUp.amount) {
        await store.setTopUpError(id, "payment does not match the request");
        return;
      }
      await store.markTopUpPaid(id);
      topUp = await store.getTopUp(id);
    }

    if (topUp?.status === "sending") {
      const status = await treasury.status(topUp.signature!, topUp.lastValidBlockHeight!);
      if (status === "confirmed") await store.markTopUpDelivered(id, topUp.signature!, nowSecs());
      else if (status !== "pending") await store.retryTopUp(id, topUp.signature!, `transfer ${status}`);
      return;
    }

    if (topUp?.status === "paid") {
      const payout = await treasury.sign(topUp.ownerPubkey as Address, topUp.amount);
      // Stored before sending. After a crash the signature says whether it landed, so nobody is paid twice.
      await store.markTopUpSending(id, payout.signature, payout.lastValidBlockHeight);
      await treasury.broadcast(payout.wire);
    }
  }
}

const klyroDown = () => new ApiError(502, "api_error", "klyro_unavailable", "Klyro is not reachable right now. Nothing was charged");

export const topUpsOff = () =>
  new ApiError(503, "api_error", "topups_off", "Klyro top-ups are off on this network. They open when Paymesh is on mainnet");
