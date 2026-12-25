import { useRef } from "react";

import { gsap, MOTION_OK, useGSAP } from "../motion";
import { currentTheme, subscribeTheme } from "../theme";

const FPS = 20;
/** Beyond this many pixels the extra sharpness is not visible, only slow. */
const MAX_PIXELS = 900_000;
const HILLS = {
  light: { lit: [92, 160, 255], shade: [14, 58, 190], haze: [104, 172, 255], thread: "255 255 255" },
  dark: { lit: [40, 88, 214], shade: [7, 20, 78], haze: [26, 66, 176], thread: "150 184 255" },
} as const;
const INK = "#0b1230";

/** Coins roll along the threads. `across` ones cross the valley, the others come towards you. */
const COINS = [
  { across: true, lane: 0.3, speed: 0.035, start: 0.1 },
  { across: true, lane: 0.55, speed: -0.045, start: 0.62 },
  { across: true, lane: 0.8, speed: 0.05, start: 0.4 },
  { across: false, lane: -0.52, speed: 0.06, start: 0.2 },
  { across: false, lane: 0.44, speed: 0.05, start: 0.7 },
] as const;

const SIDES = [-0.8, -0.62, 0.62, 0.8].map((lane, index) => ({ across: false, lane, speed: 0.045 + index * 0.006, start: [0.1, 0.6, 0.35, 0.85][index]! }));
const ROUTES = { all: COINS, sides: SIDES, right: SIDES.slice(2) };

/** The coin is drawn once and stamped from then on: text is the slowest thing a canvas can draw. */
function mintCoin() {
  const sheet = document.createElement("canvas");
  sheet.width = sheet.height = 96;
  const pen = sheet.getContext("2d")!;
  pen.translate(48, 48);
  const disc = (radius: number, colour: string) => {
    pen.fillStyle = colour;
    pen.beginPath();
    pen.arc(0, 0, radius, 0, 7);
    pen.fill();
  };
  disc(47, INK);
  disc(42, "#e2a400");
  disc(34, "#ffc93d");
  pen.fillStyle = INK;
  pen.font = "700 47px Geist, sans-serif";
  pen.textAlign = "center";
  pen.textBaseline = "middle";
  pen.fillText("$", 0, 3);
  return sheet;
}

const wrap = (value: number) => ((value % 1) + 1) % 1;

/**
 * Paymesh's own landscape: hills woven from the mesh, with coins travelling along its threads.
 * The net gives way under the pointer. `horizon` is how far down the canvas the far edge sits, and `coins`
 * keeps the coins to the sides or the right when text runs over the middle.
 */
