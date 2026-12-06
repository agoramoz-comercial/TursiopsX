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
    .from(".hero-card__top > *, .hero-card__top .nav__links a, .hero-card .lede, .hero-card .ctas, .hero-card__foot", { opacity: 0, y: 18, stagger: .08, duration: .8, clearProps: "transform,opacity" }, .5)
    .from(".benefits li", { opacity: 0, y: 14, scale: .96, stagger: .07, duration: .6, clearProps: "transform,opacity" }, "-=.5")
    .from(".ticker", { opacity: 0, duration: 1 }, "-=.3");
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

  // Pain cards: cross-out pop
  // Kinetic "Mais… / Menos…" word cycler
  $$(".kinetic__words").forEach((box, k) => {
    const words = Array.from(box.children);
    const cyc = g.timeline({ repeat: -1, paused: true, delay: k * .35 });
    words.forEach((w, i) => {
      const nx = words[(i + 1) % words.length];
      cyc.to(w, { yPercent: -110, duration: .55, ease: "power3.inOut" }, i * 1.6 + 1.1)
         .fromTo(nx, { yPercent: 110 }, { yPercent: 0, duration: .55, ease: "power3.inOut" }, "<");
    });
    g.set(words.slice(1), { yPercent: 110 }); g.set(words[0], { yPercent: 0 });
    ScrollTrigger.create({ trigger: box, start: "top 90%", end: "bottom top", onToggle: s => s.isActive ? cyc.play() : cyc.pause() });
  });

  // AI chat: questions are typed live, then the answer appears
  const chat = document.querySelector(".chat");
  if (chat) {
    const qs = Array.from(chat.querySelectorAll("[data-type]")), ans = chat.querySelector(".a");
    const full = qs.map(q => q.textContent);
    // Full text stays in the DOM (visually hidden) for screen readers and crawlers; the typed copy is decorative.
    const outs = qs.map(q => { q.style.minHeight = q.offsetHeight + "px"; const t = q.textContent;
      q.innerHTML = '<span class="sr-only"></span><span class="tw" aria-hidden="true"></span>'; q.firstChild.textContent = t; q.style.opacity = 0; return q.lastChild; });
    g.set(ans, { opacity: 0, y: 14 });
    const tw = g.timeline({ paused: true });
    qs.forEach((q, i) => {
      const o = { n: 0 };
      tw.set(q, { opacity: 1 }).to(o, { n: full[i].length, duration: full[i].length * .028, ease: "none",
        onUpdate: () => { outs[i].textContent = full[i].slice(0, Math.round(o.n)); }, onComplete: () => { outs[i].textContent = full[i]; } }).to({}, { duration: .25 });
    });
    tw.to(ans, { opacity: 1, y: 0, duration: .7, ease });
    ScrollTrigger.create({ trigger: chat, start: "top 75%", once: true, onEnter: () => tw.play() });
  }

  // Implementation timeline draws with scroll
  const tl7 = document.querySelector(".timeline");
  if (tl7) {
    const items = Array.from(tl7.children);
    ScrollTrigger.create({ trigger: tl7, start: "top 70%", end: "bottom 55%", scrub: true,
      onUpdate: s => { tl7.style.setProperty("--prog", s.progress.toFixed(3)); items.forEach((li, i) => li.classList.toggle("on", s.progress >= i / (items.length - 1) - .02)); } });
  }

  // Vision verbs: word-by-word light-up
  g.from(".verbs2 li", { opacity: 0, y: 60, rotationX: -18, transformOrigin: "50% 100%", stagger: .12, duration: 1, ease, clearProps: "transform,opacity",
    scrollTrigger: { trigger: ".verbs2", start: "top 82%" } });

  // Audience cards: 3D tilt + cursor light
  $$(".aud").forEach(c => {
    c.addEventListener("pointermove", e => {
      const r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      c.style.setProperty("--mx", x * 100 + "%"); c.style.setProperty("--my", y * 100 + "%");
      c.style.transform = `rotateX(${(.5 - y) * 8}deg) rotateY(${(x - .5) * 10}deg) translateZ(0)`;
    });
    c.addEventListener("pointerleave", () => { c.style.transform = ""; });
  });

  // Offer list ticks cascade
  g.from(".offer__list li", { opacity: 0, x: -14, stagger: .06, duration: .5, ease, scrollTrigger: { trigger: ".offer", start: "top 70%" } });

  // Footer wordmark parallax
  g.fromTo(".footer__mark", { xPercent: -6 }, { xPercent: 0, ease: "none",
    scrollTrigger: { trigger: ".footer", start: "top bottom", end: "bottom bottom", scrub: true } });

  document.documentElement.classList.add("gsap-on");
})();
