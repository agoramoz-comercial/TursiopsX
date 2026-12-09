/* TursiopsX — Master Onboarding & Discovery System™ (diagnostico.html).
   Schema-driven step wizard. Answers -> client-side CRM qualification (hidden from the user;
   the backend MUST recompute it, see docs/WAITLIST-OPERATIONS.md §8). No dependencies (GSAP optional). */
(() => {
  "use strict";
  const CFG = Object.assign({ endpoint: "", formVersion: "dev", pricing: {} }, window.TX_CONFIG || {});
  const $ = s => document.querySelector(s);
  const g = window.gsap, reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
               set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } }, del(k) { try { localStorage.removeItem(k); } catch { /* */ } } };
  const DRAFT = "tx_dx_draft";
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- Schema ---------- */
  const EMP = ["1-10", "11-25", "26-50", "51-100", "101-250", "251-500", "501-1000", "1000+"];
  const STEPS = [
    { id: "s1", sec: "Identificação da empresa", title: "Vamos conhecer a sua organização.", fields: [
      { n: "company", t: "text", l: "Nome da empresa", req: 1, ac: "organization" },
      { n: "sector", t: "select", l: "Sector de actividade", req: 1, o: ["Tecnologia", "Telecomunicações", "Banca", "Seguros", "Construção", "Energia", "Mineração", "Agricultura", "Educação", "Saúde", "Logística", "Retalho", "Hotelaria", "ONG", "Governo", "Outro"] },
      { n: "city", t: "select", l: "Cidade principal", req: 1, o: ["Maputo", "Matola", "Beira", "Nampula", "Tete", "Quelimane", "Chimoio", "Pemba", "Outras"] },
      { n: "employees", t: "radio", l: "Quantos colaboradores tem actualmente?", req: 1, o: EMP },
      { n: "branches", t: "radio", l: "Quantas filiais ou escritórios possui?", req: 1, o: ["1", "2-5", "6-10", "11+"] }] },
    { id: "s1b", sec: "Identificação da empresa", title: "Como o podemos contactar?", fields: [
      { n: "name", t: "text", l: "O seu nome", req: 1, ac: "name" },
      { n: "email", t: "email", l: "Email profissional", req: 1, ac: "email" },
      { n: "phone", t: "tel", l: "Telefone / WhatsApp", ac: "tel" }] },
    { id: "s2", sec: "Perfil do decisor", title: "Qual é o seu papel na decisão?", fields: [
      { n: "role", t: "radio", l: "Qual é o seu cargo?", req: 1, o: ["CEO", "Founder", "CFO", "COO", "Director de RH", "Gestor de RH", "Administrador", "Director Geral", "Outro"] },
      { n: "authority", t: "radio", l: "Tem poder de decisão para contratar sistemas de RH?", req: 1, o: ["Sim", "Participo na decisão", "Não"] },
      { n: "stakeholders", t: "check", l: "Quem, além de si, participa na decisão?", o: ["CEO", "CFO", "RH", "Administração", "TI", "Compras", "Conselho de Administração"] }] },
    { id: "s3", sec: "Estado actual", title: "Como gere hoje os seus colaboradores?", fields: [
      { n: "tools", t: "check", l: "Ferramentas utilizadas", req: 1, o: ["Excel", "Google Sheets", "Papel", "WhatsApp", "ERP", "Sistema de RH", "Sistema interno", "Outro"] },
      { n: "has_hris", t: "radio", l: "Possui actualmente algum sistema de RH?", req: 1, o: ["Sim", "Não"] },
      { n: "hris_name", t: "text", l: "Qual?", show: a => a.has_hris === "Sim" },
      { n: "hris_sat", t: "scale", l: "Nível de satisfação com o sistema actual", lo: "Nada satisfeito", hi: "Muito satisfeito", show: a => a.has_hris === "Sim" }] },
    { id: "s4", sec: "Diagnóstico de dor", title: "Onde está a dor hoje?", fields: [
      { n: "challenges", t: "check", l: "Quais os maiores desafios do departamento de RH? Seleccione todos.", req: 1, o: ["Processamento de salários", "Férias", "Gestão de faltas", "Contratos", "Recrutamento", "Retenção de talentos", "Avaliação de desempenho", "Comunicação interna", "Formação", "Compliance", "Relatórios", "Auditorias", "Produtividade", "Rotatividade", "Outros"] }] },
    { id: "s4b", sec: "Diagnóstico de dor", title: "O peso da administração.", fields: [
      { n: "admin_hours", t: "radio", l: "Horas semanais da equipa de RH em tarefas administrativas", req: 1, o: ["Menos de 5 horas", "5-10 horas", "10-20 horas", "20-40 horas", "Mais de 40 horas"] },
      { n: "payroll", t: "check", l: "O payroll é processado:", req: 1, o: ["Manualmente", "Excel", "ERP", "Sistema RH", "Outsourcing"] },
      { n: "payroll_errors", t: "radio", l: "Já ocorreram erros salariais nos últimos 12 meses?", req: 1, o: ["Sim", "Não"] },
      { n: "hires", t: "radio", l: "Quantas contratações faz por ano?", req: 1, o: ["1-10", "11-50", "51-100", "100+"] }] },
    { id: "s5", sec: "Maturidade digital", title: "Qual é a maturidade digital do seu RH?", fields: [
      { n: "digital", t: "scale", l: "Como classificaria a digitalização do RH?", req: 1, lo: "Totalmente manual", hi: "Totalmente digital" },
      { n: "dashboards", t: "radio", l: "Possui dashboards de RH?", req: 1, o: ["Sim", "Não"] },
      { n: "answers", t: "matrix", l: "Consegue responder imediatamente a estas perguntas?", req: 1, o: ["Taxa de rotatividade", "Taxa de absentismo", "Custo por contratação", "Tempo médio de contratação", "Desempenho por equipa", "Risco de saída de talentos"] }] },
    { id: "s6", sec: "Impacto financeiro", title: "O custo invisível.", fields: [
      { n: "hidden_costs", t: "check", l: "Qual considera ser o maior custo oculto da gestão actual?", req: 1, o: ["Tempo perdido", "Processos manuais", "Erros", "Retrabalho", "Falta de produtividade", "Atrasos", "Falta de visibilidade", "Rotatividade", "Auditorias", "Compliance"] },
      { n: "monthly_loss", t: "radio", l: "Quanto estima perder mensalmente por ineficiência operacional?", req: 1, o: ["Menos de 10.000 MZN", "10.000 - 50.000 MZN", "50.000 - 100.000 MZN", "100.000 - 500.000 MZN", "Mais de 500.000 MZN"] }] },
    { id: "s7", sec: "Interesse em soluções", title: "Que funcionalidades mais lhe interessam?", fields: [
      { n: "interest", t: "groups", l: "Seleccione as que fazem sentido para si.", req: 1, o: {
        "People": ["Cadastro", "Organograma", "Portal do colaborador"], "Payroll": ["Salários", "Benefícios", "Recibos"],
        "Recruitment": ["ATS", "Banco de talentos"], "Performance": ["KPIs", "Avaliações"],
        "Workforce Analytics": ["Dashboards", "BI"], "AI": ["IA de RH", "Previsão de rotatividade", "Assistente inteligente"] } }] },
    { id: "s8", sec: "Urgência", title: "Quando quer mudar?", fields: [
      { n: "timeline", t: "radio", l: "Quando pretende implementar uma solução?", req: 1, o: ["Imediatamente", "Próximos 30 dias", "Próximos 90 dias", "Próximos 6 meses", "Ainda estou a avaliar"] },
      { n: "budget", t: "radio", l: "O projecto tem orçamento aprovado?", req: 1, o: ["Sim", "Parcialmente", "Ainda não"] },
      { n: "investment", t: "radio", l: "Intervalo de investimento anual previsto", req: 1, o: ["Menos de 50.000 MZN", "50.000-150.000 MZN", "150.000-500.000 MZN", "500.000-1.500.000 MZN", "1.500.000 MZN+"] }] },
    { id: "s9", sec: "Impacto esperado", title: "O que estaria em jogo?", fields: [
      { n: "impact", t: "textarea", l: "Se o Tursiops X reduzir significativamente a carga administrativa do RH, melhorar a produtividade e der visibilidade total da força de trabalho, qual seria o impacto para a sua organização?" },
      { n: "reason", t: "textarea", l: "Qual seria a principal razão para avançar com o projecto?" },
      { n: "concern", t: "textarea", l: "Qual seria a principal preocupação antes de tomar uma decisão?" }] },
    { id: "s10", sec: "Avaliação executiva", title: "Uma visão executiva.", fields: [
      { n: "one_problem", t: "radio", l: "Se pudesse resolver apenas UM problema hoje, qual escolheria?", req: 1, o: ["Payroll", "Recrutamento", "Retenção", "Desempenho", "Produtividade", "Compliance", "Gestão de pessoas", "Analytics", "Automação"] },
      { n: "strategic", t: "radio", l: "O seu RH ajuda hoje a tomar decisões estratégicas?", req: 1, o: ["Sim", "Parcialmente", "Não"] },
      { n: "vision_24m", t: "textarea", l: "Onde pretende que a empresa esteja nos próximos 24 meses?" }] },
    { id: "final", sec: "Antes de agendar", title: "Imagine que daqui a 12 meses o seu RH continua exactamente igual.", sub: "Os mesmos processos. Os mesmos atrasos. As mesmas limitações. As mesmas dificuldades de crescimento.", fields: [
      { n: "cost_of_inaction", t: "textarea", l: "Qual seria o impacto para a sua organização?", req: 1 },
      { n: "consent", t: "consent", req: 1 }] }
  ];

  /* ---------- Render ---------- */
  const host = $("#dx-steps"), nav = $("#dx-nav"), meta = $("#dx-meta"), bar = $("#dx-bar"), status = $("#dx-status");
  let A = ls.get(DRAFT, {}), cur = -1;
  const started = Date.now();

  function fieldHTML(f) {
    const id = "f_" + f.n, req = f.req ? " required" : "", star = f.req ? "" : ' <small>(opcional)</small>';
    const val = A[f.n];
    switch (f.t) {
      case "text": case "email": case "tel":
        return `<label class="dx-f" for="${id}"><span>${f.l}${star}</span><input id="${id}" name="${f.n}" type="${f.t}" maxlength="160"${f.ac ? ` autocomplete="${f.ac}"` : ""}${req} value="${esc(val || "")}"></label>`;
      case "textarea":
        return `<label class="dx-f" for="${id}"><span>${f.l}${star}</span><textarea id="${id}" name="${f.n}" rows="3" maxlength="1200"${req}>${esc(val || "")}</textarea></label>`;
      case "select":
        return `<label class="dx-f" for="${id}"><span>${f.l}${star}</span><select id="${id}" name="${f.n}"${req}><option value="">Seleccione…</option>${f.o.map(o => `<option${val === o ? " selected" : ""}>${o}</option>`).join("")}</select></label>`;
      case "radio": case "check": {
        const type = f.t === "radio" ? "radio" : "checkbox", arr = Array.isArray(val) ? val : [val];
        return `<fieldset class="dx-f" data-n="${f.n}"${req}><legend>${f.l}${star}</legend><div class="dx-chips">${f.o.map(o =>
          `<label class="dx-chip"><input type="${type}" name="${f.n}" value="${esc(o)}"${arr.includes(o) ? " checked" : ""}><span>${o}</span></label>`).join("")}</div></fieldset>`;
      }
      case "groups": {
        const arr = val || [];
        return `<fieldset class="dx-f" data-n="${f.n}"${req}><legend>${f.l}${star}</legend><div class="dx-groups">${Object.entries(f.o).map(([gname, opts]) =>
          `<div class="dx-group"><b>${gname}</b><div class="dx-chips">${opts.map(o => { const v = gname + ": " + o;
            return `<label class="dx-chip"><input type="checkbox" name="${f.n}" value="${esc(v)}"${arr.includes(v) ? " checked" : ""}><span>${o}</span></label>`; }).join("")}</div></div>`).join("")}</div></fieldset>`;
      }
      case "scale": {
        const v = val || 5;
        return `<div class="dx-f dx-scale"><span>${f.l}${star}</span><div class="dx-scale__row"><input type="range" id="${id}" name="${f.n}" min="1" max="10" step="1" value="${v}" aria-valuetext="${v} de 10"><output for="${id}">${v}</output></div><div class="dx-scale__lab"><small>1 · ${f.lo}</small><small>10 · ${f.hi}</small></div></div>`;
      }
      case "matrix": {
        const m = val || {};
        return `<fieldset class="dx-f" data-n="${f.n}"${req}><legend>${f.l}</legend><div class="dx-matrix" role="table">${f.o.map((q, i) =>
          `<div class="dx-mrow" role="row"><span role="cell">${q}</span><div class="dx-chips">${["Sim", "Não"].map(o =>
            `<label class="dx-chip dx-chip--sm"><input type="radio" name="${f.n}_${i}" value="${o}"${m[q] === o ? " checked" : ""} data-q="${esc(q)}"><span>${o}</span></label>`).join("")}</div></div>`).join("")}</div></fieldset>`;
      }
      case "consent":
        return `<label class="check dx-consent"><input type="checkbox" name="consent" required${val ? " checked" : ""}> Aceito ser contactado pela Tursiops X sobre este diagnóstico, nos termos do <a href="legal.html#privacy">Aviso de Privacidade</a>.</label>`;
    }
    return "";
  }

  function renderStep(i, dir = 1) {
    const s = STEPS[i];
    const html = `<section class="dx-step" aria-labelledby="dx-t-${s.id}">
      <p class="eyebrow">${String(i + 1).padStart(2, "0")} · ${s.sec}</p>
      <h1 class="dx-title" id="dx-t-${s.id}" tabindex="-1">${s.title}</h1>${s.sub ? `<p class="lede">${s.sub}</p>` : ""}
      <div class="dx-fields">${s.fields.map(f => `<div class="dx-wrap" data-f="${f.n}"${f.show && !f.show(A) ? " hidden" : ""}>${fieldHTML(f)}</div>`).join("")}</div></section>`;
    host.innerHTML = html;
    const pct = Math.round((i / STEPS.length) * 100);
    bar.style.width = Math.max(pct, 3) + "%";
    meta.textContent = `Passo ${i + 1} de ${STEPS.length} · ${pct}% concluído`;
    $("#dx-prev").style.visibility = i === 0 ? "hidden" : "visible";
    $("#dx-next").innerHTML = i === STEPS.length - 1 ? 'Ver o meu diagnóstico <i aria-hidden="true">→</i>' : 'Seguinte <i aria-hidden="true">→</i>';
    const step = host.firstElementChild;
    if (g && !reduced) {
      g.fromTo(step, { opacity: 0, x: 40 * dir }, { opacity: 1, x: 0, duration: .55, ease: "power3.out" });
      g.from(step.querySelectorAll(".dx-wrap"), { opacity: 0, y: 16, stagger: .05, duration: .5, ease: "power3.out", delay: .1 });
    }
    step.querySelector(".dx-title").focus({ preventScroll: true });
  }

  /* ---------- Collect / validate ---------- */
  function collect() {
    const s = STEPS[cur];
    s.fields.forEach(f => {
      const wrap = host.querySelector(`[data-f="${f.n}"]`);
      if (!wrap || wrap.hidden) { delete A[f.n]; return; }
      if (f.t === "check" || f.t === "groups") A[f.n] = [...wrap.querySelectorAll("input:checked")].map(x => x.value);
      else if (f.t === "radio") A[f.n] = (wrap.querySelector("input:checked") || {}).value || "";
      else if (f.t === "matrix") { const m = {}; wrap.querySelectorAll("input:checked").forEach(x => { m[x.dataset.q] = x.value; }); A[f.n] = m; }
      else if (f.t === "consent") A[f.n] = wrap.querySelector("input").checked;
      else { const el = wrap.querySelector("input,select,textarea"); A[f.n] = el.type === "range" ? +el.value : el.value.replace(/[\u0000-\u001F\u007F<>]/g, " ").trim().slice(0, 1200); }
    });
    const { consent, ...draft } = A; ls.set(DRAFT, draft);
  }
  function validate() {
    let bad = null;
    STEPS[cur].fields.forEach(f => {
      const wrap = host.querySelector(`[data-f="${f.n}"]`); if (!wrap || wrap.hidden || !f.req) return;
      const v = A[f.n];
      let ok = Array.isArray(v) ? v.length > 0 : f.t === "matrix" ? Object.keys(v || {}).length === 6 : f.t === "consent" ? v === true : v !== "" && v != null;
      if (ok && f.t === "email") ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
      wrap.classList.toggle("is-bad", !ok);
      if (!ok && !bad) bad = wrap;
    });
    if (bad) { say(STEPS[cur].fields.find(f => f.n === bad.dataset.f).t === "email" ? "Indique um email válido." : "Responda às perguntas assinaladas para continuar.", "err"); bad.querySelector("input,select,textarea")?.focus(); return false; }
    say(""); return true;
  }
  const say = (m, c) => { status.className = "form-status " + (c || ""); status.textContent = m; };

  /* ---------- Qualification (internal, never shown) ---------- */
  function qualify(a) {
    const empIdx = EMP.indexOf(a.employees), br = ["1", "2-5", "6-10", "11+"].indexOf(a.branches);
    const size = [4, 8, 12, 16, 20, 23, 25, 25][empIdx] ?? 0;
    const hours = ["Menos de 5 horas", "5-10 horas", "10-20 horas", "20-40 horas", "Mais de 40 horas"].indexOf(a.admin_hours);
    const pain = Math.min(20, Math.min((a.challenges || []).length, 6) * 1.5 + Math.max(hours, 0) * 2 + (a.payroll_errors === "Sim" ? 3 : 0));
    const auth = { "Sim": 15, "Participo na decisão": 9, "Não": 3 }[a.authority] ?? 0;
    const urg = { "Imediatamente": 15, "Próximos 30 dias": 13, "Próximos 90 dias": 9, "Próximos 6 meses": 5, "Ainda estou a avaliar": 2 }[a.timeline] ?? 0;
    const bud = ({ "Sim": 9, "Parcialmente": 5, "Ainda não": 1 }[a.budget] ?? 0) + ([0, 2, 4, 5, 6][["Menos de 50.000 MZN", "50.000-150.000 MZN", "150.000-500.000 MZN", "500.000-1.500.000 MZN", "1.500.000 MZN+"].indexOf(a.investment)] ?? 0);
    const noAns = Object.values(a.answers || {}).filter(v => v === "Não").length;
    const gap = Math.min(10, (10 - (a.digital || 5)) * 0.6 + noAns * 0.8 + (a.dashboards === "Não" ? 1 : 0));
    const score = Math.round(Math.min(100, size + pain + auth + urg + bud + gap));
    const urgency = urg >= 13 ? "Alta" : urg >= 9 ? "Média" : "Baixa";
    const icp = score >= 70 ? "High" : score >= 45 ? "Medium" : "Low";
    const close = (urg >= 13 && bud >= 9) || score >= 75 ? "Quente" : (urg >= 9 || bud >= 7) && score >= 45 ? "Morna" : "Fria";
    const big = empIdx >= 5 || br >= 2;
    const potential = (["Governo", "ONG"].includes(a.sector) && empIdx >= 5) ? "Government" : big ? "Enterprise" : empIdx >= 2 ? "Professional" : "Starter";
    // MRR/ARR only when pricing is configured (config.js → pricing: { Starter: MZN per employee/month, ... })
    const mid = [5, 18, 38, 75, 175, 375, 750, 1500][empIdx] || 0;
    const ppe = +(CFG.pricing || {})[potential] || 0;
    const mrr = ppe ? Math.round(mid * ppe) : null;
    return { lead_score: score, icp_fit: icp, urgency, contract_potential: potential, close_probability: close, mrr_est: mrr, arr_est: mrr ? mrr * 12 : null,
             breakdown: { size, pain: Math.round(pain), authority: auth, urgency: urg, budget: bud, maturity_gap: Math.round(gap) }, model: "dx-v1 (client estimate, recompute server-side)" };
  }

  /* ---------- Submit ---------- */
  async function submit() {
    if ($("#dx-hp").value) return;
    if (Date.now() - started < 20000) { say("Submissão demasiado rápida. Reveja as respostas e tente novamente.", "err"); return; }
    if (Date.now() - ls.get("tx_last_submit", 0) < 30000) { say("Acabámos de receber um pedido deste navegador. Aguarde alguns segundos.", "err"); return; }
    const p = new URLSearchParams(location.search), utm = {};
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "ref"].forEach(k => { if (p.get(k)) utm[k] = p.get(k).slice(0, 120); });
    const { consent, ...answers } = A, now = new Date().toISOString(), crm = qualify(answers);
    const payload = { type: "discovery", answers, crm, consents: { contact: true, captured_at: now, text_version: CFG.formVersion },
      source: { utm, referrer: document.referrer.slice(0, 300), page: location.pathname },
      meta: { submitted_at: now, form_version: "DX-2026.12-v1", completion_ms: Date.now() - started, lang: document.documentElement.lang } };
    $("#dx-next").disabled = true; say("A enviar…");
    try {
      if (CFG.endpoint) {
        const r = await fetch(CFG.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), keepalive: true });
        if (!r.ok) throw new Error("HTTP " + r.status);
      } else {
        const ob = ls.get("tx_demo_outbox", []); ob.push(payload); ls.set("tx_demo_outbox", ob.slice(-20));
        console.warn("[TursiopsX] DEMO MODE — sem endpoint em assets/js/config.js; diagnóstico guardado só em localStorage.");
      }
      (window.dataLayer = window.dataLayer || []).push({ event: "discovery_completed", icp_fit: crm.icp_fit, ts: now });
      ls.set("tx_last_submit", Date.now()); ls.del(DRAFT);
      result(crm);
    } catch (e) {
      $("#dx-next").disabled = false; say("Não foi possível enviar. Verifique a ligação e tente novamente.", "err");
    }
  }

  function result(crm) {
    nav.hidden = true; say(""); bar.style.width = "100%"; meta.textContent = "Diagnóstico concluído";
    const band = crm.icp_fit === "High" ? { k: "hi", h: "Excelente notícia.", p: "A sua organização apresenta características de forte alinhamento com a plataforma Tursiops X.", lvl: "Alinhamento forte" }
      : crm.icp_fit === "Medium" ? { k: "md", h: "Bom potencial.", p: "A sua organização tem desafios em que o Tursiops X pode fazer uma diferença real.", lvl: "Bom alinhamento" }
      : { k: "lo", h: "Obrigado pelo seu diagnóstico.", p: "Vamos analisar as suas respostas e indicar-lhe o caminho mais adequado para a fase actual da sua organização.", lvl: "Em análise" };
    const steps = ["Recebemos o seu diagnóstico.", "Um especialista Tursiops X analisa as suas respostas.", "Preparamos um Executive Workforce Assessment para a sua organização.", "Realizamos uma demonstração estratégica adaptada à sua realidade.", "Apresentamos um plano de transformação para RH, Payroll e Gestão de Talentos."];
    host.innerHTML = `<section class="dx-step dx-result dx-result--${band.k}" aria-labelledby="dx-res">
      <div class="dx-ring" aria-hidden="true"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" class="dx-ring__bg"/><circle cx="60" cy="60" r="52" class="dx-ring__fg"/></svg><span>✓</span></div>
      <p class="eyebrow">Score Executivo Tursiops X™ · ${band.lvl}</p>
      <h1 class="dx-title" id="dx-res" tabindex="-1">${band.h}</h1>
      <p class="lede">${band.p} Com base nas suas respostas, os nossos especialistas vão preparar uma demonstração personalizada, focada nos desafios específicos da sua empresa.</p>
      <h2 class="dx-next-t">O que acontece agora?</h2>
      <ol class="timeline dx-tl">${steps.map(s => `<li class="on"><b>${s}</b></li>`).join("")}</ol>
      <div class="ctas"><a class="btn" href="index.html">Voltar ao site</a><a class="btn btn--ghost" href="dashboard.html">Ver painel demo ↗</a></div></section>`;
    const r = host.querySelector("#dx-res"); r.focus({ preventScroll: true });
    const fg = host.querySelector(".dx-ring__fg"), target = { hi: .92, md: .68, lo: .4 }[band.k];
    if (g && !reduced) {
      g.fromTo(fg, { strokeDashoffset: 327 }, { strokeDashoffset: 327 * (1 - target), duration: 1.6, ease: "power3.out" });
      g.from(host.querySelectorAll(".dx-result > *:not(.dx-ring)"), { opacity: 0, y: 20, stagger: .08, duration: .6, ease: "power3.out", delay: .3 });
      g.from(host.querySelectorAll(".dx-tl li"), { opacity: 0, x: -16, stagger: .12, duration: .5, delay: .9 });
    } else fg.style.strokeDashoffset = 327 * (1 - target);
  }

  /* ---------- Flow ---------- */
  function intro() {
    host.innerHTML = `<section class="dx-step dx-intro" aria-labelledby="dx-intro">
      <p class="eyebrow">Diagnóstico gratuito · ≈ 5 minutos</p>
      <h1 class="dx-title dx-title--xl" id="dx-intro" tabindex="-1">Bem-vindo ao futuro da <span class="grad">gestão de pessoas.</span></h1>
      <p class="lede">Em menos de 5 minutos analisamos a estrutura actual da sua organização e mostramos se o Tursiops X é adequado para a sua realidade.</p>
      <p class="lede dx-sub">Esta avaliação ajuda os nossos especialistas a compreender os seus processos, desafios e objectivos, para preparar uma demonstração personalizada.</p>
      <ul class="dx-pills"><li>10 secções</li><li>Respostas confidenciais</li><li>Pode continuar mais tarde</li></ul>
      <div class="ctas"><button type="button" class="btn" id="dx-start">${Object.keys(A).length ? "Continuar diagnóstico" : "Começar diagnóstico"} <i aria-hidden="true">→</i></button>
      ${Object.keys(A).length ? '<button type="button" class="btn btn--ghost" id="dx-reset">Recomeçar</button>' : ""}</div></section>`;
    meta.textContent = ""; bar.style.width = "0%";
    $("#dx-start").addEventListener("click", () => { nav.hidden = false; cur = 0; renderStep(0); (window.dataLayer = window.dataLayer || []).push({ event: "discovery_started" }); });
    $("#dx-reset")?.addEventListener("click", () => { A = {}; ls.del(DRAFT); intro(); });
    if (g && !reduced) g.from(host.querySelectorAll(".dx-intro > *"), { opacity: 0, y: 24, stagger: .08, duration: .7, ease: "power3.out" });
  }

  $("#dx-form").addEventListener("submit", e => {
    e.preventDefault(); if (cur < 0) return;
    collect(); if (!validate()) return;
    if (cur === STEPS.length - 1) submit(); else { cur++; renderStep(cur, 1); scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" }); }
  });
  $("#dx-prev").addEventListener("click", () => { if (cur <= 0) return; collect(); cur--; renderStep(cur, -1); say(""); });
  host.addEventListener("input", e => {
    if (e.target.type === "range") { const o = e.target.nextElementSibling; o.textContent = e.target.value; e.target.setAttribute("aria-valuetext", e.target.value + " de 10"); }
    if (cur >= 0) { collect(); STEPS[cur].fields.forEach(f => { if (!f.show) return; const w = host.querySelector(`[data-f="${f.n}"]`); w.hidden = !f.show(A); }); }
    e.target.closest(".dx-wrap")?.classList.remove("is-bad");
  });
  host.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.tagName === "TEXTAREA" && !e.shiftKey && !e.ctrlKey) return; });
  window.txDiscovery = { qualify };
  intro();
})();
