/* Tursiops X Enterprise — protótipo clicável (dados sintéticos, sem servidor).
   Multiempresa, BI avançado, API, IA (simulada por regras), integrações e gestor de conta.
   Os dados do grupo são gerados de forma determinística; só o estado editável fica em localStorage. */
(function () {
  'use strict';
  var KEY = 'tx_ent_demo', P = window.TXPayroll;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var fmtN = function (n) { return Math.round(n).toLocaleString('pt-PT'); };
  var kmzn = function (n) { return n >= 1e6 ? (n / 1e6).toLocaleString('pt-PT', { maximumFractionDigits: 2 }) + ' M MT' : fmtN(n / 1e3) + ' mil MT'; };
  var MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  var TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);

  // ---------- dados sintéticos determinísticos ----------
  function rng(seed) { return function () { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
  var COS = [
    { id: 'c1', name: 'Logística Demo, Lda.', city: 'Maputo', size: 140, units: ['Armazém', 'Transportes', 'Comercial', 'Administração'], seed: 11 },
    { id: 'c2', name: 'Agro Demo, S.A.', city: 'Nampula', size: 220, units: ['Campo', 'Processamento', 'Manutenção', 'Administração'], seed: 29 },
    { id: 'c3', name: 'Serviços Demo, Lda.', city: 'Beira', size: 85, units: ['Operações', 'Atendimento', 'Tecnologia', 'Administração'], seed: 47 }
  ];
  var FIRST = ['Ana', 'Abel', 'Carla', 'Dércio', 'Elsa', 'Fernando', 'Graça', 'Hélio', 'Inês', 'Jorge', 'Lúcia', 'Manuel', 'Nádia', 'Óscar', 'Paula', 'Rui', 'Sónia', 'Tomás', 'Vânia', 'Zito'];
  var LAST = ['Cossa', 'Tembe', 'Sitoe', 'Langa', 'Bila', 'Muianga', 'Guambe', 'Nhantumbo', 'Macuácua', 'Mabunda', 'Chongo', 'Massingue', 'Matsinhe', 'Uamusse', 'Zandamela'];
  var BASE = { 'Armazém': 16000, 'Transportes': 19000, 'Comercial': 26000, 'Administração': 34000, 'Campo': 11500, 'Processamento': 14500, 'Manutenção': 22000, 'Operações': 21000, 'Atendimento': 17500, 'Tecnologia': 52000 };
  var G = (function build() {
    var periods = []; for (var i = 11; i >= 0; i--) { var d = new Date(TODAY.getFullYear(), TODAY.getMonth() - i, 1); periods.push(d.getFullYear() + '-' + pad(d.getMonth() + 1)); }
    var emps = [], hist = {};
    COS.forEach(function (c) {
      var r = rng(c.seed);
      for (var k = 0; k < c.size; k++) {
        var unit = c.units[Math.floor(r() * r() * c.units.length * 1.3) % c.units.length], senior = r() < 0.08;
        var base = Math.round(BASE[unit] * (0.8 + r() * 0.7) * (senior ? 3.2 : 1) / 100) * 100;
        if (c.id === 'c2' && k === 17) base = 310000; // outlier sintético para a IA detectar
        emps.push({ id: c.id + '-' + k, co: c.id, no: c.id.toUpperCase() + '-' + pad(k + 1), name: FIRST[Math.floor(r() * FIRST.length)] + ' ' + LAST[Math.floor(r() * LAST.length)], unit: unit, title: senior ? 'Chefe de ' + unit.toLowerCase() : 'Técnico/a de ' + unit.toLowerCase(), base: base, allowances: Math.round(base * 0.06), dependents: Math.floor(r() * 4) });
      }
      hist[c.id] = periods.map(function (p, i) {
        var hc = Math.round(c.size * (0.86 + 0.14 * i / 11) + (r() - 0.5) * 4), exits = Math.max(0, Math.round(hc * (0.008 + r() * 0.02) + (c.id === 'c2' && i > 8 ? 4 : 0)));
        var ot = {}; c.units.forEach(function (u, j) { ot[u] = Math.round((40 + r() * 120) * (c.id === 'c1' && u === 'Transportes' && i === 11 ? 2.4 : 1) * (j === 3 ? 0.3 : 1)); });
        return { p: p, hc: hc, exits: exits, ot: ot };
      });
    });
    return { periods: periods, emps: emps, hist: hist };
  })();
  var coName = function (id) { return id === 'all' ? 'Grupo (consolidado)' : COS.filter(function (c) { return c.id === id; })[0].name; };
  var pLabel = function (p) { return MONTHS[+p.slice(5) - 1] + ' ' + p.slice(2, 4); };

  // ---------- estado editável ----------
  var S;
  function seed() {
    return { v: 1, role: 'group', co: 'all', keys: [{ id: 'k1', name: 'ERP do grupo (leitura)', prefix: 'txk_live_4f2a', scopes: ['people:read', 'payroll:read'], co: 'all', created: '2026-09-02', last: 'hoje', status: 'ACTIVE' }],
      hooks: [{ id: 'h1', url: 'https://erp.demo.example/hooks/tursiopsx', events: ['payroll.approved', 'employee.created'], status: 'ACTIVE', deliveries: [] }],
      integ: { bank: 'ACTIVE', acct: 'AVAILABLE', sso: 'AVAILABLE', clock: 'AVAILABLE' },
      tickets: [{ id: 'T-1042', subject: 'Migração de saldos de férias da Agro Demo', prio: 'Normal', status: 'Em curso', at: '2026-12-02' }],
      dismissed: [], reviewed: [], audit: [] };
  }
  function load() { try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) { S = null; } if (!S || S.v !== 1) { S = seed(); log('demo.seeded', 'Dados sintéticos criados', 'sistema'); save(); } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (_) {} }
  var ROLES = { group: 'Administrador do grupo', coadmin: 'Administrador da empresa', dev: 'Integrador (API)' };
  function log(action, detail, actor) { S.audit.unshift({ at: new Date().toISOString(), actor: actor || ROLES[S.role], action: action, detail: detail }); }
  function toast(msg, bad) { var t = $('#es-toast'); t.textContent = msg; t.className = 'es-toast is-on' + (bad ? ' is-bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(function () { t.className = 'es-toast'; }, 4200); }
  var scope = function () { return S.role === 'coadmin' ? 'c1' : S.co; }; // o admin da empresa só vê a sua
  var inScope = function (coId) { var s = scope(); return s === 'all' || s === coId; };
  var cos = function () { return COS.filter(function (c) { return inScope(c.id); }); };

  // ---------- cálculos ----------
  var cache = {};
  function slip(e) { return cache[e.id] || (cache[e.id] = P.payslip(e, {}, {})); }
  function agg(coIds) {
    var t = { hc: 0, gross: 0, cost: 0, inss: 0, irps: 0, net: 0 };
    G.emps.forEach(function (e) { if (coIds.indexOf(e.co) < 0) return; var s = slip(e); t.hc++; t.gross += s.gross; t.cost += s.cost; t.inss += s.inssW + s.inssE; t.irps += s.irps; t.net += s.net; });
    return t;
  }
  function turnover(coId) { var h = G.hist[coId], ex = h.reduce(function (a, x) { return a + x.exits; }, 0), avg = h.reduce(function (a, x) { return a + x.hc; }, 0) / h.length; return ex / avg * 100; }
  function median(a) { a = a.slice().sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }

  // ---------- IA (simulada por regras, com evidência e revisão humana) ----------
  function insights() {
    var out = [];
    cos().forEach(function (c) {
      var h = G.hist[c.id], last = h[h.length - 1];
      c.units.forEach(function (u) {
        var prev = h.slice(-4, -1).map(function (x) { return x.ot[u]; }), avg = prev.reduce(function (a, b) { return a + b; }, 0) / prev.length;
        if (last.ot[u] > avg * 1.6 && last.ot[u] > 100) out.push({ id: 'ot-' + c.id + u, sev: 'alta', co: c.id, title: 'Horas extra em ' + u + ' subiram ' + Math.round((last.ot[u] / avg - 1) * 100) + '%', why: c.name + ': ' + last.ot[u] + ' h este mês vs média de ' + Math.round(avg) + ' h nos 3 meses anteriores.', act: 'Rever escalas e confirmar se compensa contratar; verificar limites da Lei do Trabalho.' });
      });
      var t = turnover(c.id); if (t > 18) out.push({ id: 'to-' + c.id, sev: 'média', co: c.id, title: 'Rotatividade anual de ' + t.toFixed(1).replace('.', ',') + '% em ' + c.city, why: 'Saídas nos últimos 3 meses acima da tendência (' + h.slice(-3).map(function (x) { return x.exits; }).join(', ') + ').', act: 'Fazer entrevistas de saída e comparar salários com o mercado local.' });
      var byTitle = {}; G.emps.forEach(function (e) { if (e.co === c.id) (byTitle[e.title] = byTitle[e.title] || []).push(e); });
      Object.keys(byTitle).forEach(function (tl) { var l = byTitle[tl]; if (l.length < 5) return; var m = median(l.map(function (e) { return e.base; })); l.forEach(function (e) { if (e.base > m * 4) out.push({ id: 'sal-' + e.id, sev: 'média', co: c.id, title: 'Salário fora do padrão: ' + e.no, why: e.title + ' com ' + fmtN(e.base) + ' MT vs mediana de ' + fmtN(m) + ' MT na mesma função (' + l.length + ' pessoas).', act: 'Confirmar se é erro de digitação ou função mal classificada.' }); }); });
    });
    return out.filter(function (x) { return S.dismissed.indexOf(x.id) < 0; });
  }
  function ask(q) {
    q = q.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    var target = cos().filter(function (c) { return q.indexOf(c.city.toLowerCase()) >= 0 || q.indexOf(c.name.split(' ')[0].toLowerCase()) >= 0; });
    var ids = (target.length ? target : cos()).map(function (c) { return c.id; }), label = target.length ? target.map(function (c) { return c.name; }).join(', ') : (scope() === 'all' ? 'o grupo' : coName(scope()));
    var t = agg(ids);
    if (/custo|massa|salar/.test(q)) return 'O custo mensal com pessoal em ' + label + ' é de ' + kmzn(t.cost) + ' (bruto ' + kmzn(t.gross) + ' + INSS da empresa). Fonte: payroll do mês, ' + fmtN(t.hc) + ' colaboradores.';
    if (/quant|headcount|colaborador|pessoas/.test(q)) return label + ' tem ' + fmtN(t.hc) + ' colaboradores activos.';
    if (/rotativ|saida|turnover/.test(q)) return ids.map(function (id) { return coName(id) + ': ' + turnover(id).toFixed(1).replace('.', ',') + '% ao ano'; }).join(' · ') + '. Cálculo: saídas em 12 meses ÷ headcount médio.';
    if (/extra|overtime/.test(q)) return ids.map(function (id) { var l = G.hist[id][11]; return coName(id) + ': ' + fmtN(Object.keys(l.ot).reduce(function (a, u) { return a + l.ot[u]; }, 0)) + ' h'; }).join(' · ') + ' (mês corrente).';
    if (/irps|imposto|inss/.test(q)) return 'Em ' + label + ': IRPS retido ' + kmzn(t.irps) + ' e INSS (3% + 4%) ' + kmzn(t.inss) + ' este mês.';
    return 'Ainda não sei responder a isso nesta demo. Experimente: "custo em Nampula", "quantas pessoas", "rotatividade", "horas extra" ou "IRPS". No produto, as respostas vêm de um modelo de IA que só consulta dados a que o utilizador tem acesso, sempre com a fonte indicada.';
  }

  // ---------- gráficos ----------
  var COL = ['#3be8ff', '#a62beb', '#ff4fd8', '#39ff88', '#ffc845'];
  function lineChart(series) { // [{name, values}]
    var w = 600, h = 220, all = [].concat.apply([], series.map(function (s) { return s.values; })), max = Math.max.apply(null, all) * 1.1, min = Math.min.apply(null, all) * 0.9, n = G.periods.length;
    var x = function (i) { return 30 + i * (w - 40) / (n - 1); }, y = function (v) { return h - (v - min) / (max - min) * (h - 20); };
    return '<svg class="pr-chart" viewBox="0 0 ' + w + ' ' + (h + 28) + '" role="img" aria-label="Evolução do headcount por empresa">' +
      [0, 0.5, 1].map(function (f) { var v = min + (max - min) * f; return '<line x1="30" x2="' + w + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="rgba(255,255,255,.08)"/><text x="0" y="' + (y(v) + 4) + '" class="pr-l">' + fmtN(v) + '</text>'; }).join('') +
      series.map(function (s, k) { var pts = s.values.map(function (v, i) { return x(i) + ',' + y(v); }).join(' '); return '<polyline points="' + pts + '" fill="none" stroke="' + COL[k] + '" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/><circle cx="' + x(n - 1) + '" cy="' + y(s.values[n - 1]) + '" r="5" fill="' + COL[k] + '"/>'; }).join('') +
      G.periods.map(function (p, i) { return i % 2 ? '' : '<text x="' + x(i) + '" y="' + (h + 22) + '" text-anchor="middle" class="pr-l">' + pLabel(p) + '</text>'; }).join('') + '</svg>' +
      '<ul class="pr-legend pr-legend--row">' + series.map(function (s, k) { return '<li><i class="pr-sw pr-sw--' + [0, 1, 2][k] + '"></i>' + esc(s.name) + ' <b>' + fmtN(s.values[n - 1]) + '</b></li>'; }).join('') + '</ul>';
  }
  function heat(c) {
    var h = G.hist[c.id].slice(-6), max = Math.max.apply(null, [].concat.apply([], h.map(function (x) { return c.units.map(function (u) { return x.ot[u]; }); })));
    return '<div class="es-tablewrap"><table class="es-table en-heat"><thead><tr><th>' + esc(c.city) + '</th>' + h.map(function (x) { return '<th>' + pLabel(x.p) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      c.units.map(function (u) { return '<tr><td>' + u + '</td>' + h.map(function (x) { return '<td class="en-h' + Math.min(5, Math.floor(x.ot[u] / max * 5.99)) + '">' + x.ot[u] + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }
  function hist(ids) {
    var bands = [[0, 15000], [15000, 25000], [25000, 40000], [40000, 70000], [70000, 150000], [150000, 1e9]], cnt = bands.map(function () { return 0; });
    G.emps.forEach(function (e) { if (ids.indexOf(e.co) < 0) return; bands.forEach(function (b, i) { if (e.base >= b[0] && e.base < b[1]) cnt[i]++; }); });
    var max = Math.max.apply(null, cnt), lab = ['< 15k', '15–25k', '25–40k', '40–70k', '70–150k', '150k+'];
    return '<svg class="pr-chart" viewBox="0 0 600 220" role="img" aria-label="Distribuição salarial"><defs><linearGradient id="eh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d79bff"/><stop offset="1" stop-color="#2f5bff" stop-opacity=".5"/></linearGradient></defs>' +
      cnt.map(function (v, i) { var bh = 160 * v / max; return '<rect x="' + (20 + i * 96) + '" y="' + (180 - bh) + '" width="72" height="' + bh + '" rx="8" fill="url(#eh)"/><text x="' + (56 + i * 96) + '" y="' + (172 - bh) + '" text-anchor="middle" class="pr-t">' + v + '</text><text x="' + (56 + i * 96) + '" y="204" text-anchor="middle" class="pr-l">' + lab[i] + '</text>'; }).join('') + '</svg>';
  }

  // ---------- navegação ----------
  var NAV = [['group', 'Visão do grupo', ['group', 'coadmin']], ['bi', 'BI avançado', ['group', 'coadmin']], ['ai', 'Inteligência artificial', ['group', 'coadmin']], ['api', 'API e webhooks', ['group', 'dev']], ['integrations', 'Integrações', ['group', 'coadmin', 'dev']], ['account', 'Gestor de conta', ['group', 'coadmin']], ['audit', 'Auditoria', ['group']]];
  var home = function () { return S.role === 'dev' ? 'api' : 'group'; };
  function allowed(r) { var n = NAV.filter(function (x) { return x[0] === r; })[0]; return !!n && n[2].indexOf(S.role) >= 0; }
  function route() { var h = (location.hash || '#/' + home()).slice(2).split('/'); return h[0] || home(); }
  function head(t, sub, actions) { return '<header class="es-head"><div><h1>' + t + '</h1>' + (sub ? '<p class="es-sub">' + sub + '</p>' : '') + '</div>' + (actions || '') + '</header>'; }
  function tile(label, val, note) { return '<div class="es-tile pr-tile"><span>' + label + '</span><b>' + val + '</b>' + (note ? '<small>' + note + '</small>' : '') + '</div>'; }
  function renderCo() {
    var sel = $('#en-co'), opts = S.role === 'coadmin' ? [COS[0]] : [{ id: 'all', name: 'Grupo (consolidado)' }].concat(COS);
    sel.innerHTML = opts.map(function (c) { return '<option value="' + c.id + '"' + (c.id === scope() ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('');
    sel.disabled = S.role !== 'group';
  }
  function render() {
    var r = route(); if (!allowed(r)) r = home();
    renderCo();
    var ins = S.role === 'dev' ? 0 : insights().filter(function (x) { return S.reviewed.indexOf(x.id) < 0; }).length;
    $('#es-nav').innerHTML = '<ul>' + NAV.filter(function (n) { return n[2].indexOf(S.role) >= 0; }).map(function (n) { return '<li><a href="#/' + n[0] + '"' + (n[0] === r ? ' aria-current="page"' : '') + '>' + n[1] + (n[0] === 'ai' && ins ? ' <span class="pr-count">' + ins + '</span>' : '') + '</a></li>'; }).join('') +
      '<li><a href="professional.html">Módulos do Professional ↗</a></li></ul><p class="es-nav__who">' + ROLES[S.role] + '<br><small>' + esc(coName(scope())) + '</small></p>';
    var m = $('#es-main'); m.innerHTML = VIEWS[r]();
    if (render.focus) { m.focus({ preventScroll: true }); render.focus = false; }
  }

  // ---------- vistas ----------
  var VIEWS = {};
  VIEWS.group = function () {
    var ids = cos().map(function (c) { return c.id; }), t = agg(ids);
    var out = head(scope() === 'all' ? 'Visão do grupo' : esc(coName(scope())), ids.length + ' empresa(s) · dados isolados por empresa, consolidados só para quem tem permissão no grupo.') +
      '<div class="es-tiles">' + tile('Colaboradores', fmtN(t.hc)) + tile('Custo mensal com pessoal', kmzn(t.cost)) + tile('INSS (3% + 4%)', kmzn(t.inss)) + tile('IRPS retido', kmzn(t.irps)) + tile('Salário médio bruto', fmtN(t.gross / t.hc) + ' MT') + '</div>';
    out += '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Empresa</th><th>Cidade</th><th>Colaboradores</th><th>Custo/mês</th><th>Custo médio</th><th>Rotatividade (12m)</th><th>Payroll de ' + MONTHS[TODAY.getMonth()] + '</th></tr></thead><tbody>' +
      cos().map(function (c, i) { var a = agg([c.id]); return '<tr><td><b>' + esc(c.name) + '</b></td><td>' + c.city + '</td><td>' + fmtN(a.hc) + '</td><td>' + kmzn(a.cost) + '</td><td>' + fmtN(a.cost / a.hc) + ' MT</td><td>' + turnover(c.id).toFixed(1).replace('.', ',') + '%</td><td>' + ['<span class="es-badge es-badge--approved">Aprovado</span>', '<span class="es-badge es-badge--pending_approval">Em aprovação</span>', '<span class="es-badge es-badge--draft">Rascunho</span>'][i % 3] + '</td></tr>'; }).join('') + '</tbody></table></div>';
    return out + '<section class="es-card"><h2>Headcount · últimos 12 meses</h2>' + lineChart(cos().map(function (c) { return { name: c.city, values: G.hist[c.id].map(function (x) { return x.hc; }) }; })) + '</section>';
  };
  VIEWS.bi = function () {
    var ids = cos().map(function (c) { return c.id; });
    return head('BI avançado', 'Indicadores cruzados entre empresas, unidades e meses. Exportações respeitam as permissões e ficam na auditoria.', '<div class="es-quick"><button class="btn btn--sm btn--ghost" data-act="bi-csv">Exportar dataset (CSV)</button></div>') +
      '<div class="pr-grid"><section class="es-card"><h2>Distribuição salarial (base)</h2>' + hist(ids) + '</section><section class="es-card"><h2>Custo por empresa</h2><ul class="en-bars">' +
      (function () { var tot = cos().map(function (c) { return [c, agg([c.id]).cost]; }), mx = Math.max.apply(null, tot.map(function (x) { return x[1]; })); return tot.map(function (x, i) { return (function (w) { return '<li><span>' + esc(x[0].city) + '</span><span class="en-track"><i class="en-bar pr-sw--' + i + ' pr-w' + w + '"></i>' + (w < 100 ? '<i class="pr-w' + (100 - w) + '"></i>' : '') + '</span><b>' + kmzn(x[1]) + '</b></li>'; })(Math.max(1, Math.round(x[1] / mx * 100))); }).join(''); })() + '</ul></section></div>' +
      '<section class="es-card"><h2>Mapa de calor · horas extra por unidade (6 meses)</h2>' + cos().map(heat).join('') + '<p class="es-sub">Quanto mais intensa a cor, mais horas extra. Use-o para antecipar contratações e custos.</p></section>';
  };
  VIEWS.ai = function () {
    var list = insights();
    return head('Inteligência artificial', 'Alertas gerados a partir dos seus dados, sempre com evidência. Nenhuma decisão é automática: uma pessoa revê cada alerta.') +
      '<div class="es-alert">Demo: estes alertas são simulados com regras. No produto, os modelos de IA só usam dados a que o utilizador tem acesso e registam cada resposta na auditoria.</div>' +
      (list.length ? list.map(function (x) { var done = S.reviewed.indexOf(x.id) >= 0; return '<article class="es-card en-ins en-ins--' + (x.sev === 'alta' ? 'hi' : 'md') + '"><p class="en-sev">Prioridade ' + x.sev + ' · ' + esc(coName(x.co)) + (done ? ' · revisto' : '') + '</p><h2>' + esc(x.title) + '</h2><p><b>Evidência:</b> ' + esc(x.why) + '</p><p><b>Sugestão:</b> ' + esc(x.act) + '</p>' + (done ? '' : '<div class="es-actions"><button class="btn btn--sm" data-act="ins-ok" data-id="' + x.id + '">Marcar como revisto</button><button class="btn btn--sm btn--ghost" data-act="ins-no" data-id="' + x.id + '">Descartar</button></div>') + '</article>'; }).join('') : '<div class="es-empty"><p>Sem alertas pendentes.</p></div>') +
      '<section class="es-card"><h2>Pergunte aos seus dados</h2><form id="ask-form" class="es-cols en-ask"><label class="es-f"><span>Pergunta</span><input id="ask-q" maxlength="160" placeholder="Ex.: qual é o custo em Nampula?" required></label><button class="btn btn--sm">Perguntar</button></form><output id="ask-o" class="en-answer" aria-live="polite"></output></section>';
  };
  VIEWS.api = function () {
    var base = 'https://api.tursiopsx.online/v1';
    return head('API e webhooks', 'API REST com chaves por âmbito e por empresa, limites de pedidos e registo de cada chamada.') +
      '<section class="es-card"><h2>Chaves de API</h2><div class="es-tablewrap"><table class="es-table"><thead><tr><th>Nome</th><th>Chave</th><th>Âmbitos</th><th>Empresa</th><th>Criada</th><th>Estado</th><th></th></tr></thead><tbody>' +
      S.keys.map(function (k) { return '<tr><td>' + esc(k.name) + '</td><td><code>' + esc(k.prefix) + '••••••••</code></td><td>' + k.scopes.map(function (s) { return '<code>' + s + '</code>'; }).join(' ') + '</td><td>' + esc(coName(k.co)) + '</td><td>' + k.created + '</td><td>' + (k.status === 'ACTIVE' ? '<span class="es-badge es-badge--approved">Activa</span>' : '<span class="es-badge es-badge--rejected">Revogada</span>') + '</td><td>' + (k.status === 'ACTIVE' ? '<button class="btn btn--sm btn--ghost" data-act="revoke" data-id="' + k.id + '">Revogar</button>' : '') + '</td></tr>'; }).join('') + '</tbody></table></div>' +
      '<form id="key-form" class="es-cols"><label class="es-f"><span>Nome</span><input id="key-n" required maxlength="60" placeholder="Ex.: Integração contabilidade"></label><label class="es-f"><span>Empresa</span><select id="key-c">' + [{ id: 'all', name: 'Grupo' }].concat(COS).map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('') + '</select></label><fieldset class="es-f en-scopes"><span>Âmbitos</span>' + ['people:read', 'payroll:read', 'leave:read', 'leave:write', 'documents:read'].map(function (s) { return '<label class="es-check"><input type="checkbox" name="sc" value="' + s + '"' + (s === 'people:read' ? ' checked' : '') + '> ' + s + '</label>'; }).join('') + '</fieldset><button class="btn btn--sm">Criar chave</button></form><div id="key-new" aria-live="polite"></div></section>' +
      '<section class="es-card"><h2>Exemplo de pedido</h2><pre class="en-code"><code>curl ' + base + '/employees?company=c1 \\\n  -H "Authorization: Bearer txk_live_…"</code></pre><pre class="en-code"><code>{ "data": [ { "id": "C1-01", "name": "(sintético)", "unit": "Armazém", "status": "ACTIVE" } ],\n  "next_cursor": "eyJpZCI6IkMxLTUwIn0" }</code></pre><ul class="es-list"><li><code>GET /employees</code> · <code>GET /payroll-runs/{period}</code> · <code>GET /leave-requests</code> · <code>POST /leave-requests</code></li><li>Limite: 600 pedidos/min por chave · paginação por cursor · idempotência em POST (<code>Idempotency-Key</code>)</li></ul></section>' +
      '<section class="es-card"><h2>Webhooks</h2>' + S.hooks.map(function (hk) { return '<div class="en-hook"><p><code>' + esc(hk.url) + '</code> · ' + hk.events.map(function (e) { return '<code>' + e + '</code>'; }).join(' ') + ' <button class="btn btn--sm btn--ghost" data-act="ping" data-id="' + hk.id + '">Enviar teste</button></p>' + (hk.deliveries.length ? '<ol class="es-audit">' + hk.deliveries.map(function (d) { return '<li><time>' + esc(d.at) + '</time><code>' + d.event + '</code><span>HTTP ' + d.code + ' · ' + d.ms + ' ms</span><small>assinatura HMAC-SHA256</small></li>'; }).join('') + '</ol>' : '') + '</div>'; }).join('') +
      '<form id="hook-form" class="es-cols"><label class="es-f"><span>URL (https)</span><input id="hook-u" type="url" required placeholder="https://"></label><label class="es-f"><span>Evento</span><select id="hook-e"><option>payroll.approved</option><option>employee.created</option><option>leave.approved</option><option>contract.expiring</option></select></label><button class="btn btn--sm">Adicionar webhook</button></form></section>';
  };
  var INTEG = [
    ['bank', 'Bancos · ficheiro de pagamentos', 'Gera o ficheiro de transferências de salários a partir do payroll aprovado.'],
    ['acct', 'Software de contabilidade', 'Exporta lançamentos de salários, INSS e IRPS por centro de custo (CSV).'],
    ['sso', 'Single sign-on (SAML / OIDC)', 'Entrar com a conta da empresa e desactivar acessos num só lugar.'],
    ['clock', 'Relógios de ponto', 'Importa marcações para calcular horas extra e faltas.'],
    ['mpesa', 'Carteiras móveis (M-Pesa, e-Mola)', 'Pagamento de salários a quem não tem conta bancária.']
  ];
  VIEWS.integrations = function () {
    return head('Integrações', 'Ligações activadas por empresa, com credenciais guardadas cifradas e registo de cada sincronização.') + '<div class="en-integ">' +
      INTEG.map(function (i) {
        var st = i[0] === 'mpesa' ? 'ROADMAP' : S.integ[i[0]];
        return '<article class="es-card"><h2>' + i[1] + '</h2><p class="es-sub">' + i[2] + '</p><p>' + (st === 'ACTIVE' ? '<span class="es-badge es-badge--approved">Ligada</span>' : st === 'ROADMAP' ? '<span class="es-badge es-badge--draft">Em roadmap</span>' : '<span class="es-badge">Disponível</span>') + '</p>' +
          (S.role === 'dev' || st === 'ROADMAP' ? '' : '<button class="btn btn--sm' + (st === 'ACTIVE' ? ' btn--ghost' : '') + '" data-act="integ" data-id="' + i[0] + '">' + (st === 'ACTIVE' ? 'Desligar' : 'Ligar') + '</button>') + '</article>';
      }).join('') + '</div>';
  };
  VIEWS.account = function () {
    return head('Gestor de conta dedicado', 'Um ponto de contacto para implementação, formação e suporte prioritário.') +
      '<div class="pr-grid"><section class="es-card"><h2>O seu gestor (exemplo)</h2><dl class="es-dl"><dt>Nome</dt><dd>Gestor de conta · demo</dd><dt>Contacto</dt><dd>gestor@demo.example</dd><dt>Reunião de acompanhamento</dt><dd>Mensal</dd></dl><h2>Níveis de serviço (metas)</h2><table class="es-table"><thead><tr><th>Prioridade</th><th>Primeira resposta</th></tr></thead><tbody><tr><td>Crítica (payroll bloqueado)</td><td>1 hora útil</td></tr><tr><td>Alta</td><td>4 horas úteis</td></tr><tr><td>Normal</td><td>1 dia útil</td></tr></tbody></table><p class="es-sub">Metas comerciais a confirmar em contrato.</p></section>' +
      '<section class="es-card"><h2>Pedidos de suporte</h2><ul class="es-list">' + S.tickets.map(function (t) { return '<li><b>' + t.id + '</b> · ' + esc(t.subject) + ' <span class="es-badge">' + esc(t.prio) + '</span> <small>' + esc(t.status) + ' · ' + t.at + '</small></li>'; }).join('') + '</ul><form id="tk-form" class="es-form"><label class="es-f"><span>Assunto</span><input id="tk-s" required maxlength="100"></label><label class="es-f"><span>Prioridade</span><select id="tk-p"><option>Normal</option><option>Alta</option><option>Crítica</option></select></label><button class="btn btn--sm">Abrir pedido</button></form></section></div>';
  };
  VIEWS.audit = function () { return head('Auditoria do grupo', 'Inclui chamadas de API, exportações e alterações de integrações.') + '<ol class="es-audit">' + S.audit.map(function (a) { return '<li><time>' + esc(new Date(a.at).toLocaleString('pt-PT')) + '</time><code>' + esc(a.action) + '</code><span>' + esc(a.detail) + '</span><small>' + esc(a.actor) + '</small></li>'; }).join('') + '</ol>'; };

  // ---------- acções ----------
  function csv(rows, file) {
    var cell = function (v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿# Protótipo — dados sintéticos\n' + rows.map(function (r) { return r.map(cell).join(','); }).join('\n')], { type: 'text/csv;charset=utf-8' })); a.download = file; document.body.appendChild(a); a.click(); a.remove();
  }
  function randKey() { var a = new Uint8Array(18); crypto.getRandomValues(a); return 'txk_live_' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('').slice(0, 32); }
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-act]'); if (!t) return; var a = t.getAttribute('data-act'), id = t.getAttribute('data-id');
    if (a === 'reset') { if (!window.confirm('Repor todos os dados sintéticos?')) return; localStorage.removeItem(KEY); load(); location.hash = '#/' + home(); toast('Demo reposta.'); }
    if (a === 'ins-ok') { S.reviewed.push(id); log('ai.insight_reviewed', id); toast('Alerta marcado como revisto.'); }
    if (a === 'ins-no') { S.dismissed.push(id); log('ai.insight_dismissed', id); toast('Alerta descartado.'); }
    if (a === 'revoke') { var k = S.keys.filter(function (x) { return x.id === id; })[0]; k.status = 'REVOKED'; log('api.key_revoked', k.name); toast('Chave revogada. Pedidos com ela passam a falhar com 401.'); }
    if (a === 'ping') { var h = S.hooks.filter(function (x) { return x.id === id; })[0]; h.deliveries.unshift({ at: new Date().toLocaleTimeString('pt-PT'), event: h.events[0], code: 200, ms: 120 + Math.floor(Math.random() * 200) }); h.deliveries = h.deliveries.slice(0, 5); log('webhook.test_sent', h.url); toast('Evento de teste entregue (simulado).'); }
    if (a === 'integ') { S.integ[id] = S.integ[id] === 'ACTIVE' ? 'AVAILABLE' : 'ACTIVE'; log('integration.' + (S.integ[id] === 'ACTIVE' ? 'connected' : 'disconnected'), id); toast(S.integ[id] === 'ACTIVE' ? 'Integração ligada (simulado).' : 'Integração desligada.'); }
    if (a === 'bi-csv') { var ids = cos().map(function (c) { return c.id; }); csv([['empresa', 'periodo', 'headcount', 'saidas', 'horas_extra']].concat([].concat.apply([], ids.map(function (cid) { return G.hist[cid].map(function (x) { return [coName(cid), x.p, x.hc, x.exits, Object.keys(x.ot).reduce(function (s, u) { return s + x.ot[u]; }, 0)]; }); }))), 'tursiopsx-demo-bi.csv'); log('report.exported', 'BI · ' + coName(scope())); }
    save(); if (a !== 'reset') render();
  });
  document.addEventListener('submit', function (ev) {
    var f = ev.target; ev.preventDefault();
    if (f.id === 'ask-form') { var q = $('#ask-q').value.trim(); $('#ask-o').textContent = ask(q); log('ai.question', q.slice(0, 80)); save(); return; }
    if (f.id === 'key-form') {
      var sc = Array.prototype.map.call(f.querySelectorAll('[name=sc]:checked'), function (x) { return x.value; }); if (!sc.length) return toast('Escolha pelo menos um âmbito.', true);
      var key = randKey(); S.keys.push({ id: 'k' + Date.now(), name: $('#key-n').value.trim().slice(0, 60), prefix: key.slice(0, 13), scopes: sc, co: $('#key-c').value, created: TODAY.toISOString().slice(0, 10), status: 'ACTIVE' });
      log('api.key_created', $('#key-n').value.trim() + ' · ' + sc.join(' ')); save(); render();
      $('#key-new').innerHTML = '<div class="es-alert"><b>Copie agora:</b> <code class="en-key">' + esc(key) + '</code><br><small>Por segurança, a chave completa não volta a ser mostrada. Guardamos apenas um hash.</small></div>'; return;
    }
    if (f.id === 'hook-form') { var u = $('#hook-u').value.trim(); if (!/^https:\/\//.test(u)) return toast('O URL tem de usar https.', true); S.hooks.push({ id: 'h' + Date.now(), url: u.slice(0, 200), events: [$('#hook-e').value], status: 'ACTIVE', deliveries: [] }); log('webhook.created', u); }
    if (f.id === 'tk-form') { var n = 'T-' + (1043 + S.tickets.length - 1); S.tickets.unshift({ id: n, subject: $('#tk-s').value.trim().slice(0, 100), prio: $('#tk-p').value, status: 'Aberto', at: TODAY.toISOString().slice(0, 10) }); log('support.ticket_opened', n); toast('Pedido ' + n + ' aberto. O seu gestor foi notificado (simulado).'); }
    save(); render();
  });
  window.addEventListener('hashchange', function () { render.focus = true; render(); document.body.classList.remove('es-nav-open'); $('#es-burger').setAttribute('aria-expanded', 'false'); });

  load();
  var rs = $('#es-role'); rs.value = S.role;
  rs.addEventListener('change', function () { S.role = rs.value; log('demo.role_switched', 'Ver como ' + ROLES[S.role], 'demo'); save(); location.hash = '#/' + home(); render(); toast('A ver como ' + ROLES[S.role] + '.'); });
  $('#en-co').addEventListener('change', function () { S.co = this.value; log('group.company_switched', coName(S.co)); save(); render(); });
  $('#es-burger').addEventListener('click', function () { var o = document.body.classList.toggle('es-nav-open'); this.setAttribute('aria-expanded', String(o)); });
  if (!location.hash) location.hash = '#/' + home();
  render();
})();
