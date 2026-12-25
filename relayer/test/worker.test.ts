import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createApp } from "../src/app";
import { hashKey } from "../src/auth";
import type { SessionState } from "../src/chain/types";
import { Ledger, NO_EXPIRY } from "../src/ledger";
import { charge } from "../src/pricing";
import { Store } from "../src/store";
import { fitToReservation, SettlementWorker } from "../src/worker";
import { fakeChain, holdOn, issueKey, model, NOW_SECS, openSession, randomAddress, testConfig, testDeps } from "./helpers";

async function setup(configOverrides = {}, store?: Store) {
  const chain = fakeChain();
  const deps = await testDeps({ chain, config: testConfig(configOverrides), ...(store ? { store } : {}) });
  const worker = new SettlementWorker(deps);
  return { chain, deps, worker, app: createApp(deps) };
}

// 1_000_000 prompt tokens at 270_000 per million = 270_000 base units.
const PROMPT_FOR_270K = 1_000_000;

test("does nothing below the threshold and far from expiry", async () => {
  const { chain, deps, worker } = await setup();
  const session = openSession(chain, randomAddress(), { reservedAmount: 1_000_000n });
  await deps.store.addUsage(session.address, 1, PROMPT_FOR_270K, 0, 0, NOW_SECS);
  assert.equal((await worker.tick()).get(session.address)?.status, "skipped");
  assert.equal(chain.settlements.length, 0);
});

test("settles raw token counts once pending usage reaches the threshold", async () => {
  const { chain, deps, worker } = await setup({ settleThresholdBps: 2_500 });
  const session = openSession(chain, randomAddress(), { reservedAmount: 1_000_000n });
  await deps.store.addUsage(session.address, 1, PROMPT_FOR_270K, 10, 0, NOW_SECS);

  const outcome = (await worker.tick()).get(session.address);
  assert.equal(outcome?.status, "settled");
  assert.deepEqual(chain.settlements[0], {
    session,
    lines: [{ modelId: 1, promptTokens: 1_000_000n, completionTokens: 10n }],
  });
  const usage = (await deps.store.getUsage(session.address))!;
  assert.equal(usage.settleSignature, "sig-1");
  assert.notEqual(usage.settledAt, null);
  assert.equal((await worker.tick()).size, 0, "settled sessions are not retried");
});

test("settles a long session before expiry even below the threshold", async () => {
  const { chain, deps, worker } = await setup({ settleBeforeExpirySecs: 600 });
  const session = openSession(chain, randomAddress(), { expiresAt: chain.clock.now + 600n });
  // First used a day ago, so the full configured window applies.
  await deps.store.addUsage(session.address, 1, 10, 10, 0, NOW_SECS - 86_400);
  assert.equal((await worker.tick()).get(session.address)?.status, "settled");
});

test("a close request settles, even with zero usage, and kills the key", async () => {
  const { chain, deps, worker, app } = await setup();
  const session = openSession(chain, randomAddress());
  const key = await issueKey(deps, session);
  const close = await app.request("/v1/session/close", { method: "POST", headers: { Authorization: `Bearer ${key}` } });
  assert.equal(close.status, 202);

  assert.equal((await worker.tick()).get(session.address)?.status, "settled");
  assert.deepEqual(chain.settlements[0], { session, lines: [] });
  const after = await app.request("/v1/session/current", { headers: { Authorization: `Bearer ${key}` } });
  assert.equal(after.status, 402);
  assert.equal(((await after.json()) as any).error.code, "session_expired");
});

test("interval settling is opt-in", async () => {
  const off = await setup();
  const offSession = openSession(off.chain, randomAddress());
  await off.deps.store.addUsage(offSession.address, 1, 10, 10, 0, NOW_SECS - 10_000);
  assert.equal((await off.worker.tick()).get(offSession.address)?.status, "skipped");

  const on = await setup({ settleIntervalSecs: 300 });
  const onSession = openSession(on.chain, randomAddress());
  await on.deps.store.addUsage(onSession.address, 1, 10, 10, 0, NOW_SECS - 300);
  assert.equal((await on.worker.tick()).get(onSession.address)?.status, "settled");
});

