import { countPromptTokens } from "./mock";
import { type ChatRequest, type Chunk, type Provider, UpstreamStatusError, type Usage } from "./types";

const CHARS_PER_TOKEN = 4;
const CONNECT_WAITS_MS = [300, 1_000];
const NOT_CONNECTED = new Set(["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

/** System error code behind a failed fetch, such as ECONNRESET. Safe to log: it never carries a URL. */
export function networkCode(error: unknown): string | undefined {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : undefined;
}

/** True only when no connection was made, so the provider cannot have seen, or billed, the request. */
function neverSent(error: unknown): boolean {
  const cause = (error as { cause?: { syscall?: unknown; errors?: { syscall?: unknown }[] } } | null)?.cause;
  if (NOT_CONNECTED.has(networkCode(error) ?? "")) return true;
  return cause?.syscall === "connect" || (Array.isArray(cause?.errors) && cause.errors.length > 0 && cause.errors.every((entry) => entry.syscall === "connect"));
}

/** fetch that tries again when no connection could be made, and only then. */
export async function connect(fetchImpl: typeof fetch, url: string, init: RequestInit, waits: readonly number[] = CONNECT_WAITS_MS): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchImpl(url, init);
    } catch (error) {
      if (init.signal?.aborted || attempt >= waits.length || !neverSent(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
      init.signal?.throwIfAborted();
    }
  }
}

// Any OpenAI-compatible upstream (DeepSeek, Together, Groq, vLLM, ...).
export class OpenAICompatibleProvider implements Provider {
  readonly id = "openai-compatible";

  constructor(
    private readonly options: { baseUrl: string; apiKey: string },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly waits: readonly number[] = CONNECT_WAITS_MS,
  ) {}

  /** OpenRouter picks among hosts whose prices differ; others reject fields they do not know. */
  private get routed(): boolean {
    return new URL(this.options.baseUrl).hostname === "openrouter.ai";
  }

  countTokens(request: ChatRequest): number {
    return countPromptTokens(request);
  }

  async *chat(request: ChatRequest, signal?: AbortSignal): AsyncIterable<Chunk> {
    const response = await connect(this.fetchImpl, `${this.options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal,
      headers: { Authorization: `Bearer ${this.options.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...request.options,
        model: request.model,
        messages: request.messages,
        max_tokens: request.maxTokens,
        ...(request.maxPrice && this.routed ? { provider: { max_price: request.maxPrice } } : {}),
        ...(request.draws ? { modalities: ["image", "text"] } : {}),
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
        stream: true,
        stream_options: { include_usage: true },
      }),
    }, this.waits);
    if (!response.ok || !response.body) {
      // Status only: upstream bodies can echo request content.
      throw new UpstreamStatusError(response.status);
    }

    let usage: Usage | null = null;
    let completionChars = 0;
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const data = line.startsWith("data:") ? line.slice(5).trim() : "";
        if (!data || data === "[DONE]") continue;
        const event = JSON.parse(data);
        const delta = event.choices?.[0]?.delta;
        const content = delta?.content;
        if (typeof content === "string" && content) {
          completionChars += content.length;
          yield { type: "delta", content };
        }
        for (const image of Array.isArray(delta?.images) ? delta.images : []) {
          const url = image?.image_url?.url;
          if (typeof url === "string" && url.startsWith("data:image/")) yield { type: "image", url };
        }
        for (const call of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) {
          if (!Number.isInteger(call?.index)) continue;
          const name = typeof call.function?.name === "string" ? call.function.name : undefined;
          const args = typeof call.function?.arguments === "string" ? call.function.arguments : undefined;
          completionChars += (name?.length ?? 0) + (args?.length ?? 0);
          yield {
            type: "tool_call",
            delta: {
              index: call.index,
              ...(typeof call.id === "string" ? { id: call.id } : {}),
              ...(name !== undefined ? { name } : {}),
              ...(args !== undefined ? { arguments: args } : {}),
            },
          };
        }
        if (event.usage) {
          usage = {
            promptTokens: Number(event.usage.prompt_tokens),
            completionTokens: Number(event.usage.completion_tokens),
          };
        }
      }
    }
    // Upstreams that omit usage fall back to our estimate.
    yield {
      type: "usage",
      usage: usage ?? {
        promptTokens: countPromptTokens(request),
        completionTokens: Math.ceil(completionChars / CHARS_PER_TOKEN),
      },
    };
  }
}
