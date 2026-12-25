import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { createApp } from "../src/app";
import { ConfigurationError, loadConfig } from "../src/config";
import { fromBaseUnits, type Klyro, type KlyroRequest, toBaseUnits, verifyKlyroWebhook } from "../src/klyro/client";
import { TopUps } from "../src/klyro/topups";
import type { PayoutStatus, Treasury } from "../src/klyro/treasury";
import { NOW_SECS, signedHeaders, testConfig, testDeps, testWallet } from "./helpers";

const SETTLE_TO = `G${"A".repeat(55)}`;
const SECRET = "whsec-test";

async function setup(options: { network?: string } = {}) {
  const requests = new Map<string, KlyroRequest>();
  const klyro: Klyro = {
    network: async () => options.network ?? "testnet",
    async createRequest({ idempotencyKey }) {
      const request: KlyroRequest = { id: `req-${idempotencyKey}`, status: "open", to: SETTLE_TO, asset: "USDC", receivedAmount: null, refundedAmount: "0" };
      requests.set(request.id, request);
      return request;
    },
    getRequest: async (id) => requests.get(id)!,
  };
  const sent: { to: string; amount: bigint }[] = [];
  const chain = { status: "confirmed" as PayoutStatus, failBroadcast: false, signed: 0 };
  const treasury: Treasury = {
    async sign(to, amount) {
      chain.signed += 1;
      return { signature: `sig-${chain.signed}`, wire: JSON.stringify({ to, amount: String(amount) }), lastValidBlockHeight: 100n };
    },
    async broadcast(wire) {
      if (chain.failBroadcast) throw new Error("secret rpc url");
      const { to, amount } = JSON.parse(wire);
      sent.push({ to, amount: BigInt(amount) });
    },
    status: async () => chain.status,
  };
  const config = testConfig({
    klyro: { apiUrl: "https://klyro.test", apiKey: "k", webhookSecret: SECRET, appId: "app_test", settleTo: SETTLE_TO, treasuryKeypair: "unused", usdcMint: "unused" },
  });
  const deps = await testDeps({ config });
  deps.topUps = new TopUps({ klyro, treasury, store: deps.store, settleTo: SETTLE_TO, network: "testnet", nowSecs: () => NOW_SECS });
  const app = createApp(deps);
  const alice = await testWallet();
  const open = async (amount: unknown = "10", wallet = alice) =>
    app.request("/v1/topups", { method: "POST", headers: await signedHeaders(wallet, "POST", "/v1/topups"), body: JSON.stringify({ amount }) });
  const pay = (id: string, received = "10.0000000") => Object.assign(requests.get(`req-${id}`)!, { status: "paid", receivedAmount: received });
  return { app, deps, topUps: deps.topUps, alice, open, pay, requests, sent, chain };
}

test("a paid top-up sends the same USDC to the wallet that asked", async () => {
  const { alice, open, pay, sent, topUps, deps } = await setup();
  const response = await open("10");
  assert.equal(response.status, 201);
  const { id, status } = (await response.json()) as any;
  assert.equal(status, "waiting");
  await topUps.tick();
  assert.equal(sent.length, 0, "nothing moves before Klyro reports the payment");
  pay(id);
  await topUps.tick();
  assert.deepEqual(sent, [{ to: alice.address, amount: 10_000_000n }]);
  await topUps.tick();
  assert.equal((await deps.store.getTopUp(id))!.status, "delivered");
  await topUps.tick();
  assert.equal(sent.length, 1);
});

test("real money cannot buy test tokens: a network mismatch opens no payment", async () => {
  const { open, requests, deps, alice } = await setup({ network: "mainnet" });
  const response = await open();
  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as any).error.code, "topups_off");
  assert.equal(requests.size, 0);
  assert.equal((await deps.store.topUpsFor(alice.address)).length, 0);
});

test("a failed broadcast is not sent again until the first transfer can no longer land", async () => {
  const { open, pay, sent, topUps, chain, deps } = await setup();
  const { id } = (await (await open()).json()) as any;
  pay(id);
  chain.failBroadcast = true;
  await topUps.tick();
  assert.equal((await deps.store.getTopUp(id))!.status, "sending");
  assert.ok(!(await deps.store.getTopUp(id))!.lastError!.includes("secret"));
  chain.failBroadcast = false;
  chain.status = "pending";
  await topUps.tick();
  assert.equal(chain.signed, 1);
  chain.status = "expired";
  await topUps.tick();
  assert.equal((await deps.store.getTopUp(id))!.status, "paid");
  await topUps.tick();
  assert.equal(chain.signed, 2);
  assert.equal(sent.length, 1);
});

