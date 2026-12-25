import { address } from "@solana/kit";
import { useConnectedWallet, useDisconnect, useWalletStatus } from "@solana/kit-plugin-wallet/react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { listSessions, loadMint, type MintInfo, readVault, type SessionView, type VaultView } from "./chain";
import { Connect } from "./components/Connect";
import { ThemeToggle } from "./components/ThemeToggle";
import { Icon, type IconName, Logo } from "./components/icons";
import { PageSkeleton } from "./components/Skeleton";
import { Toasts, useToasts } from "./components/ui";
import { cluster, deployment, klyroAppId, relayerUrl } from "./config";
import { type AppData, isActive, type View } from "./context";
import { errorMessage, isBusy, syncChainClock } from "./format";
import { demoIdentity, forgetDemoKey, forgetKlyro, type Identity, storedDemoKey, storedKlyro, walletClient, walletIdentity } from "./identity";
import { health, type Health } from "./relayer";
import { noteSessions } from "./session-log";
import { gsap, MOTION_OK, useGSAP } from "./motion";
import "./app.css";
import { Activity } from "./views/Activity";
import { Keys } from "./views/Keys";
import { Overview } from "./views/Overview";
import { Playground } from "./views/Playground";
import { NewSessionModal, Sessions } from "./views/Sessions";
import { You } from "./views/You";

const REFRESH_MS = 12_000;
/** Longest wait between tries while Solana's server is turning us away. */
const MAX_WAIT_MS = 60_000;
/** Sessions are listed again when the vault changes, and this often in case something was missed. */
const SESSIONS_MS = 90_000;

const NAV: { view: View; label: string; icon: IconName }[] = [
  { view: "overview", label: "Home", icon: "home" },
  { view: "activity", label: "Activity", icon: "list" },
  { view: "sessions", label: "Sessions", icon: "sessions" },
  { view: "keys", label: "Keys", icon: "key" },
  { view: "playground", label: "Chat", icon: "chat" },
  { view: "you", label: "You", icon: "user" },
];

