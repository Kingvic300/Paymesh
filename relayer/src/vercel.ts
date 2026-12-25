import { timingSafeEqual } from "node:crypto";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";

import { getRequestListener } from "@hono/node-server";
import { waitUntil } from "@vercel/functions";

import deployment from "../../deployments/devnet.json";
import { createApp } from "./app";
import { ConfigurationError, loadConfig } from "./config";
import { createRelayer } from "./relayer";

// The relayer as a Vercel function. Nothing runs between requests, so requests also do the rounds that the
// server does on a timer, and vercel.json asks for them once a day in case nobody visits.

const ROUNDS_SECS = 60;

setDefaultAutoSelectFamilyAttemptTimeout(2_000);

async function start() {
  const config = loadConfig(process.env, deployment);
  if (!/^(libsql|https):\/\//.test(config.dbPath)) {
    throw new ConfigurationError("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set: functions have no disk to keep a database on");
  }
  const relayer = await createRelayer(config, waitUntil);
  const { deps, store, worker, topUps, status } = relayer;
  let lookedAt = -Infinity;
  /** Settles what is due. The lease leaves one round a minute, however many functions are running. */
  async function rounds(): Promise<void> {
    const now = deps.nowSecs();
    if (now - lookedAt < ROUNDS_SECS) return;
    lookedAt = now;
    if (!(await store.lease("rounds", ROUNDS_SECS, now))) return;
    await worker.tick();
    await topUps?.tick();
  }
  return { app: createApp(deps), rounds, status };
}

let starting: ReturnType<typeof start> | null = null;

function isCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const [given, expected] = [request.headers.get("Authorization") ?? "", `Bearer ${secret}`].map((text) => Buffer.from(text));
  return given!.length === expected!.length && timingSafeEqual(given!, expected!);
}

const quietly = (work: Promise<unknown>) =>
  waitUntil(work.catch((error: unknown) => console.error(JSON.stringify({ event: "rounds_failed", kind: error instanceof Error ? error.name : typeof error }))));

async function handle(request: Request): Promise<Response> {
  let relayer: Awaited<ReturnType<typeof start>>;
  try {
    relayer = await (starting ??= start());
  } catch (error) {
    // Tried again on the next request: the database or the network may only have been slow.
    starting = null;
    // Configuration messages are fixed strings; anything else may carry secrets.
    const message = error instanceof ConfigurationError ? error.message : "relayer startup failed. Check the database, the relayer keypair and RPC_URL";
    console.error(JSON.stringify({ event: "startup_failed", message, kind: error instanceof Error ? error.name : typeof error }));
    return Response.json({ error: { message, type: "api_error", code: "not_configured" } }, { status: 503 });
  }
  if (new URL(request.url).pathname === "/api/cron") {
    if (!isCron(request)) return Response.json({ error: { message: "not allowed", type: "authentication_error", code: "unauthorized" } }, { status: 401 });
    await relayer.rounds();
    return Response.json({ ok: true });
  }
  await relayer.status.refresh(quietly);
  quietly(relayer.rounds());
  return relayer.app.fetch(request);
}

export default getRequestListener(handle);
