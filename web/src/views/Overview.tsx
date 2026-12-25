import { useEffect, useState } from "react";

import { ActivityList } from "../components/Activity";
import { Icon } from "../components/icons";
import { RowsSkeleton } from "../components/Skeleton";
import { KlyroTopUp } from "../components/KlyroTopUp";
import { Choice, Meter, Modal, useRunner } from "../components/ui";
import { cluster, deployment, faucets, modelAlias } from "../config";
import { type AppData, isActive } from "../context";
import { formatUnits, parseAmount, timeLeft } from "../format";
import { useActivityFeed, useSessionUsage } from "../hooks";
import { rpc } from "../identity";
import { rememberedKey } from "../relayer";
import { deposit, moveOldVault, withdraw } from "../tx";
import { type OldVault, readOldVault, type SessionView } from "../chain";
import { Purl } from "../landing/Art";
import { MeshLand } from "../landing/MeshLand";
import { NewSessionModal } from "./Sessions";

export type Mode = "deposit" | "withdraw";

function Amount({ value, decimals, label }: { value: bigint; decimals: number; label: string }) {
  const [whole, fraction] = formatUnits(value, decimals).split(".");
  return (
    <span className="amount-display">
      {whole}
      {fraction ? <span className="fraction">.{fraction}</span> : null}
      <span className="ticker">{label}</span>
    </span>
  );
}

export function TransferModal({ app, initial, onClose }: { app: AppData; initial: Mode; onClose: () => void }) {
  const { identity, mint, vault, notify, refresh } = app;
  const [mode, setMode] = useState<Mode>(initial);
  const [amount, setAmount] = useState("");
  const { busy, run } = useRunner(notify);
  const available = vault.balance - vault.reserved;
  const max = mode === "deposit" ? vault.wallet : available;

  // Checked while typing, so the button never offers something that cannot go through.
  let value = 0n;
  let problem: string | null = null;
  if (amount) {
    try {
      value = parseAmount(amount, mint.decimals);
      if (value > max) {
        const limit = `${formatUnits(max, mint.decimals)} ${mint.label}`;
        problem = mode === "deposit" ? `Your wallet holds ${limit}. Enter that or less.` : `Your vault has ${limit} free. Enter that or less.`;
      }
    } catch (error) {
      problem = `${(error as Error).message}.`;
    }
  }

  async function submit() {
    const signature = await run(
      mode,
      () => (mode === "deposit" ? deposit(identity, mint, vault, value) : withdraw(identity, mint, value)),
      (sig) => ({
        kind: "ok",
        text: `${mode === "deposit" ? "Deposited" : "Withdrew"} ${formatUnits(value, mint.decimals)} ${mint.label}`,
        signature: sig,
      }),
    );
    await refresh();
    if (signature) onClose();
  }

  return (
    <Modal title="Move funds" onClose={onClose}>
      <Choice
        options={[
          { value: "deposit", label: "Deposit" },
          { value: "withdraw", label: "Withdraw" },
        ]}
        value={mode}
        onChange={setMode}
      />
      <div className="field">
        <div className="field-label">
          <span>Amount</span>
          <button type="button" className="link small" onClick={() => setAmount(formatUnits(max, mint.decimals).replace(/,/g, ""))}>
            Max {formatUnits(max, mint.decimals)}
          </button>
        </div>
        <div className={problem ? "big-input wrong" : "big-input"}>
          <input autoFocus inputMode="decimal" placeholder="0.00" aria-label="Amount" aria-invalid={problem !== null} aria-describedby="move-hint" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <span>{mint.label}</span>
        </div>
        <p id="move-hint" className={problem ? "hint wrong-text" : "hint"} aria-live="polite">
          {problem ?? (mode === "deposit"
            ? `From your wallet, which holds ${formatUnits(vault.wallet, mint.decimals)} ${mint.label}.`
            : `Back to your wallet. Funds reserved by open sessions stay locked until they settle.`)}
        </p>
      </div>
      <button className="primary block" disabled={busy !== null || !amount || problem !== null} onClick={submit}>
        {busy ? "Confirm in your wallet…" : mode === "deposit" ? (vault.exists ? "Deposit" : "Create vault and deposit") : "Withdraw"}
      </button>
    </Modal>
  );
}

