import { Hono } from "hono";

import { type Deps, later } from "../app";
import { ApiError, invalidRequest } from "../errors";
import { toBaseUnits, verifyKlyroWebhook } from "../klyro/client";
import { topUpsOff } from "../klyro/topups";
import { jsonInt } from "../ledger";
import type { TopUpRecord } from "../store";
import { walletAuth, type WalletEnv } from "../wallet-auth";

const view = (topUp: TopUpRecord) => ({
  id: topUp.id,
  request_id: topUp.requestId,
  amount: jsonInt(topUp.amount),
  status: topUp.status,
  signature: topUp.signature,
  created_at: topUp.createdAt,
  delivered_at: topUp.deliveredAt,
});

export function topUpRoutes(deps: Deps) {
  const routes = new Hono<WalletEnv>();
  routes.use("*", walletAuth(deps));

  routes.post("/", async (c) => {
    if (!deps.topUps) throw topUpsOff();
    const body = await c.req.json().catch(() => null);
    if (typeof body?.amount !== "string" || !/^\d{1,6}(\.\d{1,6})?$/.test(body.amount)) {
      throw invalidRequest('amount must be a string of whole tokens, like "10" or "2.5"');
    }
    return c.json(view(await deps.topUps.create(c.get("wallet"), toBaseUnits(body.amount))), 201);
  });

  routes.get("/", async (c) => c.json({ object: "list", data: (await deps.store.topUpsFor(c.get("wallet"))).map(view) }));

  // Asks Klyro and the chain now instead of waiting for the next worker tick.
  routes.post("/:id/check", async (c) => {
    if (!deps.topUps) throw topUpsOff();
    const topUp = await deps.store.getTopUp(c.req.param("id"));
    if (!topUp || topUp.ownerPubkey !== c.get("wallet")) {
      throw new ApiError(404, "not_found_error", "topup_not_found", "no top-up of yours with that id");
    }
    return c.json(view((await deps.topUps.advance(topUp.id))!));
  });

  return routes;
}

export function klyroWebhook(deps: Deps) {
  const routes = new Hono();
  // Only a nudge: the payment itself is always read back from Klyro.
  routes.post("/webhook", async (c) => {
    const secret = deps.config.klyro?.webhookSecret;
    if (!deps.topUps || !secret) throw topUpsOff();
    if (!verifyKlyroWebhook(await c.req.text(), c.req.header("X-Klyro-Signature"), secret, deps.nowSecs())) {
      throw new ApiError(401, "authentication_error", "bad_signature", "webhook signature is not valid");
    }
    later(deps, deps.topUps.tick());
    return c.json({ received: true });
  });
  return routes;
}
