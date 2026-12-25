import { useMemo, useState } from "react";

import { chatCost, loadChats } from "../chats";
import type { SessionView } from "../chain";
import { ActivityList } from "../components/Activity";
import { Brand, brandOf } from "../components/Brand";
import { when } from "../components/ChatHistory";
import { Icon } from "../components/icons";
import { RowsSkeleton } from "../components/Skeleton";
import { Water } from "../components/Water";
import { Choice, EmptyScene, Modal, PageHeader, useRunner } from "../components/ui";
import { deployment, explorerTx, modelAlias } from "../config";
import { type AppData, isActive } from "../context";
import { formatUnits, NO_EXPIRY, parseAmount, ratePerMillion, shortAddress, timeLeft } from "../format";
import { useActivityFeed, useSessionUsage, useSignedData } from "../hooks";
import { closeSession, listRelayerSessions, rememberedKey, type RelayerSession, sessionRequestsSigned } from "../relayer";
import { useSessionLog } from "../session-log";
import { endSession, openSession, reclaim } from "../tx";
import { NewKeyModal } from "./Keys";

const DURATIONS = [
  { value: 600, label: "10 min" },
  { value: 3_600, label: "1 hour" },
  { value: 21_600, label: "6 hours" },
  { value: 86_400, label: "1 day" },
  { value: 604_800, label: "7 days" },
  // The program reads a duration of 0 as no end date.
  ...(deployment?.noExpiry ? [{ value: 0, label: "No expiry" }] : []),
];

/** The program keeps at most this many models per session. */
const MAX_MODELS = 8;

const CAPS = ["1", "5", "10", "25"];

export function NewSessionModal({ app, initialCap = "5", onClose }: { app: AppData; initialCap?: string; onClose: () => void }) {
  const { identity, mint, vault, relayer, notify, refresh } = app;
  // Only what can answer right now: a session cannot gain a model later.
  const models = (deployment?.models ?? []).filter((model) => app.serves(model.alias));
  const { busy, run } = useRunner(notify);
  const [cap, setCap] = useState(initialCap);
  const [duration, setDuration] = useState<number>(3_600);
  const [picked, setPicked] = useState<number[] | null>(null);
  const chosen = picked ? models.map((model) => model.id).filter((id) => picked.includes(id)) : models.slice(0, MAX_MODELS).map((model) => model.id);
  const available = vault.balance - vault.reserved;

  async function open() {
    if (!relayer) return notify({ kind: "error", text: "The relayer is offline, so there is no relayer to bind the session to." });
    if (chosen.length === 0) return notify({ kind: "error", text: "Pick at least one model." });
    let amount: bigint;
    try {
      amount = parseAmount(cap, mint.decimals);
    } catch (error) {
      return notify({ kind: "error", text: (error as Error).message });
    }
    if (amount > available) {
      return notify({ kind: "error", text: `Only ${formatUnits(available, mint.decimals)} ${mint.label} is available. Deposit more first.` });
    }
    const signature = await run(
      "open",
      () => openSession(identity, vault, { cap: amount, durationSecs: duration, modelIds: chosen, relayer }),
      (sig) => ({ kind: "ok", text: "Session opened. Create an API key for it next.", signature: sig }),
    );
    await refresh();
    if (signature) onClose();
  }

  return (
    <Modal title="New session" onClose={onClose}>
      <div className="field">
        <div className="field-label">
          <span>Spending cap</span>
          <span className="muted small">
            {formatUnits(available, mint.decimals)} {mint.label} available
          </span>
        </div>
        <div className="big-input">
          <input autoFocus inputMode="decimal" value={cap} onChange={(event) => setCap(event.target.value)} />
          <span>{mint.label}</span>
        </div>
        <Choice options={CAPS.map((value) => ({ value, label: value }))} value={cap} onChange={setCap} />
      </div>
      <div className="field">
        <div className="field-label">
          <span>Duration</span>
        </div>
        <Choice options={DURATIONS} value={duration} onChange={setDuration} />
        {duration === 0 ? <p className="hint">Runs until you close it or the cap is used up. If the relayer ever goes away, you can end it yourself and take the money back 24 hours later.</p> : null}
      </div>
      <div className="field">
        <div className="field-label">
          <span>Models{models.length > MAX_MODELS ? `, ${chosen.length} of up to ${MAX_MODELS}` : ""}</span>
          <span className="muted small">per million tokens, input / output</span>
        </div>
        <div className="model-grid">
          {models.map((model) => {
            const on = chosen.includes(model.id);
            return (
              <button
                key={model.id}
                type="button"
                className={on ? "model-card active" : "model-card"}
                aria-pressed={on}
                disabled={!on && chosen.length >= MAX_MODELS}
                onClick={() => setPicked(on ? chosen.filter((id) => id !== model.id) : [...chosen, model.id])}
              >
                <span className="model-check">{on ? <Icon name="check" size={13} /> : null}</span>
                <strong>
                  {brandOf(model.alias) ? <Brand name={brandOf(model.alias)!} size={18} /> : null} {model.alias}
                </strong>
                <span className="muted small">
                  {ratePerMillion(model.promptRate, mint.decimals)} / {ratePerMillion(model.completionRate, mint.decimals)}
                </span>
              </button>
            );
          })}
        </div>
        {models.length > MAX_MODELS && chosen.length >= MAX_MODELS ? <p className="hint">A session holds {MAX_MODELS} models. Take one out to add another.</p> : null}
        {models.length === 0 ? <p className="hint">No model is answering right now. This list updates by itself.</p> : null}
      </div>
      <p className="hint">
        The cap is locked for this session only. Whatever it does not spend comes back to your vault when it settles.
      </p>
      <button className="primary block" disabled={busy !== null || !vault.exists || models.length === 0} onClick={open}>
        {busy ? "Confirm in your wallet…" : `Lock ${cap || "0"} ${mint.label} and open`}
      </button>
    </Modal>
  );
}

