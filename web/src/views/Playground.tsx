import { useEffect, useMemo, useRef, useState } from "react";

import { Brand, brandOf } from "../components/Brand";
import { ChatHistory } from "../components/ChatHistory";
import { Icon } from "../components/icons";
import { Action, FileChips, Message, useAutoGrow } from "../components/Message";
import { Bars, Picker } from "../components/Picker";
import { EmptyScene, Modal, PageHeader } from "../components/ui";
import { Water } from "../components/Water";
import { branch, type Chat, chatCost, type ChatMessage, continued, costOf, loadChats, newChat, realTurns, saveChats, showVersion, titleFrom, toMarkdown, withVersions } from "../chats";
import { deployment, modelAlias } from "../config";
import { type AppData, isActive } from "../context";
import { fileName, saveFile } from "../documents";
import { EFFORTS, type Effort, saveEffort, savedEffort } from "../effort";
import { FILE_ACCEPT, FILE_LIMITS, readFile, roughTokens, type TextFile, withFiles } from "../files";
import { errorMessage, formatUnits } from "../format";
import { replaceCode } from "../markdown";
import { DRAWING, persona } from "../persona";
import { isPicture, keepPicture, loadPicture, PICTURE_ACCEPT, PICTURE_LIMITS, PICTURE_TOKENS, readPicture, sweepPictures, toSendable } from "../pictures";
import { useSessionUsage } from "../hooks";
import { Purl } from "../landing/Art";
import { type ChatPart, rememberedKey, streamChat } from "../relayer";
import { isOpen, sessionName, useSessionLog } from "../session-log";
import { useReadAloud } from "../speech";

const SUGGESTIONS = [
  "Explain what a Solana PDA is in two sentences.",
  "Write a TypeScript function that debounces another function.",
  "Give me three names for a payments startup.",
];

