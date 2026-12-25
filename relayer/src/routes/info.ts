import { Hono } from "hono";

import { activity } from "../activity";
import { type Deps, later, servedModels } from "../app";
import { verifyApiKey } from "../auth";
import { chatAllowance } from "../chat-limit";
import { expiryJson, jsonInt } from "../ledger";

export function infoRoutes(deps: Deps) {
  const routes = new Hono();

  // Rates are the raw on-chain values (base units per 1,000,000 tokens), never reformatted.
  routes.get("/models", async (c) => {
    const data = [];
    const served = servedModels(deps);
    const models = await deps.ledger.fetchModels(served.map((alias) => alias.id));
    for (const alias of served) {
      const model = models.get(alias.id);
      if (!model) continue;
      data.push({
        id: alias.alias,
        object: "model",
        created: 0,
        owned_by: "paymesh",
        paymesh: {
          model_id: model.modelId,
          prompt_rate: jsonInt(model.promptRate),
          completion_rate: jsonInt(model.completionRate),
          pending_prompt_rate: jsonInt(model.pendingPromptRate),
          pending_completion_rate: jsonInt(model.pendingCompletionRate),
          effective_at: jsonInt(model.effectiveAt),
          active: model.isActive,
        },
      });
    }
    return c.json({ object: "list", data });
  });

  routes.get("/session/current", async (c) => {
    const key = await verifyApiKey(deps.store, c.req.header("Authorization"));
    const active = await deps.ledger.resolve(key);
    const { session, usage } = active;
    return c.json({
      session: session.address,
      vault: session.vault,
      relayer: session.relayer,
      models: deps.ledger.allowedAliases(active),
      model_ids: session.allowedModels,
      cap: jsonInt(session.reservedAmount),
      pending: jsonInt(deps.ledger.pendingCharge(usage, active.models)),
      held: jsonInt(active.held),
      remaining: jsonInt(deps.ledger.remaining(active)),
      prompt_tokens: jsonInt(usage?.promptTokens ?? 0n),
      completion_tokens: jsonInt(usage?.completionTokens ?? 0n),
      usage: (usage?.models ?? []).map((line) => ({
        model: deps.ledger.aliasFor(line.modelId)?.alias ?? `model ${line.modelId}`,
        model_id: line.modelId,
        prompt_tokens: jsonInt(line.promptTokens),
        completion_tokens: jsonInt(line.completionTokens),
      })),
      requests: usage?.requests ?? 0,
      expires_at: expiryJson(session.expiresAt),
      chat: await chatAllowance(deps, key.ownerPubkey),
    });
  });

  // Works after settlement too, so a tool can show what a finished session served.
  routes.get("/session/requests", async (c) => {
    const key = await verifyApiKey(deps.store, c.req.header("Authorization"));
    return c.json(await activity(deps, key.sessionPubkey, c.req.query("limit")));
  });

  // Asks for settlement now and release the unused reservation. The key stops working.
  routes.post("/session/close", async (c) => {
    const key = await verifyApiKey(deps.store, c.req.header("Authorization"));
    const { session } = await deps.ledger.resolve(key);
    await deps.store.requestClose(session.address, deps.nowSecs());
    if (deps.settleSoon) later(deps, deps.settleSoon(session.address));
    return c.json({ session: session.address, closing: true, settle_within_secs: deps.config.workerTickSecs }, 202);
  });

  return routes;
}
