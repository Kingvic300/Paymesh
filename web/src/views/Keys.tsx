import { type ReactNode, useRef, useState } from "react";

import type { SessionView } from "../chain";
import { Brand, brandOf } from "../components/Brand";
import { Icon } from "../components/icons";
import { Picker } from "../components/Picker";
import { RowsSkeleton } from "../components/Skeleton";
import { Choice, CopyButton, EmptyScene, Modal, PageHeader, useRunner } from "../components/ui";
import { modelAlias, relayerUrl } from "../config";
import { type AppData, isActive } from "../context";
import { useSignedData } from "../hooks";
import { formatUnits, shortAddress, keyLife } from "../format";
import { MeshLand } from "../landing/MeshLand";
import { gsap, MOTION_OK, useGSAP } from "../motion";
import { createKey, type KeyRecord, listKeys, rememberedKey, rememberKey, revokeKey, updateKey } from "../relayer";

function opencodeConfig(key: string, models: string[]): string {
  return JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      provider: {
        paymesh: {
          npm: "@ai-sdk/openai-compatible",
          name: "Paymesh",
          options: { baseURL: `${relayerUrl}/v1`, apiKey: key },
          models: Object.fromEntries(models.map((model) => [model, { name: `${model} via Paymesh` }])),
        },
      },
    },
    null,
    2,
  );
}

function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function CopyRow({ label, value, display }: { label: string; value: string; display?: string }) {
  return (
    <div className="copy-row">
      <span className="copy-label">{label}</span>
      <code>{display ?? value}</code>
      <CopyButton text={value} label="" className="icon-button" />
    </div>
  );
}

type Guide = { name: string; steps: ReactNode[]; code?: { text: string; file?: string }; rows?: boolean };

function guides(apiKey: string, models: string[]): Guide[] {
  const base = `${relayerUrl}/v1`;
  const model = models[0] ?? "deepseek-v3";
  return [
    {
      name: "OpenCode",
      steps: [
        <>
          Download <code>opencode.json</code> into your project folder. The key is already inside.
        </>,
        <>
          Run <code>opencode</code> there and pick a Paymesh model with <code>/models</code>.
        </>,
      ],
      code: { text: opencodeConfig(apiKey, models), file: "opencode.json" },
    },
    { name: "Cline", steps: ["Open Cline’s settings and choose “OpenAI Compatible” as the API provider.", "Paste these three values."], rows: true },
    {
      name: "Continue",
      steps: [
        <>
          Open Continue’s <code>config.yaml</code>.
        </>,
        "Add this under models.",
      ],
      code: { text: `models:\n${models.map((name) => `  - name: ${name} via Paymesh\n    provider: openai\n    model: ${name}\n    apiBase: ${base}\n    apiKey: ${apiKey}`).join("\n")}` },
    },
    {
      name: "Aider",
      steps: ["Run this in your project folder."],
      code: { text: `export OPENAI_API_BASE=${base}\nexport OPENAI_API_KEY=${apiKey}\naider --model openai/${model}` },
    },
    {
      name: "Cursor",
      steps: [
        "Open Cursor’s model settings and turn on the OpenAI base URL override.",
        "Paste these values. Cursor calls from its own servers, so a relayer on localhost won’t answer it.",
      ],
      rows: true,
    },
    {
      name: "OpenAI SDK",
      steps: ["Point the client at Paymesh. Nothing else in your code changes."],
      code: { text: `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${base}",\n  apiKey: "${apiKey}",\n});\n\nawait client.chat.completions.create({\n  model: "${model}",\n  messages: [{ role: "user", content: "hello" }],\n});` },
    },
    {
      name: "curl",
      steps: ["Paste this in a terminal."],
      code: { text: `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer ${apiKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"hello"}]}'` },
    },
  ];
}

const masked = (key: string) => `${key.slice(0, 9)}…${key.slice(-4)}`;

