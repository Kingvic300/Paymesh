import { useConnect, useWallets, WalletReadyGate } from "@solana/kit-plugin-wallet/react";
import { useRef, useState } from "react";

import { cluster, klyroAppId } from "../config";
import { errorMessage } from "../format";
import { connectKlyro, demoIdentity, type Identity, newDemoSecretKey, parseKeypairFile, walletClient } from "../identity";
import { gsap, MOTION_OK, useGSAP } from "../motion";
import { Purl } from "../landing/Art";
import { ThemeToggle } from "./ThemeToggle";
import { MeshLand } from "../landing/MeshLand";
import { Brand } from "./Brand";
import { Icon, Logo } from "./icons";

function WalletList() {
  const wallets = useWallets(walletClient);
  const { dispatch: connect, error, isRunning } = useConnect(walletClient);
  if (wallets.length === 0) {
    return (
      <p className="no-wallet">
        No Solana wallet found in this browser. Install <a href="https://phantom.com" target="_blank" rel="noreferrer">Phantom</a>,{" "}
        <a href="https://solflare.com" target="_blank" rel="noreferrer">Solflare</a> or{" "}
        <a href="https://backpack.app" target="_blank" rel="noreferrer">Backpack</a>, then reload.
      </p>
    );
  }
  return (
    <div className="wallet-list">
      {wallets.map((wallet) => (
        <button key={wallet.name} className="wallet-option" disabled={isRunning} onClick={() => connect(wallet)}>
          {wallet.icon ? <img src={wallet.icon} alt="" width={26} height={26} /> : <Icon name="wallet" />}
          <span>{wallet.name}</span>
          <em>
            Connect <Icon name="arrow" size={15} />
          </em>
        </button>
      ))}
      {error ? <p className="error-text small">{errorMessage(error)}</p> : null}
    </div>
  );
}

function KlyroButton({ appId, onIdentity }: { appId: string; onIdentity: (identity: Identity) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="klyro-start">
      <button
        className="wallet-option"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          connectKlyro(appId)
            .then(onIdentity, (reason) => setError(errorMessage(reason)))
            .finally(() => setBusy(false));
        }}
      >
        <Brand name="klyro" size={26} />
        <span>
          Continue with Klyro
          <small>No wallet needed</small>
        </span>
        <em>
          {busy ? "Waiting…" : "Continue"} <Icon name="arrow" size={15} />
        </em>
      </button>
      {error ? <p className="error-text small">{error}</p> : null}
      <p className="or">or use a Solana wallet</p>
    </div>
  );
}

const BUDGETS = [
  { brand: "opencode", name: "OpenCode", cap: "$20 cap", left: "$14.60", pct: 73 },
  { brand: "cline", name: "Cline", cap: "$5 cap", left: "$3.20", pct: 64 },
  { brand: "cursor", name: "Cursor", cap: "$10 cap", left: "$10.00", pct: 100 },
  { brand: "continue", name: "Continue", cap: "$8 cap", left: "$2.40", pct: 30 },
] as const;

/** A tool wired to the vault card. The wire runs towards the card, which sits on the other side of `side`. */
function Wired({ budget, side }: { budget: (typeof BUDGETS)[number]; side: "left" | "right" }) {
  return (
    <div className={`wired ${side}`}>
      <div className="budget">
        <span className="budget-ring" style={{ background: `conic-gradient(#fff ${budget.pct}%, rgb(255 255 255 / .28) 0)` }}>
          <i>
            <Brand name={budget.brand} size={20} />
          </i>
        </span>
        <span>
          <b>{budget.name}</b>
          <small>{budget.cap}</small>
        </span>
        <span className="budget-left">
          <b>{budget.left}</b>
          <small>left</small>
        </span>
      </div>
      <span className="wire">
        <i />
      </span>
    </div>
  );
}

