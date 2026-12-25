import { type ReactNode, useState } from "react";

import { Icon, type IconName } from "../components/icons";
import { Choice, CopyButton } from "../components/ui";
import { cluster, deployment, explorerAddress, faucets } from "../config";
import { type AppData, isActive } from "../context";
import { formatUnits, shortAddress, timeLeft } from "../format";
import { Purl } from "../landing/Art";
import { MeshLand } from "../landing/MeshLand";
import { rememberedKey } from "../relayer";
import { type Mode, TransferModal } from "./Overview";

function Link({ icon, title, note, children }: { icon: IconName; title: string; note: string; children: ReactNode }) {
  return (
    <li className="link-row">
      <span className="link-icon">
        <Icon name={icon} />
      </span>
      <div>
        <strong>{title}</strong>
        <span>{note}</span>
      </div>
      {children}
    </li>
  );
}

export function You({
  app,
  coin,
  onCoin,
  onDisconnect,
}: {
  app: AppData;
  coin: "usdt" | "usdc";
  onCoin: (coin: "usdt" | "usdc") => void;
  onDisconnect: () => void;
}) {
  const { identity, vault, mint, relayer, klyroApp, sessions, refresh, go } = app;
  const [transfer, setTransfer] = useState<Mode | null>(null);
  const [checking, setChecking] = useState(false);

  const free = vault.balance - vault.reserved;
  const total = vault.wallet + vault.balance;
  const money = (units: bigint) => formatUnits(units, mint.decimals, 2);
  const parts = [
    { name: "In your wallet", tone: "wallet", units: vault.wallet, action: "Deposit", off: vault.wallet === 0n, run: () => setTransfer("deposit") },
    { name: "Free in your vault", tone: "free", units: free, action: "Withdraw", off: free === 0n, run: () => setTransfer("withdraw") },
    { name: "Locked in sessions", tone: "locked", units: vault.reserved, action: "See them", off: sessions.length === 0, run: () => go("sessions") },
  ];
  const active = sessions.filter(isActive);
  const exposure = active.reduce((sum, session) => sum + session.data.reservedAmount, 0n);
  const keys = active.filter((session) => rememberedKey(session.address)).length;
  const lowSol = vault.sol < 5_000_000n;

  async function check() {
    setChecking(true);
    await refresh();
    setTimeout(() => setChecking(false), 600);
  }

  return (
    <div className="you">
      <section className="me">
        <MeshLand horizon={0.3} coins="right" />
        <Purl mood="happy" className="me-face" />
        <div className="me-main">
          <p>
            Signed in with <b>{identity.label}</b>
          </p>
          <h1>{shortAddress(identity.address)}</h1>
          <code>{identity.address}</code>
          <div className="me-actions">
            <CopyButton text={identity.address} label="Copy address" className="act main" />
            <a className="act" href={explorerAddress(identity.address)} target="_blank" rel="noreferrer">
              View on Explorer <Icon name="external" size={15} />
            </a>
            <button className="act" onClick={onDisconnect}>
              <Icon name="logout" size={16} /> Disconnect
            </button>
          </div>
        </div>
        <span className="me-net">Solana {cluster}</span>
      </section>

      <div className="you-board">
        <section className="slate">
          <div className="section-head">
            <h2>Your money</h2>
            {deployment?.mockUsdtMint ? (
              <Choice
                options={[
                  { value: "usdc" as const, label: "USDC" },
                  { value: "usdt" as const, label: "USDT" },
                ]}
                value={coin}
                onChange={onCoin}
              />
            ) : null}
          </div>
          <p className="day-total">
            {money(total)} <small>{mint.label}</small>
          </p>
          <div className="split-bar" aria-hidden>
            {parts.map((part) => (part.units > 0n ? <i key={part.tone} className={part.tone} style={{ flexGrow: Number(part.units) }} /> : null))}
          </div>
          <ul className="parts">
            {parts.map((part) => (
              <li key={part.tone}>
                <i className={part.tone} />
                <div>
                  <span>{part.name}</span>
                  <strong>{money(part.units)}</strong>
                </div>
                <button className="small" disabled={part.off} onClick={part.run}>
                  {part.action}
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="slate">
          <div className="section-head">
            <h2>Who can spend</h2>
            <span className="muted small">{active.length === 1 ? "1 session" : `${active.length} sessions`}</span>
          </div>
          <p className="day-total">
            {money(exposure)} <small>{mint.label} at most</small>
          </p>
          {active.length === 0 ? (
            <div className="quiet-state">
              <span className="quiet-lock">
                <Icon name="shield" size={34} />
              </span>
              <strong>Nobody but you</strong>
              <p className="muted small">No session is open, so nothing can be charged to your vault.</p>
              <button className="small" onClick={() => go("sessions")}>
                Open a session
              </button>
            </div>
          ) : (
            <ul className="spenders">
              {active.slice(0, 4).map((session) => (
                <li key={session.address}>
                  <button onClick={() => go("sessions")}>
                    <span>
                      <strong>Session #{String(session.data.sessionId)}</strong>
                      <small>{timeLeft(session.data.expiresAt)}</small>
                    </span>
                    <b>{money(session.data.reservedAmount)}</b>
                    <Icon name="next" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="slate">
          <div className="section-head">
            <h2>Connections</h2>
            <button className="small" disabled={checking} onClick={check}>
              <Icon name="refresh" size={15} /> {checking ? "Checking…" : "Check again"}
            </button>
          </div>
          <ul className="links">
            <Link icon="shield" title="Relayer" note={relayer ? `Serving models as ${shortAddress(relayer)}` : "Offline. Chat and new keys need it; your vault does not."}>
              <span className={relayer ? "status live" : "status warn"}>{relayer ? "Online" : "Offline"}</span>
            </Link>
            <Link icon="send" title={`${formatUnits(vault.sol, 9, 4)} SOL`} note={lowSol ? "Running low. Every signature needs a little." : "Enough for network fees."}>
              {lowSol && faucets ? (
                <a className="pill-link" href={faucets.sol} target="_blank" rel="noreferrer">
                  Get SOL <Icon name="external" size={13} />
                </a>
              ) : (
                <span className={lowSol ? "status warn" : "status live"}>{lowSol ? "Low" : "Ready"}</span>
              )}
            </Link>
            <Link icon="key" title="Keys in this browser" note={keys === 0 ? "None for an open session." : "Anyone using this browser can spend with them."}>
              <button className="small" onClick={() => go("keys")}>
                {keys === 0 ? "Create" : `See ${keys}`}
              </button>
            </Link>
            <Link icon="wallet" title="Klyro top-ups" note={klyroApp ? "Pay with your Klyro wallet." : "Open when Paymesh is on mainnet."}>
              <span className={klyroApp ? "status live" : "status off"}>{klyroApp ? "On" : "Off"}</span>
            </Link>
          </ul>
        </section>
      </div>
      {transfer ? <TransferModal app={app} initial={transfer} onClose={() => setTransfer(null)} /> : null}
    </div>
  );
}