type Listed = Pick<SessionView, "address">;

function SignedActivity({ app, session }: { app: AppData; session: Listed }) {
  const { data, loading, load } = useSignedData(app, `requests:${session.address}`, () => sessionRequestsSigned(app.identity, session.address));
  if (!data) {
    return (
      <div className="empty compact">
        <span className="muted">This browser has no key for the session, so loading asks your wallet to sign a message.</span>
        <button className="small" disabled={loading} onClick={load}>
          {loading ? "Loading…" : "Load activity"}
        </button>
      </div>
    );
  }
  return data.data.length ? <ActivityList entries={data.data} mint={app.mint} /> : <p className="muted small">No requests yet.</p>;
}

function KeyActivity({ app, session }: { app: AppData; session: Listed }) {
  const { entries } = useActivityFeed([session]);
  if (entries === null) {
    return (
      <RowsSkeleton rows={5} label="Loading activity" />
    );
  }
  return entries.length ? (
    <ActivityList entries={entries} mint={app.mint} />
  ) : (
    <p className="muted small">No requests yet. They appear here within seconds of being served.</p>
  );
}

/** One session, open or over: the chats it paid for and every request it served. */
function SessionModal({ app, session, title, record, onClose }: { app: AppData; session: Listed; title: string; record?: RelayerSession; onClose: () => void }) {
  const { mint } = app;
  const chats = useMemo(
    () => loadChats(app.identity.address).filter((chat) => chat.session === session.address).sort((a, b) => b.updatedAt - a.updatedAt),
    [app.identity.address, session.address],
  );
  const [view, setView] = useState<"chats" | "requests">("chats");
  return (
    <Modal title={title} onClose={onClose}>
      {record?.settle_signature ? (
        <p className="session-total">
          <span>
            {formatUnits(BigInt(record.pending), mint.decimals)} {mint.label} settled{record.settled_at ? ` ${when(record.settled_at * 1000)}` : ""}
          </span>
          <a href={explorerTx(record.settle_signature)} target="_blank" rel="noreferrer">
            Transaction <Icon name="external" size={13} />
          </a>
        </p>
      ) : null}
      <Choice
        options={[
          { value: "chats", label: `Chats (${chats.length})` },
          { value: "requests", label: "Requests" },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "requests" ? (
        <>
          <p className="hint">Model, tokens and cost of each request. The relayer never stores prompts or replies.</p>
          <div className="activity-scroll">
            {rememberedKey(session.address) ? <KeyActivity app={app} session={session} /> : <SignedActivity app={app} session={session} />}
          </div>
        </>
      ) : chats.length === 0 ? (
        <p className="hint">No chats from this session in this browser. Chats are kept only where you wrote them.</p>
      ) : (
        <>
          <ul className="session-chats">
            {chats.map((chat) => (
              <li key={chat.id}>
                <button
                  onClick={() => {
                    app.cache.set("open-chat", chat.id);
                    app.go("playground");
                  }}
                >
                  <Icon name="chat" size={18} />
                  <span>
                    <strong>{chat.title}</strong>
                    <span>
                      {when(chat.updatedAt)}, {formatUnits(BigInt(Math.max(0, chatCost(chat))), mint.decimals)} {mint.label}
                    </span>
                  </span>
                  <Icon name="next" size={16} />
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">Chats are kept only in this browser.</p>
        </>
      )}
    </Modal>
  );
}

function SessionCard({ session, app, onKey }: { session: SessionView; app: AppData; onKey: () => void }) {
  const { identity, mint, vault, notify, refresh } = app;
  const active = isActive(session);
  const { key, usage } = useSessionUsage(session, active);
  const { busy, run } = useRunner(notify);
  const [showing, setShowing] = useState(false);
  const cap = Number(session.data.reservedAmount);
  const left = Math.max(0, cap - (usage?.pending ?? 0));

  return (
    <article className={active ? "tank" : "tank expired"}>
      <Water level={active && cap > 0 ? left / cap : 0} />
      <header>
        <h2>Session #{String(session.data.sessionId)}</h2>
        <span className={active ? "status live" : "status warn"}>{active ? timeLeft(session.data.expiresAt) : "Expired"}</span>
      </header>
      <p className="tank-amount">
        {formatUnits(BigInt(usage ? left : cap), mint.decimals, 2)}
        <small>{usage ? `left of ${formatUnits(BigInt(cap), mint.decimals, 2)} ${mint.label}` : `${mint.label} cap`}</small>
      </p>
      <p className="tank-note">
        {!active
          ? "Time ran out. Take the locked money back."
          : usage
            ? `${formatUnits(BigInt(usage.pending), mint.decimals)} used in ${usage.requests.toLocaleString()} ${usage.requests === 1 ? "request" : "requests"}`
            : key
              ? "Reading what it has spent…"
              : "Spending shows here once this browser has a key."}
      </p>
      <ul className="tank-models" aria-label="Allowed models">
        {session.data.allowedModels.map((id) => {
          const brand = brandOf(modelAlias(id));
          return (
            <li key={id}>
              {brand ? <Brand name={brand} size={17} /> : null} {modelAlias(id)}
            </li>
          );
        })}
      </ul>

      {showing ? <SessionModal app={app} session={session} title={`Session #${String(session.data.sessionId)}`} onClose={() => setShowing(false)} /> : null}
      <footer>
        {!active ? (
          <button
            className="primary"
            disabled={busy !== null}
            onClick={() =>
              run(
                "reclaim",
                () => reclaim(identity, vault, session.address),
                (signature) => ({ kind: "ok", text: "The locked money is back in your vault.", signature }),
              ).then(refresh)
            }
          >
            <Icon name="undo" /> {busy === "reclaim" ? "Reclaiming…" : `Reclaim ${formatUnits(BigInt(cap), mint.decimals, 2)} ${mint.label}`}
          </button>
        ) : key ? (
          <button
            className="primary"
            onClick={() => {
              app.cache.set("chat-session", session.address);
              app.go("playground");
            }}
          >
            <Icon name="chat" /> Open chat
          </button>
        ) : (
          <button className="primary" onClick={onKey}>
            <Icon name="key" /> Create key
          </button>
        )}
        <button onClick={() => setShowing(true)}>History</button>
        {active && !app.relayer && session.data.expiresAt === NO_EXPIRY ? (
          <button
            disabled={busy !== null}
            onClick={() =>
              run(
                "end",
                () => endSession(identity, session.address),
                (signature) => ({ kind: "ok", text: "Ending. If the relayer has not settled it in 24 hours, you can take the money back here.", signature }),
              ).then(refresh)
            }
          >
            {busy === "end" ? "Ending…" : "End in 24 hours"}
          </button>
        ) : active ? (
          <button
            disabled={busy !== null}
            onClick={() =>
              run(
                "close",
                () => closeSession(identity, session.address),
                () => ({ kind: "info", text: "Closing. The relayer settles it on-chain within seconds." }),
              ).then(() => setTimeout(() => void refresh(), 6_000))
            }
          >
            {busy === "close" ? "Closing…" : "Close and settle"}
          </button>
        ) : null}
      </footer>
    </article>
  );
}

const SHOWN = 8;

function History({ app }: { app: AppData }) {
  const { identity, mint, sessions } = app;
  const log = useSessionLog(app);
  const { data, loading, load } = useSignedData(app, "history", () => listRelayerSessions(identity));
  const [showing, setShowing] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const chats = useMemo(() => loadChats(identity.address), [identity.address]);
  const records = new Map(data?.data.map((entry) => [entry.session, entry]));

  const listed = new Set(log.map((entry) => entry.address as string));
  const past = [
    ...log.map((entry) => ({ ...entry, title: `Session #${entry.number}` })),
    // The relayer also knows this wallet's sessions in the other coin.
    ...[...records.values()].filter((entry) => !listed.has(entry.session)).map((entry) => ({ address: entry.session as SessionView["address"], models: entry.models, cap: entry.cap, title: shortAddress(entry.session) })),
  ].filter(({ address }) => !sessions.some((session) => session.address === address) && records.get(address)?.open !== true);
  const opened = past.find(({ address }) => address === showing);

  return (
    <section className="slate history">
      <div className="section-head">
        <h2>Past sessions</h2>
        {past.length > 0 || data ? (
          <button className="small" disabled={loading} onClick={load}>
            {data ? <Icon name="refresh" size={15} /> : null} {loading ? "Loading…" : data ? "Refresh" : "Show costs"}
          </button>
        ) : null}
      </div>
      {past.length === 0 ? (
        <div className="quiet-state">
          <strong>No past sessions yet</strong>
          <p className="muted small">When a session ends, it stays here with its chats, requests and final cost.</p>
        </div>
      ) : (
        <ul className="past-list">
          {(all ? past : past.slice(0, SHOWN)).map((entry) => {
            const record = records.get(entry.address);
            const mine = chats.filter((chat) => chat.session === entry.address).length;
            const brands = [...new Set((record?.usage.length ? record.usage.map((line) => line.model) : entry.models).map(brandOf))].filter((brand) => brand !== null);
            return (
              <li key={entry.address}>
                <button onClick={() => setShowing(entry.address)}>
                  <span className="settled-logos">
                    {brands.slice(0, 3).map((brand) => (
                      <Brand key={brand} name={brand} size={20} />
                    ))}
                    {brands.length === 0 ? <Icon name="check" /> : null}
                  </span>
                  <span className="past-main">
                    <strong>{entry.title}</strong>
                    <span>
                      {mine === 0 ? "No chats" : `${mine} ${mine === 1 ? "chat" : "chats"}`}
                      {record ? `, ${record.requests.toLocaleString()} ${record.requests === 1 ? "request" : "requests"}` : ""}
                      {record?.settled_at ? `, ${when(record.settled_at * 1000)}` : ""}
                    </span>
                  </span>
                  {record ? (
                    <b>
                      {formatUnits(BigInt(record.settled_at ? record.pending : 0), mint.decimals)} {mint.label}
                    </b>
                  ) : entry.cap !== null ? (
                    <span className="past-cap">
                      {formatUnits(BigInt(entry.cap), mint.decimals, 2)} {mint.label} cap
                    </span>
                  ) : null}
                  <Icon name="next" size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {past.length > SHOWN && !all ? <button onClick={() => setAll(true)}>Show all {past.length}</button> : null}
      {past.length > 0 && !data ? <p className="hint">To show costs, your wallet signs a message that proves they are yours. It costs nothing.</p> : null}
      {opened ? <SessionModal app={app} session={opened} title={opened.title} record={records.get(opened.address)} onClose={() => setShowing(null)} /> : null}
    </section>
  );
}

export function Sessions({ app }: { app: AppData }) {
  const { sessions, mint, vault } = app;
  const [creating, setCreating] = useState(false);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const free = vault.balance - vault.reserved;
  const active = sessions.filter(isActive);
  const next = active.filter(({ data }) => data.expiresAt !== NO_EXPIRY).sort((a, b) => Number(a.data.expiresAt - b.data.expiresAt))[0];

  return (
    <div className="page">
      <PageHeader
        title="Sessions"
        subtitle="A session is a budget you lock for one tool. What it doesn’t spend comes back."
        actions={
          <button className="primary" disabled={free === 0n} onClick={() => setCreating(true)}>
            <Icon name="plus" /> New session
          </button>
        }
      />
      {sessions.length === 0 ? (
        <EmptyScene
          title={free > 0n ? "Lock your first budget" : "Your vault is empty"}
          text={free > 0n ? "Pick a cap, the models and an end date. A tool can spend up to the cap and no further." : "A session locks money from your vault, so deposit some first."}
        >
          {free > 0n ? (
            <button className="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" /> New session
            </button>
          ) : (
            <button className="primary" onClick={() => app.go("overview")}>
              Deposit from Home
            </button>
          )}
        </EmptyScene>
      ) : (
        <>
          <dl className="facts">
            <div className="main">
              <dt>Locked in sessions</dt>
              <dd>
                {formatUnits(vault.reserved, mint.decimals, 2)} <small>{mint.label}</small>
              </dd>
            </div>
            <div>
              <dt>Free for a new one</dt>
              <dd>
                {formatUnits(free, mint.decimals, 2)} <small>{mint.label}</small>
              </dd>
            </div>
            <div>
              <dt>Open now</dt>
              <dd>{active.length}</dd>
            </div>
            <div>
              <dt>Next to end</dt>
              <dd>{next ? `#${next.data.sessionId}` : "None"}</dd>
            </div>
          </dl>
          <div className="tanks">
            {sessions.map((session) => (
              <SessionCard key={session.address} session={session} app={app} onKey={() => setKeyFor(session.address)} />
            ))}
            {sessions.length < 3 ? (
              <button className="tank-add" disabled={free === 0n} onClick={() => setCreating(true)}>
                <span>
                  <Icon name="plus" size={26} />
                </span>
                {free === 0n ? "Deposit more to open another" : "Lock another budget"}
              </button>
            ) : null}
          </div>
        </>
      )}
      <History app={app} />
      {creating ? <NewSessionModal app={app} onClose={() => setCreating(false)} /> : null}
      {keyFor ? <NewKeyModal app={app} session={keyFor} onClose={() => setKeyFor(null)} /> : null}
    </div>
  );
}
