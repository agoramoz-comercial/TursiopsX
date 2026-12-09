/* TursiopsX — HR OS landing interactions. Vanilla JS, no dependencies. */
(() => {
  "use strict";
  const CFG = Object.assign({ endpoint: "", analyticsEndpoint: "", formVersion: "dev" }, window.TX_CONFIG || {});
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
               set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* unavailable */ } } };

  /* Analytics */
  window.dataLayer = window.dataLayer || [];
  let lastCta = null, intent = "demo";
  function track(event, props = {}) {
    const e = { event, ...props, ts: new Date().toISOString(), path: location.pathname };
    window.dataLayer.push(e);
    if (CFG.analyticsEndpoint && navigator.sendBeacon) {
      try { navigator.sendBeacon(CFG.analyticsEndpoint, new Blob([JSON.stringify(e)], { type: "application/json" })); } catch { /* ignore */ }
    }
  }
  const p = new URLSearchParams(location.search), utm = {};
  ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ref"].forEach(k => { if (p.get(k)) utm[k] = p.get(k).slice(0, 120); });
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-track]");
    if (el) { lastCta = el.dataset.track; track("cta_click", { id: lastCta }); }
    const plan = e.target.closest("[data-plan]");
    if (plan) {
      $("#f-plan").value = plan.dataset.plan;
      if (plan.dataset.intentSet) { intent = plan.dataset.intentSet; $("#f-intent").value = intent; }
    }
  });

  /* Reveal on scroll */
  const gsapOn = window.gsap && window.ScrollTrigger && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (gsapOn) { /* motion.js handles .reveal */ }
  else if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(es => es.forEach(x => { if (x.isIntersecting) { x.target.classList.add("in"); io.unobserve(x.target); } }), { threshold: .15 });
    $$(".reveal").forEach(el => io.observe(el));
  } else $$(".reveal").forEach(el => el.classList.add("in"));

  /* Floating nav appears once the hero (which holds the main nav) leaves the screen */
  const fnav = $("#nav"), heroEl = $("#top");
  if (fnav && heroEl && "IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => fnav.classList.toggle("on", !e.isIntersecting), { threshold: .08 }).observe(heroEl);
  }

  /* Hidden-cost calculator */
  const fmt = n => Math.round(n).toLocaleString("pt-PT").replace(/ |\./g, " ");
  const calc = $("#calc");
  if (calc) {
    const upd = () => {
      const emp = +$("#c-emp").value, hrs = +$("#c-hrs").value, cost = +$("#c-cost").value;
      $("#o-emp").textContent = emp; $("#o-hrs").textContent = hrs; $("#o-cost").textContent = fmt(cost);
      const h = emp * hrs;
      const set = (sel, v, suf = "") => {
        const el = $(sel);
        if (!window.gsap) { el.textContent = fmt(v) + suf; return; }
        const o = { v: +el.dataset.v || 0 }; el.dataset.v = v;
        window.gsap.to(o, { v, duration: .5, ease: "power2.out", overwrite: true, onUpdate: () => { el.textContent = fmt(o.v) + suf; } });
      };
      set("#r-hrs", h); set("#r-month", h * cost, " MZN"); set("#r-year", h * cost * 12, " MZN");
    };
    calc.addEventListener("submit", e => e.preventDefault());
    calc.addEventListener("input", upd); upd();
    calc.addEventListener("change", () => track("calculator_used"), { once: true });
  }

  /* Demo request form */
  const form = $("#demo-form"), status = $("#f-status"), started = Date.now();
  if (!form) return;
  $$("button[data-intent]", form).forEach(b => b.addEventListener("click", () => { intent = b.dataset.intent; $("#f-intent").value = intent; }));
  const say = (msg, cls) => { status.className = "form-status " + (cls || ""); status.textContent = msg; };

  form.addEventListener("submit", async e => {
    e.preventDefault();
    let bad = null;
    $$("[required]", form).forEach(el => {
      const ok = el.type === "checkbox" ? el.checked : el.type === "email" ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(el.value.trim()) : !!el.value.trim();
      el.setAttribute("aria-invalid", ok ? "false" : "true");
      if (!ok && !bad) bad = el;
    });
    if (bad) { say("Preencha os campos obrigatórios assinalados.", "err"); bad.focus(); return; }
    if ($("#f-hp").value) return;
    if (Date.now() - started < 3000) { say("Submissão demasiado rápida. Tente novamente.", "err"); return; }
    if (Date.now() - ls.get("tx_last_submit", 0) < 30000) { say("Acabámos de receber um pedido deste navegador. Aguarde alguns segundos.", "err"); return; }

    const fd = new FormData(form), d = {};
    for (const [k, v] of fd.entries()) if (k !== "company_fax" && !k.startsWith("consent_")) d[k] = String(v).replace(/[\u0000-\u001F\u007F<>]/g, "").trim().slice(0, 200);
    const now = new Date().toISOString();
    const payload = {
      type: "demo_request", intent, lead: d,
      consents: { contact: true, captured_at: now, text_version: CFG.formVersion },
      source: { utm, referrer: document.referrer.slice(0, 300), cta: lastCta, page: location.pathname },
      meta: { submitted_at: now, form_version: CFG.formVersion, completion_ms: Date.now() - started, lang: document.documentElement.lang }
    };
    try {
      if (CFG.endpoint) {
        const r = await fetch(CFG.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), keepalive: true });
        if (!r.ok) throw new Error("HTTP " + r.status);
      } else {
        const ob = ls.get("tx_demo_outbox", []); ob.push(payload); ls.set("tx_demo_outbox", ob.slice(-20));
        console.warn("[TursiopsX] DEMO MODE — sem endpoint em assets/js/config.js; pedido guardado só em localStorage.", payload);
      }
      ls.set("tx_last_submit", Date.now());
      track("demo_request_completed", { intent, employees: d.employees, role: d.role });
      form.reset();
      say(intent === "specialist" ? "Obrigado. Um especialista de RH vai contactá-lo em breve." : "Obrigado. Vamos contactá-lo para agendar a sua demonstração.", "ok");
    } catch (err) {
      say("Não foi possível enviar o pedido. Verifique a ligação e tente novamente.", "err");
      track("demo_request_error", { message: String(err).slice(0, 120) });
    }
  });
})();
