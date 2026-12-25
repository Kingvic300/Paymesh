import { networkCode } from "../providers/openai";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import { type Deps, later } from "../app";
import { verifyApiKey } from "../auth";
import { CHAT_CLIENT, chatTerms } from "../chat-limit";
import {
  invalidRequest,
  rateLimited,
  sessionCapExhausted,
  upstreamError,
} from "../errors";
import { type ActiveSession, jsonInt, lineCharge, type ModelChoice, NO_EXPIRY, worstCaseRates } from "../ledger";
import { charge, type Rates } from "../pricing";
import {
  type ChatMessage,
  type ChatRequest,
  type ContentPart,
  PASSTHROUGH_OPTIONS,
  type ToolCall,
  type ToolCallDelta,
  UpstreamStatusError,
  type Usage,
} from "../providers/types";
import { RateLimiter } from "../rate-limit";

/** Longer than any reply may take. After it, a hold left by a process that died stops counting. */
const HOLD_SECS = 900;
/** Tries at placing a hold while other requests on the session keep changing what is left. */
const HOLD_TRIES = 8;
const DEFAULT_MAX_TOKENS = 4_096;
const RATE_DENOMINATOR = 1_000_000n;
// Prompt estimates are padded because the provider's own count is what gets billed.
const PROMPT_ESTIMATE_NUM = 5n;
const PROMPT_ESTIMATE_DEN = 4n;
const CHARS_PER_TOKEN = 4;
/** What a drawn picture costs when the client leaves before the provider reports usage. */
const TOKENS_PER_DRAWN_IMAGE = 1_120;
const ROLES = new Set(["system", "developer", "user", "assistant", "tool"]);
const MAX_TOOLS = 128;
const MAX_PICTURES = 6;
// Only pictures sent in the request itself: a link would make the provider fetch an address the caller chose.
const PICTURE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

type Body = {
  model: string;
  messages: ChatMessage[];
  stream: boolean;
  includeUsage: boolean;
  maxTokens: number | null;
  tools?: unknown[];
  toolChoice?: unknown;
  options: ChatRequest["options"];
};

function contentOf(content: unknown, role: string, index: number): ChatMessage["content"] {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    if (content.some((part) => part?.type === "image_url")) {
      if (role !== "user") throw invalidRequest(`messages[${index}]: only user messages can hold pictures`);
      return content.map((part): ContentPart => {
        if (part?.type === "text" && typeof part.text === "string") return { type: "text", text: part.text };
        const url = part?.type === "image_url" ? part.image_url?.url : null;
        if (typeof url !== "string" || !PICTURE.test(url)) {
          throw invalidRequest(`messages[${index}]: pictures must be PNG, JPEG, WebP or GIF data URLs`);
        }
        return { type: "image_url", image_url: { url } };
      });
    }
    const parts = content.map((part) => (part?.type === "text" && typeof part.text === "string" ? part.text : null));
    return parts.every((part) => part !== null) ? parts.join("") : null;
  }
  return null;
}

function parseToolCalls(raw: unknown, index: number): ToolCall[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw invalidRequest(`messages[${index}].tool_calls must be an array`);
  return raw.map((call: any) => {
    if (typeof call?.id !== "string" || typeof call?.function?.name !== "string" || typeof call?.function?.arguments !== "string") {
      throw invalidRequest(`messages[${index}].tool_calls entries need id, function.name, and function.arguments`);
    }
    return { id: call.id, type: "function", function: { name: call.function.name, arguments: call.function.arguments } };
  });
}

function parseMessage(message: any, index: number): ChatMessage {
  if (!ROLES.has(message?.role)) throw invalidRequest(`messages[${index}] has an unsupported role`);
  const toolCalls = message.role === "assistant" ? parseToolCalls(message.tool_calls, index) : undefined;
  const content = message.content === null || message.content === undefined ? null : contentOf(message.content, message.role, index);
  if (content === null && !(toolCalls && toolCalls.length > 0)) {
    throw invalidRequest(`messages[${index}] must have text content`);
  }
  if (message.role === "tool" && typeof message.tool_call_id !== "string") {
    throw invalidRequest(`messages[${index}] is a tool result and needs tool_call_id`);
  }
  return {
    role: message.role,
    content,
    ...(typeof message.name === "string" ? { name: message.name } : {}),
    ...(toolCalls ? { tool_calls: toolCalls } : {}),
    ...(message.role === "tool" ? { tool_call_id: message.tool_call_id } : {}),
  };
}