test("waits for in-flight requests and blocks new ones while settling", async () => {
  const { chain, deps, worker, app } = await setup({ settleThresholdBps: 1 });
  const session = openSession(chain, randomAddress());
  const key = await issueKey(deps, session);
  await deps.store.addUsage(session.address, 1, PROMPT_FOR_270K, 0, 0, NOW_SECS);
  const release = await holdOn(deps, session, 5n);

  assert.equal((await worker.tick()).get(session.address)?.status, "waiting");
  assert.equal(chain.settlements.length, 0);
  const blocked = await app.request("/v1/session/current", { headers: { Authorization: `Bearer ${key}` } });
  assert.equal(((await blocked.json()) as any).error.code, "session_expired");

  // The in-flight request finishes and records its usage before settlement runs.
  await deps.store.addUsage(session.address, 1, 0, 7, 0, NOW_SECS);
  await release();
  assert.equal((await worker.tick()).get(session.address)?.status, "settled");
  assert.equal(chain.settlements[0].lines[0]!.completionTokens, 7n);
});

test("records unbillable usage when the session is gone or expired, without retrying", async () => {
  const { chain, deps, worker } = await setup();
  const gone = openSession(chain, randomAddress());
  await deps.store.addUsage(gone.address, 1, 10, 10, 0, NOW_SECS);
  chain.sessions.delete(gone.address);

  const expired = openSession(chain, randomAddress(), { expiresAt: chain.clock.now - 1n });
  await deps.store.addUsage(expired.address, 1, 10, 10, 0, NOW_SECS);

  const outcomes = await worker.tick();
  assert.equal(outcomes.get(gone.address)?.status, "unbillable");
  assert.equal(outcomes.get(expired.address)?.status, "unbillable");
  assert.match((await deps.store.getUsage(expired.address))!.lastError ?? "", /expired/);
  assert.equal((await worker.tick()).size, 0);
  assert.equal(chain.settlements.length, 0);
});

test("a failed settlement is recorded, unblocks the session, and is retried", async () => {
  const { chain, deps, worker } = await setup({ settleThresholdBps: 1 });
  const session = openSession(chain, randomAddress());
  const key = await issueKey(deps, session);
  await deps.store.addUsage(session.address, 1, PROMPT_FOR_270K, 0, 0, NOW_SECS);
  chain.failSettle = new Error("blockhash not found");

  assert.equal((await worker.tick()).get(session.address)?.status, "failed");
  assert.equal((await deps.store.getUsage(session.address))!.lastError, "blockhash not found");
  await deps.ledger.resolve((await deps.store.findKeyByHash(hashKey(key)))!);

  chain.failSettle = null;
  assert.equal((await worker.tick()).get(session.address)?.status, "settled");
});

