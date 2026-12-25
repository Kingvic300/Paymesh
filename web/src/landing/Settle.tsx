import { type CSSProperties, useRef, useState } from "react";
import { flushSync } from "react-dom";

import devnet from "../../../deployments/devnet.json";
import { Brand, brandOf } from "../components/Brand";
import { Icon } from "../components/icons";
import { gsap, MOTION_OK, useGSAP } from "../motion";
import { Purl } from "./Art";

const CAP = 20;
const MAX_MILLIONS = 60;
/** Coding tools send far more than they receive, so the example splits tokens four to one. */
const INPUT_SHARE = 0.8;

const dollars = (value: number) => `$${value.toFixed(2)}`;

/** A session to play with: spend tokens at the real on-chain rates, settle, and watch the rest come back. */
export function Settle() {
  const root = useRef<HTMLElement>(null);
  const flying = useRef<gsap.core.Timeline | null>(null);
  const [model, setModel] = useState(devnet.models[0]!);
  const [millions, setMillions] = useState(18);
  const [settled, setSettled] = useState(false);

  const input = (millions * INPUT_SHARE * model.promptRate) / 1e6;
  const output = (millions * (1 - INPUT_SHARE) * model.completionRate) / 1e6;
  const capped = input + output > CAP;
  const spent = Math.min(CAP, input + output);
  const left = CAP - spent;

  const { contextSafe } = useGSAP({ scope: root });

  const change = (update: () => void) => {
    update();
    if (!settled) return;
    flying.current?.progress(1).kill();
    gsap.set(".coin", { clearProps: "all" });
    setSettled(false);
  };

  const settle = contextSafe(() => {
    if (settled) {
      flying.current?.progress(1).kill();
      gsap.to(".coin", { x: 0, y: 0, scale: 1, opacity: 1, duration: 0.5, stagger: 0.015, ease: "back.out(1.4)", clearProps: "all" });
      return setSettled(false);
    }
    // Rendered now, so the count below starts from zero and not from the final amount.
    flushSync(() => setSettled(true));
    const coins = gsap.utils.toArray<HTMLElement>(".coin:not(.spent)", root.current);
    const slot = root.current!.querySelector(".settle-slot")!.getBoundingClientRect();
    if (!window.matchMedia(MOTION_OK).matches) return void gsap.set(coins, { opacity: 0 });
    if (coins.length === 0) return;
    const total = { value: 0 };
    const readout = root.current!.querySelector(".settle-back")!;
    readout.textContent = dollars(0);
    const flight = gsap.timeline();
    flying.current = flight;
    // Every coin leaves on an arc of its own and drops into the vault's slot.
    coins.reverse().forEach((coin, index) => {
      const from = coin.getBoundingClientRect();
      const x = slot.left + slot.width / 2 - from.left - from.width / 2;
      const y = slot.top + slot.height / 2 - from.top - from.height / 2;
      const lift = Math.min(0, y) - 90 - (index % 4) * 22;
      flight
        .to(coin, { duration: 0.85, ease: "power1.inOut", motionPath: { path: [{ x: 0, y: 0 }, { x: x * 0.45, y: lift }, { x, y }], curviness: 1.4 }, rotation: 360 }, index * 0.055)
        .to(coin, { scale: 0.3, opacity: 0, duration: 0.12 }, index * 0.055 + 0.78);
    });
    flight
      .to(total, { value: left, duration: coins.length * 0.055 + 0.2, ease: "none", onUpdate: () => void (readout.textContent = dollars(total.value)) }, 0.75)
      .fromTo(".settle-vault", { scale: 1 }, { scale: 1.025, duration: 0.09, repeat: Math.min(9, coins.length) * 2 - 1, yoyo: true, clearProps: "all" }, 0.8)
      .fromTo(".settle-face", { y: 0 }, { y: -26, duration: 0.24, repeat: 3, yoyo: true, ease: "power2.out", clearProps: "all" }, ">-0.1");
  });

  return (
    <section className="wrap settle" id="try" ref={root}>
      <div className="settle-head">
        <h2>
          Go on, spend it.
          <br />
          Then take the rest back.
        </h2>
        <p className="lede">A $20 session you can play with. The rates are the ones stored on Solana.</p>
      </div>
      <div className="settle-board">
        <div className="settle-panel">
          <span className="settle-label">Model</span>
          <div className="settle-models">
            {devnet.models.map((entry) => (
              <button key={entry.id} aria-pressed={entry.id === model.id} onClick={() => change(() => setModel(entry))}>
                <Brand name={brandOf(entry.alias)!} size={24} /> {entry.alias}
              </button>
            ))}
          </div>
          <label className="settle-label" htmlFor="tokens">
            Tokens used <b>{millions}M</b>
          </label>
          <input
            id="tokens"
            type="range"
            min={0}
            max={MAX_MILLIONS}
            value={millions}
            aria-valuetext={`${millions} million tokens, ${dollars(spent)}`}
            style={{ "--at": `${(millions / MAX_MILLIONS) * 100}%` } as CSSProperties}
            onChange={(event) => change(() => setMillions(Number(event.target.value)))}
          />
          <dl>
            <div>
              <dt>{(millions * INPUT_SHARE).toFixed(1)}M in</dt>
              <dd>{dollars(input)}</dd>
            </div>
            <div>
              <dt>{(millions * (1 - INPUT_SHARE)).toFixed(1)}M out</dt>
              <dd>{dollars(output)}</dd>
            </div>
            <div className="sum">
              <dt>{capped ? "Stopped at the cap" : "Charged"}</dt>
              <dd>{dollars(spent)}</dd>
            </div>
          </dl>
        </div>

        <div className="settle-tray">
          <span className="settle-label">
            Session <b>{dollars(CAP)} cap</b>
          </span>
          <div className="coins" aria-hidden>
            {Array.from({ length: CAP }, (_, index) => (
              <span key={index} className={index < Math.round(spent) ? "coin spent" : "coin"}>
                $
              </span>
            ))}
          </div>
          <button className="btn btn-dark" onClick={settle}>
            {settled ? "Open it again" : "Settle the session"}
            <span className="o">
              <Icon name={settled ? "undo" : "check"} size={16} />
            </span>
          </button>
        </div>

        <div className="settle-vault">
          <Purl mood={settled ? "happy" : "awake"} className="settle-face" />
          <span className="settle-slot" />
          <span className="settle-label">Back in your vault</span>
          <strong className="settle-back" aria-live="polite">
            {dollars(settled ? left : 0)}
          </strong>
          <p>
            {!settled
              ? `${dollars(left)} is still yours. Settle to take it back.`
              : left === 0
                ? "This session used its whole cap, and not a cent more."
                : "One transaction. With prepaid credits, this part would have stayed with the seller."}
          </p>
        </div>
      </div>
    </section>
  );
}
