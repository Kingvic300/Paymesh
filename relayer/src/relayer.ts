import type { Deps } from "./app";
import { createKitChain } from "./chain/kit";
import type { Config } from "./config";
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

/** Everything a relayer is made of, whether it runs as a server or as a function. */
export async function createRelayer(config: Config, background: Deps["background"]) {
  const upstreams = Object.values(config.providers);
  const redact = createRedactor([
    config.rpcUrl,
    ...(config.dbAuthToken ? [config.dbAuthToken] : []),
    ...(config.klyro ? [config.klyro.apiKey, config.klyro.webhookSecret] : []),
    ...upstreams.flatMap((upstream) => [upstream.apiKey, upstream.baseUrl]),
  ]);
  const [chain, store] = await Promise.all([
    createKitChain({ rpcUrl: config.rpcUrl, relayerKeypair: config.relayerKeypair }),
    Store.open(config.dbPath, config.dbAuthToken),
  ]);
  const nowSecs = () => Math.floor(Date.now() / 1000);
  const ledger = new Ledger(store, chain, config.models, nowSecs);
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
  const status = new ModelStatus(config.models, config.providers, undefined, undefined, async (ids) => new Set((await chain.getModels(ids)).keys()));
  const worker = new SettlementWorker({ config, chain, store, ledger, nowSecs, redact });
  const deps: Deps = {
    config,
    chain,
    provider: new MockProvider(),
    providers: new Map(Object.entries(config.providers).map(([id, upstream]) => [id, new OpenAICompatibleProvider(upstream)])),
    status,
    store,
    ledger,
    topUps,
    nowSecs,
    background,
    settleSoon: (session) => worker.settle(session),
  };
  return { deps, worker, status, store, topUps };
}
