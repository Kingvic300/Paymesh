import { gsap } from "../motion";

const TRAIL_STEP = 5;
/** The drawing's nose already points this far above horizontal. */
const NOSE_UP = 15;

/**
 * Sends the paper plane round the hero and back home, again and again. It loops behind the headline,
 * leaves on the right, comes back from the left, and waits while someone hovers it.
 */
export function flyPlane(hero: HTMLElement) {
  const plane = hero.querySelector<HTMLElement>(".a2");
  const body = plane?.querySelector("svg");
  const dots = gsap.utils.toArray<HTMLElement>(".trail", hero);
  if (!plane || !body) return () => {};

  let flight: gsap.core.Timeline | null = null;
  let wait: gsap.core.Tween | null = null;
  let seen: { x: number; y: number }[] = [];

  const steer = () => {
    const now = { x: Number(gsap.getProperty(plane, "x")), y: Number(gsap.getProperty(plane, "y")) };
    const before = seen[0];
    if (before) {
      const [dx, dy] = [now.x - before.x, now.y - before.y];
      if (Math.hypot(dx, dy) > 300) seen = [];
      else if (Math.hypot(dx, dy) > 0.5) gsap.set(body, { rotation: (Math.atan2(dy, dx) * 180) / Math.PI + NOSE_UP, transformOrigin: "50% 50%" });
    }
    seen.unshift(now);
    seen.length = Math.min(seen.length, dots.length * TRAIL_STEP + 1);
    dots.forEach((dot, index) => {
      const spot = seen[(index + 1) * TRAIL_STEP];
      gsap.set(dot, spot ? { x: spot.x, y: spot.y, opacity: 0.75 * (1 - index / dots.length) } : { opacity: 0 });
    });
  };

  const fly = () => {
    // Measured on every trip, so a resized window gets a path that fits it.
    const width = hero.clientWidth;
    const home = { x: plane.offsetLeft, y: plane.offsetTop };
    const to = (x: number, y: number) => ({ x: x * width - home.x, y: y - home.y });
    seen = [];
    flight = gsap
      .timeline({
        onUpdate: steer,
        onComplete: () => {
          gsap.to(dots, { opacity: 0, duration: 0.4 });
          gsap.to(body, { rotation: "0_short", duration: 0.6 });
          wait = gsap.delayedCall(4, fly);
        },
      })
      .to(plane, {
        duration: 7,
        ease: "power1.in",
        motionPath: {
          path: [{ x: 0, y: 0 }, to(0.3, 110), to(0.5, 250), to(0.68, 330), to(0.76, 230), to(0.67, 140), to(0.58, 240), to(0.7, 330), to(0.88, 190), to(1.12, 60)],
          curviness: 1.3,
        },
      })
      .set(plane, to(-0.16, 520))
      .to(plane, { duration: 3.4, ease: "power2.out", motionPath: { path: [to(-0.16, 520), to(0.02, 470), to(0.12, 330), { x: 0, y: 0 }], curviness: 1.3 } });
  };

  const hold = () => flight?.pause();
  const resume = () => flight?.resume();
  plane.addEventListener("pointerenter", hold);
  plane.addEventListener("pointerleave", resume);
  plane.addEventListener("focus", hold);
  plane.addEventListener("blur", resume);
  wait = gsap.delayedCall(2.2, fly);

  return () => {
    flight?.kill();
    wait?.kill();
    gsap.set([plane, body, ...dots], { clearProps: "all" });
    plane.removeEventListener("pointerenter", hold);
    plane.removeEventListener("pointerleave", resume);
    plane.removeEventListener("focus", hold);
    plane.removeEventListener("blur", resume);
  };
}
