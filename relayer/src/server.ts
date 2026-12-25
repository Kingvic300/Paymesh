import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "./app";
import { ConfigurationError, loadConfig } from "./config";
import { createRelayer } from "./relayer";

// How long to wait on one address of a host before trying the next. Node's 250 ms fails every request on a
// slow connection, while a long wait stalls a reply whenever a connection attempt is lost.
setDefaultAutoSelectFamilyAttemptTimeout(2_000);

async function main() {
  const config = loadConfig();
  const { deps, worker, status, store, topUps } = await createRelayer(config, undefined);
  status.start();
  const app = createApp(deps);
  worker.start();
  const topUpTimer = topUps ? setInterval(() => void topUps.tick(), config.workerTickSecs * 1_000) : null;

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, ({ port }) => {
    const served = deps.providers.size > 0 ? [...deps.providers.keys()].join(", ") : "mock";
    console.log(`relayer ${deps.chain.relayer} listening on ${config.host}:${port} (${config.cluster}, providers: ${served})`);
  });
  server.on("error", () => {
    console.error("relayer HTTP server failed to listen. Check HOST and PORT.");
    process.exitCode = 1;
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      worker.stop();
      status.stop();
      if (topUpTimer) clearInterval(topUpTimer);
      server.close(() => store.close());
    });
  }
}

main().catch((error: unknown) => {
  // Configuration messages are fixed strings; anything else may carry secrets.
  console.error(error instanceof ConfigurationError ? error.message : "relayer startup failed. Check the relayer keypair and RPC.");
  process.exitCode = 1;
});