const clock = (secs: number) => new Date(secs * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

/** Pictures re-sent with the chat, newest first. Every one is paid for again with each message. */
const PICTURES_SENT = 4;
const DRAW_TOKENS = 4_096;

export function Playground({ app }: { app: AppData }) {
  const { mint, identity } = app;
  const owner = identity.address;
  const usable = app.sessions.filter((session) => isActive(session) && rememberedKey(session.address));
  const log = useSessionLog(app);
  const [chats, setChats] = useState<Chat[]>(() => loadChats(owner));
  const [draft, setDraft] = useState<Chat>(newChat);
  const sorted = useMemo(() => [...chats].sort((a, b) => b.updatedAt - a.updatedAt), [chats]);
  const payable = (chat: Chat) => !chat.session || usable.some(({ address }) => address === chat.session);
  const [activeId, setActiveId] = useState<string | null>(() => {
    const asked = app.cache.get("open-chat") as string | undefined;
    const within = app.cache.get("chat-session") as string | undefined;
    return asked ?? sorted.find((chat) => (within ? chat.session === within : payable(chat)))?.id ?? null;
  });
  // With no session to pay for a new chat, the latest one is there to read.
  const active = chats.find((chat) => chat.id === activeId) ?? (usable.length === 0 ? sorted[0] : undefined) ?? draft;
  const [sessionAddress, setSessionAddress] = useState(() => (app.cache.get("chat-session") as string | undefined) ?? "");
  /** Its session has ended or has no key here: it can be read, and gone on with elsewhere. */
  const locked = !payable(active);
  const session = usable.find(({ address }) => address === active.session) ?? usable.find(({ address }) => address === sessionAddress) ?? usable[0];
  const allowed = (session?.data.allowedModels ?? []).map(modelAlias);
  const live = allowed.filter(app.serves);
  const aliases = live.length > 0 ? live : allowed;
  const [model, setModel] = useState("");
  const activeModel = aliases.includes(model) ? model : (aliases[0] ?? "");

  const messages = active.messages;
  const shown = app.testReplies ? messages : realTurns(messages);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const spent = chatCost(active);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [browsing, setBrowsing] = useState(false);
  // Where another page asked to land. Used once.
  useEffect(() => {
    app.cache.delete("open-chat");
    app.cache.delete("chat-session");
  }, []);
  const [query, setQuery] = useState("");
  const [away, setAway] = useState(false);
  const following = useRef(true);
  const composer = useAutoGrow(input);
  const [files, setFiles] = useState<TextFile[]>([]);
  const [pictures, setPictures] = useState<string[]>([]);
  const [effort, setEffort] = useState<Effort>(savedEffort);
  const [reading, setReading] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [adding, setAdding] = useState(false);
  const shownModel = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const speech = useReadAloud((text) => app.notify({ kind: "error", text }));

  const found = useMemo(() => {
    const words = query.trim().toLowerCase();
    return words ? sorted.filter((chat) => chat.title.toLowerCase().includes(words) || chat.messages.some((message) => message.content.toLowerCase().includes(words))) : sorted;
  }, [sorted, query]);

  function toBottom(behavior: ScrollBehavior = "auto") {
    following.current = true;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior });
  }

  // Follow the reply as it is written, unless the reader has scrolled up.
  useEffect(() => {
    if (following.current) toBottom();
  }, [messages]);

  useEffect(() => {
    toBottom();
    setEditing(null);
    speech.stop();
  }, [active.id]);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => void sweepPictures(), []);
  useEffect(() => {
    shownModel.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeModel]);

  useEffect(() => {
    if (!streaming) saveChats(owner, chats);
  }, [owner, chats, streaming]);

  function update(id: string, change: (messages: ChatMessage[]) => ChatMessage[]) {
    setChats((current) =>
      current.map((chat) => (chat.id === id ? { ...chat, messages: change(chat.messages), updatedAt: Date.now() } : chat)),
    );
  }

  function startNew() {
    if (streaming) return;
    if (session) setSessionAddress(session.address);
    setDraft(newChat());
    setActiveId(null);
    setError(null);
    setBrowsing(false);
  }

  function open(chat: Chat) {
    if (chat.session) setSessionAddress(chat.session);
    setActiveId(chat.id);
    setError(null);
    setBrowsing(false);
  }

  /** The latest chat of a session, or a new one. */
  function switchTo(address: string) {
    setSessionAddress(address);
    setDraft(newChat());
    setActiveId(sorted.find((chat) => chat.session === address)?.id ?? null);
  }

  function goOn() {
    if (!session || streaming) return;
    const copy = continued(active, shown, session.address);
    setChats((current) => [copy, ...current]);
    open(copy);
    composer.current?.focus();
  }

  function remove(id: string) {
    setChats((current) => current.filter((chat) => chat.id !== id));
    if (id === activeId) setActiveId(null);
  }

  const draws = app.can(activeModel, "draws");
  const level = EFFORTS.find(({ value }) => value === effort)!;

  /** The chat as the model gets it: words, files, and the latest pictures if it can see them. */
  async function toSend(turns: ChatMessage[]): Promise<{ role: string; content: string | ChatPart[] }[]> {
    let room = app.can(activeModel, "sees") ? PICTURES_SENT : 0;
    const out: { role: string; content: string | ChatPart[] }[] = [];
    // A model cannot be handed its own drawing as a reply, so "make it bluer" sends that one with the question.
    let drawn = draws && !turns.at(-1)?.pictures?.length ? [...turns].reverse().find((turn) => turn.role === "assistant" && turn.pictures?.length)?.pictures?.at(-1) : undefined;
    for (const turn of [...turns].reverse()) {
      const text = withFiles(turn.content, turn.files) || "(picture)";
      const ids = turn.role === "user" ? [...(turn.pictures ?? []), ...(drawn ? [drawn] : [])].slice(0, room) : [];
      if (turn.role === "user") drawn = undefined;
      const kept = (await Promise.all(ids.map(loadPicture))).filter((url): url is string => url !== null);
      const urls = await Promise.all(kept.map(toSendable));
      room -= urls.length;
      out.unshift({ role: turn.role, content: urls.length > 0 ? [{ type: "text", text }, ...urls.map((url): ChatPart => ({ type: "image_url", image_url: { url } }))] : text });
    }
    return out;
  }

  /** Asks for a reply to `history`, which ends with a question. `earlier` is the reply being tried again. */
  async function ask(history: ChatMessage[], { carried = active.carried, earlier }: { carried?: number; earlier?: ChatMessage } = {}): Promise<boolean> {
    const key = session ? rememberedKey(session.address) : null;
    if (!session || !key || streaming || locked) return false;
    setError(null);
    setEditing(null);
    speech.stop();
    following.current = true;
    const before = chats.find((chat) => chat.id === active.id);
    const id = active.id;
    const reply: ChatMessage = { role: "assistant", content: "", model: activeModel };
    const chat: Chat = { ...active, title: before?.title ?? titleFrom(history[0]!.files?.[0]?.name ?? history[0]!.content), carried, session: session.address, messages: [...history, reply], updatedAt: Date.now() };
    setChats((current) => (before ? current.map((entry) => (entry.id === id ? chat : entry)) : [chat, ...current]));
    setActiveId(id);
    setStreaming(true);
    abort.current = new AbortController();
    const change = (edit: (last: ChatMessage) => ChatMessage) => update(id, (current) => [...current.slice(0, -1), edit(current.at(-1)!)]);
    let answered = false;
    let finished = false;
    try {
      const sent = app.testReplies ? history : realTurns(history);
      for await (const event of streamChat(
        key,
        activeModel,
        [{ role: "system", content: draws ? DRAWING : persona(level.words) }, ...(await toSend(sent))],
        draws ? { maxTokens: DRAW_TOKENS } : { maxTokens: level.tokens, effort: app.can(activeModel, "thinks") ? effort : undefined },
        abort.current.signal,
      )) {
        if (event.kind === "delta") {
          answered = true;
          change((last) => ({ ...last, content: last.content + event.text }));
        } else if (event.kind === "picture") {
          answered = true;
          const id = keepPicture(event.url);
          change((last) => ({ ...last, pictures: [...(last.pictures ?? []), id] }));
        } else {
          finished = true;
          change((last) => ({ ...last, charge: event.charge, cut: event.cut }));
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(errorMessage(e));
    } finally {
      setStreaming(false);
    }
    if (!answered) {
      // Nothing came back, so the chat goes back to how it was.
      if (before) setChats((current) => current.map((entry) => (entry.id === id ? before : entry)));
      else remove(id);
      return false;
    }
    change((last) => {
      const whole = finished ? last : { ...last, stopped: true };
      return earlier ? withVersions(whole, earlier) : whole;
    });
    return true;
  }

  async function send(text = input) {
    const attached = files;
    const shots = pictures;
    const content = text.trim() || (attached.length + shots.length > 0 ? "What is in this?" : "");
    if (!content || streaming || reading || full) return;
    setInput("");
    setFiles([]);
    setPictures([]);
    if (await ask([...messages, { role: "user", content, ...(attached.length > 0 ? { files: attached } : {}), ...(shots.length > 0 ? { pictures: shots.map(keepPicture) } : {}) }])) return;
    setInput((typed) => typed || text);
    setFiles((now) => (now.length > 0 ? now : attached));
    setPictures((now) => (now.length > 0 ? now : shots));
  }

  async function attach(picked: File[]) {
    if (picked.length === 0) return;
    const photos = picked.filter(isPicture);
    const room = FILE_LIMITS.count - files.length;
    const documents = picked.filter((file) => !isPicture(file));
    if (documents.length > room) app.notify({ kind: "error", text: `Up to ${FILE_LIMITS.count} files per message.` });
    setReading(true);
    if (photos.length > 0) {
      if (!seer) app.notify({ kind: "error", text: needs("sees") });
      else {
        const space = PICTURE_LIMITS.count - pictures.length;
        if (photos.length > space) app.notify({ kind: "error", text: `Up to ${PICTURE_LIMITS.count} photos per message.` });
        for (const photo of photos.slice(0, Math.max(0, space))) {
          try {
            const url = await readPicture(photo);
            setPictures((current) => [...current, url].slice(0, PICTURE_LIMITS.count));
          } catch (error) {
            app.notify({ kind: "error", text: (error as Error).message });
          }
        }
        if (!app.can(activeModel, "sees")) {
          setModel(seer);
          app.notify({ kind: "info", text: `Switched to ${seer}, which can see photos.` });
        }
      }
    }
    for (const file of documents.slice(0, Math.max(0, room))) {
      try {
        const read = await readFile(file);
        setFiles((current) => [...current, read].slice(0, FILE_LIMITS.count));
      } catch (error) {
        app.notify({ kind: "error", text: (error as Error).message });
      }
    }
    setReading(false);
    if (!adding) composer.current?.focus();
  }

  const replaced = (from: number) => (active.carried ?? 0) + costOf(messages.slice(from));

  async function edit(message: ChatMessage, text: string) {
    const at = messages.indexOf(message);
    if (at < 0) return;
    if (!(await ask([...messages.slice(0, at), { role: "user", content: text.trim(), files: message.files, pictures: message.pictures }], { carried: replaced(at) }))) setInput((typed) => typed || text);
  }

  function retry(message: ChatMessage) {
    const at = messages.indexOf(message);
    if (at > 0) void ask(messages.slice(0, at), { earlier: message, carried: replaced(at + 1) });
  }

  function branchFrom(message: ChatMessage) {
    const copy = { ...branch({ ...active, messages: shown }, shown.indexOf(message)), session: session?.address };
    setChats((current) => [copy, ...current]);
    setActiveId(copy.id);
    app.notify({ kind: "ok", text: "New chat started from that reply. The original is unchanged." });
    composer.current?.focus();
  }

  function rename(id: string, title: string) {
    if (title.trim()) setChats((current) => current.map((chat) => (chat.id === id ? { ...chat, title: title.trim().slice(0, 80) } : chat)));
  }

  function download() {
    saveFile(fileName(active.title, "md"), toMarkdown(active, shown), "text/markdown");
  }

  const { usage } = useSessionUsage(session ?? null);
  const quota = usage?.chat ?? null;
  const resets = quota ? (quota.left === 0 ? quota.resets_at : draws && quota.pictures_left === 0 ? quota.pictures_reset_at : null) : null;
  const full = resets !== null;
  const seer = aliases.find((alias) => app.can(alias, "sees") && !app.can(alias, "draws"));
  const drawer = aliases.find((alias) => app.can(alias, "draws"));
  /** Why this session cannot do it, and what would. */
  function needs(skill: "sees" | "draws"): string {
    const other = deployment?.models.find((entry) => app.serves(entry.alias) && app.can(entry.alias, skill));
    const what = skill === "sees" ? "see photos" : "draw";
    return other ? `No model in this session can ${what}. Open a new session that includes ${other.alias}.` : `None of the models here can ${what} yet.`;
  }

  if (!session && chats.length === 0) {
    const open = app.sessions.some(isActive);
    return (
      <div className="page">
        <PageHeader title="Chat" subtitle="Talk to the models yourself, paid from a session." />
        <EmptyScene
          holdsKey
          title={open ? "Chat needs a key" : "Open a session to chat"}
          text={open ? "Create one for an open session. It stays in this browser, and every reply shows what it cost." : "The session sets how much this chat can spend. You get the rest back."}
        >
          <button className="primary" onClick={() => app.go(open ? "keys" : "sessions")}>
            {open ? "Create a key" : "Go to sessions"}
          </button>
        </EmptyScene>
      </div>
    );
  }

  const rate = deployment?.models.find((entry) => entry.alias === activeModel)?.promptRate ?? 0;
  const completionRate = deployment?.models.find((entry) => entry.alias === activeModel)?.completionRate ?? 0;
  const fileCost = `Adds about ${formatUnits(BigInt(Math.max(1, Math.ceil(((roughTokens(files) + pictures.length * PICTURE_TOKENS) * rate) / 1e6))), mint.decimals)} ${mint.label} to every message in this chat.`;
  const atLimit = files.length >= FILE_LIMITS.count && (!seer || pictures.length >= PICTURE_LIMITS.count);
  const cap = Number(session?.data.reservedAmount ?? 0n);
  const left = usage ? Math.max(0, cap - usage.pending) : null;

  const history = (
    <ChatHistory
      app={app}
      log={log}
      chats={found}
      current={session?.address ?? null}
      activeId={active.id}
      busy={streaming}
      expanded={query.trim() !== ""}
      onOpen={open}
      onRename={rename}
      onRemove={remove}
    />
  );
  const search = (
    <label className="chat-search">
      <Icon name="search" size={16} />
      <input type="search" placeholder="Search chats" aria-label="Search chats" value={query} onChange={(event) => setQuery(event.target.value)} />
    </label>
  );
  const nothing = query && found.length === 0 ? <p className="muted small chat-none">No chat mentions that.</p> : null;

  return (
    <div className="playground">
      <div className="playground-grid">
        <aside className="chat-list">
          <h1>Chat</h1>
          {chats.length > 0 ? (
            <button className="chat-browse" onClick={() => setBrowsing(true)} disabled={streaming}>
              <Icon name="list" /> History
            </button>
          ) : null}
          <button className="primary block" onClick={startNew} disabled={streaming || !session}>
            <Icon name="plus" /> New chat
          </button>
          {chats.length > 4 ? search : null}
          <div className="chat-list-items">
            {nothing}
            {history}
          </div>
          {session ? (
          <div className="chat-budget">
            <Water level={left === null || cap === 0 ? 0 : left / cap} />
            {usable.length > 1 ? (
              <Picker
                label="Session"
                options={usable.map((entry) => ({ value: entry.address as string, label: `Session #${entry.data.sessionId}`, hint: `${formatUnits(entry.data.reservedAmount, mint.decimals, 2)} ${mint.label} cap` }))}
                value={session.address as string}
                disabled={streaming}
                onChange={switchTo}
              />
            ) : (
              <span>Session #{String(session.data.sessionId)}</span>
            )}
            <strong>{formatUnits(BigInt(left ?? cap), mint.decimals)}</strong>
            <span>{left === null ? `${mint.label} cap` : `${mint.label} left of ${formatUnits(BigInt(cap), mint.decimals, 2)}`}</span>
          </div>
          ) : null}
          <p className="muted small chat-privacy">Chats stay in this browser. The relayer never stores them.</p>
        </aside>

        <section
          className={dropping ? "chat-panel dropping" : "chat-panel"}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDropping(true);
          }}
          onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDropping(false)}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            setDropping(false);
            void attach([...event.dataTransfer.files]);
          }}
        >
          <header className="chat-toolbar">
            {locked ? (
              <p className="chat-from">
                From {sessionName(log, active.session!)}
              </p>
            ) : null}
            <div className="chat-models" role="group" aria-label="Model" hidden={locked || aliases.length === 0}>
              {aliases.map((alias) => {
                const brand = brandOf(alias);
                return (
                  <button key={alias} aria-pressed={alias === activeModel} ref={alias === activeModel ? shownModel : null} onClick={() => setModel(alias)}>
                    {brand ? <Brand name={brand} size={20} /> : null} {alias}
                  </button>
                );
              })}
            </div>
            {messages.length > 0 ? (
              <span className="chat-cost">
                This chat cost {formatUnits(BigInt(spent), mint.decimals)} {mint.label}
                <Action icon="download" label="Download chat" disabled={streaming} onClick={download} />
              </span>
            ) : null}
          </header>

          {app.testReplies ? (
            <p className="chat-test">
              <Icon name="key" size={18} />
              <span>
                <b>Test replies.</b> No AI provider is connected to this relayer, so it only repeats your message back.
              </span>
            </p>
          ) : session && live.length === 0 ? (
            <p className="chat-test" role="status">
              <Icon name="spark" size={18} />
              <span>
                <b>No model is answering right now.</b> Nothing is charged for messages that fail.
              </span>
            </p>
          ) : null}

          <div
            className="chat"
            ref={scroller}
            onScroll={({ currentTarget: box }) => {
              const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
              following.current = gap < 60;
              setAway(gap > 240);
            }}
          >
            {shown.length === 0 ? (
              <div className="chat-empty">
                <Purl mood="happy" className="chat-face" />
                <h2>What should {activeModel} do?</h2>
                <p>Each reply shows exactly what it cost.</p>
                <div className="suggestions">
                  {SUGGESTIONS.map((text) => (
                    <button key={text} className="suggestion" onClick={() => void send(text)}>
                      {text}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              shown.map((message, index) => (
                <Message
                  key={`${active.id}-${index}`}
                  message={message}
                  typing={streaming && index === shown.length - 1}
                  last={index >= shown.length - 2}
                  editing={editing === message}
                  setEditing={(on) => setEditing(on ? message : null)}
                  cost={
                    <>
                      {message.charge != null ? `${formatUnits(BigInt(message.charge), mint.decimals)} ${mint.label}, ` : null}
                      {message.model}
                      {message.stopped ? ", stopped early" : null}
                    </>
                  }
                  actions={{
                    busy: streaming || locked || !session,
                    model: activeModel,
                    reading: speech.reading === `${active.id}-${index}`,
                    onRead: speech.supported ? () => (speech.reading === `${active.id}-${index}` ? speech.stop() : void speech.read(`${active.id}-${index}`, message.content)) : null,
                    onRetry: () => retry(message),
                    onBranch: () => branchFrom(message),
                    onEdit: (text) => void edit(message, text),
                    onVersion: (at) => {
                      speech.stop();
                      update(active.id, (current) => current.map((entry) => (entry === message ? showVersion(entry, at) : entry)));
                    },
                    onCode: (at, code) =>
                      update(active.id, (current) =>
                        current.map((entry) => {
                          if (entry !== message) return entry;
                          const content = replaceCode(entry.content, at, code);
                          return { ...entry, content, versions: entry.versions?.map((reply, index) => (index === entry.version ? { ...reply, content } : reply)) };
                        }),
                      ),
                    onContinue: !locked && message.cut && index === shown.length - 1 ? () => void send("Continue") : null,
                  }}
                />
              ))
            )}
          </div>

          {away ? (
            <button type="button" className="chat-latest" onClick={() => toBottom("smooth")}>
              <Icon name="down" size={16} /> Latest
            </button>
          ) : null}
          {error ? <p className="chat-error" role="alert">{error}</p> : null}

          {locked || !session ? (
            <div className="chat-ended">
              <p>
                <b>{active.session && isOpen(app, active.session) ? "This session has no key in this browser." : `${active.session ? sessionName(log, active.session) : "Your last session"} has ended.`}</b> {session ? "Go on in an open session. This chat stays as it is." : "You can still read its chats."}
              </p>
              {session ? (
                <button className="primary" onClick={goOn}>
                  Continue in session #{String(session.data.sessionId)}
                </button>
              ) : (
                <button className="primary" onClick={() => app.go(app.sessions.some(isActive) ? "keys" : "sessions")}>
                  {app.sessions.some(isActive) ? "Create a key" : "Open a session"}
                </button>
              )}
            </div>
          ) : (
            <>
          {files.length + pictures.length > 0 || reading ? (
            <div className="chat-attached">
              <Thumbs urls={pictures} onRemove={(at) => setPictures((current) => current.filter((_, index) => index !== at))} />
              <FileChips files={files} onRemove={(at) => setFiles((current) => current.filter((_, index) => index !== at))} />
              <span role="status">
                {reading ? "Reading the file…" : fileCost}
              </span>
            </div>
          ) : null}
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              accept={seer ? `${PICTURE_ACCEPT},${FILE_ACCEPT}` : FILE_ACCEPT}
              onChange={(event) => {
                void attach([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
            <button type="button" className="chat-attach" aria-label="Add to chat" disabled={streaming} aria-haspopup="dialog" onClick={() => setAdding(true)}>
              <Icon name="attach" size={20} />
            </button>
            <textarea
              onPaste={(event) => {
                if (event.clipboardData.files.length === 0) return;
                event.preventDefault();
                void attach([...event.clipboardData.files]);
              }}
              ref={composer}
              rows={1}
              aria-label="Message"
              placeholder={draws ? "Describe a picture" : `Message ${activeModel}`}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowUp" && !input && !streaming) {
                  const mine = [...shown].reverse().find((message) => message.role === "user");
                  if (mine) {
                    event.preventDefault();
                    setEditing(mine);
                  }
                }
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            {streaming ? (
              <button type="button" className="ghost" onClick={() => abort.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" className="primary send" disabled={reading || full || (!input.trim() && files.length + pictures.length === 0)} aria-label="Send">
                <Icon name="send" size={17} />
              </button>
            )}
          </form>
          <div className="chat-foot">
            {draws ? (
              <span>About {formatUnits(BigInt(Math.round((1_120 * completionRate) / 1e6)), mint.decimals, 3)} {mint.label} a picture</span>
            ) : (
              <div className="chat-effort">
                <Picker
                  label="Effort"
                  minWidth={270}
                  options={EFFORTS.map((entry, index) => ({ value: entry.value, label: entry.label, hint: entry.hint, mark: <Bars level={index + 1} /> }))}
                  value={effort}
                  onChange={(next) => {
                    setEffort(next);
                    saveEffort(next);
                  }}
                />
                <span className="chat-effort-hint">{level.hint}</span>
              </div>
            )}
            {quota && quota.limit > 0 ? (
              <span className={full ? "chat-quota full" : "chat-quota"} role="status">
                {full
                  ? `Today's ${quota.left === 0 ? "messages" : "pictures"} are used up. Next one ${clock(resets)}.`
                  : draws && quota.pictures_limit > 0
                    ? `${quota.pictures_left} of ${quota.pictures_limit} pictures left today`
                    : `${quota.left} of ${quota.limit} messages left today`}
              </span>
            ) : null}
          </div>
            </>
          )}
        </section>
      </div>
      {browsing ? (
        <Modal title="Chat history" onClose={() => setBrowsing(false)}>
          <div className="chat-history">
            {chats.length > 4 ? search : null}
            {nothing}
            {history}
          </div>
        </Modal>
      ) : null}
      {adding ? (
        <Modal
          title="Add to chat"
          onClose={() => setAdding(false)}
          footer={
            files.length + pictures.length > 0 ? (
              <button className="primary block" disabled={reading} onClick={() => setAdding(false)}>
                {files.length + pictures.length === 1 ? "Add it" : `Add all ${files.length + pictures.length}`}
              </button>
            ) : undefined
          }
        >
          <button
            type="button"
            className={dropping ? "add-drop over" : "add-drop"}
            disabled={reading || atLimit}
            onClick={() => picker.current?.click()}
            onDragOver={(event) => {
              event.preventDefault();
              setDropping(true);
            }}
            onDragLeave={() => setDropping(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDropping(false);
              void attach([...event.dataTransfer.files]);
            }}
          >
            <span className="add-icon">{reading ? <span className="spinner" /> : <Icon name="file" size={26} />}</span>
            <strong>{reading ? "Reading the file…" : atLimit ? "That is the most for one message" : seer ? "Choose photos or files, or drop them here" : "Choose files or drop them here"}</strong>
            <span>
              {seer ? `Up to ${PICTURE_LIMITS.count} photos and ${FILE_LIMITS.count} files` : `Up to ${FILE_LIMITS.count} files`}: PDF, Word, text, CSV or code, {FILE_LIMITS.bytes / 1024 / 1024} MB each.
            </span>
          </button>
          {files.length + pictures.length > 0 ? (
            <div className="add-files">
              <Thumbs urls={pictures} onRemove={(at) => setPictures((current) => current.filter((_, index) => index !== at))} />
              <FileChips files={files} onRemove={(at) => setFiles((current) => current.filter((_, index) => index !== at))} />
              <p className="hint">{fileCost}</p>
            </div>
          ) : null}
          {drawer ? (
            <button
              type="button"
              className="add-row"
              onClick={() => {
                setModel(drawer);
                setInput((typed) => typed || "Draw ");
                setAdding(false);
                setTimeout(() => composer.current?.focus());
              }}
            >
              <Icon name="image" size={20} />
              <span>
                <strong>Create an image</strong>
                <span>Say what you want to see. {drawer} draws it.</span>
              </span>
              <Icon name="next" />
            </button>
          ) : null}
          <button
            type="button"
            className="add-row"
            onClick={() => {
              if (draws) setModel(aliases.find((alias) => !app.can(alias, "draws")) ?? activeModel);
              setInput((typed) => typed || "Write a document about ");
              setAdding(false);
              setTimeout(() => composer.current?.focus());
            }}
          >
            <Icon name="edit" size={20} />
            <span>
              <strong>Write a document</strong>
              <span>Say what it is about, then save it as Word or PDF.</span>
            </span>
            <Icon name="next" />
          </button>
          <p className="hint">Files are read in this browser. Their text goes to the model with your message.{seer ? " Photos are shrunk first, and their location is removed." : ` ${needs("sees")}`}
            {drawer ? null : ` ${needs("draws")}`}</p>
        </Modal>
      ) : null}
    </div>
  );
}

function Thumbs({ urls, onRemove }: { urls: string[]; onRemove: (at: number) => void }) {
  if (urls.length === 0) return null;
  return (
    <ul className="chat-thumbs">
      {urls.map((url, index) => (
        <li key={index}>
          <img src={url} alt={`Photo ${index + 1}`} />
          <button type="button" className="chat-act" aria-label={`Remove photo ${index + 1}`} onClick={() => onRemove(index)}>
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}