export function Connect({ onIdentity }: { onIdentity: (identity: Identity) => void }) {
  const root = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      gsap.matchMedia().add(MOTION_OK, () => {
        gsap
          .timeline()
          .from(".connect-top", { y: -24, autoAlpha: 0 })
          .from(".connect h1, .connect-lede", { y: 40, autoAlpha: 0, stagger: 0.1 }, "-=0.4")
          .from(".connect-card", { y: 90, autoAlpha: 0, duration: 0.8, clearProps: "all" }, "-=0.4")
          .from(".connect-face", { y: 110, duration: 0.8, ease: "back.out(1.6)" }, "-=0.3")
          .from(".wire", { scaleX: 0, transformOrigin: (_, wire: HTMLElement) => (wire.closest(".left") ? "100% 50%" : "0% 50%"), stagger: 0.08 }, "-=0.6")
          .from(".budget", { scale: 0.6, autoAlpha: 0, stagger: 0.08, ease: "back.out(1.7)" }, "-=0.6");
        gsap.to(".budget", { y: (index) => (index % 2 ? 7 : -7), duration: 2.8, ease: "sine.inOut", repeat: -1, yoyo: true });
        // Budget goes out to the tools on one side, and what is left comes back on the other.
        gsap.utils.toArray<HTMLElement>(".wire i", root.current).forEach((dot, index) => {
          const length = () => dot.parentElement!.clientWidth;
          gsap
            .timeline({ repeat: -1, repeatRefresh: true, repeatDelay: 1.2, delay: 1.8 + index * 0.55 })
            .fromTo(dot, { x: 0, opacity: 0 }, { x: length, duration: 1.5, ease: "power1.inOut" })
            .to(dot, { opacity: 1, duration: 0.2 }, 0)
            .to(dot, { opacity: 0, duration: 0.2 }, 1.3);
        });
      });
    },
    { scope: root },
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function useFile(file: File) {
    try {
      onIdentity(await demoIdentity(parseKeypairFile(await file.text()), true));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="connect" ref={root}>
      <MeshLand horizon={0.48} />
      <header className="connect-top">
        <a className="connect-brand" href="#">
          <Logo size={26} /> Paymesh
        </a>
        <div className="connect-tools">
          <span className="connect-net">Solana {cluster}</span>
          <ThemeToggle />
        </div>
      </header>
      <h1>
        Decide what your
        <br /> tools can spend.
      </h1>
      <p className="connect-lede">Each tool gets a cap that Solana holds. What it doesn’t spend goes back to you.</p>
      <div className="connect-scene">
        <div className="connect-side" aria-hidden>
          <Wired budget={BUDGETS[0]} side="left" />
          <Wired budget={BUDGETS[1]} side="left" />
        </div>
        <section className="connect-card">
          <Purl holdsKey className="connect-face" />
          <h2>Open your vault</h2>
          <p className="muted">Pick a wallet set to {cluster}. Nothing moves until you sign.</p>
          {klyroAppId ? <KlyroButton appId={klyroAppId} onIdentity={onIdentity} /> : null}
        <WalletReadyGate client={walletClient} fallback={<p className="muted">Looking for wallets…</p>}>
          <WalletList />
        </WalletReadyGate>

        {cluster === "localnet" ? (
          <>
            <div className="divider">
              <span>or, for local development</span>
            </div>
            <div className="demo-actions">
              <button className="block" onClick={() => fileInput.current?.click()}>
                Use a keypair file
              </button>
              <button className="ghost block" onClick={async () => onIdentity(await demoIdentity(await newDemoSecretKey(), true))}>
                Generate a throwaway wallet
              </button>
            </div>
            <p className="hint">Local chain only. The key is kept in this browser, so never use one that holds real funds.</p>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void useFile(file);
              }}
            />
            {error ? <p className="error-text small">{error}</p> : null}
          </>
        ) : null}
        </section>
        <div className="connect-side" aria-hidden>
          <Wired budget={BUDGETS[2]} side="right" />
          <Wired budget={BUDGETS[3]} side="right" />
        </div>
      </div>
    </div>
  );
}
