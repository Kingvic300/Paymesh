import assert from "node:assert/strict";
import { test } from "node:test";

import { createApp } from "../src/app";
import { countPromptTokens, MockProvider, TOKENS_PER_IMAGE } from "../src/providers/mock";
import { OpenAICompatibleProvider } from "../src/providers/openai";
import { ModelStatus } from "../src/providers/status";
import type { ChatRequest, Provider } from "../src/providers/types";
import { fakeChain, heldOn, issueKey, openSession, randomAddress, testConfig, testDeps } from "./helpers";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const models = testConfig().models.map((model) => ({ ...model, provider: "up" }));
const upstream = { up: { baseUrl: "https://ai.example/v1", apiKey: "k" } };

/** deepseek-v3 sees and draws; llama-3.3-70b only reads. */
async function setup(inner: Provider = new MockProvider()) {
  const status = new ModelStatus(models, upstream, (async () =>
    Response.json({
      data: [
        { id: "deepseek-chat", architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] }, supported_parameters: ["reasoning_effort"] },
        { id: "llama-3.3-70b", architecture: { input_modalities: ["text"], output_modalities: ["text"] } },
      ],
    })) as unknown as typeof fetch);
  await status.check();
  const seen: ChatRequest[] = [];
  const provider: Provider = {
    id: "spy",
    countTokens: (request) => inner.countTokens(request),
    chat(request, signal) {
      seen.push(request);
      return inner.chat(request, signal);
    },
  };
  const chain = fakeChain();
  const config = testConfig({ models });
  const deps = await testDeps({ chain, config, status, provider, providers: new Map([["up", provider]]) });
  const session = openSession(chain, randomAddress(), { reservedAmount: 10_000_000n, allowedModels: [1, 2] });
  const key = await issueKey(deps, session);
  const app = createApp(deps);
  const chat = (body: Record<string, unknown>) =>
    app.request("/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v3", ...body }),
    });
  return { app, chat, deps, seen, session };
}

const ask = (...urls: string[]) => [{ role: "user", content: [{ type: "text", text: "what is this?" }, ...urls.map((url) => ({ type: "image_url", image_url: { url, detail: "high" } }))] }];

test("a picture reaches a model that can see, and is counted", async () => {
  const { chat, seen } = await setup();
  const response = await chat({ messages: ask(PNG) });
  assert.equal(response.status, 200);
  assert.deepEqual(seen[0]!.messages[0]!.content, [
    { type: "text", text: "what is this?" },
    { type: "image_url", image_url: { url: PNG } },
  ]);
  assert.equal(seen[0]!.draws, true);
  const { usage } = (await response.json()) as { usage: { prompt_tokens: number } };
  assert.ok(usage.prompt_tokens > TOKENS_PER_IMAGE);
});

test("the size of a picture's data does not change its estimate", () => {
  const request = (url: string): ChatRequest => ({ model: "m", maxTokens: 1, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }] });
  assert.equal(countPromptTokens(request(PNG)), countPromptTokens(request(`data:image/png;base64,${"A".repeat(100_000)}`)));
});

test("a text-only model refuses pictures before anything is held or charged", async () => {
  const { chat, deps, seen, session } = await setup();
  const response = await chat({ model: "llama-3.3-70b", messages: ask(PNG) });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as any).error.code, "pictures_not_supported");
  assert.equal(seen.length, 0);
  assert.equal(await heldOn(deps, session), 0n);
  const words = await chat({ model: "llama-3.3-70b", messages: [{ role: "user", content: "hi" }] });
  assert.equal(words.status, 200);
  assert.equal(seen[0]!.draws, undefined);
});

test("links, other files, pictures from the assistant and too many pictures are refused", async () => {
  const { chat, seen } = await setup();
  for (const url of ["https://internal.example/a.png", "data:image/svg+xml;base64,AAAA", "data:text/html;base64,AAAA", "data:image/png;base64,<x>", 5]) {
    assert.equal((await chat({ messages: ask(url as string) })).status, 400, String(url));
  }
  assert.equal((await chat({ messages: [{ role: "assistant", content: ask(PNG)[0]!.content }, { role: "user", content: "hi" }] })).status, 400);
  assert.equal((await chat({ messages: ask(...Array(7).fill(PNG)) })).status, 400);
  assert.equal(seen.length, 0);
});

test("a drawn picture is returned both ways", async () => {
  const { chat } = await setup(new MockProvider({ reply: "here", image: PNG }));
  const whole = (await (await chat({ messages: [{ role: "user", content: "draw" }] })).json()) as any;
  assert.equal(whole.choices[0].message.images[0].image_url.url, PNG);
  const stream = await (await chat({ stream: true, messages: [{ role: "user", content: "draw" }] })).text();
  const frames = stream.split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)));
  assert.equal(frames.flatMap((frame) => frame.choices[0]?.delta?.images ?? [])[0].image_url.url, PNG);
});

test("the provider is asked for pictures only when the model draws, and only data URLs come through", async () => {
  const bodies: any[] = [];
  const events = [{ choices: [{ delta: { images: [{ image_url: { url: PNG } }, { image_url: { url: "https://x.example/a.png" } }] } }] }, { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1_120 } }];
  const provider = new OpenAICompatibleProvider({ baseUrl: "https://ai.example/v1", apiKey: "k" }, (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  }) as unknown as typeof fetch);
  const base = { model: "m", maxTokens: 5, messages: [{ role: "user" as const, content: "draw" }] };
  const chunks = [];
  for await (const chunk of provider.chat({ ...base, draws: true })) chunks.push(chunk);
  for await (const _ of provider.chat(base));
  assert.deepEqual(chunks, [{ type: "image", url: PNG }, { type: "usage", usage: { promptTokens: 3, completionTokens: 1_120 } }]);
  assert.deepEqual(bodies[0].modalities, ["image", "text"]);
  assert.equal("modalities" in bodies[1], false);
});

test("health says which models see and draw", async () => {
  const { app } = await setup();
  const body = (await (await app.request("/health")).json()) as any;
  assert.deepEqual(body.sees, ["deepseek-v3"]);
  assert.deepEqual(body.draws, ["deepseek-v3"]);
  assert.deepEqual(body.thinks, ["deepseek-v3"]);
});

test("effort is passed on, and a prompt past a model's limit is refused before it is sent", async () => {
  const { chat, deps, seen } = await setup();
  assert.equal((await chat({ reasoning_effort: "high", messages: [{ role: "user", content: "hi" }] })).status, 200);
  assert.equal(seen[0]!.options?.reasoning_effort, "high");
  deps.config.models[0]!.maxPrompt = 50;
  const response = await chat({ messages: [{ role: "user", content: "x".repeat(1_000) }] });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as any).error.code, "prompt_too_long");
  assert.equal(seen.length, 1);
});
