import { type ReactNode, useEffect, useRef, useState } from "react";

import devnet from "../../../deployments/devnet.json";
import { Brand, brandOf } from "../components/Brand";
import { Icon, type IconName, Logo } from "../components/icons";
import { ThemeToggle } from "../components/ThemeToggle";
import { gsap, MOTION_OK, useGSAP } from "../motion";
import { BudgetCard, Purl, Plane, Spark, Till } from "./Art";
import { How } from "./How";
import { MeshLand } from "./MeshLand";
import { Settle } from "./Settle";
import { useLandingMotion } from "./useLandingMotion";
import {
  ActivityPhone,
  KeysPhone,
  ReceiptPhone,
  ReclaimPhone,
  VaultPhone,
} from "./Phones";
import "./landing.css";

const APP = "#/overview";

type MenuItem = { href: string; icon: IconName; title: string; text: string };
type Menu = { label: string; items: MenuItem[]; feature?: { tag: string; title: string; text: string; href: string; art: ReactNode } };

const MENUS: Menu[] = [
  {
    label: "Product",
    items: [
      { href: "#how", icon: "key", title: "Keys with caps", text: "A cap on everything that spends" },
      { href: "#try", icon: "check", title: "Settlement", text: "Pay for the tokens you used" },
      { href: "#security", icon: "shield", title: "Your own vault", text: "Only your wallet can empty it" },
      { href: "#receipts", icon: "list", title: "Receipts", text: "The tokens behind each charge" },
      { href: "#reclaim", icon: "undo", title: "Reclaim", text: "Take back an expired session" },
      { href: "#help", icon: "wallet", title: "Pay with Klyro", text: "Opens with mainnet" },
    ],
    feature: { tag: "The main idea", title: "Give out a key, not your wallet", text: "Each key has its own cap.", href: "#how", art: <BudgetCard /> },
  },
  {
    label: "Tools",
    items: [
      { href: "#tools", icon: "code", title: "OpenCode", text: "Download a ready-made config" },
      { href: "#tools", icon: "chat", title: "Cline, Cursor, Continue", text: "Paste a base URL and key" },
      { href: "#tools", icon: "list", title: "Models and rates", text: "Prices stored on Solana" },
      { href: "#/playground", icon: "spark", title: "Playground", text: "Chat with a model in the app" },
    ],
    feature: { tag: "Free to try", title: "Test it with devnet money", text: "No card, no sign-up form.", href: "#/overview", art: <Till /> },
  },
  {
    label: "Developers",
    items: [
      { href: "#developers", icon: "code", title: "OpenAI-compatible API", text: "Change the base URL and the key" },
      { href: "#developers", icon: "list", title: "Cost in every reply", text: "Charge and remaining, as headers" },
      { href: "#developers", icon: "arrow", title: "Command line", text: "Vaults, sessions and keys with br" },
      { href: "#security", icon: "shield", title: "What the program enforces", text: "Caps, rates and withdrawals" },
    ],
  },
];

function Arrow() {
  return (
    <span className="o">
      <Icon name="arrow" size={16} />
    </span>
  );
}