function picturesIn(messages: ChatMessage[]): number {
  return messages.reduce((sum, { content }) => sum + (Array.isArray(content) ? content.filter((part) => part.type === "image_url").length : 0), 0);
}

function parseBody(raw: any): Body {
  if (!raw || typeof raw.model !== "string") throw invalidRequest("model is required");
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) throw invalidRequest("messages must be a non-empty array");
  const messages: ChatMessage[] = raw.messages.map(parseMessage);
  if (picturesIn(messages) > MAX_PICTURES) throw invalidRequest(`a request can hold at most ${MAX_PICTURES} pictures`);
  const maxTokens = raw.max_completion_tokens ?? raw.max_tokens ?? null;
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    throw invalidRequest("max_tokens must be a positive integer");
  }
  if (raw.tools !== undefined && (!Array.isArray(raw.tools) || raw.tools.length > MAX_TOOLS)) {
    throw invalidRequest(`tools must be an array of at most ${MAX_TOOLS} tool definitions`);
  }
  const options: NonNullable<ChatRequest["options"]> = {};
  for (const name of PASSTHROUGH_OPTIONS) {
    if (raw[name] !== undefined) options[name] = raw[name];
  }
  return {
    model: raw.model,
    messages,
    stream: raw.stream === true,
    includeUsage: raw.stream_options?.include_usage === true,
    maxTokens,
    tools: raw.tools?.length ? raw.tools : undefined,
    toolChoice: raw.tool_choice,
    options,
  };
}

const imagePart = (url: string) => ({ type: "image_url" as const, image_url: { url } });

/** Assembles streamed tool-call deltas into complete OpenAI tool calls. */
class ToolCallBuffer {
  private readonly calls = new Map<number, ToolCall>();
  chars = 0;