/** Pick a tool, get the exact steps for it. */
export function KeySetup({ apiKey, models }: { apiKey: string; models: string[] }) {
  const [picked, setPicked] = useState("OpenCode");
  const steps = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const all = guides(apiKey, models);
  const guide = all.find((entry) => entry.name === picked)!;

  useGSAP(
    () => {
      if (first.current) return void (first.current = false);
      gsap.matchMedia().add(MOTION_OK, () => {
        gsap.from(steps.current!.children, { y: 14, autoAlpha: 0, duration: 0.35, stagger: 0.05, clearProps: "all" });
      });
    },
    { scope: steps, dependencies: [picked] },
  );

  return (
    <div className="setup">
      <div className="tool-picker" role="group" aria-label="Your tool">
        {all.map((entry) => {
          const brand = brandOf(entry.name);
          return (
            <button key={entry.name} aria-pressed={entry.name === picked} onClick={() => setPicked(entry.name)}>
              {brand ? <Brand name={brand} size={26} /> : <Icon name="code" size={26} />}
              {entry.name}
            </button>
          );
        })}
      </div>
      <div className="guide" ref={steps}>
        <ol className={guide.steps.length > 1 ? "howto" : "howto single"}>
          {guide.steps.map((step, index) => (
            <li key={index}>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        {guide.rows ? (
          <div className="copy-rows">
            <CopyRow label="Base URL" value={`${relayerUrl}/v1`} />
            <CopyRow label="API key" value={apiKey} display={masked(apiKey)} />
            {models.map((model) => (
              <CopyRow key={model} label="Model" value={model} />
            ))}
          </div>
        ) : null}
        {guide.code ? (
          <div className="code-card">
            <div>
              <CopyButton text={guide.code.text} className="small" />
              {guide.code.file ? (
                <button className="small lead" onClick={() => download(guide.code!.file!, guide.code!.text)}>
                  <Icon name="download" size={15} /> Download {guide.code.file}
                </button>
              ) : null}
            </div>
            {/* The key stays hidden on screen; copy and download carry the real one. */}
            <pre tabIndex={0}>{guide.code.text.replaceAll(apiKey, masked(apiKey))}</pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const modelsOf = (session?: SessionView) => (session?.data.allowedModels ?? []).map(modelAlias);

export function NewKeyModal({ app, session: initial, onClose }: { app: AppData; session?: string; onClose: () => void }) {
  const { identity, notify, refresh } = app;
  const sessions = app.sessions.filter(isActive);
  const { busy, run } = useRunner(notify);
  const [session, setSession] = useState(initial ?? sessions[0]?.address ?? "");
  const [name, setName] = useState("opencode");
  const [maxTokens, setMaxTokens] = useState("8000");
  const [created, setCreated] = useState<string | null>(null);
  const selected = sessions.find((entry) => entry.address === session);

  async function create() {
    const limit = Number(maxTokens);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200_000) {
      return notify({ kind: "error", text: "Max reply length must be a whole number from 1 to 200000." });
    }
    const result = await run("create", () => createKey(identity, { name, session, max_tokens: limit }));
    if (!result) return;
    rememberKey(result.session, result.key);
    setCreated(result.key);
    void refresh();
  }

  if (created) {
    return (
      <Modal
        wide
        title="Your key is ready"
        onClose={onClose}
        footer={
          <button className="primary block" onClick={onClose}>
            Done
          </button>
        }
      >
        <div className="new-key">
          <div className="new-key-side">
            <section className="pass">
              <MeshLand horizon={0.5} coins="right" />
              <div>
                <h3>{name}</h3>
                {selected ? <span>{keyLife(selected.data.expiresAt)}</span> : null}
              </div>
              <code>{created}</code>
              <div>
                {selected ? (
                  <span className="pass-cap">
                    <small>Can spend up to</small>
                    {formatUnits(selected.data.reservedAmount, app.mint.decimals, 2)} {app.mint.label}
                  </span>
                ) : null}
                <CopyButton text={created} label="Copy key" className="primary" />
              </div>
            </section>
            <p className="new-key-note">
              <Icon name="key" size={20} />
              <span>
                <b>Copy it now.</b> It’s shown in full only once. This browser keeps a copy for Chat.
              </span>
            </p>
          </div>
          <div className="new-key-setup">
            <h3>Where will you use it?</h3>
            <KeySetup apiKey={created} models={modelsOf(selected)} />
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="New API key" onClose={onClose}>
      {sessions.length === 0 ? (
        <p className="muted">Open a session first; every key belongs to one session.</p>
      ) : (
        <>
          <div className="field">
            <span className="field-label">Session</span>
            <Picker
              label="Session"
              className="wide"
              options={sessions.map((entry) => ({ value: entry.address as string, label: `Session #${entry.data.sessionId}`, hint: modelsOf(entry).join(", ") }))}
              value={session}
              onChange={setSession}
            />
          </div>
          <label className="field">
            <span className="field-label">Name</span>
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} />
          </label>
          <details className="advanced">
            <summary>Advanced</summary>
            <label className="field">
              <span className="field-label">Max reply length (tokens)</span>
              <input inputMode="numeric" value={maxTokens} onChange={(event) => setMaxTokens(event.target.value)} />
              <span className="hint">Used when a client does not send max_tokens. Raise it if long file writes get cut off.</span>
            </label>
          </details>
          <p className="hint">A key can spend only this session's cap. Your wallet signs a message to prove the session is yours.</p>
          <button className="primary block" disabled={busy !== null || !session} onClick={create}>
            {busy ? "Confirm in your wallet…" : "Create key"}
          </button>
        </>
      )}
    </Modal>
  );
}

function EditKeyModal({ app, record, onClose, onSaved }: { app: AppData; record: KeyRecord; onClose: () => void; onSaved: () => void }) {
  const { busy, run } = useRunner(app.notify);
  const [value, setValue] = useState(record.max_tokens ? String(record.max_tokens) : "");
  return (
    <Modal title={`Edit ${record.name}`} onClose={onClose}>
      <label className="field">
        <span className="field-label">Max reply length (tokens)</span>
        <input autoFocus inputMode="numeric" placeholder="relayer default" value={value} onChange={(event) => setValue(event.target.value)} />
        <span className="hint">Leave empty to use the relayer default.</span>
      </label>
      <button
        className="primary block"
        disabled={busy !== null}
        onClick={async () => {
          const ok = await run("save", () => updateKey(app.identity, record.id, value.trim() ? Number(value) : null), () => ({
            kind: "ok",
            text: "Key updated.",
          }));
          if (ok !== undefined) onSaved();
        }}
      >
        {busy ? "Confirm in your wallet…" : "Save"}
      </button>
    </Modal>
  );
}

function AllKeys({ app }: { app: AppData }) {
  const { identity, notify } = app;
  const { busy, run } = useRunner(notify);
  const { data, loading, load, silent } = useSignedData(app, "keys", () => listKeys(identity));
  const keys: KeyRecord[] | null = data?.data ?? null;
  const [editing, setEditing] = useState<KeyRecord | null>(null);

  return (
    <section className="slate">
      <div className="section-head">
        <h2>All your keys</h2>
        {keys ? (
          <button className="small" disabled={loading} onClick={load}>
            <Icon name="refresh" size={15} /> {loading ? "Loading…" : "Refresh"}
          </button>
        ) : null}
      </div>
      {!keys && (loading || silent) ? (
        <RowsSkeleton boxed rows={3} label="Loading keys" />
      ) : !keys?.length ? (
        <div className="quiet-state">
          <strong>{keys ? "No keys yet" : "Edit or revoke a key"}</strong>
          <p className="muted small">
            {keys ? "Keys you create for any session are listed here." : "Your wallet signs a message to prove they are yours. It costs nothing."}
          </p>
          {keys ? null : <button onClick={load}>Show my keys</button>}
        </div>
      ) : (
        <ul className="key-list">
          {keys.map((key) => {
            const session = app.sessions.find((entry) => entry.address === key.session);
            const live = !key.revoked_at && session !== undefined && isActive(session);
            const brand = brandOf(key.name);
            return (
              <li key={key.id}>
                <span className="link-icon">{brand ? <Brand name={brand} size={22} /> : <Icon name="key" />}</span>
                <div>
                  <strong>{key.name}</strong>
                  <span>
                    {session ? `Session #${session.data.sessionId}` : shortAddress(key.session)}
                    {key.max_tokens ? `, ${key.max_tokens.toLocaleString()} tokens a reply` : ""}
                  </span>
                </div>
                {live ? (
                  <span className="key-actions">
                    <button className="small" onClick={() => setEditing(key)}>
                      Edit
                    </button>
                    <button
                      className="small danger"
                      disabled={busy !== null}
                      onClick={() => void run("revoke", () => revokeKey(identity, key.id), () => ({ kind: "ok", text: "Key revoked." })).then(load)}
                    >
                      Revoke
                    </button>
                  </span>
                ) : (
                  <span className="status off">{key.revoked_at ? "Revoked" : "Session ended"}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing ? (
        <EditKeyModal
          app={app}
          record={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
    </section>
  );
}

export function Keys({ app }: { app: AppData }) {
  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState("");
  const active = app.sessions.filter(isActive);
  const ready = active.filter((session) => rememberedKey(session.address));
  const session = ready.find((entry) => entry.address === chosen) ?? ready[0];
  const apiKey = session ? rememberedKey(session.address) : null;

  return (
    <div className="page">
      <PageHeader
        title="Keys"
        subtitle="Paste a key into any tool that speaks the OpenAI API. It can spend its session’s cap and nothing more."
        actions={
          <button className="primary" disabled={active.length === 0} onClick={() => setCreating(true)}>
            <Icon name="plus" /> New key
          </button>
        }
      />
      <div className={session ? "keys-grid" : "keys-grid bare"}>
        {session && apiKey ? (
          <section className="slate">
            <div className="section-head">
              <h2>Connect your tool</h2>
            </div>
            <KeySetup apiKey={apiKey} models={modelsOf(session)} />
          </section>
        ) : (
          <EmptyScene
            holdsKey
            title={active.length ? "Make a key for your tool" : "Open a session first"}
            text={active.length ? "You get the exact setup for OpenCode, Cline, Cursor and more, with the key filled in." : "Every key belongs to one session, so it always has a cap."}
          >
            {active.length ? (
              <button className="primary" onClick={() => setCreating(true)}>
                <Icon name="plus" /> New key
              </button>
            ) : (
              <button className="primary" onClick={() => app.go("sessions")}>
                Go to sessions
              </button>
            )}
          </EmptyScene>
        )}
        <div className="keys-side">
          {session && apiKey ? (
            <section className="pass">
              <MeshLand horizon={0.5} coins="right" />
              <div>
                <h2>Session #{String(session.data.sessionId)}</h2>
                <span>{keyLife(session.data.expiresAt)}</span>
              </div>
              <code>{masked(apiKey)}</code>
              <div>
                <span className="pass-cap">
                  <small>Can spend up to</small>
                  {formatUnits(session.data.reservedAmount, app.mint.decimals, 2)} {app.mint.label}
                </span>
                <CopyButton text={apiKey} label="Copy key" className="primary" />
              </div>
            </section>
          ) : null}
          {ready.length > 1 ? (
            <Choice
              options={ready.map((entry) => ({ value: entry.address as string, label: `Session #${entry.data.sessionId}` }))}
              value={session!.address as string}
              onChange={setChosen}
            />
          ) : null}
          <AllKeys app={app} />
        </div>
      </div>
      {creating ? <NewKeyModal app={app} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