export function MeshLand({ horizon = 0.45, coins = "all" }: { horizon?: number; coins?: keyof typeof ROUTES }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useGSAP(
    () => {
      const node = canvas.current!;
      const pen = node.getContext("2d");
      if (!pen) return;
      let stamp = mintCoin();
      void document.fonts.ready.then(() => (stamp = mintCoin()));
      let [width, height, time, last] = [0, 0, 8, 0];
      const press = { x: 0, y: 0, depth: 0 };

      const place = (u: number, v: number) => {
        const near = v ** 1.7;
        const valley = Math.min(1.15, Math.abs(u)) ** 2.1 * 0.62;
        const wave = Math.sin(u * 4.6 + v * 3.4 + time * 0.32) * 0.17 + Math.sin(u * 8.3 - v * 6 - time * 0.24) * 0.09;
        const x = width / 2 + u * width * (0.56 + 0.62 * near);
        let y = height * (horizon + near * (1.14 - horizon) - (valley + wave) * (0.34 + 0.3 * near) * (1 - horizon) * 1.25);
        if (press.depth > 0.01) {
          const away = ((x - press.x) ** 2 + ((y - press.y) * 1.5) ** 2) / 26_000;
          if (away < 5) y += press.depth * 44 * Math.exp(-away);
        }
        return [x, y] as const;
      };

      const coin = (u: number, v: number, turn: number) => {
        const [x, ground] = place(u, v);
        const size = Math.min(26, 5 + (width / 1440) * 6 + 17 * v ** 1.7);
        const y = ground - size * 0.92;
        pen.save();
        pen.fillStyle = "rgb(6 30 110 / .35)";
        pen.beginPath();
        pen.ellipse(x, ground, size * 0.9, size * 0.26, 0, 0, 7);
        pen.fill();
        pen.translate(x, y);
        pen.rotate(turn);
        pen.drawImage(stamp, -size * 1.08, -size * 1.08, size * 2.16, size * 2.16);
        pen.restore();
      };

      const draw = () => {
        if (!width) return;
        const cols = width < 700 ? 18 : 30;
        const rows = width < 700 ? 12 : 16;
        const grid = Array.from({ length: rows + 1 }, (_, row) => Array.from({ length: cols + 1 }, (_, col) => place((col / cols) * 2.2 - 1.1, row / rows)));
        const { lit, shade, haze: far, thread } = HILLS[currentTheme()];
        // On a phone the text fills the middle, so there are no sides left to roll along
        const routes = coins !== "all" && width < 700 ? [] : ROUTES[coins];
        const rolling = routes.map((entry) => {
          const along = wrap(entry.start + time * entry.speed);
          return entry.across ? { u: along * 2.3 - 1.15, v: entry.lane, turn: along * 40 } : { u: entry.lane, v: along, turn: 0 };
        });
        pen.clearRect(0, 0, width, height);
        pen.lineJoin = "round";
        for (let row = 0; row < rows; row++) {
          const depth = row / rows;
          const haze = (1 - depth) ** 2 * 0.62;
          pen.strokeStyle = `rgb(${thread} / ${0.16 + depth * 0.3})`;
          pen.lineWidth = 0.7 + depth * 0.9;
          for (let col = 0; col < cols; col++) {
            const [a, b, c, d] = [grid[row]![col]!, grid[row]![col + 1]!, grid[row + 1]![col + 1]!, grid[row + 1]![col]!];
            const light = Math.max(0, Math.min(1, 0.42 + ((a[1] - b[1]) / (b[0] - a[0])) * 0.85));
            const tone = [0, 1, 2].map((channel) => {
              const base = shade[channel]! + (lit[channel]! - shade[channel]!) * light;
              return Math.round(base + (far[channel]! - base) * haze);
            });
            pen.fillStyle = `rgb(${tone.join(" ")})`;
            pen.beginPath();
            pen.moveTo(a[0], a[1]);
            pen.lineTo(b[0], b[1]);
            pen.lineTo(c[0], c[1]);
            pen.lineTo(d[0], d[1]);
            pen.fill();
          }
          // One stroke per row of threads: far cheaper than outlining every patch.
          pen.beginPath();
          grid[row]!.forEach(([x, y], col) => (col ? pen.lineTo(x, y) : pen.moveTo(x, y)));
          grid[row]!.forEach(([x, y], col) => {
            pen.moveTo(x, y);
            pen.lineTo(...grid[row + 1]![col]!);
          });
          pen.stroke();
          for (const entry of rolling) if (Math.floor(entry.v * rows) === row) coin(entry.u, entry.v, entry.turn);
        }
      };

      const size = new ResizeObserver(() => {
        [width, height] = [node.clientWidth, node.clientHeight];
        const ratio = Math.min(1.5, window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / Math.max(1, width * height)));
        [node.width, node.height] = [Math.round(width * ratio), Math.round(height * ratio)];
        pen.setTransform(ratio, 0, 0, ratio, 0, 0);
        draw();
      });
      size.observe(node);
      const unsubscribe = subscribeTheme(draw);

      const media = gsap.matchMedia();
      media.add(MOTION_OK, () => {
        let seen = false;
        const sight = new IntersectionObserver(([entry]) => void (seen = entry!.isIntersecting));
        sight.observe(node);
        const tick = (now: number) => {
          if (!seen || now - last < 1 / FPS) return;
          time += Math.min(0.1, now - last);
          last = now;
          draw();
        };
        const follow = (event: PointerEvent) => {
          if (!seen || event.pointerType !== "mouse") return;
          const box = node.getBoundingClientRect();
          press.x = event.clientX - box.left;
          press.y = event.clientY - box.top;
          const inside = press.x > 0 && press.x < box.width && press.y > 0 && press.y < box.height;
          gsap.to(press, { depth: inside ? 1 : 0, duration: 0.5, overwrite: true });
        };
        gsap.ticker.add(tick);
        window.addEventListener("pointermove", follow, { passive: true });
        return () => {
          sight.disconnect();
          gsap.ticker.remove(tick);
          window.removeEventListener("pointermove", follow);
        };
      });

      return () => {
        size.disconnect();
        unsubscribe();
        media.revert();
      };
    },
    { scope: canvas, dependencies: [horizon, coins], revertOnUpdate: true },
  );

  return <canvas ref={canvas} className="meshland" aria-hidden />;
}
