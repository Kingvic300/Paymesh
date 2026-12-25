import type { RefObject } from "react";

import { flyPlane } from "./flyPlane";
import { gsap, MOTION_OK, ScrollTrigger, useGSAP } from "../motion";

/** Every landing page animation that is not tied to one component's state. */
export function useLandingMotion(root: RefObject<HTMLDivElement | null>) {
  useGSAP(
    () => {
      const media = gsap.matchMedia(root);

      media.add(MOTION_OK, () => {
        const all = (selector: string) => gsap.utils.toArray<HTMLElement>(selector, root.current);

        // Hero entrance
        gsap
          .timeline()
          .from(".l-nav-in", { y: -30, autoAlpha: 0, clearProps: "all" })
          .from(".news", { y: 20, autoAlpha: 0 }, "-=0.45")
          .from(".hero h1 .line > span", { yPercent: 115, duration: 0.95, stagger: 0.1, ease: "power4.out" }, "-=0.5")
          .from(".hero-copy > p, .hero .ctas > *", { y: 24, autoAlpha: 0, stagger: 0.08, clearProps: "all" }, "-=0.6")
          .from(".stage", { y: 90, autoAlpha: 0, duration: 0.9, clearProps: "all" }, "-=0.6")
          .from(".stage .phone", { y: 170, duration: 1, stagger: 0.09, clearProps: "transform" }, "-=0.75")
          .from(".stage-tag", { scale: 0.6, autoAlpha: 0, stagger: 0.12, ease: "back.out(1.9)", clearProps: "all" }, "-=0.45");

        gsap.to(".spark", { scale: 0.45, rotation: 90, transformOrigin: "50% 50%", duration: 1.5, ease: "sine.inOut", repeat: -1, yoyo: true, stagger: 0.4 });
        gsap.to(".rates-track", { xPercent: -50, duration: 38, ease: "none", repeat: -1 });

        const landPlane = flyPlane(root.current!.querySelector<HTMLElement>(".hero")!);

        // Sections rise as they are reached, once
        const rise = (targets: string, vars: gsap.TweenVars = {}) => {
          for (const group of all(targets)) {
            gsap.from(group.children, { y: 34, autoAlpha: 0, stagger: 0.07, clearProps: "all", scrollTrigger: { trigger: group, start: "top 86%", once: true }, ...vars });
          }
        };
        rise(".settle-head");
        rise(".settle-board", { y: 60, stagger: 0.12 });
        rise(".tools", { stagger: 0.05 });
        rise(".how-head");
        rise(".extras");
        rise(".dev", { y: 50, stagger: 0.15 });
        rise(".help", { stagger: 0.12 });
        rise(".foot-top");

        // Below the hero nothing plays once and freezes: it either follows the scroll, both ways, or keeps moving.
        const follow = (trigger: Element, start = "top bottom", end = "bottom top") => ({ trigger, start, end, scrub: 0.6 });
        for (const proof of all(".proof")) {
          gsap.fromTo(proof.querySelector(".phone"), { y: 170 }, { y: -30, ease: "none", scrollTrigger: follow(proof) });
        }
        gsap.to(".extras .icon", { y: -6, duration: 0.3, ease: "power2.out", stagger: { each: 0.18, repeat: 1, yoyo: true }, repeat: -1, repeatDelay: 2 });
        // A nod runs through the tool logos, over and over
        gsap.timeline({ repeat: -1, repeatDelay: 1.6 }).to(".tools .tool > span", { y: -7, duration: 0.28, ease: "power2.out", stagger: { each: 0.12, repeat: 1, yoyo: true } });
        // Tools circle the vault and never reach it
        for (const arm of all(".arm")) {
          const at = Number(arm.dataset.at);
          const turn = arm.classList.contains("near") ? -360 : 360;
          const duration = turn < 0 ? 26 : 40;
          gsap.fromTo(arm, { rotation: at }, { rotation: at + turn, duration, ease: "none", repeat: -1 });
          gsap.fromTo(arm.firstElementChild, { rotation: -at }, { rotation: -at - turn, duration, ease: "none", repeat: -1 });
        }
        gsap.to(".orbit-face", { y: -12, duration: 2.4, ease: "sine.inOut", repeat: -1, yoyo: true });
        const finale = root.current!.querySelector(".finale")!;
        gsap.from(".finale h2", { scale: 0.72, y: 70, ease: "none", scrollTrigger: { ...follow(finale, "top 90%", "center 60%") } });
        gsap.to(".finale-face", { y: -16, duration: 1.9, ease: "sine.inOut", repeat: -1, yoyo: true });

        // Text settles into place after the web font loads, which moves every trigger below it
        void document.fonts.ready.then(() => ScrollTrigger.refresh());
        return landPlane;
      });

      // Hero objects exist only on wide screens
      media.add(`${MOTION_OK} and (min-width: 1200px)`, () => {
        const art = gsap.utils.toArray<HTMLElement>(".art:not(.a2)", root.current);
        gsap.from(art, { scale: 0, autoAlpha: 0, duration: 0.8, delay: 0.5, stagger: 0.07, ease: "back.out(1.8)" });
        art.forEach((item, index) => {
          gsap.to(item, { y: index % 2 ? 14 : -14, duration: 2.6 + (index % 3) * 0.6, ease: "sine.inOut", repeat: -1, yoyo: true });
        });
        const hero = root.current!.querySelector<HTMLElement>(".hero")!;
        const x = gsap.quickTo(".hero-art", "x", { duration: 0.9 });
        const y = gsap.quickTo(".hero-art", "y", { duration: 0.9 });
        const follow = (event: PointerEvent) => {
          x((event.clientX / window.innerWidth - 0.5) * -26);
          y((event.clientY / window.innerHeight - 0.5) * -18);
        };
        hero.addEventListener("pointermove", follow);
        return () => hero.removeEventListener("pointermove", follow);
      });

      return () => media.revert();
    },
    { scope: root },
  );
}