function viewFromHash(): View {
  const name = window.location.hash.replace(/^#\/?/, "");
  return NAV.some((item) => item.view === name) ? (name as View) : "overview";
}

function useView(): [View, (view: View) => void] {
  const [view, setView] = useState<View>(viewFromHash);
  useEffect(() => {
    const onHash = () => setView(viewFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((next: View) => {
    window.location.hash = `/${next}`;
    window.scrollTo({ top: 0 });
  }, []);
  return [view, go];
}

const ENTER =
  ".page-head, .vault, .slate, .stack > *, .steps > li, .month, .me, .facts, .tank, .tank-add, .scene, .pass, .playground-grid > *";

export function App() {
  const connected = useConnectedWallet(walletClient);
  const wallet = useWalletStatus(walletClient);
  const { dispatch: disconnectWallet } = useDisconnect(walletClient);
  const { toasts, notify, dismiss } = useToasts();
  const [view, go] = useView();
  // Klyro or the local demo wallet: anyone who is not a wallet in this browser.
  const [guest, setGuest] = useState<Identity | null>(() => (klyroAppId ? storedKlyro(klyroAppId) : null));
  const [relayer, setRelayer] = useState<Health | null>(null);
  // Devnet users can get USDC from Circle's faucet, while mock USDT exists only on the local chain.
  const [mintChoice, setMintChoice] = useState<"usdt" | "usdc">(cluster === "localnet" && deployment?.mockUsdtMint ? "usdt" : "usdc");
  const [mint, setMint] = useState<MintInfo | null>(null);
  const [vault, setVault] = useState<VaultView | null>(null);
  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [opening, setOpening] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);

  // Restore a demo wallet kept from an earlier visit (local chain only).
  useEffect(() => {
    const stored = cluster === "localnet" ? storedDemoKey() : null;
    if (stored) void demoIdentity(stored, false).then(setGuest).catch(() => forgetDemoKey());
  }, []);

  const identity: Identity | null = useMemo(() => {
    if (guest) return guest;
    if (connected?.signer) return walletIdentity(address(connected.account.address), connected.wallet.name, connected.signer);
    return null;
  }, [guest, connected]);

  const cache = useMemo(() => new Map<string, unknown>(), [identity?.address]);

  useEffect(() => {
    if (!deployment) return;
    const mintAddress = mintChoice === "usdt" ? deployment.mockUsdtMint : deployment.usdcMint;
    if (!mintAddress) return;
    setMint(null);
    setVault(null);
    let retry = 0;
    let stopped = false;
    const load = (tries: number) =>
      loadMint(mintAddress, mintChoice.toUpperCase())
        .then((info) => {
          if (stopped) return;
          setMint(info);
          setLoadError(null);
          setFailures(0);
        })
        .catch((error) => {
          if (stopped) return;
          if (!isBusy(error)) return setLoadError(errorMessage(error));
          setFailures(tries + 1);
          retry = window.setTimeout(() => void load(tries + 1), Math.min(MAX_WAIT_MS, 3_000 * 2 ** tries));
        });
    void load(0);
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  }, [mintChoice]);

  const latest = useRef(0);
  const listed = useRef({ mark: "", at: 0 });
  /** False when Solana's server turned us away. The last known numbers stay on screen. */
  const load = useCallback(async (): Promise<boolean> => {
    const turn = ++latest.current;
    health()
      .then(setRelayer)
      .catch(() => setRelayer(null));
    if (!identity || !mint) return true;
    try {
      const { vault: view, chainTime } = await readVault(identity.address, mint);
      // Listing sessions is the request public servers limit hardest. Opening or closing one always moves these.
      const mark = [view.key, view.sessionCounter, view.reserved].join();
      const stale = mark !== listed.current.mark || Date.now() - listed.current.at > SESSIONS_MS;
      const list = !view.exists ? [] : stale ? await listSessions(view.key) : null;
      if (turn !== latest.current) return true;
      if (list) listed.current = { mark, at: Date.now() };
      syncChainClock(chainTime);
      // Set together so no page ever renders a vault without its sessions.
      if (list) {
        setSessions(list);
        noteSessions(identity.address, list);
      }
      setVault(view);
      setLoadError(null);
      setFailures(0);
      return true;
    } catch (error) {
      if (turn !== latest.current) return true;
      if (!isBusy(error)) {
        setLoadError(errorMessage(error));
        return true;
      }
      setFailures((count) => count + 1);
      return false;
    }
  }, [identity, mint]);
  const refresh = useCallback(async () => void (await load()), [load]);

  useEffect(() => {
    listed.current = { mark: "", at: 0 };
    let timer = 0;
    let missed = 0;
    let stopped = false;
    // One request at a time, further apart each time the server says no. Hidden tabs ask for nothing.
    const next = async () => {
      if (document.hidden) return;
      const answered = await load();
      if (stopped) return;
      missed = answered ? 0 : missed + 1;
      clearTimeout(timer);
      timer = window.setTimeout(() => void next(), missed ? Math.min(MAX_WAIT_MS, 4_000 * 2 ** missed) : REFRESH_MS);
    };
    const onShow = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      void next();
    };
    void next();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [load]);

  function disconnect() {
    if (guest) {
      forgetDemoKey();
      forgetKlyro();
      setGuest(null);
    } else {
      disconnectWallet();
    }
    setVault(null);
    setSessions([]);
  }

  const stage = useRef<HTMLElement>(null);
  const ready = Boolean(identity && mint && vault);
  useGSAP(
    () => {
      if (!ready) return;
      gsap.matchMedia().add(MOTION_OK, () => {
        // Whatever the page holds rises into place. clearProps matters: a leftover transform would trap fixed sheets.
        gsap.from(gsap.utils.toArray<HTMLElement>(ENTER, stage.current), { y: 22, autoAlpha: 0, duration: 0.5, stagger: { amount: 0.3 }, clearProps: "all" });
        const face = stage.current?.querySelector(".vault-face, .me-face, .scene-face");
        if (face) gsap.from(face, { y: 60, duration: 0.8, delay: 0.35, ease: "back.out(1.7)", clearProps: "all" });
      });
    },
    { scope: stage, dependencies: [view, ready], revertOnUpdate: true },
  );

  if (!deployment || !relayerUrl) {
    return (
      <div className="app center-screen">
        <div className="panel">
          <h2>Paymesh is not available</h2>
          <p className="muted">
            This site is missing its {deployment ? "relayer address" : `${cluster} deployment`}. Please try again later.
          </p>
        </div>
      </div>
    );
  }

  // Saved wallets are still being read: too short for a screen of its own.
  if (!identity && wallet === "pending") return <div className="app" />;

  // While a saved wallet reconnects, the shell below shows skeletons instead of asking to connect again.
  if (!identity && wallet !== "reconnecting") {
    return (
      <div className="app">
        <Connect onIdentity={setGuest} />
        <Toasts toasts={toasts} dismiss={dismiss} />
      </div>
    );
  }

  const app: AppData | null =
    identity && mint && vault
      ? {
          identity,
          mint,
          vault,
          sessions,
          relayer: relayer ? address(relayer.relayer) : null,
          testReplies: relayer?.providers.length === 0,
          serves: (alias) => relayer?.models?.includes(alias) ?? true,
          can: (alias, skill) => relayer?.[skill]?.includes(alias) ?? false,
          klyroApp: relayer?.klyro_app ?? null,
          refresh,
          notify,
          go,
          cache,
        }
      : null;
  const activeCount = sessions.filter(isActive).length;

  return (
    <div className="app shell">
      <aside className="rail">
        <a className="rail-brand" href="#" aria-label="Paymesh home page">
          <Logo size={34} />
        </a>
        <button className="rail-new" onClick={() => setOpening(true)} disabled={!app} aria-label="New session" title="New session">
          <Icon name="plus" size={24} />
        </button>
        <nav className="rail-nav" aria-label="App" style={{ "--at": NAV.findIndex((item) => item.view === view) } as CSSProperties}>
          {NAV.map((item) => (
            <a key={item.view} href={`#/${item.view}`} aria-current={view === item.view ? "page" : undefined}>
              <Icon name={item.icon} size={21} />
              {item.label}
              {item.view === "sessions" && activeCount > 0 ? <span className="rail-badge">{activeCount}</span> : null}
            </a>
          ))}
        </nav>
        <ThemeToggle />
      </aside>
      {view === "playground" ? null : <ThemeToggle className="corner" />}

      <main ref={stage} className={view === "playground" ? "content full" : "content"}>
        {loadError ? (
          <div className="banner bad" role="alert">
            {loadError}
          </div>
        ) : null}
        {!app ? (
          loadError ? null : (
            <PageSkeleton view={view} />
          )
        ) : view === "activity" ? (
          <Activity app={app} />
        ) : view === "sessions" ? (
          <Sessions app={app} />
        ) : view === "keys" ? (
          <Keys app={app} />
        ) : view === "playground" ? (
          <Playground app={app} />
        ) : view === "you" ? (
          <You app={app} coin={mintChoice} onCoin={setMintChoice} onDisconnect={disconnect} />
        ) : (
          <Overview app={app} />
        )}
        {app && opening ? <NewSessionModal app={app} onClose={() => setOpening(false)} /> : null}
      </main>
      {failures > 1 ? (
        <p className="busy-note" role="status">
          <span className="spinner" /> {vault ? "Solana is busy. Showing your last balance and trying again." : "Solana is busy. Still trying."}
        </p>
      ) : null}
      <Toasts toasts={toasts} dismiss={dismiss} />
    </div>
  );
}
