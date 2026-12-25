import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { loadSigner } from "../src/keypair";
import { MockProvider } from "../src/providers/mock";
import { ModelStatus } from "../src/providers/status";
import type { Provider } from "../src/providers/types";
import { Store } from "../src/store";
import { SettlementWorker } from "../src/worker";
import { fakeChain, heldOn, holdOn, issueKey, NOW_SECS, openSession, randomAddress, testConfig, testDeps } from "./helpers";

// Functions come and go, so several relayers may work from one database at the same time.
const dir = mkdtempSync(join(tmpdir(), "relayer-shared-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;

const reply = new MockProvider({ reply: "one two three" });
const slow: Provider = {
  id: "slow",
  countTokens: (request) => reply.countTokens(request),
  async *chat(request) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    yield* reply.chat(request);
  },
};

async function pair(config = {}, provider: Provider = slow) {
  const path = join(dir, `${files++}.db`);
  const chain = fakeChain();
  const make = async () => testDeps({ chain, config: testConfig(config), provider, store: await Store.open(path) });
  return { chain, relayers: [await make(), await make()] as const };
}

const send = (deps: Awaited<ReturnType<typeof testDeps>>, key: string, body = {}) =>
  createApp(deps).request("/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Paymesh-Source": "playground" },
    body: JSON.stringify({ model: "deepseek-v3", messages: [{ role: "user", content: "hi" }], ...body }),
  });

test("two relayers cannot promise the same money twice", async () => {
  const { chain, relayers } = await pair();
  // Room for one reply of 1,000 tokens at 1.1 per million, and part of a second.
  const session = openSession(chain, randomAddress(), { reservedAmount: 1_500n });
  const key = await issueKey(relayers[0], session);
  const answers = [0, 1, 0, 1, 0, 1].map((i) => send(relayers[i]!, key, { max_tokens: 1_000 }));
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.ok((await heldOn(relayers[0], session)) <= session.reservedAmount);
  for (const answer of await Promise.all(answers)) assert.ok([200, 402, 429].includes(answer.status));
  assert.equal(await heldOn(relayers[1], session), 0n);
});

test("the chat limit counts replies being written at every relayer", async () => {
  const { chain, relayers } = await pair({ chatPerDay: 2 });
  const key = await issueKey(relayers[0], openSession(chain, randomAddress()));
  const statuses = await Promise.all([0, 1, 0, 1].map(async (i) => (await send(relayers[i]!, key)).status));
  assert.deepEqual(statuses.sort(), [200, 200, 429, 429]);
});

test("the request rate is counted across relayers", async () => {
  const { chain, relayers } = await pair({ rateLimitPerMinute: 2 });
  const key = await issueKey(relayers[0], openSession(chain, randomAddress()));
  const statuses = [];
  for (const i of [0, 1, 0]) statuses.push((await send(relayers[i]!, key)).status);
  assert.deepEqual(statuses, [200, 200, 429]);
});

test("a session is settled once when two workers find it due, and the receipt is kept", async () => {
  const { chain, relayers } = await pair({ settleThresholdBps: 1 });
  const session = openSession(chain, randomAddress());
  await relayers[0].store.addUsage(session.address, 1, 1_000_000, 0, 0, NOW_SECS);
  const settle = chain.settle;
  let sent = 0;
  chain.settle = async (input) => {
    sent++;
    const signature = await settle(input);
    // The session is gone from the chain, and the other worker looks before the receipt is written.
    await new Promise((resolve) => setTimeout(resolve, 30));
    return signature;
  };
  const first = new SettlementWorker(relayers[0]).tick();
  await new Promise((resolve) => setTimeout(resolve, 15));
  const second = await new SettlementWorker(relayers[1]).tick();
  assert.equal(second.get(session.address)?.status, "skipped");
  assert.equal((await first).get(session.address)?.status, "settled");
  assert.equal(sent, 1);
  assert.equal((await relayers[1].store.getUsage(session.address))!.settleSignature, "sig-1");
});

