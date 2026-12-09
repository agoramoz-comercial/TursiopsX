/* TursiopsX — Antes/Depois comparator: drag the handle (pointer, touch or keyboard via the range input). */
(() => {
  "use strict";
  const el = document.getElementById("compare");
  if (!el) return;
  const range = el.querySelector(".compare__range");
  const set = v => { el.style.setProperty("--pos", v + "%"); el.classList.toggle("is-after", v < 35); el.classList.toggle("is-before", v > 65); };
  range.addEventListener("input", () => set(+range.value));
  set(+range.value);
  // Intro sweep once visible: shows the "Depois" side, then settles in the middle.
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
  const io = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return; io.disconnect();
    const t0 = performance.now(), path = [50, 88, 12, 50];
    (function f(t) {
      const k = Math.min((t - t0) / 2600, 1), seg = Math.min(Math.floor(k * 3), 2), lk = k * 3 - seg;
      const ease = lk < .5 ? 2 * lk * lk : 1 - Math.pow(-2 * lk + 2, 2) / 2;
      const v = path[seg] + (path[seg + 1] - path[seg]) * ease;
      range.value = v; set(v);
      if (k < 1 && document.activeElement !== range) requestAnimationFrame(f);
    })(t0);
  }, { threshold: .5 });
  io.observe(el);
})();