test("usage survives a relayer restart and is settled by the next process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relayer-"));
  try {
    const path = join(dir, "relayer.db");
    const first = await setup({ settleThresholdBps: 1 }, await Store.open(path));
    const session = openSession(first.chain, randomAddress());
    await first.deps.store.addUsage(session.address, 1, PROMPT_FOR_270K, 3, 0, NOW_SECS);
    first.deps.store.close();

    // New process: fresh store on the same file, same chain state.
    const store = await Store.open(path);
    const deps = await testDeps({ chain: first.chain, config: testConfig({ settleThresholdBps: 1 }), store });
    const worker = new SettlementWorker({ ...deps, ledger: new Ledger(store, first.chain, deps.config.models) });
    assert.equal((await worker.tick()).get(session.address)?.status, "settled");
    assert.equal(first.chain.settlements[0].lines[0]!.completionTokens, 3n);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("overrun usage is trimmed line by line to the largest billable amount, never above usage", () => {
  const models = new Map([
    [1, model(1)],
    [2, model(2, { promptRate: 1_000_000n, completionRate: 2_000_000n })],
  ]);
  const line = (modelId: number, prompt: bigint, completion: bigint) => ({ modelId, promptTokens: prompt, completionTokens: completion });
  const cost = (lines: ReturnType<typeof fitToReservation>) =>
    lines.reduce((total, l) => total + charge(l.promptTokens, l.completionTokens, ratesOf(models.get(l.modelId)!)), 0n);

  const fits = [line(1, 100n, 100n), line(2, 10n, 10n)];
  assert.deepEqual(fitToReservation(fits, 1_000n, models), fits);

  const over = fitToReservation([line(1, 1_000n, 10_000n), line(2, 1_000n, 1_000n)], 1_000n, models);
  assert.ok(cost(over) <= 1_000n);
  assert.ok(over[0]!.completionTokens < 10_000n, "first line trimmed");
  assert.deepEqual(over[1], line(2, 0n, 0n), "nothing left for the second line");
  const oneMore = [{ ...over[0]!, completionTokens: over[0]!.completionTokens + 1n }];
  assert.ok(cost(oneMore) > 1_000n, "bills the maximum that fits");

  const promptOnly = fitToReservation([line(1, 10_000_000n, 5n)], 1_000n, models);
  assert.equal(promptOnly[0]!.completionTokens, 0n);
  assert.ok(cost(promptOnly) <= 1_000n);
});

const ratesOf = (m: ReturnType<typeof model>) => ({ promptRate: m.promptRate, completionRate: m.completionRate });

test("the expiry window scales with the session so short sessions are not settled on first use", async () => {
  const { expiryWindow } = await import("../src/worker");
  const config = testConfig({ settleBeforeExpirySecs: 600, workerTickSecs: 15 });
  const usageAt = (firstUsageAt: number) => ({ firstUsageAt }) as Parameters<typeof expiryWindow>[2];
  const sessionUntil = (expiresAt: bigint) => ({ expiresAt }) as Parameters<typeof expiryWindow>[1];

  // A day-long session keeps the configured 10 minutes.
  assert.equal(expiryWindow(config, sessionUntil(BigInt(NOW_SECS + 86_400)), usageAt(NOW_SECS)), 600n);
  // A 20-minute session gets a quarter of it.
  assert.equal(expiryWindow(config, sessionUntil(BigInt(NOW_SECS + 1_200)), usageAt(NOW_SECS)), 300n);
  // A 2-minute session gets the floor: two ticks plus 30 seconds.
  assert.equal(expiryWindow(config, sessionUntil(BigInt(NOW_SECS + 120)), usageAt(NOW_SECS)), 60n);

  const { chain, deps, worker } = await setup({ settleBeforeExpirySecs: 600, workerTickSecs: 15 });
  const short = openSession(chain, randomAddress(), { expiresAt: chain.clock.now + 120n });
  await deps.store.addUsage(short.address, 1, 10, 10, 0, NOW_SECS);
  assert.equal((await worker.tick()).get(short.address)?.status, "skipped", "not settled on first use");
  chain.clock.now += 61n;
  assert.equal((await worker.tick()).get(short.address)?.status, "settled", "settled inside the final minute");
});

test("a chain read that fails skips that session for one tick and leaves the others alone", async () => {
  const chain = fakeChain();
  const deps = await testDeps({ chain, config: testConfig({ settleThresholdBps: 1 }) });
  const [bad, good] = [openSession(chain, randomAddress()), openSession(chain, randomAddress())];
  for (const session of [bad, good]) await deps.store.addUsage(session.address, 1, 1_000_000, 0, 0, NOW_SECS);
  const read = chain.getSession;
  chain.getSession = async (address) => {
    if (address === bad.address) throw new Error("HTTP error (429)");
    return read(address);
  };
  const worker = new SettlementWorker(deps);
  const first = await worker.tick();
  assert.equal(first.get(bad.address)!.status, "failed");
  assert.equal(first.get(good.address)!.status, "settled");

  chain.getSession = read;
  assert.equal((await worker.tick()).get(bad.address)!.status, "settled");
});

test("a failed read after settling began lets the session take requests again", async () => {
  const chain = fakeChain();
  const deps = await testDeps({ chain, config: testConfig({ settleThresholdBps: 1 }) });
  const session = openSession(chain, randomAddress());
  await deps.store.addUsage(session.address, 1, 1_000_000, 0, 0, NOW_SECS);
  const read = chain.getModel;
  let reads = 0;
  chain.getModel = async (id) => {
    if (++reads > 1) throw new Error("HTTP error (429)");
    return read(id);
  };
  assert.equal((await new SettlementWorker(deps).tick()).get(session.address)!.status, "failed");
  assert.equal((await deps.store.getUsage(session.address))!.settling, false);
  assert.equal(chain.settlements.length, 0);
});

test("a session with no expiry settles only once its owner ends it, the threshold is reached or it is closed", async () => {
  const { chain, deps, worker } = await setup();
  const session = openSession(chain, randomAddress(), { reservedAmount: 1_000_000n, expiresAt: NO_EXPIRY });
  await deps.store.addUsage(session.address, 1, 10, 10, 0, NOW_SECS);
  chain.clock.now += 365n * 86_400n;
  assert.equal((await worker.tick()).get(session.address)?.status, "skipped");

  // Ending it leaves a day of notice. The worker settles before that runs out.
  session.expiresAt = chain.clock.now + 86_400n;
  assert.equal((await worker.tick()).get(session.address)?.status, "skipped");
  chain.clock.now += 86_400n - 590n;
  assert.equal((await worker.tick()).get(session.address)?.status, "settled");
});