  add(delta: ToolCallDelta): void {
    const call = this.calls.get(delta.index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
    if (delta.id) call.id = delta.id;
    if (delta.name) call.function.name += delta.name;
    if (delta.arguments) call.function.arguments += delta.arguments;
    this.chars += (delta.name?.length ?? 0) + (delta.arguments?.length ?? 0);
    this.calls.set(delta.index, call);
  }

  list(): ToolCall[] {
    return [...this.calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  }

  get size(): number {
    return this.calls.size;
  }
}

function finishReason(usage: Usage, maxTokens: number, toolCalls: number): "tool_calls" | "length" | "stop" {
  if (toolCalls > 0) return "tool_calls";
  return usage.completionTokens >= maxTokens ? "length" : "stop";
}

// SSE delta for one tool-call piece, in OpenAI's shape.
function toolCallFrameDelta(delta: ToolCallDelta) {
  return {
    tool_calls: [
      {
        index: delta.index,
        ...(delta.id ? { id: delta.id, type: "function" } : {}),
        function: {
          ...(delta.name !== undefined ? { name: delta.name } : {}),
          ...(delta.arguments !== undefined ? { arguments: delta.arguments } : {}),
        },
      },
    ],
  };
}

// Upper bound on what adding these tokens can add to the floored on-chain total.
function maxCost(promptTokens: bigint, completionTokens: bigint, rates: Rates): bigint {
  const raw = promptTokens * rates.promptRate + completionTokens * rates.completionRate;
  return (raw + RATE_DENOMINATOR - 1n) / RATE_DENOMINATOR;
}

function affordableCompletion(remaining: bigint, promptTokens: bigint, rates: Rates): bigint {
  const budget = remaining * RATE_DENOMINATOR - promptTokens * rates.promptRate;
  if (budget < 0n) return 0n;
  if (rates.completionRate === 0n) return BigInt(Number.MAX_SAFE_INTEGER);
  return budget / rates.completionRate;
}

/** A coarse client label for the activity log; the raw user agent is not stored. */
export function clientLabel(source: string | undefined, userAgent: string | undefined): string {
  if (source && /^[a-z0-9-]{1,32}$/i.test(source)) return source.toLowerCase();
  const ua = (userAgent ?? "").toLowerCase();
  if (ua.includes("opencode")) return "opencode";
  if (ua.startsWith("curl/")) return "curl";
  if (ua.includes("ai-sdk")) return "ai-sdk";
  if (ua.includes("openai/")) return "openai-sdk";
  return "other";
}

export function chatRoutes(deps: Deps) {
  const routes = new Hono();
  const limiter = new RateLimiter(deps.store, deps.config.rateLimitPerMinute);

  routes.post("/chat/completions", async (c) => {
    const key = await verifyApiKey(deps.store, c.req.header("Authorization"));
    await limiter.check([`key:${key.id}`, `session:${key.sessionPubkey}`], deps.nowSecs());
    const body = parseBody(await c.req.json().catch(() => null));
    let active = await deps.ledger.resolve(key);
    const choice = deps.ledger.choose(active, body.model);
    const skills = deps.status?.skillsOf(choice.alias);
    // Refused before anything is held: a text-only provider would fail the request, or quietly ignore the picture.
    if (!skills?.sees && picturesIn(body.messages) > 0) {
      throw invalidRequest(`${choice.alias.alias} can't see pictures`, "pictures_not_supported");
    }
    const client = clientLabel(c.req.header("X-Paymesh-Source"), c.req.header("User-Agent"));

    const rates = worstCaseRates(choice.model);
    const request: ChatRequest = {
      model: choice.alias.upstream,
      messages: body.messages,
      maxTokens: body.maxTokens ?? key.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
      tools: body.tools,
      toolChoice: body.toolChoice,
      options: body.options,
      ...(skills?.draws ? { draws: true } : {}),
      ...(choice.alias.maxPrice ? { maxPrice: choice.alias.maxPrice } : {}),
    };
    const provider = (choice.alias.provider && deps.providers.get(choice.alias.provider)) || deps.provider;
    const estimatedPrompt = provider.countTokens(request);
    if (choice.alias.maxPrompt && estimatedPrompt > choice.alias.maxPrompt) {
      throw invalidRequest(`${choice.alias.alias} takes up to ${choice.alias.maxPrompt} prompt tokens here, and this has about ${estimatedPrompt}`, "prompt_too_long");
    }
    const paddedPrompt = (BigInt(estimatedPrompt) * PROMPT_ESTIMATE_NUM + PROMPT_ESTIMATE_DEN - 1n) / PROMPT_ESTIMATE_DEN;

    const sessionKey = active.session.address;
    const wanted = request.maxTokens;
    const holdId = randomBytes(16).toString("hex");
    const isChat = client === CHAT_CLIENT;
    let remaining = 0n;
    let hold = 0n;
    // The database places the hold only if nothing it was worked out from has changed, so requests that arrive
    // together, even at different processes, cannot spend the same money twice.
    for (let tries = 1; ; tries++) {
      remaining = deps.ledger.remaining(active);
      const affordable = affordableCompletion(remaining, paddedPrompt, rates);
      if (affordable < 1n) throw sessionCapExhausted(remaining, active.session.reservedAmount);
      const chat = isChat ? await chatTerms(deps, key.ownerPubkey, Boolean(skills?.draws)) : undefined;
      request.maxTokens = Number(affordable < BigInt(wanted) ? affordable : BigInt(wanted));
      hold = maxCost(paddedPrompt, BigInt(request.maxTokens), rates);
      const now = deps.nowSecs();
      const placed = await deps.store.placeHold(
        { id: holdId, sessionPubkey: sessionKey, ownerPubkey: key.ownerPubkey, amount: hold, chat: isChat, expiresAt: now + HOLD_SECS },
        { now, requests: active.usage?.requests ?? 0, room: remaining + active.held, chat },
      );
      if (placed) break;
      if (tries === HOLD_TRIES) throw rateLimited(1);
      active = await deps.ledger.refresh(active);
    }

    let released = false;
    const settle = async (usage: Usage | null): Promise<{ charged: bigint; remaining: bigint } | null> => {
      if (released) return null;
      released = true;
      if (!usage) {
        await deps.store.releaseHold(holdId);
        return null;
      }
      // Settlement floors each model's running total, so this reply costs what it adds to that total.
      const line = (await deps.store.getUsage(sessionKey))?.models.find(({ modelId }) => modelId === choice.alias.id);
      const before = line ?? { modelId: choice.alias.id, promptTokens: 0n, completionTokens: 0n };
      const charged =
        lineCharge({ ...before, promptTokens: before.promptTokens + BigInt(usage.promptTokens), completionTokens: before.completionTokens + BigInt(usage.completionTokens) }, active.models) -
        lineCharge(before, active.models);
      await deps.store.finishRequest(holdId, {
        sessionPubkey: sessionKey,
        keyId: key.id,
        modelId: choice.alias.id,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        estimatedPromptTokens: estimatedPrompt,
        charge: charged,
        client,
        createdAt: deps.nowSecs(),
      });
      deps.status?.worked(choice.alias);
      log(active, choice, usage, estimatedPrompt, charged);

      const account = await deps.store.account(sessionKey, deps.nowSecs());
      const pending = deps.ledger.pendingCharge(account.usage, active.models);
      const due = pending * 10_000n >= active.session.reservedAmount * BigInt(deps.config.settleThresholdBps);
      if (deps.settleSoon && (due || account.usage?.closeRequested || account.usage?.settling)) later(deps, deps.settleSoon(sessionKey));
      return { charged, remaining: deps.ledger.remaining({ ...active, ...account }) };
    };

    c.header("X-Paymesh-Session", sessionKey);
    c.header("X-Paymesh-Session-Expires", active.session.expiresAt === NO_EXPIRY ? "never" : String(active.session.expiresAt));
    const id = `chatcmpl-${randomBytes(12).toString("hex")}`;
    const created = deps.nowSecs();

    if (!body.stream) {
      let content = "";
      let usage: Usage | null = null;
      const images: string[] = [];
      const toolCalls = new ToolCallBuffer();
      try {
        for await (const chunk of provider.chat(request)) {
          if (chunk.type === "delta") content += chunk.content;
          else if (chunk.type === "image") images.push(chunk.url);
          else if (chunk.type === "tool_call") toolCalls.add(chunk.delta);
          else usage = chunk.usage;
        }
      } catch (error) {
        await settle(null);
        upstreamFailed(deps, active, choice, error);
        throw upstreamError(error instanceof UpstreamStatusError ? error.status : undefined);
      }
      if (!usage) {
        await settle(null);
        throw upstreamError();
      }
      const settled = await settle(usage);
      c.header("X-Paymesh-Charge", String(settled!.charged));
      c.header("X-Paymesh-Remaining", String(settled!.remaining));
      return c.json({
        id,
        object: "chat.completion",
        created,
        model: body.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: content || (toolCalls.size > 0 ? null : ""),
              ...(toolCalls.size > 0 ? { tool_calls: toolCalls.list() } : {}),
              ...(images.length > 0 ? { images: images.map(imagePart) } : {}),
            },
            finish_reason: finishReason(usage, request.maxTokens, toolCalls.size),
          },
        ],
        usage: {
          prompt_tokens: usage.promptTokens,
          completion_tokens: usage.completionTokens,
          total_tokens: usage.promptTokens + usage.completionTokens,
        },
      });
    }

    // Streaming headers go out before usage is known, so the charge header is the held maximum.
    c.header("X-Paymesh-Charge", String(hold));
    c.header("X-Paymesh-Remaining", String(remaining - hold));
    const controller = new AbortController();
    return streamSSE(c, async (stream) => {
      let streamedChars = 0;
      let pictures = 0;
      let usage: Usage | null = null;
      const toolCalls = new ToolCallBuffer();
      const frame = (delta: Record<string, unknown>, finish: string | null) => ({
        id,
        object: "chat.completion.chunk",
        created,
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      });
      stream.onAbort(() => {
        controller.abort();
        // Bill what was already delivered so aborting early is not free inference.
        const delivered = {
          promptTokens: estimatedPrompt,
          completionTokens: Math.ceil((streamedChars + toolCalls.chars) / CHARS_PER_TOKEN) + pictures * TOKENS_PER_DRAWN_IMAGE,
        };
        later(deps, settle(delivered));
      });

      try {
        await stream.writeSSE({ data: JSON.stringify(frame({ role: "assistant" }, null)) });
        for await (const chunk of provider.chat(request, controller.signal)) {
          if (stream.aborted) return;
          if (chunk.type === "usage") {
            usage = chunk.usage;
            continue;
          }
          if (chunk.type === "tool_call") {
            toolCalls.add(chunk.delta);
            await stream.writeSSE({ data: JSON.stringify(frame(toolCallFrameDelta(chunk.delta), null)) });
            continue;
          }
          if (chunk.type === "image") {
            pictures += 1;
            await stream.writeSSE({ data: JSON.stringify(frame({ images: [imagePart(chunk.url)] }, null)) });
            continue;
          }
          streamedChars += chunk.content.length;
          await stream.writeSSE({ data: JSON.stringify(frame({ content: chunk.content }, null)) });
        }
      } catch (error) {
        if (stream.aborted) return;
        await settle(null);
        upstreamFailed(deps, active, choice, error);
        const failure = upstreamError(error instanceof UpstreamStatusError ? error.status : undefined);
        await stream.writeSSE({ data: JSON.stringify({ error: { message: failure.message, type: failure.type, code: failure.code } }) });
        await stream.writeSSE({ data: "[DONE]" });
        return;
      }
      if (!usage) {
        await settle(null);
        await stream.writeSSE({ data: "[DONE]" });
        return;
      }

      const charged = (await settle(usage))?.charged ?? 0n;
      const finish = finishReason(usage, request.maxTokens, toolCalls.size);
      await stream.writeSSE({ data: JSON.stringify(frame({}, finish)) });
      if (body.includeUsage) {
        await stream.writeSSE({
          data: JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created,
            model: body.model,
            choices: [],
            usage: {
              prompt_tokens: usage.promptTokens,
              completion_tokens: usage.completionTokens,
              total_tokens: usage.promptTokens + usage.completionTokens,
            },
            paymesh: { charge: jsonInt(charged) },
          }),
        });
      }
      await stream.writeSSE({ data: "[DONE]" });
    });
  });

  return routes;
}

// Metadata and token counts only. Prompt and completion content is never logged.
function log(active: ActiveSession, choice: ModelChoice, usage: Usage, estimatedPrompt: number, charged: bigint) {
  console.log(
    JSON.stringify({
      event: "usage",
      session: active.session.address,
      model: choice.alias.alias,
      prompt_tokens: usage.promptTokens,
      completion_tokens: usage.completionTokens,
      estimated_prompt_tokens: estimatedPrompt,
      prompt_divergence: usage.promptTokens - estimatedPrompt,
      charge: charged.toString(),
    }),
  );
}


// Status codes only: upstream messages and network errors can carry request content or credentials.
function upstreamFailed(deps: Deps, active: ActiveSession, choice: ModelChoice, error: unknown) {
  deps.status?.failed(choice.alias.alias, error);
  console.error(
    JSON.stringify({
      event: "upstream_error",
      session: active.session.address,
      model: choice.alias.alias,
      provider: choice.alias.provider ?? "mock",
      ...(error instanceof UpstreamStatusError ? { status: error.status } : { kind: error instanceof Error ? error.name : typeof error, code: networkCode(error) }),
    }),
  );
}
