/* TursiopsX — platform carousel (3D coverflow of glass cards).
   Works with GSAP (smoother physics) or plain CSS transitions as fallback. */
(() => {
  "use strict";
  const root = document.getElementById("cz");
  if (!root) return;
  const g = window.gsap;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stage = root.querySelector(".cz-stage");
  const cards = Array.from(root.querySelectorAll(".cz-card"));
  const dots = Array.from(root.querySelectorAll(".cz-dots button"));
  const title = root.querySelector("#cz-title"), sub = root.querySelector("#cz-sub"), thumb = root.querySelector(".cz-thumb");
  const glow = root.querySelector(".cz-glow");
  const n = cards.length;
  let cur = 0, timer = null, visible = false, hovering = false;

  const wrap = d => ((d % n) + n + Math.floor(n / 2)) % n - Math.floor(n / 2); // -3..3

  function layout(animate = true) {
    const w = stage.clientWidth;
    const mobile = w < 640;
    const step = mobile ? w * 0.62 : Math.min(w * 0.2, 260);
    cards.forEach((c, i) => {
      const d = wrap(i - cur), a = Math.abs(d);
      const props = {
        x: d * step + (d === 0 ? 0 : Math.sign(d) * (mobile ? 0 : 70)),
        z: -a * (mobile ? 220 : 150),
        rotationY: -d * (mobile ? 30 : 24),
        scale: d === 0 ? 1 : 0.86 - a * 0.04,
        opacity: a > (mobile ? 1 : 2) ? 0 : 1 - a * 0.12,
        zIndex: 10 - a
      };
      c.classList.toggle("is-active", d === 0);
      c.classList.toggle("is-side", d !== 0);
      c.setAttribute("aria-hidden", d === 0 ? "false" : "true");
      c.style.pointerEvents = props.opacity === 0 ? "none" : "auto";
      if (g) {
        g.to(c, { ...props, duration: animate && !reduced ? 1.05 : 0, ease: "expo.out", overwrite: "auto" });
      } else {
        c.style.zIndex = props.zIndex; c.style.opacity = props.opacity;
        c.style.transform = `translate(-50%,-50%) translateX(${props.x}px) translateZ(${props.z}px) rotateY(${props.rotationY}deg) scale(${props.scale})`;
      }
    });
    dots.forEach((b, i) => b.setAttribute("aria-selected", i === cur ? "true" : "false"));
    const act = cards[cur];
    title.textContent = act.querySelector("h3").textContent;
    sub.textContent = act.querySelector(".cz-meta").textContent.replace(/^◉\s*/, "");
    thumb.className = "cz-thumb v" + cur;
    // reveal active card content
    if (g && animate && !reduced) {
      g.fromTo(act.querySelectorAll(".cz-body > *, .cz-visual > div"), { y: 16, opacity: 0 },
        { y: 0, opacity: 1, duration: .7, stagger: .07, ease: "power3.out", delay: .15, overwrite: true });
      g.fromTo([title, sub], { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: .5, stagger: .05, ease: "power2.out" });
      // light sweeps across the glass on every transition
      g.fromTo(glow, { xPercent: -10 * Math.sign(lastDir || 1) }, { xPercent: 0, duration: 1.4, ease: "power2.out" });
    }
  }

  let lastDir = 1;
  function go(i, dir) {
    lastDir = dir || (i > cur ? 1 : -1);
    cur = ((i % n) + n) % n;
    layout(true);
    window.dataLayer && window.dataLayer.push({ event: "carousel_view", module: cur });
  }
  const next = () => go(cur + 1, 1), prev = () => go(cur - 1, -1);

  // Controls
  root.querySelectorAll("[data-dir]").forEach(b => b.addEventListener("click", () => { +b.dataset.dir > 0 ? next() : prev(); restart(); }));
  dots.forEach(b => b.addEventListener("click", () => { go(+b.dataset.go); restart(); }));
  cards.forEach((c, i) => c.addEventListener("click", () => { if (i !== cur) { go(i); restart(); } }));
  stage.addEventListener("keydown", e => {
    if (e.key === "ArrowRight") { next(); restart(); e.preventDefault(); }
    if (e.key === "ArrowLeft") { prev(); restart(); e.preventDefault(); }
  });

  // Drag / swipe
  let sx = null, moved = false;
  stage.addEventListener("pointerdown", e => { sx = e.clientX; moved = false; });
  window.addEventListener("pointerup", e => {
    if (sx === null) return;
    const dx = e.clientX - sx; sx = null;
    if (Math.abs(dx) > 40) { moved = true; dx < 0 ? next() : prev(); restart(); }
  });
  stage.addEventListener("click", e => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);

  // Autoplay: only while on screen, not hovered, not reduced-motion
  function restart() {
    clearInterval(timer);
    if (!reduced && visible && !hovering) timer = setInterval(next, 4800);
  }
  root.addEventListener("pointerenter", () => { hovering = true; restart(); });
  root.addEventListener("pointerleave", () => { hovering = false; restart(); });
  root.addEventListener("focusin", () => { hovering = true; restart(); });
  root.addEventListener("focusout", () => { hovering = false; restart(); });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; restart(); }, { threshold: .35 }).observe(root);
  }

  // Pointer parallax on the light source (desktop)
  if (g && !reduced && matchMedia("(pointer:fine)").matches) {
    const qx = g.quickTo(glow, "x", { duration: 1.2, ease: "power3.out" });
    const qy = g.quickTo(glow, "y", { duration: 1.2, ease: "power3.out" });
    root.addEventListener("pointermove", e => {
      const r = root.getBoundingClientRect();
      qx(((e.clientX - r.left) / r.width - .5) * 80);
      qy(((e.clientY - r.top) / r.height - .5) * 50);
    });
    g.to(root.querySelector(".cz-reeds"), { backgroundPositionX: "+=26px", duration: 6, ease: "none", repeat: -1 });
  }

  if (g) cards.forEach(c => g.set(c, { xPercent: -50, yPercent: -50, transformPerspective: 0 }));
  root.classList.add("cz--ready");
  layout(false);
  addEventListener("resize", () => layout(false));

  // Entrance: cards fly in from depth when the section first appears
  if (g && window.ScrollTrigger && !reduced) {
    g.from(cards, { z: -900, opacity: 0, rotationY: (i) => (i - cur) * -40, duration: 1.4, ease: "expo.out", stagger: .06,
      scrollTrigger: { trigger: root, start: "top 70%", once: true }, onComplete: () => layout(false) });
  }
})();
