import assert from "node:assert/strict";
import { test } from "node:test";

import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from "@solana/kit";

import { retryRead } from "../src/chain/retry";
import { ApiError } from "../src/errors";

const http = (statusCode: number) => new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { statusCode, headers: new Headers(), message: "" });

function failing(times: number, error: unknown) {
  let calls = 0;
  return { calls: () => calls, read: async () => { if (++calls <= times) throw error; return "ok"; } };
}

test("a busy RPC server is asked again", async () => {
  for (const error of [http(429), http(503), new TypeError("fetch failed")]) {
    const source = failing(2, error);
    assert.equal(await retryRead(source.read, [0, 0]), "ok");
    assert.equal(source.calls(), 3);
  }
});

test("a server that stays busy becomes a 503 the client can retry", async () => {
  const source = failing(9, http(429));
  await assert.rejects(retryRead(source.read, [0, 0]), (error: unknown) => error instanceof ApiError && error.status === 503 && error.code === "chain_unavailable");
  assert.equal(source.calls(), 3);
});

test("other errors are not retried", async () => {
  for (const error of [http(400), new Error("bad account data")]) {
    const source = failing(1, error);
    await assert.rejects(retryRead(source.read, [0, 0]), error as Error);
    assert.equal(source.calls(), 1);
  }
});
