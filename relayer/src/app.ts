import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";

import type { Chain } from "./chain/types";
import type { Config } from "./config";
import { ApiError, errorResponse } from "./errors";
import type { Ledger } from "./ledger";
import type { ModelStatus } from "./providers/status";
import type { Provider } from "./providers/types";
import type { TopUps } from "./klyro/topups";
import { chatRoutes } from "./routes/chat";
import { infoRoutes } from "./routes/info";
import { keyRoutes } from "./routes/keys";
import { sessionRoutes } from "./routes/sessions";
import { klyroWebhook, topUpRoutes } from "./routes/topups";
import type { Store } from "./store";

export type Deps = {
  config: Config;
  chain: Chain;
  /** Serves models without a configured upstream: the mock provider. */
  provider: Provider;
  /** Upstream providers by id, from PROVIDERS_FILE or UPSTREAM_*. */
  providers: Map<string, Provider>;
  /** Live view of which models can be served; absent means every configured one. */
  status?: ModelStatus;
  store: Store;
  ledger: Ledger;
  /** Klyro top-ups; absent when they are not configured. */
  topUps?: TopUps;
  /** Wall clock in unix seconds, injectable for tests. */
  nowSecs: () => number;
  /** Keeps a function alive until work that outlives its response is done. A server needs nothing here. */
  background?: (work: Promise<unknown>) => void;
  /** Settles a session without waiting for the next worker tick, if it is due. */
  settleSoon?: (session: string) => Promise<unknown>;
};

/** Runs work after the response. Failures are logged by kind only. */
export function later(deps: Deps, work: Promise<unknown>): void {
  const safe = work.catch((error: unknown) => {
    console.error(JSON.stringify({ event: "background_failed", kind: error instanceof Error ? error.name : typeof error }));
  });
  deps.background?.(safe);
}

export const servedModels = (deps: Deps) => deps.status?.available() ?? deps.config.models.filter((model) => model.available);

const MAX_BODY_BYTES = 8 * 1024 * 1024;

export function createApp(deps: Deps) {
  const app = new Hono();

  // Exception text can carry upstream credentials, so it is never returned or logged.
  app.onError((error, c) => {
    if (error instanceof ApiError) return errorResponse(c, error);
    console.error(JSON.stringify({ event: "unhandled_error", kind: error instanceof Error ? error.name : typeof error }));
    return errorResponse(c, new ApiError(500, "api_error", "internal_error", "internal relayer error"));
  });
  app.notFound((c) => errorResponse(c, new ApiError(404, "not_found_error", "not_found", "no such route")));

  app.use(
    "*",
    cors({
      origin: deps.config.corsOrigins,
      allowHeaders: ["Authorization", "Content-Type", "X-Paymesh-Address", "X-Paymesh-Timestamp", "X-Paymesh-Signature", "X-Paymesh-Source"],
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      exposeHeaders: ["X-Paymesh-Session", "X-Paymesh-Charge", "X-Paymesh-Remaining", "X-Paymesh-Session-Expires"],
    }),
  );

  // Coding agents send whole files as context, so this is generous, but it still bounds memory per request.
  app.use(
    "/v1/*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => errorResponse(c, new ApiError(413, "invalid_request_error", "request_too_large", "request body is over 8 MB")),
    }),
  );

  app.get("/health", (c) =>
    c.json({
      status: "ok",
      cluster: deps.config.cluster,
      relayer: deps.chain.relayer,
      provider: deps.providers.size > 0 ? "upstream" : deps.provider.id,
      providers: [...deps.providers.keys()],
      models: servedModels(deps).map((model) => model.alias),
      /** Which of them take pictures, and which make them. */
      sees: servedModels(deps).filter((model) => deps.status?.skillsOf(model).sees).map((model) => model.alias),
      draws: servedModels(deps).filter((model) => deps.status?.skillsOf(model).draws).map((model) => model.alias),
      /** Which take reasoning_effort. */
      thinks: servedModels(deps).filter((model) => deps.status?.skillsOf(model).thinks).map((model) => model.alias),
      klyro_app: deps.topUps ? (deps.config.klyro?.appId ?? null) : null,
    }),
  );
  app.route("/v1/keys", keyRoutes(deps));
  app.route("/v1/sessions", sessionRoutes(deps));
  app.route("/v1/topups", topUpRoutes(deps));
  app.route("/v1/klyro", klyroWebhook(deps));
  app.route("/v1", infoRoutes(deps));
  app.route("/v1", chatRoutes(deps));

  return app;
}
