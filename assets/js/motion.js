/* TursiopsX — motion layer (GSAP + ScrollTrigger + SplitText, vendored in assets/vendor/gsap).
   Progressive enhancement: without GSAP or with reduced motion, landing.js's .reveal fallback runs. */
(() => {
  "use strict";
  const g = window.gsap;
  if (!g || !window.ScrollTrigger || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  g.registerPlugin(ScrollTrigger, window.SplitText);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const ease = "power3.out";

  const split = (el, type = "lines") => window.SplitText
    ? SplitText.create(el, { type, mask: "lines", linesClass: "ln", autoSplit: true })
    : null;

  // Hero
  const tl = g.timeline({ defaults: { ease, duration: 1 } });
  const h1 = split(".hero__title");
  if (h1) tl.from(h1.lines, { yPercent: 110, stagger: .12 }, .35);
  tl.from(".hero-card", { opacity: 0, scale: .96, y: 30, duration: 1.2 }, 0)
    .from(".hero-card__glow", { opacity: 0, xPercent: 20, duration: 2, ease: "power2.out" }, 0)
    .from(".hero-card__top > *, .hero-card .lede, .hero-card .ctas, .hero-card__foot", { opacity: 0, y: 18, stagger: .1, duration: .8 }, .5)
    .from(".hero__words span", { opacity: 0, y: 24, stagger: .06, duration: .7 }, "-=.4");
  // Glow drifts slowly, like light behind reeded glass
  g.to(".hero-card__glow", { xPercent: -8, yPercent: 6, duration: 6, ease: "sine.inOut", yoyo: true, repeat: -1 });

  // Section titles: line mask reveal
  $$(".sec .h2, .final .h1").forEach(el => {
    const s = split(el);
    if (s) g.from(s.lines, { yPercent: 110, stagger: .1, duration: 1, ease, scrollTrigger: { trigger: el, start: "top 85%" } });
  });

  // Generic reveals in batches
  g.set(".reveal", { opacity: 0, y: 32 });
  ScrollTrigger.batch(".reveal", {
    start: "top 88%",
    onEnter: b => g.to(b, { opacity: 1, y: 0, stagger: .08, duration: .8, ease, overwrite: true })
  });

  // Pain list: crosses one by one
  $$(".pillar").forEach(p => g.from(p.querySelectorAll("li"), {
    opacity: 0, x: -16, stagger: .08, duration: .5, ease,
    scrollTrigger: { trigger: p, start: "top 75%" }
  }));
  g.from(".punch", { opacity: 0, y: 30, duration: 1, ease, scrollTrigger: { trigger: ".punch", start: "top 90%" } });

  // Demo panel: bars grow, KPI count-up
  g.from(".bars i", { scaleY: 0, transformOrigin: "bottom", stagger: .06, duration: .9, ease,
    scrollTrigger: { trigger: ".panel", start: "top 75%" } });
  $$(".kpis b").forEach(b => {
    const m = b.textContent.match(/^(\d+)(.*)$/);
    if (!m) return;
    const o = { v: 0 }, end = +m[1], rest = m[2];
    g.to(o, { v: end, duration: 1.4, ease: "power2.out", onUpdate: () => { b.textContent = Math.round(o.v) + rest; },
      scrollTrigger: { trigger: ".panel", start: "top 75%" } });
  });

  // Process steps: pinned, lights up one by one (desktop only)
  ScrollTrigger.matchMedia({
    "(min-width: 901px)": () => {
      const steps = $$(".step");
      g.set(steps, { opacity: .25 });
      const t = g.timeline({ scrollTrigger: { trigger: ".steps", start: "top 25%", end: "+=500", scrub: .6, pin: ".steps", anticipatePin: 1 } });
      steps.forEach(s => t.to(s, { opacity: 1, duration: 1 }).to(s.querySelector(".num"), { scale: 1.4, transformOrigin: "left center", duration: .5 }, "<"));
    }
  });

  // AI chat bubbles appear in sequence
  g.from(".chat p", { opacity: 0, y: 16, stagger: .35, duration: .6, ease, scrollTrigger: { trigger: ".chat", start: "top 75%" } });

  // Footer wordmark parallax
  g.fromTo(".footer__mark", { xPercent: -6 }, { xPercent: 0, ease: "none",
    scrollTrigger: { trigger: ".footer", start: "top bottom", end: "bottom bottom", scrub: true } });

  document.documentElement.classList.add("gsap-on");
})();
