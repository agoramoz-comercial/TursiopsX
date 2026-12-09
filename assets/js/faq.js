/* TursiopsX — FAQ: role filters (FLIP animation), one-open-at-a-time accordion, smooth height, analytics. */
(() => {
  "use strict";
  const sec = document.getElementById("faq");
  if (!sec) return;
  const items = Array.from(sec.querySelectorAll(".faq__item"));
  const btns = Array.from(sec.querySelectorAll("[data-filter]"));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const push = (event, props) => (window.dataLayer = window.dataLayer || []).push({ event, ...props, ts: new Date().toISOString() });

  // Accordion: smooth open/close, only one open at a time
  items.forEach(d => {
    const sum = d.querySelector("summary"), body = d.querySelector(".faq__a");
    sum.addEventListener("click", e => {
      if (reduced) { if (!d.open) closeOthers(d); return; }
      e.preventDefault();
      if (d.open) collapse(d, body); else { closeOthers(d); expand(d, body); push("faq_open", { id: d.id }); }
    });
  });
  function closeOthers(cur) { items.forEach(o => { if (o !== cur && o.open) collapse(o, o.querySelector(".faq__a")); }); }
  function expand(d, body) {
    d.open = true; const h = body.scrollHeight;
    body.animate([{ height: "0px", opacity: 0 }, { height: h + "px", opacity: 1 }], { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  function collapse(d, body) {
    const h = body.scrollHeight; d.classList.add("closing");
    const a = body.animate([{ height: h + "px", opacity: 1 }, { height: "0px", opacity: 0 }], { duration: 260, easing: "ease-in" });
    a.onfinish = () => { d.open = false; d.classList.remove("closing"); };
  }

  // Filters with FLIP
  btns.forEach(b => b.addEventListener("click", () => {
    const f = b.dataset.filter;
    btns.forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
    const first = new Map(items.map(i => [i, i.getBoundingClientRect()]));
    items.forEach(i => { i.hidden = !(f === "all" || i.dataset.tags.split(" ").includes(f)); });
    if (!reduced) items.forEach(i => {
      if (i.hidden) return;
      const a = first.get(i), z = i.getBoundingClientRect();
      if (a.height === 0) i.animate([{ opacity: 0, transform: "translateY(14px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" });
      else i.animate([{ transform: `translate(${a.left - z.left}px, ${a.top - z.top}px)` }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" });
    });
    push("faq_filter", { filter: f });
  }));

  // Deep link: #faq-7 opens that question
  const h = location.hash.match(/^#faq-\d+$/);
  if (h) { const d = document.querySelector(h[0]); if (d) d.open = true; }
})();