function Step({ done, next, index, title, text, onClick }: { done: boolean; next: boolean; index: number; title: string; text: string; onClick: () => void }) {
  return (
    <li>
      <button className={done ? "step done" : next ? "step next" : "step"} disabled={done} onClick={onClick}>
        <span className="step-mark">{done ? <Icon name="check" size={17} /> : index}</span>
        <span className="step-text">
          <strong>{title}</strong>
          <span>{text}</span>
        </span>
        {done ? null : <Icon name="next" />}
      </button>
    </li>
  );
}

/** Money left in the vault of an earlier deployment. Null while there is none, or while that is not known. */
function useOldVault({ identity, mint, vault }: AppData) {
  const program = deployment?.previousProgramId ?? null;
  const [old, setOld] = useState<OldVault | null>(null);
  useEffect(() => {
    if (!program) return;
    let stopped = false;
    let timer = 0;
    const read = (wait: number) =>
      readOldVault(identity.address, mint, program)
        .then((found) => !stopped && setOld(found))
        .catch(() => {
          if (!stopped) timer = window.setTimeout(() => void read(wait * 2), wait);
        });
    void read(3_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // Moving it changes this vault's balance, which is when to look again.
  }, [program, identity.address, mint.address, vault.balance]);
  return old;
}

/** The newest session, opened out as the front card of the stack. */
function FrontSession({ session, app }: { session: SessionView; app: AppData }) {
  const { key, usage } = useSessionUsage(session);
  const { decimals } = app.mint;
  const cap = session.data.reservedAmount;
  const spent = BigInt(usage?.pending ?? 0);
  const [whole, fraction] = formatUnits(cap > spent ? cap - spent : 0n, decimals, 2).split(".");
  return (
    <div className="front">
      <div className="front-head">
        <span className="front-icon">
          <Icon name="code" />
        </span>
        <span>
          <strong>Session #{String(session.data.sessionId)}</strong>
          <small>{session.data.allowedModels.map(modelAlias).join(", ")}</small>
        </span>
      </div>
      <p className="front-amount">
        ${whole}
        {fraction ? <em>.{fraction}</em> : null}
        <small>{usage ? `left of $${formatUnits(cap, decimals, 2)}` : "cap"}</small>
      </p>
      <Meter used={Number(spent)} total={Number(cap)} />
      <p className="front-note">
        <span>{usage ? `${usage.requests} requests` : "Usage shows once this browser has its key"}</span>
        <span>{timeLeft(session.data.expiresAt)}</span>
      </p>
      <button className="front-go" onClick={() => app.go(key ? "playground" : "keys")}>
        {key ? "Chat with it" : "Give it a key"} <Icon name="arrow" size={17} />
      </button>
    </div>
  );
}

function StartSession({ funded, onOpen }: { funded: boolean; onOpen: (cap: string) => void }) {
  const [cap, setCap] = useState("5");
  return (
    <div className="front">
      <div className="front-head">
        <span className="front-icon">
          <Icon name="code" />
        </span>
        <strong>An AI tool</strong>
      </div>
      <p className="front-amount">
        ${cap} <small>at most</small>
      </p>
      <div className="front-caps">
        {["1", "5", "10", "25"].map((value) => (
          <button key={value} aria-pressed={cap === value} onClick={() => setCap(value)}>
            ${value}
          </button>
        ))}
      </div>
      <button className="front-go" onClick={() => onOpen(cap)}>
        {funded ? "Give it a budget" : "Deposit first"} <Icon name="arrow" size={17} />
      </button>
    </div>
  );
}

function LiveActivity({ app, sessions }: { app: AppData; sessions: SessionView[] }) {
  const { entries, tracked } = useActivityFeed(sessions, 20);
  return (
    <section className="slate">
      <div className="section-head">
        <h2>Live activity</h2>
        {tracked > 0 ? <span className="live-pill">Live</span> : null}
      </div>
      {tracked > 0 && entries === null ? (
        <RowsSkeleton rows={6} label="Loading activity" />
      ) : !entries?.length ? (
        <div className="quiet-state">
          <Purl mood="happy" className="quiet-face" />
          <strong>All quiet</strong>
          <p className="muted small">
            {tracked === 0 ? "Create a key in this browser and requests show up here as they happen." : "Point a tool at your key and requests appear here within seconds."}
          </p>
        </div>
      ) : (
        <>
          <ActivityList entries={entries.slice(0, 6)} mint={app.mint} showSession />
          <button className="small see-all" onClick={() => app.go("activity")}>
            See all activity
          </button>
        </>
      )}
    </section>
  );
}

export function Overview({ app }: { app: AppData }) {
  const { identity, mint, vault, sessions, notify, refresh, go } = app;
  const [transfer, setTransfer] = useState<Mode | null>(null);
  const available = vault.balance - vault.reserved;
  const active = sessions.filter(isActive);
  const funded = vault.balance > 0n;
  const hasKey = active.some((session) => rememberedKey(session.address));
  const lowSol = vault.sol < 5_000_000n;
  const old = useOldVault(app);
  const { busy, run } = useRunner(notify);
  const [opening, setOpening] = useState<string | null>(null);
  const [klyro, setKlyro] = useState(false);
  const { entries } = useActivityFeed(active, 1);
  const steps = [
    { done: funded, title: "Fund your vault", text: "Only your wallet can take it out", onClick: () => setTransfer("deposit") },
    { done: active.length > 0, title: "Open a session", text: "Lock a cap for the models you want", onClick: () => (funded ? setOpening("5") : setTransfer("deposit")) },
    { done: hasKey, title: "Create an API key", text: "It can spend that cap and nothing else", onClick: () => go("keys") },
    { done: (entries?.length ?? 0) > 0, title: "Send a first request", text: "From the chat here, or your own tool", onClick: () => go(hasKey ? "playground" : "keys") },
  ];
  const nextStep = steps.findIndex((step) => !step.done);

  async function airdrop() {
    try {
      await rpc.requestAirdrop(identity.address, 2_000_000_000n as never).send();
      notify({ kind: "ok", text: "Airdropped 2 SOL for fees." });
      setTimeout(() => void refresh(), 1_500);
    } catch (error) {
      notify({ kind: "error", text: (error as Error).message });
    }
  }

  return (
    <>
      <h1 className="sr-only">Home</h1>

      <section className="vault">
        <MeshLand horizon={0.3} coins="right" />
        <div className="vault-main">
          <span className="vault-label">Vault balance</span>
          <Amount value={vault.balance} decimals={mint.decimals} label={mint.label} />
          <div className="vault-actions">
            <button className="act main" onClick={() => setTransfer("deposit")}>
              <Icon name="down" /> Deposit
            </button>
            <button className="act" disabled={!vault.exists || available === 0n} onClick={() => setTransfer("withdraw")}>
              <Icon name="up" /> Withdraw
            </button>
            <button className="act" onClick={() => setKlyro(true)}>
              <Icon name="wallet" /> Pay with Klyro
            </button>
          </div>
        </div>
        <div className="vault-side">
          {old && old.free > 0n ? (
            <div className="nudge">
              <span>
                <b>
                  {formatUnits(old.free, mint.decimals)} {mint.label} in your old vault
                </b>
                <small>Paymesh has a new address on Solana. One signature brings your money over.</small>
              </span>
              <button
                disabled={busy !== null}
                onClick={() =>
                  run(
                    "move",
                    () => moveOldVault(identity, mint, vault, old, deployment!.previousProgramId!),
                    (signature) => ({ kind: "ok", text: `Moved ${formatUnits(old.free, mint.decimals)} ${mint.label} to your new vault`, signature }),
                  ).then(refresh)
                }
              >
                {busy ? "Confirm in your wallet…" : "Move my money"}
              </button>
            </div>
          ) : null}
          {lowSol ? (
            <div className="nudge">
              <span>
                <b>Low on SOL</b>
                <small>You need a little for network fees.</small>
              </span>
              {cluster === "localnet" ? (
                <button onClick={airdrop}>Airdrop 2 SOL</button>
              ) : faucets ? (
                <a href={faucets.sol} target="_blank" rel="noreferrer">
                  Get devnet SOL <Icon name="external" size={14} />
                </a>
              ) : null}
            </div>
          ) : null}
          {faucets && mint.label === "USDC" && vault.wallet === 0n && vault.balance === 0n && !old ? (
            <div className="nudge">
              <span>
                <b>No USDC in this wallet</b>
                <small>Circle’s faucet gives free test USDC.</small>
              </span>
              <a href={faucets.usdc} target="_blank" rel="noreferrer">
                Get test USDC <Icon name="external" size={14} />
              </a>
            </div>
          ) : null}
          <Purl holdsKey className="vault-face" />
        </div>
        <dl className="vault-facts">
          <div>
            <dt>Free to withdraw</dt>
            <dd>{formatUnits(available, mint.decimals, 2)}</dd>
          </div>
          <div>
            <dt>Locked in sessions</dt>
            <dd>{formatUnits(vault.reserved, mint.decimals, 2)}</dd>
          </div>
          <div>
            <dt>In your wallet</dt>
            <dd>{formatUnits(vault.wallet, mint.decimals, 2)}</dd>
          </div>
          <div>
            <dt>SOL for fees</dt>
            <dd>{formatUnits(vault.sol, 9, 4)}</dd>
          </div>
        </dl>
      </section>

      <div className={nextStep >= 0 ? "board" : "board settled"}>
        <section className="slate">
          <div className="section-head">
            <h2>What can spend</h2>
            <button className="add" onClick={() => (funded ? setOpening("5") : setTransfer("deposit"))}>
              Add
              <span>
                <Icon name="plus" />
              </span>
            </button>
          </div>
          <div className="stack">
            {active
              .slice(1, 4)
              .reverse()
              .map((session) => (
                <button key={session.address} className="strip" onClick={() => go("sessions")}>
                  <strong>Session #{String(session.data.sessionId)}</strong>
                  <span>
                    ${formatUnits(session.data.reservedAmount, mint.decimals, 2)} cap, {timeLeft(session.data.expiresAt)}
                  </span>
                </button>
              ))}
            {active[0] ? (
              <FrontSession key={active[0].address} session={active[0]} app={app} />
            ) : (
              <StartSession funded={funded} onOpen={(cap) => (funded ? setOpening(cap) : setTransfer("deposit"))} />
            )}
          </div>
        </section>

        {nextStep >= 0 ? (
          <section className="slate">
            <div className="section-head">
              <h2>Get going</h2>
              <span className="muted small">{steps.filter((step) => step.done).length} of 4 done</span>
            </div>
            <Meter used={steps.filter((step) => step.done).length} total={4} />
            <ol className="steps">
              {steps.map((step, index) => (
                <Step key={step.title} index={index + 1} next={index === nextStep} {...step} />
              ))}
            </ol>
          </section>
        ) : null}

        <LiveActivity app={app} sessions={active} />
      </div>

      {transfer ? <TransferModal app={app} initial={transfer} onClose={() => setTransfer(null)} /> : null}
      {opening ? <NewSessionModal app={app} initialCap={opening} onClose={() => setOpening(null)} /> : null}
      {klyro ? (
        <KlyroTopUp
          app={app}
          onClose={() => setKlyro(false)}
          onDeposit={() => {
            setKlyro(false);
            setTransfer("deposit");
          }}
        />
      ) : null}
    </>
  );
}
