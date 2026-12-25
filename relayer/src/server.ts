import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "./app";
import { createKitChain } from "./chain/kit";
import { ConfigurationError, loadConfig } from "./config";
import { createKlyro } from "./klyro/client";
import { TopUps } from "./klyro/topups";
import { createTreasury } from "./klyro/treasury";
import { Ledger } from "./ledger";
import { MockProvider } from "./providers/mock";
import { OpenAICompatibleProvider } from "./providers/openai";
import { ModelStatus } from "./providers/status";
import { createRedactor } from "./redact";
import { Store } from "./store";
import { SettlementWorker } from "./worker";

// How long to wait on one address of a host before trying the next. Node's 250 ms fails every request on a
// slow connection, while a long wait stalls a reply whenever a connection attempt is lost.
setDefaultAutoSelectFamilyAttemptTimeout(2_000);

async function main() {
  const config = loadConfig();
  const upstreams = Object.values(config.providers);
  const redact = createRedactor([config.rpcUrl, ...(config.klyro ? [config.klyro.apiKey, config.klyro.webhookSecret] : []), ...upstreams.flatMap((upstream) => [upstream.apiKey, upstream.baseUrl])]);
  const chain = await createKitChain({ rpcUrl: config.rpcUrl, relayerKeypair: config.relayerKeypair });
  const provider = new MockProvider();
  const providers = new Map(
    Object.entries(config.providers).map(([id, upstream]) => [id, new OpenAICompatibleProvider(upstream)]),
  );
  const store = new Store(config.dbPath);
  const ledger = new Ledger(store, chain, config.models);
  const nowSecs = () => Math.floor(Date.now() / 1000);
  const topUps = config.klyro
    ? new TopUps({
        klyro: createKlyro(config.klyro),
        treasury: await createTreasury({ rpcUrl: config.rpcUrl, keypair: config.klyro.treasuryKeypair, usdcMint: config.klyro.usdcMint }),
        store,
        settleTo: config.klyro.settleTo,
        // Every cluster this relayer supports today holds test money. Mainnet support must set "mainnet" here.
        network: "testnet",
        nowSecs,
      })
    : undefined;
  const status = new ModelStatus(config.models, config.providers, undefined, undefined, async (id) => (await chain.getModel(id)) !== null);
  status.start();
  const app = createApp({ config, chain, provider, providers, status, store, ledger, topUps, nowSecs });

  const worker = new SettlementWorker({ config, chain, store, ledger, nowSecs, redact });
  worker.start();
  const topUpTimer = topUps ? setInterval(() => void topUps.tick(), config.workerTickSecs * 1_000) : null;

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, ({ port }) => {
    const served = providers.size > 0 ? [...providers.keys()].join(", ") : "mock";
    console.log(`relayer ${chain.relayer} listening on ${config.host}:${port} (${config.cluster}, providers: ${served})`);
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
