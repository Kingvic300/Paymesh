import assert from "node:assert/strict";
import { test } from "node:test";

import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { NO_EXPIRY } from "../src/ledger";
import { MockProvider } from "../src/providers/mock";
import { ModelStatus } from "../src/providers/status";
import type { Provider } from "../src/providers/types";
import { fakeChain, issueKey, NOW_SECS, openSession, randomAddress, testConfig, testDeps } from "./helpers";

const DAY = 86_400;

async function setup(overrides = {}, extra = {}) {
  const chain = fakeChain();
  const clock = { now: NOW_SECS };
  const deps = await testDeps({ chain, config: testConfig({ chatPerDay: 2, ...overrides }), nowSecs: () => clock.now, ...extra });
  const app = createApp(deps);
  const owner = randomAddress();
  const open = async (who = owner) => await issueKey(deps, openSession(chain, who, { reservedAmount: 100_000_000n, allowedModels: [1, 2], expiresAt: NO_EXPIRY }));
  const send = (key: string, { source = "playground", model = "llama-3.3-70b" } = {}) =>
    app.request("/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(source ? { "X-Paymesh-Source": source } : {}) },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
    });
  const current = async (key: string) => (await (await app.request("/v1/session/current", { headers: { Authorization: `Bearer ${key}` } })).json()) as any;
  return { app, clock, current, deps, open, send };
}

test("a wallet gets its messages for the day, whichever session or key it uses", async () => {
  const { clock, current, open, send } = await setup();
  const first = await open();
  assert.equal((await send(first)).status, 200);
  clock.now += 100;
  const second = await open();
  assert.equal((await send(second)).status, 200);
  const refused = await send(second);
  assert.equal(refused.status, 429);
  assert.equal(((await refused.json()) as any).error.code, "chat_limit_reached");
  const { chat, expires_at } = await current(first);
  assert.equal(chat.left, 0);
  assert.equal(chat.resets_at, NOW_SECS + DAY);
  assert.equal(expires_at, null, "a session with no expiry says so");

  assert.equal((await send(await open(randomAddress()))).status, 200, "another wallet has its own");
  assert.equal((await send(first, { source: "" })).status, 200, "tools are bounded by the session cap instead");

  clock.now = NOW_SECS + DAY;
  assert.equal((await send(first)).status, 200, "the first message is a day old");
  assert.equal((await send(first)).status, 429, "the second is not");
});

test("failed messages do not count", async () => {
  const { current, deps, open, send } = await setup();
  const key = await open();
  deps.provider = new MockProvider({ failAfter: 0 });
  assert.equal((await send(key)).status, 502);
  assert.equal((await current(key)).chat.left, 2);
});

test("messages sent at the same moment cannot pass the limit", async () => {
  const slow = new MockProvider();
  const provider: Provider = {
    id: "slow",
    countTokens: (request) => slow.countTokens(request),
    async *chat(request) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      yield* slow.chat(request);
    },
  };
  const { open, send } = await setup({}, { provider });
  const key = await open();
  const statuses = await Promise.all([1, 2, 3, 4].map(async () => (await send(key)).status));
  assert.deepEqual(statuses.sort(), [200, 200, 429, 429]);
});

test("pictures have their own smaller limit", async () => {
  const models = testConfig().models.map((model) => ({ ...model, provider: "up" }));
  const status = new ModelStatus(models, { up: { baseUrl: "https://ai.example", apiKey: "k" } }, (async () =>
    Response.json({ data: [{ id: "deepseek-chat", architecture: { output_modalities: ["image"] } }, { id: "llama-3.3-70b" }] })) as unknown as typeof fetch);
  await status.check();
  const { current, open, send } = await setup({ models, chatPerDay: 10, chatPicturesPerDay: 1 }, { status });
  const key = await open();
  assert.equal((await send(key, { model: "deepseek-v3" })).status, 200);
  assert.equal((await send(key, { model: "deepseek-v3" })).status, 429);
  assert.equal((await send(key)).status, 200);
  const { chat } = await current(key);
  assert.deepEqual([chat.left, chat.pictures_left, chat.pictures_reset_at], [8, 0, NOW_SECS + DAY]);
});

test("no limit is reported or applied when it is off", async () => {
  const { current, open, send } = await setup({ chatPerDay: 0 });
  const key = await open();
  for (let i = 0; i < 5; i++) assert.equal((await send(key)).status, 200);
  assert.equal((await current(key)).chat, null);
});

test("devnet is limited by default and localnet is not", () => {
  const env = { ALLOW_MOCK_PROVIDER: "1", DEPLOYMENT: new URL("../../deployments/devnet.json", import.meta.url).pathname };
  assert.ok(loadConfig({ ...env, CLUSTER: "devnet" }).chatPerDay > 0);
  assert.equal(loadConfig({ ...env, CLUSTER: "localnet" }).chatPerDay, 0);
  assert.equal(loadConfig({ ...env, CLUSTER: "devnet", CHAT_MESSAGES_PER_DAY: "0" }).chatPerDay, 0);
});
