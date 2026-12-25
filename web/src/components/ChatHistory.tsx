import { useState } from "react";

import type { Chat } from "../chats";
import type { AppData } from "../context";
import { isOpen, type PastSession, sessionName } from "../session-log";
import { Icon } from "./icons";

export function when(ms: number): string {
  const date = new Date(ms);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

type Group = { session: string | null; chats: Chat[] };

/** Chats under the session that paid for them: `first` on top, then the newest, with chats from before sessions were noted last. */
export function bySession(chats: Chat[], log: PastSession[], first: string | null): Group[] {
  const groups = new Map<string | null, Chat[]>();
  for (const chat of [...chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const session = chat.session ?? null;
    groups.set(session, [...(groups.get(session) ?? []), chat]);
  }
  const rank = (session: string | null) => (session === null ? -2 : session === first ? Infinity : (log.find(({ address }) => address === session)?.number ?? -1));
  return [...groups].map(([session, list]) => ({ session, chats: list })).sort((a, b) => rank(b.session) - rank(a.session));
}

export function ChatHistory({ app, log, chats, current, activeId, busy, expanded, onOpen, onRename, onRemove }: {
  app: AppData;
  log: PastSession[];
  chats: Chat[];
  /** Session listed first. */
  current: string | null;
  activeId: string | null;
  busy: boolean;
  /** Show every chat, as search results need. */
  expanded: boolean;
  onOpen: (chat: Chat) => void;
  onRename: (id: string, title: string) => void;
  onRemove: (id: string) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const groups = bySession(chats, log, current);
  return groups.map(({ session, chats: list }, index) => (
    <details key={session ?? "earlier"} className="chat-group" open={expanded || index === 0 || list.some((chat) => chat.id === activeId)}>
      <summary>
        <Icon name="next" size={14} />
        <b>{session ? sessionName(log, session) : "Earlier chats"}</b>
        {session ? <span className={isOpen(app, session) ? "chat-state open" : "chat-state"}>{isOpen(app, session) ? "Open" : "Ended"}</span> : null}
        <small aria-label={`${list.length} ${list.length === 1 ? "chat" : "chats"}`}>{list.length}</small>
      </summary>
      {list.map((chat) => (
        <div key={chat.id} className={chat.id === activeId ? "chat-item active" : "chat-item"}>
          {renaming === chat.id ? (
            <input
              className="chat-rename"
              autoFocus
              aria-label="Chat name"
              defaultValue={chat.title}
              maxLength={80}
              onFocus={(event) => event.target.select()}
              onBlur={(event) => {
                setRenaming(null);
                onRename(chat.id, event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setRenaming(null);
                }
              }}
            />
          ) : (
            <button className="chat-item-open" disabled={busy} onClick={() => onOpen(chat)}>
              <span className="chat-item-title">{chat.title}</span>
              <span className="muted small">{when(chat.updatedAt)}</span>
            </button>
          )}
          {chat.id === activeId && renaming !== chat.id ? (
            <button className="icon-button" onClick={() => setRenaming(chat.id)} aria-label={`Rename ${chat.title}`} disabled={busy}>
              <Icon name="edit" size={14} />
            </button>
          ) : null}
          <button className="icon-button chat-item-delete" onClick={() => onRemove(chat.id)} aria-label={`Delete ${chat.title}`} disabled={busy}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </details>
  ));
}
