import type { TextFile } from "./files";

type Reply = { content: string; /** Ids of pictures sent or drawn, kept by pictures.ts. */ pictures?: string[]; model?: string; charge?: number | null; /** Stopped by the length limit. */ cut?: boolean; /** Stopped by the user or a lost connection. */ stopped?: boolean };
export type ChatMessage = Reply & {
  role: "user" | "assistant";
  files?: TextFile[];
  /** Every answer given to this question, once there is more than one. The fields above mirror the one at `version`. */
  versions?: Reply[];
  version?: number;
};
export type Chat = {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  /** Address of the session that pays for it. Missing on chats from before this was kept, until they go on. */
  session?: string;
  /** Added to what the messages cost: replies since replaced by an edit, less replies a branch copied from its parent. */
  carried?: number;
};

const replyOf = ({ content, pictures, model, charge, cut, stopped }: ChatMessage): Reply => ({ content, pictures, model, charge, cut, stopped });

export function costOf(messages: ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + (message.versions ?? [message]).reduce((total, reply) => total + (reply.charge ?? 0), 0), 0);
}

export const chatCost = (chat: Chat) => costOf(chat.messages) + (chat.carried ?? 0);

/** Files a finished reply beside the earlier answers to the same question. */
export function withVersions(message: ChatMessage, earlier: ChatMessage): ChatMessage {
  const versions = [...(earlier.versions ?? [replyOf(earlier)]), replyOf(message)];
  return { ...message, versions, version: versions.length - 1 };
}

export function showVersion(message: ChatMessage, at: number): ChatMessage {
  const reply = message.versions?.[at];
  return reply ? { role: message.role, ...reply, versions: message.versions, version: at } : message;
}

/** A new chat holding the conversation up to and including `end`. Its cost counts only what it spends itself. */
export function branch(chat: Chat, end: number): Chat {
  const messages = chat.messages.slice(0, end + 1).map(({ versions: _all, version: _at, ...message }) => message);
  return { ...newChat(), title: titleFrom(`Branch of ${chat.title.replace(/^Branch of /, "")}`), messages, carried: -costOf(messages) };
}

/** The whole chat again, to go on with in another session once its own has ended. */
export function continued(chat: Chat, messages: ChatMessage[], session: string): Chat {
  return { ...branch({ ...chat, messages }, messages.length - 1), title: chat.title, session };
}

export function toMarkdown(chat: Chat, messages: ChatMessage[]): string {
  return [`# ${chat.title}`, ...messages.map((message) => `**${message.role === "user" ? "You" : (message.model ?? "Assistant")}**\n\n${[...(message.pictures ?? []).map(() => "(picture)"), message.content].join("\n\n")}`)].join("\n\n") + "\n";
}

const MAX_CHATS = 200;
const storageKey = (owner: string) => `paymesh.chats.${owner}`;

/** Chats live only in this browser, per wallet. The relayer never stores them. */
export function loadChats(owner: string): Chat[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(owner)) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Chat[]) : [];
  } catch {
    return [];
  }
}

export function saveChats(owner: string, chats: Chat[]): void {
  const kept = chats
    .filter((chat) => chat.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CHATS);
  const bare = (chat: Chat): Chat => ({ ...chat, messages: chat.messages.map(({ files, ...message }) => (files ? { ...message, files: files.map(({ name }) => ({ name, text: "", cut: true })) } : message)) });
  // Files are what fills the storage, so older chats give theirs up before any words are lost.
  // If that is not enough, the oldest chats go.
  for (const [full, count] of [[kept.length, kept.length], [3, kept.length], [0, kept.length], [0, kept.length >> 1], [0, kept.length >> 2]] as const) {
    try {
      return localStorage.setItem(storageKey(owner), JSON.stringify(kept.slice(0, count).map((chat, index) => (index < full ? chat : bare(chat)))));
    } catch {
      // Storage full or blocked; the chat still works for this visit.
    }
  }
}

/**
 * The chat without test echoes and questions that never got an answer. Every message re-sends the chat,
 * and a model that sees "mock reply to:" in it starts writing the same.
 */
export function realTurns(messages: ChatMessage[]): ChatMessage[] {
  const echoes = (at: number) =>
    messages[at]?.role === "assistant" && messages[at - 1]?.role === "user" && messages[at]!.content === `mock reply to: ${messages[at - 1]!.content}`;
  return messages.filter((message, at) =>
    message.role === "assistant" ? !echoes(at) : !echoes(at + 1) && messages[at + 1]?.role !== "user",
  );
}

export function newChat(): Chat {
  const now = Date.now();
  return { id: crypto.randomUUID(), title: "New chat", messages: [], createdAt: now, updatedAt: now };
}

export function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 48 ? `${line.slice(0, 47)}…` : line || "New chat";
}