function Nav() {
  const [island, setIsland] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const bar = useRef<HTMLElement>(null);
  const closing = useRef(0);
  const wasOpen = useRef(false);
  const menu = MENUS.find((entry) => entry.label === open);

  useEffect(() => {
    const onScroll = () => setIsland(window.scrollY > 40);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(null);
      setSheet(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (!bar.current?.contains(event.target as Node)) setOpen(null);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      clearTimeout(closing.current);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  useEffect(() => {
    document.body.style.overflow = sheet ? "hidden" : "";
    return () => void (document.body.style.overflow = "");
  }, [sheet]);

  useGSAP(
    () => {
      const switching = wasOpen.current;
      wasOpen.current = open !== null;
      if (!open) return;
      const media = gsap.matchMedia(bar);
      media.add(MOTION_OK, () => {
        if (!switching) gsap.from(".mega", { y: -10, scale: 0.97, autoAlpha: 0, transformOrigin: "50% 0%", duration: 0.32, clearProps: "all" });
        gsap.from(".mega-item", { y: 10, autoAlpha: 0, duration: 0.35, stagger: 0.03, clearProps: "all" });
        gsap.from(".mega-art", { y: 46, rotation: 10, duration: 0.6, ease: "back.out(1.6)" });
      });
      return () => media.revert();
    },
    { scope: bar, dependencies: [open], revertOnUpdate: true },
  );

  const show = (label: string | null) => {
    clearTimeout(closing.current);
    setOpen(label);
  };
  // A short grace period, so crossing the gap between the bar and the panel does not close it.
  const leave = () => {
    clearTimeout(closing.current);
    closing.current = window.setTimeout(() => setOpen(null), 160);
  };

  return (
    <>
      <header ref={bar} className={`l-nav ${island || sheet ? "island" : ""}`}>
        <div className="l-nav-in">
          <a className="l-brand" href="#top" onClick={() => setSheet(false)}>
            <Logo size={26} /> Paymesh
          </a>
          <nav className="l-pill" aria-label="Main" onPointerEnter={() => clearTimeout(closing.current)} onPointerLeave={(event) => event.pointerType === "mouse" && leave()}>
            {MENUS.map((entry) => (
              <button
                key={entry.label}
                aria-expanded={open === entry.label}
                onPointerEnter={(event) => event.pointerType === "mouse" && show(entry.label)}
                onClick={(event) => show((event.nativeEvent as PointerEvent).pointerType !== "mouse" && open === entry.label ? null : entry.label)}
              >
                {entry.label} <Icon name="next" size={13} />
              </button>
            ))}
            <a href="#help" onPointerEnter={() => show(null)}>
              Help
            </a>
            {menu ? (
              <div className="mega-wrap">
                <div className={menu.feature ? "mega" : "mega slim"} key={menu.label}>
                  <div className={menu.items.length > 4 ? "mega-items two" : "mega-items"}>
                    {menu.items.map((item) => (
                      <a key={item.title} className="mega-item" href={item.href} onClick={() => show(null)}>
                        <span className="mega-icon">
                          <Icon name={item.icon} />
                        </span>
                        <span>
                          <b>{item.title}</b>
                          <small>{item.text}</small>
                        </span>
                      </a>
                    ))}
                  </div>
                  {menu.feature ? (
                    <a className="mega-feature" href={menu.feature.href} onClick={() => show(null)}>
                      <small>{menu.feature.tag}</small>
                      <b>{menu.feature.title}</b>
                      <span>{menu.feature.text}</span>
                      <span className="mega-art">{menu.feature.art}</span>
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}
          </nav>
          <div className="l-nav-right">
            <ThemeToggle />
            <a className="btn btn-dark btn-sm" href={APP}>
              Open Paymesh <Arrow />
            </a>
            <button className="l-menu" aria-label={sheet ? "Close menu" : "Open menu"} aria-expanded={sheet} onClick={() => setSheet(!sheet)}>
              <Icon name={sheet ? "close" : "menu"} size={20} />
            </button>
          </div>
        </div>
      </header>
      {sheet ? (
        <div className="l-sheet">
          <nav aria-label="Menu">
            {SHEET_LINKS.map((link) => (
              <a key={link.href} href={link.href} onClick={() => setSheet(false)}>
                {link.label} <Icon name="next" size={20} />
              </a>
            ))}
            <div className="sheet-theme">
              Dark mode <ThemeToggle />
            </div>
          </nav>
          <a className="btn btn-dark" href={APP}>
            Open Paymesh <Arrow />
          </a>
        </div>
      ) : null}
    </>
  );
}

const SHEET_LINKS = [
  { href: "#how", label: "How it works" },
  { href: "#try", label: "Try a session" },
  { href: "#receipts", label: "Receipts" },
  { href: "#reclaim", label: "Reclaim" },
  { href: "#tools", label: "Tools and models" },
  { href: "#security", label: "Security" },
  { href: "#developers", label: "Developers" },
  { href: "#help", label: "Help" },
];

/** A floating hero object. It says what it stands for on hover, focus or tap. */
function Talk({ at, say, below = false, children }: { at: string; say: string; below?: boolean; children: ReactNode }) {
  return (
    <button type="button" className={`art ${at}`} aria-label={say}>
      <span className="art-in">{children}</span>
      <span className={below ? "say below" : "say"} aria-hidden>
        {say}
      </span>
    </button>
  );
}

function Hero() {
  return (
    <section className="hero" id="top">
      <MeshLand horizon={0.5} />
      <div className="hero-art">
        {Array.from({ length: 12 }, (_, index) => (
          <i key={index} className="trail" aria-hidden />
        ))}
        <Talk at="a2" below say="Unspent money flies back when a session settles.">
          <Plane />
        </Talk>
        <Talk at="a3" say="Hi, I’m Purl! I watch what your tools spend.">
          <Purl mood="happy" />
        </Talk>
        <Talk at="a6" below say="Set a cap. Solana rejects anything above it.">
          <BudgetCard />
        </Talk>
        <Spark color="#ffc93d" className="spark s1" />
        <Spark className="spark s2" />
        <Spark className="spark s3" />
      </div>
      <div className="hero-copy">
        <a className="news" href="#how">
          <span>Live</span> Running on Solana devnet <Icon name="arrow" size={14} />
        </a>
        <h1>
          <span className="line">
            <span>AI credits you</span>
          </span>
          <span className="line">
            <span>can take back.</span>
          </span>
        </h1>
        <p>Keep your USDC in a vault only you can withdraw from. Give each AI tool a key with a hard cap, and keep whatever it doesn’t spend.</p>
        <div className="ctas">
          <a className="btn btn-dark" href={APP}>
            Open Paymesh <Arrow />
          </a>
          <a className="btn btn-glass" href="#try">
            Try it here
          </a>
        </div>
      </div>
      <div className="stage">
        <div className="stage-tag t1">
          <Purl className="tag-face" />
          <span>
            <b>Cline’s budget</b>
            <small>$5.00 cap, $3.20 left</small>
          </span>
        </div>
        <div className="stage-tag t2">
          <span className="tag-icon">
            <Icon name="undo" size={16} />
          </span>
          <span>
            <b>Session settled</b>
            <small>$4.32 back in your vault</small>
          </span>
        </div>
        <KeysPhone className="dev-l" />
        <VaultPhone className="dev-c" />
        <ActivityPhone className="dev-r" />
      </div>
    </section>
  );
}

const PROOFS: { id: string; tone: string; title: string; text: string; phone: ReactNode }[] = [
  {
    id: "receipts",
    tone: "c-sky",
    title: "See the tokens behind every charge.",
    text: "The relayer sends raw token counts. The program multiplies them by the rate stored on Solana and rejects any charge above your cap.",
    phone: <ReceiptPhone />,
  },
  {
    id: "reclaim",
    tone: "c-pale",
    title: "Relayer gone? Take the money back yourself.",
    text: "If a session expires without being settled, you sign one transaction and the full reservation returns to your vault. Nobody has to approve it.",
    phone: <ReclaimPhone />,
  },
];

function Proofs() {
  return (
    <section className="sec wrap proofs">
      {PROOFS.map((proof) => (
        <article key={proof.id} id={proof.id} className={`proof ${proof.tone}`}>
          <div>
            <h2>{proof.title}</h2>
            <p>{proof.text}</p>
          </div>
          {proof.phone}
        </article>
      ))}
    </section>
  );
}

const TOOLS = [
  { name: "OpenCode", text: "Download a ready-made config" },
  { name: "Cline", text: "Paste a base URL and key" },
  { name: "Continue", text: "Paste a base URL and key" },
  { name: "Aider", text: "Paste a base URL and key" },
  { name: "Cursor", text: "Paste a base URL and key" },
  { name: "OpenAI SDKs", text: "Change two lines of code" },
];

const rate = (units: number) => `$${(units / 1_000_000).toFixed(2)}`;

function Tools() {
  const [tab, setTab] = useState<"tools" | "models">("tools");
  const grid = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useGSAP(
    () => {
      if (first.current) return void (first.current = false);
      gsap.matchMedia().add(MOTION_OK, () => {
        gsap.from(".tool", { y: 16, autoAlpha: 0, duration: 0.4, stagger: 0.03, clearProps: "all" });
      });
    },
    { scope: grid, dependencies: [tab] },
  );
  const items =
    tab === "tools"
      ? TOOLS
      : devnet.models.map((model) => ({
          name: model.alias,
          text: `${rate(model.promptRate)} in, ${rate(model.completionRate)} out, per million tokens`,
        }));
  return (
    <section className="sec wrap center" id="tools">
      <h2>Works with the tools you have.</h2>
      <p className="lede">Anything that speaks the OpenAI API can use a Paymesh key. Nothing to install.</p>
      <div className="seg">
        <button aria-pressed={tab === "tools"} onClick={() => setTab("tools")}>
          Tools
        </button>
        <button aria-pressed={tab === "models"} onClick={() => setTab("models")}>
          Models and rates
        </button>
      </div>
      <div className="tools" ref={grid}>
        {items.map((item) => (
          <div key={item.name} className="tool">
            <span>
              <Brand name={brandOf(item.name)!} size={24} />
            </span>
            <div>
              <b>{item.name}</b>
              <small>{item.text}</small>
            </div>
          </div>
        ))}
      </div>
      <p className="fine">Rates are stored on Solana. A price rise waits out a timelock before it applies.</p>
    </section>
  );
}

/** Live rates from the deployment, passing by under the hero. */
function Rates() {
  const row = devnet.models.map((model) => (
    <span key={model.alias}>
      <Brand name={brandOf(model.alias)!} />
      <b>{model.alias}</b> {rate(model.promptRate)} in, {rate(model.completionRate)} out
    </span>
  ));
  return (
    <div className="rates" aria-hidden>
      <div className="rates-track">
        {[0, 1, 2, 3].map((copy) => (
          <div key={copy}>{row}</div>
        ))}
      </div>
    </div>
  );
}

const GUARDS = [
  { title: "Withdrawals are yours", text: "Only the wallet that owns a vault can take money out of it." },
  { title: "Caps that hold", text: "The program rejects any charge above the session’s cap." },
  { title: "Priced on-chain", text: "The relayer reports tokens. It never sets an amount." },
  { title: "Billed once", text: "Settling a session closes it, so it can’t be charged again." },
];

function Security() {
  return (
    <section className="sec wrap" id="security">
      <div className="split flip">
        <div className="split-copy">
          <h2>Only you can empty your vault.</h2>
          <p className="lede">The rules live in a Solana program, so they hold even if our servers don’t.</p>
          <ul className="guards">
            {GUARDS.map((guard) => (
              <li key={guard.title}>
                <b>
                  <span>
                    <Icon name="check" size={13} />
                  </span>
                  {guard.title}
                </b>
                <p>{guard.text}</p>
              </li>
            ))}
          </ul>
        </div>
        <div className="visual orbit" aria-hidden>
          <i />
          <i />
          <Purl holdsKey className="orbit-face" />
          {(["opencode", "cline", "cursor", "aider", "continue"] as const).map((name, index) => (
            <span key={name} className={index < 2 ? "arm near" : "arm"} data-at={index < 2 ? index * 180 : (index - 2) * 120 + 40}>
              <b>
                <Brand name={name} size={30} />
              </b>
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

const EXTRAS: { icon: IconName; title: string; text: string }[] = [
  { icon: "clock", title: "Sessions that end", text: "Pick any length from one minute to seven days." },
  { icon: "key", title: "Revoke any key", text: "One signature and the key stops working." },
  { icon: "list", title: "Every request, listed", text: "Model, tokens and cost. Prompts are never stored." },
  { icon: "wallet", title: "USDC or USDT", text: "Each one gets its own vault." },
];

const SNIPPETS = {
  curl: `curl -i $PAYMESH_URL/v1/chat/completions \\
  -H "Authorization: Bearer $PAYMESH_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"deepseek-v3",
       "messages":[{"role":"user","content":"hello"}]}'

X-Paymesh-Charge: 654
X-Paymesh-Remaining: 4999346`,
  "OpenAI SDK": `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: \`\${process.env.PAYMESH_URL}/v1\`,
  apiKey: process.env.PAYMESH_KEY,
});

const reply = await client.chat.completions.create({
  model: "deepseek-v3",
  messages: [{ role: "user", content: "hello" }],
});`,
  Terminal: `pnpm br vault init
pnpm br vault deposit 10

pnpm br session open --cap 5 \\
  --model deepseek-v3 --hours 24

pnpm br key create --name opencode

pnpm br vault withdraw all`,
};

function Developers() {
  const [tab, setTab] = useState<keyof typeof SNIPPETS>("curl");
  const code = useRef<HTMLPreElement>(null);
  useGSAP(
    () => {
      gsap.matchMedia().add(MOTION_OK, () => {
        // Prints line by line when it comes into view, and again for every tab.
        gsap.from(code.current!.children, { x: -14, autoAlpha: 0, duration: 0.3, stagger: 0.07, clearProps: "all", scrollTrigger: { trigger: code.current, start: "top 85%" } });
      });
    },
    { scope: code, dependencies: [tab], revertOnUpdate: true },
  );
  return (
    <section className="slab">
      <div className="wrap">
        <div className="dev" id="developers">
          <div>
            <h2>Two lines to switch. The cost in every reply.</h2>
            <p className="lede">Streaming and tool calls pass straight through. Response headers say what a request cost and what the session has left.</p>
            <div className="ctas">
              <a className="btn btn-blue" href="#/keys">
                Get an API key <Arrow />
              </a>
              <a className="btn btn-line" href="#/playground">
                Try the playground
              </a>
            </div>
          </div>
          <div className="code">
            <div className="code-tabs">
              {(Object.keys(SNIPPETS) as (keyof typeof SNIPPETS)[]).map((name) => (
                <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
                  {name}
                </button>
              ))}
            </div>
            <pre tabIndex={0} ref={code}>
              {SNIPPETS[tab].split("\n").map((line, index) => (
                <span key={index}>{line || " "}</span>
              ))}
            </pre>
          </div>
        </div>
        <ul className="extras">
          {EXTRAS.map((extra) => (
            <li key={extra.title}>
              <Icon name={extra.icon} size={22} />
              <b>{extra.title}</b>
              <p>{extra.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const FAQ = [
  {
    q: "What is Paymesh?",
    a: "A way to pay for AI models with USDC or USDT without handing over the money first. You lock a budget, a tool spends from it through an API key, and the rest returns to your vault.",
  },
  {
    q: "Where is my money kept?",
    a: "In a vault account owned by the Paymesh program on Solana. Only your wallet can withdraw from it. The relayer that serves the models can charge a session, up to its cap, and nothing else.",
  },
  {
    q: "What do I have to trust?",
    a: "The relayer counts the tokens and picks the model that answers, and neither is checked on-chain. If it lied, the most it could take is the cap of a session you opened with it.",
  },
  {
    q: "What does it cost?",
    a: "The on-chain rate for the tokens you use, plus Solana’s network fees when you deposit, open a session or withdraw. Paymesh doesn’t take a cut of settlements today.",
  },
  {
    q: "Can I use real money?",
    a: "Not yet. Paymesh runs on Solana devnet with test USDC. Topping up with a Klyro wallet is built and will open with mainnet.",
  },
  {
    q: "What if a session is never settled?",
    a: "Wait for it to expire, then press Reclaim. The full reservation goes back to your vault.",
  },
];

function Help() {
  return (
    <section className="sec wrap help" id="help">
      <div>
        <h2>Questions, answered.</h2>
        <div className="ask">
          <Purl mood="happy" className="ask-face" />
          <div>
            <b>The quickest answer</b>
            <span>
              <a href={APP}>Open Paymesh</a> and try it.
            </span>
          </div>
        </div>
      </div>
      <div className="faq">
        {FAQ.map((entry, index) => (
          <details key={entry.q} open={index === 0}>
            <summary>
              {entry.q}
              <span>
                <Icon name="plus" size={16} />
              </span>
            </summary>
            <p>{entry.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Finale() {
  return (
    <section className="finale">
      <MeshLand horizon={0.56} coins="sides" />
      <Purl mood="happy" className="finale-face" />
      <h2>Your money, on a leash you hold.</h2>
      <p>Runs on Solana devnet today, so you can try all of it with test USDC.</p>
      <div className="ctas">
        <a className="btn btn-dark" href={APP}>
          Open Paymesh <Arrow />
        </a>
        <a className="btn btn-glass" href="#developers">
          Read the API
        </a>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="foot">
      <div className="wrap">
        <div className="foot-top">
          <div>
            <a className="l-brand" href="#top">
              <Logo size={26} /> Paymesh
            </a>
            <p>AI credits you can take back. A vault only you can withdraw from, with a cap on every key.</p>
          </div>
          {MENUS.map((menu) => (
            <nav key={menu.label} aria-label={menu.label}>
              <small>{menu.label}</small>
              {menu.items.map((item) => (
                <a key={item.title} href={item.href}>
                  {item.title}
                </a>
              ))}
            </nav>
          ))}
          <nav aria-label="App">
            <small>App</small>
            <a href={APP}>Open Paymesh</a>
            <a href="#/keys">API keys</a>
            <a href="#/playground">Playground</a>
            <a href="#help">Help</a>
          </nav>
        </div>
        <div className="foot-end">
          <span>© 2026 Paymesh</span>
          <span>Built on Solana</span>
        </div>
      </div>
    </footer>
  );
}

export function Landing() {
  const root = useRef<HTMLDivElement>(null);
  useLandingMotion(root);
  return (
    <div className="landing" ref={root}>
      <Nav />
      <main>
        <Hero />
        <Rates />
        <How />
        <Settle />
        <Proofs />
        <Tools />
        <Security />
        <Developers />
        <Help />
        <Finale />
      </main>
      <Footer />
    </div>
  );
}