test("closing a session settles it without waiting for a tick, after replies in progress", async () => {
  const { chain, relayers } = await pair();
  const [deps] = relayers;
  const work: Promise<unknown>[] = [];
  deps.background = (promise) => void work.push(promise);
  deps.settleSoon = (address) => new SettlementWorker(deps).settle(address);
  const session = openSession(chain, randomAddress());
  const key = await issueKey(deps, session);
  const answer = send(deps, key);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const closing = await createApp(deps).request("/v1/session/close", { method: "POST", headers: { Authorization: `Bearer ${key}` } });
  assert.equal(closing.status, 202);
  assert.equal((await answer).status, 200);
  await Promise.all(work);
  while (work.length > 0) await work.pop();
  assert.equal(chain.settlements.length, 1);
  assert.equal(chain.settlements[0]!.lines[0]!.completionTokens, 3n);
});

test("a hold left by a process that died lapses", async () => {
  const { chain, relayers } = await pair();
  const session = openSession(chain, randomAddress());
  await holdOn(relayers[0], session, 1_000n);
  assert.equal((await relayers[1].store.account(session.address, NOW_SECS + 899)).held, 1_000n);
  assert.equal((await relayers[1].store.account(session.address, NOW_SECS + 900)).held, 0n);
});

test("one relayer at a time gets a lease", async () => {
  const { relayers } = await pair();
  assert.equal(await relayers[0].store.lease("rounds", 60, 100), true);
  assert.equal(await relayers[1].store.lease("rounds", 60, 159), false);
  assert.equal(await relayers[1].store.lease("rounds", 60, 160), true);
});

test("a late look at a replaced transfer does not pay a top-up again", async () => {
  const [{ store }] = (await pair()).relayers;
  await store.insertTopUp({ id: "t", requestId: "r", ownerPubkey: "o", amount: 5n, createdAt: 1 });
  await store.markTopUpPaid("t");
  await store.markTopUpSending("t", "first", 1n);
  await store.retryTopUp("t", "first", "expired");
  await store.markTopUpSending("t", "second", 2n);
  await store.retryTopUp("t", "first", "expired");
  await store.markTopUpDelivered("t", "first", 9);
  const topUp = (await store.getTopUp("t"))!;
  assert.deepEqual([topUp.status, topUp.signature], ["sending", "second"]);
});

test("a keypair can be the text of its file, and a bad one is never repeated", async () => {
  const seed = new Uint8Array(32).fill(7);
  const { privateKey, publicKey } = await (async () => {
    const { createKeyPairFromPrivateKeyBytes } = await import("@solana/kit");
    return createKeyPairFromPrivateKeyBytes(seed);
  })();
  assert.ok(privateKey);
  const bytes = [...seed, ...new Uint8Array(await crypto.subtle.exportKey("raw", publicKey))];
  assert.ok((await loadSigner(` ${JSON.stringify(bytes)}\n`, "RELAYER_KEYPAIR")).address);
  await assert.rejects(loadSigner("[1,2,3]", "RELAYER_KEYPAIR"), (error: Error) => /RELAYER_KEYPAIR/.test(error.message) && !error.message.includes("1,2,3"));
});

test("a hosted database is taken from the names Turso's integration sets", () => {
  const config = loadConfig({ ALLOW_MOCK_PROVIDER: "1", TURSO_DATABASE_URL: "libsql://x.turso.io", TURSO_AUTH_TOKEN: "t" });
  assert.deepEqual([config.dbPath, config.dbAuthToken], ["libsql://x.turso.io", "t"]);
});

test("without a timer, model checks run once before serving and then in the background", async () => {
  let now = 0;
  let checks = 0;
  const status = new ModelStatus(testConfig().models, {}, undefined, () => now, async (ids) => (checks++, new Set(ids)));
  const later: Promise<unknown>[] = [];
  await status.refresh((work) => void later.push(work));
  assert.equal(status.available().length, 2);
  await status.refresh((work) => void later.push(work));
  assert.deepEqual([checks, later.length], [1, 0]);
  now = 61_000;
  await status.refresh((work) => void later.push(work));
  assert.equal(later.length, 1);
});
