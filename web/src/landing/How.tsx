import { useRef, useState } from "react";

import { Brand } from "../components/Brand";
import { Icon } from "../components/icons";
import { Water } from "../components/Water";
import { gsap, MOTION_OK, ScrollTrigger, useGSAP } from "../motion";
import { Coin, Purl } from "./Art";

type Purse = "wallet" | "vault" | "session" | "provider";
type Step = {
  title: string;
  text: string;
  money: Record<Purse, number>;
  /** What moves when the story reaches this step. */
  moves: { from: string; to: string; what: "coin" | "key" | "reply"; count: number }[];
  session: string;
};

const CAP = 5;
const STEPS: Step[] = [
  {
    title: "You start with $50.",
    text: "It’s USDC in your own wallet. Paymesh has none of it yet.",
    money: { wallet: 50, vault: 0, session: 0, provider: 0 },
    moves: [],
    session: "Nothing open",
  },
  {
    title: "Move it into your vault.",
    text: "The vault is a Solana account that belongs to you. Only your wallet can withdraw from it, on any day you like.",
    money: { wallet: 0, vault: 50, session: 0, provider: 0 },
    moves: [{ from: "wallet", to: "vault", what: "coin", count: 6 }],
    session: "Nothing open",
  },
  {
    title: "Lock $5 for one tool.",
    text: "That’s a session. You pick the cap, the models and the end date. The other $45 stays out of reach.",
    money: { wallet: 0, vault: 45, session: 5, provider: 0 },
    moves: [{ from: "vault", to: "session", what: "coin", count: 3 }],
    session: "Ends in 24 hours",
  },
  {
    title: "Give OpenCode the key.",
    text: "The key opens that session and nothing else. If it leaks, the most anyone can spend is what’s left of the $5.",
    money: { wallet: 0, vault: 45, session: 5, provider: 0 },
    moves: [{ from: "session", to: "tool", what: "key", count: 1 }],
    session: "OpenCode has the key",
  },
  {
    title: "It works. The level drops.",
    text: "Each reply counts its tokens against the cap, at a rate stored on Solana. No tokens, no charge.",
    money: { wallet: 0, vault: 45, session: 4.32, provider: 0 },
    moves: [{ from: "provider", to: "tool", what: "reply", count: 5 }],
    session: "$0.68 used so far",
  },
  {
    title: "Settle, and $4.32 comes home.",
    text: "One transaction pays the provider for what you used and returns the rest. You have $49.32, not $45 and an expired credit.",
    money: { wallet: 0, vault: 49.32, session: 0, provider: 0.68 },
    moves: [
      { from: "session", to: "vault", what: "coin", count: 4 },
      { from: "session", to: "provider", what: "coin", count: 1 },
    ],
    session: "Settled",
  },
];

const PURSES: { id: Purse; name: string; full: number }[] = [
  { id: "wallet", name: "Your wallet", full: 50 },
  { id: "vault", name: "Your vault", full: 50 },
  { id: "session", name: "OpenCode’s session", full: CAP },
  { id: "provider", name: "Model provider", full: CAP },
];

const NOTES: Record<Purse, (step: number) => string> = {
  wallet: () => "Only you hold it",
  vault: (step) => (step === 0 ? "Empty for now" : "Yours to withdraw"),
  session: (step) => STEPS[step]!.session,
  provider: (step) => (step === STEPS.length - 1 ? "Paid for tokens" : "Not paid yet"),
};