test("checks that arrive together send once", async () => {
  const { open, pay, sent, topUps } = await setup();
  const { id } = (await (await open()).json()) as any;
  pay(id);
  await Promise.all([topUps.advance(id), topUps.tick(), topUps.advance(id)]);
  assert.equal(sent.length, 1);
});

test("a payment that does not match the request is held back", async () => {
  for (const change of [{ receivedAmount: "9.9999999" }, { to: `G${"B".repeat(55)}` }, { asset: "XLM" }, { refundedAmount: "1" }]) {
    const { open, pay, requests, sent, topUps, deps } = await setup();
    const { id } = (await (await open()).json()) as any;
    pay(id);
    Object.assign(requests.get(`req-${id}`)!, change);
    await topUps.tick();
    assert.equal(sent.length, 0);
    assert.equal((await deps.store.getTopUp(id))!.status, "waiting");
  }
});

test("an expired request closes the top-up", async () => {
  const { open, requests, topUps, deps } = await setup();
  const { id } = (await (await open()).json()) as any;
  requests.get(`req-${id}`)!.status = "expired";
  await topUps.tick();
  assert.equal((await deps.store.getTopUp(id))!.status, "closed");
  assert.equal((await deps.store.unfinishedTopUps()).length, 0);
});

test("amounts are bounded and unpaid top-ups are limited", async () => {
  const { open } = await setup();
  for (const amount of [10, "0.5", "500.000001", "-1", "1e3", "1.0000001", ""]) assert.equal((await open(amount)).status, 400, String(amount));
  for (let index = 0; index < 5; index += 1) assert.equal((await open("1")).status, 201);
  assert.equal((await open("1")).status, 429);
});

test("a wallet sees and checks only its own top-ups", async () => {
  const { app, open } = await setup();
  const { id } = (await (await open()).json()) as any;
  const bob = await testWallet();
  const list = await app.request("/v1/topups", { headers: await signedHeaders(bob, "GET", "/v1/topups") });
  assert.deepEqual(((await list.json()) as any).data, []);
  const path = `/v1/topups/${id}/check`;
  assert.equal((await app.request(path, { method: "POST", headers: await signedHeaders(bob, "POST", path) })).status, 404);
  assert.equal((await app.request("/v1/topups")).status, 401);
});

test("webhooks need a fresh, matching signature", async () => {
  const { app } = await setup();
  const body = '{"event":"payment.confirmed"}';
  const sign = (t: number, secret = SECRET) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  const send = (signature?: string) =>
    app.request("/v1/klyro/webhook", { method: "POST", body, headers: signature ? { "X-Klyro-Signature": signature } : {} });
  assert.equal((await send(sign(NOW_SECS))).status, 200);
  assert.equal((await send()).status, 401);
  assert.equal((await send(sign(NOW_SECS, "other"))).status, 401);
  assert.equal((await send(sign(NOW_SECS - 301))).status, 401);
  assert.equal(verifyKlyroWebhook(`${body} `, sign(NOW_SECS), SECRET, NOW_SECS), false);
});

test("top-ups are off without configuration, and a partial one is refused", async () => {
  const app = createApp(await testDeps());
  const alice = await testWallet();
  const response = await app.request("/v1/topups", { method: "POST", headers: await signedHeaders(alice, "POST", "/v1/topups"), body: '{"amount":"5"}' });
  assert.equal(response.status, 503);
  const env = { CLUSTER: "devnet", ALLOW_MOCK_PROVIDER: "1" };
  assert.equal(loadConfig(env).klyro, null);
  assert.throws(() => loadConfig({ ...env, KLYRO_API_KEY: "very-secret" }), (error: Error) => error instanceof ConfigurationError && !error.message.includes("very-secret"));
});

test("amounts convert between Klyro decimals and base units", () => {
  assert.equal(toBaseUnits("10.0000009"), 10_000_000n);
  assert.equal(toBaseUnits("0.5"), 500_000n);
  assert.equal(fromBaseUnits(2_500_000n), "2.5");
  assert.equal(fromBaseUnits(3_000_000n), "3");
});
