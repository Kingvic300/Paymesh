import assert from "node:assert/strict";
import { test } from "node:test";

import { OpenAICompatibleProvider } from "../src/providers/openai";

const request = { model: "m", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 5 };
const failure = (cause: object) => Object.assign(new TypeError("fetch failed"), { cause });

async function run(causes: object[], signal?: AbortSignal) {
  let calls = 0;
  const fetchImpl = (async () => {
    const cause = causes[calls++];
    if (cause) throw failure(cause);
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n');
  }) as unknown as typeof fetch;
  const provider = new OpenAICompatibleProvider({ baseUrl: "https://ai.example/v1", apiKey: "k" }, fetchImpl, [0, 0]);
  let text = "";
  let error: unknown;
  try {
    for await (const chunk of provider.chat(request, signal)) if (chunk.type === "delta") text += chunk.content;
  } catch (caught) {
    error = caught;
  }
  return { calls, text, error };
}

test("a connection that was never made is tried again", async () => {
  const timeout = { code: "UND_ERR_CONNECT_TIMEOUT" };
  const aggregate = { code: "ETIMEDOUT", errors: [{ syscall: "connect" }, { syscall: "connect" }] };
  const { calls, text } = await run([timeout, aggregate]);
  assert.deepEqual([calls, text], [3, "ok"]);
  assert.ok((await run([timeout, timeout, timeout])).error, "gives up after three tries");
});

test("a request that may have reached the provider is never repeated", async () => {
  for (const cause of [{ code: "ECONNRESET", syscall: "read" }, { code: "UND_ERR_SOCKET" }, { code: "UND_ERR_HEADERS_TIMEOUT" }, { code: "ETIMEDOUT", syscall: "read" }]) {
    const { calls, error } = await run([cause]);
    assert.equal(calls, 1);
    assert.ok(error);
  }
});

test("a cancelled request is not tried again", async () => {
  assert.equal((await run([{ code: "ECONNREFUSED" }], AbortSignal.abort())).calls, 1);
});