/** How it works: one $50 deposit, followed from the wallet to the vault and back as the page scrolls. */
export function How() {
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const shown = useRef({ ...STEPS[0]!.money });
  const before = useRef(0);
  const [step, setStep] = useState(0);
  const now = STEPS[step]!;

  useGSAP(
    () => {
      const media = gsap.matchMedia(root);
      // The stage is pinned above the text on phones and beside it on wide screens, so the reading line moves.
      media.add({ wide: "(min-width: 1000px)", narrow: "(max-width: 999px)" }, (context) => {
        const line = context.conditions!.wide ? "58%" : "82%";
        gsap.utils.toArray<HTMLElement>(".how-step", root.current).forEach((item, index) => {
          ScrollTrigger.create({ trigger: item, start: `top ${line}`, end: `bottom ${line}`, onToggle: (self) => self.isActive && setStep(index) });
        });
      });
      return () => media.revert();
    },
    { scope: root },
  );

  useGSAP(
    () => {
      const box = stage.current!;
      const write = () => {
        for (const purse of PURSES) box.querySelector(`[data-amount="${purse.id}"]`)!.textContent = `$${shown.current[purse.id].toFixed(2)}`;
      };
      const forward = step > before.current;
      before.current = step;
      const media = gsap.matchMedia();
      media.add({ motion: MOTION_OK, still: "(prefers-reduced-motion: reduce)" }, (context) => {
        if (context.conditions!.still) {
          Object.assign(shown.current, now.money);
          write();
          return;
        }
        gsap.to(shown.current, { ...now.money, duration: 0.9, delay: forward && now.moves.length ? 0.35 : 0, ease: "power2.inOut", onUpdate: write });
        if (!forward) return;
        const area = box.getBoundingClientRect();
        const middle = (name: string) => {
          const spot = box.querySelector(`[data-spot="${name}"]`)!.getBoundingClientRect();
          return { x: spot.left - area.left + spot.width / 2, y: spot.top - area.top + spot.height / 2 };
        };
        for (const move of now.moves) {
          const [from, to] = [middle(move.from), middle(move.to)];
          const lift = Math.max(50, Math.hypot(to.x - from.x, to.y - from.y) * 0.24);
          const flyers = gsap.utils.toArray<HTMLElement>(`.how-fly.${move.what}`, box).slice(move.to === "provider" ? 6 : 0).slice(0, move.count);
          flyers.forEach((flyer, index) => {
            const path = [from, { x: (from.x + to.x) / 2 + (index % 2 ? 16 : -16), y: Math.min(from.y, to.y) - lift + index * 7 }, to];
            gsap
              .timeline({ delay: index * 0.09 })
              .set(flyer, { ...from, xPercent: -50, yPercent: -50, scale: 0.4, autoAlpha: 1 })
              .to(flyer, { motionPath: { path, curviness: 1.2 }, duration: 0.95, ease: "power1.inOut" })
              .to(flyer, { scale: 1, duration: 0.3 }, 0)
              .to(flyer, { scale: 0.3, autoAlpha: 0, duration: 0.25 }, 0.8);
          });
        }
        gsap.fromTo(`[data-spot="${now.moves[0]?.to}"]`, { scale: 1 }, { scale: 1.025, duration: 0.22, delay: 0.85, repeat: 1, yoyo: true, clearProps: "transform" });
      });
      return () => media.revert();
    },
    { scope: stage, dependencies: [step] },
  );

  const open = step >= 2 && step < STEPS.length - 1;
  return (
    <section className="how" id="how" ref={root}>
      <header className="how-head">
        <h2>Follow $50 through Paymesh.</h2>
        <p className="lede">Scroll, and watch where the money sits at every step. It never sits with us.</p>
      </header>
      <div className="how-grid">
        <div className="how-stage-wrap">
          <div className="how-stage" ref={stage} aria-hidden>
            {PURSES.map((purse) => (
              <div key={purse.id} data-spot={purse.id} className={`purse p-${purse.id} ${now.money[purse.id] > 0 ? "" : "dry"}`}>
                <Water level={now.money[purse.id] / purse.full} />
                <b>{purse.name}</b>
                <strong data-amount={purse.id}>${STEPS[0]!.money[purse.id].toFixed(2)}</strong>
                <small>{NOTES[purse.id](step)}</small>
                {purse.id === "vault" ? <Purl holdsKey mood={step === 0 || step === 5 ? "happy" : "awake"} className="how-face" /> : null}
              </div>
            ))}
            <div data-spot="tool" className={`how-tool ${step >= 3 && open ? "on" : ""}`}>
              <Brand name="opencode" size={26} />
              <span>OpenCode</span>
              {step >= 3 && open ? <Icon name="key" size={17} /> : null}
            </div>
            {Array.from({ length: 7 }, (_, index) => (
              <Coin key={index} glyph="$" tone="gold" className="how-fly coin" />
            ))}
            {Array.from({ length: 5 }, (_, index) => (
              <Coin key={index} glyph="AI" tone="white" className="how-fly reply" />
            ))}
            <span className="how-fly key">
              <Icon name="key" size={22} />
            </span>
          </div>
        </div>
        <ol className="how-steps">
          {STEPS.map((item, index) => (
            <li key={item.title} className={`how-step ${index === step ? "on" : ""}`}>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
              {index === STEPS.length - 1 ? (
                <a className="btn btn-dark" href="#/overview">
                  Open your vault{" "}
                  <span className="o">
                    <Icon name="arrow" size={16} />
                  </span>
                </a>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
