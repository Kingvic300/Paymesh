import assert from "node:assert/strict";
import { test } from "node:test";

import { createApp } from "../src/app";
import { ModelStatus } from "../src/providers/status";
import { UpstreamStatusError } from "../src/providers/types";
import { testConfig, testDeps } from "./helpers";

const models = testConfig().models.map((model) => ({ ...model, provider: "up" }));
const providers = { up: { baseUrl: "https://ai.example/v1/", apiKey: "k" } };
const names = (status: ModelStatus) => status.available().map((model) => model.alias);
const listing = (...ids: string[]) => (async () => Response.json({ data: ids.map((id) => ({ id })) })) as unknown as typeof fetch;

test("only models the provider lists are available", async () => {
  const status = new ModelStatus(models, providers, listing("deepseek-chat", "other"));
  assert.deepEqual(names(status), ["deepseek-v3", "llama-3.3-70b"], "assumed up until the first check");
  await status.check();
  assert.deepEqual(names(status), ["deepseek-v3"]);
});

test("a provider is hidden after three missed checks and returns when it answers", async () => {
  let up = false;
  const status = new ModelStatus(models, providers, (async () => {
    if (!up) throw new TypeError("fetch failed");
    return Response.json({ data: [{ id: "deepseek-chat" }, { id: "llama-3.3-70b" }] });
  }) as unknown as typeof fetch);
  await status.check();
  await status.check();
  assert.equal(names(status).length, 2);
  await status.check();
  assert.equal(names(status).length, 0);
  status.worked(models[0]!);
  assert.equal(names(status).length, 2, "a served request brings it back at once");
  up = true;
  await status.check();
  assert.equal(names(status).length, 2);
});

test("a provider without a model list counts as up", async () => {
  const status = new ModelStatus(models, providers, (async () => new Response(null, { status: 404 })) as unknown as typeof fetch);
  await status.check();
  await status.check();
  assert.equal(names(status).length, 2);
});

test("a refused request hides that model for a while; other failures do not", () => {
  let now = 0;
  const status = new ModelStatus(models, providers, listing(), () => now);
  status.failed("llama-3.3-70b", new UpstreamStatusError(500));
  assert.equal(names(status).length, 2);
  status.failed("deepseek-v3", new UpstreamStatusError(402));
  assert.deepEqual(names(status), ["llama-3.3-70b"]);
  now = 200_000;
  assert.equal(names(status).length, 2);
});

test("health and the model list show only available models", async () => {
  const status = new ModelStatus(models, providers, listing("deepseek-chat"));
  await status.check();
  const app = createApp(await testDeps({ status }));
  assert.deepEqual(((await (await app.request("/health")).json()) as any).models, ["deepseek-v3"]);
  assert.deepEqual(((await (await app.request("/v1/models")).json()) as any).data.map((m: { id: string }) => m.id), ["deepseek-v3"]);
});

test("a model the program does not have yet stays hidden until it is registered", async () => {
  const onChain = new Set([1]);
  let failing = false;
  const status = new ModelStatus(models, providers, listing("deepseek-chat", "llama-3.3-70b"), undefined, async (ids) => {
    if (failing) throw new Error("busy");
    return new Set(ids.filter((id) => onChain.has(id)));
  });
  await status.check();
  assert.deepEqual(names(status), ["deepseek-v3"]);
  onChain.add(2);
  failing = true;
  await status.check();
  assert.deepEqual(names(status), ["deepseek-v3"], "an unanswered check changes nothing");
  failing = false;
  await status.check();
  assert.deepEqual(names(status), ["deepseek-v3", "llama-3.3-70b"]);
});
