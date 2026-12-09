/* Tursiops X Professional — protótipo clicável (dados sintéticos, sem servidor).
   Payroll, INSS, IRPS, dashboards, aprovações e portal do colaborador.
   Cálculos em assets/js/payroll-engine.js (funções puras). No produto real tudo é validado no servidor. */
(function () {
  'use strict';
  var KEY = 'tx_pro_demo', P = window.TXPayroll;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var uid = function (p) { return p + Math.random().toString(36).slice(2, 9); };
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var mzn = function (n) { return (Math.round(n * 100) / 100).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' MT'; };
  var kmzn = function (n) { return n >= 1e6 ? (n / 1e6).toLocaleString('pt-PT', { maximumFractionDigits: 2 }) + ' M MT' : Math.round(n / 1e3).toLocaleString('pt-PT') + ' mil MT'; };
  var TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);
  var MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  var periodOf = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1); };
  var shiftP = function (p, n) { var a = p.split('-'), d = new Date(+a[0], +a[1] - 1 + n, 1); return periodOf(d); };
  var pLabel = function (p) { var a = p.split('-'); return MONTHS[+a[1] - 1] + ' ' + a[0]; };
  var CUR = periodOf(TODAY);

  var ROLES = { admin: 'Director', rh: 'RH / Payroll', gestor: 'Gestor', colab: 'Colaborador' };
  var ME = { admin: 'e1', rh: 'e2', gestor: 'e3', colab: 'e5' };
  var RUN_ST = { DRAFT: 'Rascunho', CALCULATED: 'Calculado', SUBMITTED: 'Submetido para aprovação', APPROVED: 'Aprovado', PAID: 'Pago (fechado)', RETURNED: 'Devolvido' };
  var REQ_ST = { PENDING_APPROVAL: 'Pendente', APPROVED: 'Aprovado', REJECTED: 'Rejeitado' };
  var REQ_KIND = { advance: 'Adiantamento salarial', overtime: 'Horas extra', bank: 'Alteração de dados bancários', salary: 'Alteração salarial' };
  var S;

  function seed() {
    var emp = function (id, no, name, unit, title, mgr, base, allow, dep, bank) { return { id: id, no: no, name: name, unit: unit, title: title, manager: mgr, base: base, allowances: allow, dependents: dep, nuit: '4' + no.replace(/\D/g, '').padStart(8, '0'), nib: '0001 0000 ' + bank + ' 7', email: name.split(' ')[0].toLowerCase() + '@demo.example' }; };
    var e = [
      emp('e1', 'P-001', 'Carla Nhantumbo', 'Direcção', 'Directora-geral', null, 180000, 15000, 2, '1100 2233'),
      emp('e2', 'P-002', 'Helena Cossa', 'Administração', 'Responsável de RH e payroll', 'e1', 95000, 6000, 1, '2200 3344'),
      emp('e3', 'P-003', 'Jorge Macuácua', 'Operações', 'Chefe de operações', 'e1', 82000, 5000, 3, '3300 4455'),
      emp('e4', 'P-004', 'Inês Tembe', 'Operações', 'Técnica de campo', 'e3', 32000, 2500, 0, '4400 5566'),
      emp('e5', 'P-005', 'Nelson Chissano', 'Operações', 'Motorista', 'e3', 18500, 1500, 2, '5500 6677'),
      emp('e6', 'P-006', 'Rosa Sitoe', 'Comercial', 'Vendedora', 'e8', 26000, 3000, 1, '6600 7788'),
      emp('e7', 'P-007', 'Abel Mondlane', 'Operações', 'Técnico de manutenção', 'e3', 24000, 2000, 4, '7700 8899'),
      emp('e8', 'P-008', 'Lúcia Bila', 'Comercial', 'Gestora comercial', 'e1', 68000, 4000, 1, '8800 9900'),
      emp('e9', 'P-009', 'Samuel Guambe', 'Comercial', 'Vendedor', 'e8', 21500, 1500, 0, '9900 1122'),
      emp('e10', 'P-010', 'Fátima Muianga', 'Administração', 'Contabilista', 'e2', 54000, 3500, 2, '1010 2121'),
      emp('e11', 'P-011', 'Tomás Langa', 'Operações', 'Guarda', 'e3', 11800, 800, 3, '1212 3434'),
      emp('e12', 'P-012', 'Graça Massingue', 'Administração', 'Recepcionista', 'e2', 14500, 1000, 1, '1313 4545')
    ];
    var s = { v: 1, role: 'rh', employees: e, irpsTable: JSON.parse(JSON.stringify(P.IRPS_TABLE)), cfg: { inssWorker: 0.03, inssEmployer: 0.04, overtimeRate: 1.5, monthHours: 195 }, runs: {}, requests: [], audit: [] };
    // 6 meses de histórico pagos, com pequenas variações sintéticas
    for (var i = 6; i >= 1; i--) {
      var p = shiftP(CUR, -i), vars = {};
      e.forEach(function (x, k) { vars[x.id] = { overtimeHours: (k + i) % 4 === 0 ? 8 + i : 0, absenceDays: (k * i) % 11 === 3 ? 1 : 0, bonus: i === 1 && x.unit === 'Comercial' ? 5000 : 0, advance: 0 }; });
      s.runs[p] = { period: p, status: 'PAID', vars: vars, submittedBy: 'e2', approvedBy: 'e1', paidAt: p + '-25' };
    }
    var cv = {}; e.forEach(function (x) { cv[x.id] = { overtimeHours: 0, absenceDays: 0, bonus: 0, advance: 0 }; });
    cv.e4.overtimeHours = 12; cv.e7.absenceDays = 1;
    s.runs[CUR] = { period: CUR, status: 'DRAFT', vars: cv };
    s.requests = [
      { id: 'q1', kind: 'advance', emp: 'e5', amount: 4000, note: 'Despesas escolares', status: 'PENDING_APPROVAL', at: CUR + '-05' },
      { id: 'q2', kind: 'overtime', emp: 'e4', hours: 12, note: 'Avaria na linha de Matola', status: 'PENDING_APPROVAL', at: CUR + '-08' },
      { id: 'q3', kind: 'bank', emp: 'e9', nib: '0008 0000 5544 3322 1', note: 'Mudança de banco', status: 'PENDING_APPROVAL', at: CUR + '-09' }
    ];
    return s;
  }
  function load() {
    try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) { S = null; }
    if (!S || S.v !== 1 || !S.runs[CUR]) { S = seed(); log('demo.seeded', 'tenant', 'Dados sintéticos criados', 'sistema'); save(); }
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (_) {} }
  function me() { return ME[S.role]; }
  function emp(id) { return S.employees.filter(function (x) { return x.id === id; })[0]; }
  function name(id) { var e = emp(id); return e ? e.name : '—'; }
  function log(action, res, detail, actor) { S.audit.unshift({ at: new Date().toISOString(), actor: actor || name(me()) + ' (' + ROLES[S.role] + ')', action: action, res: res, detail: detail }); }
  function toast(msg, bad) { var t = $('#es-toast'); t.textContent = msg; t.className = 'es-toast is-on' + (bad ? ' is-bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(function () { t.className = 'es-toast'; }, 4200); }
  var isPay = function () { return S.role === 'admin' || S.role === 'rh'; };

  // ---------- cálculo ----------
  function slip(run, id) { var e = emp(id); return P.payslip(e, run.vars[id] || {}, { inssWorker: S.cfg.inssWorker, inssEmployer: S.cfg.inssEmployer, overtimeRate: S.cfg.overtimeRate, monthHours: S.cfg.monthHours, irpsTable: S.irpsTable }); }
  function totals(run) {
    var t = { gross: 0, inssW: 0, inssE: 0, irps: 0, net: 0, cost: 0, overtime: 0, advance: 0, byUnit: {} };
    S.employees.forEach(function (e) { var s = slip(run, e.id); ['gross', 'inssW', 'inssE', 'irps', 'net', 'cost', 'overtime', 'advance'].forEach(function (k) { t[k] += s[k]; }); t.byUnit[e.unit] = (t.byUnit[e.unit] || 0) + s.cost; });
    return t;
  }
  function periods() { return Object.keys(S.runs).sort(); }

  // ---------- navegação ----------
  var NAV = [
    ['dash', 'Painel', ['admin', 'rh', 'gestor']],
    ['payroll', 'Payroll', ['admin', 'rh']],
    ['inss', 'INSS', ['admin', 'rh']],
    ['irps', 'IRPS', ['admin', 'rh']],
    ['approvals', 'Aprovações', ['admin', 'rh', 'gestor']],
    ['portal', 'Portal do colaborador', ['admin', 'rh', 'gestor', 'colab']],
    ['settings', 'Definições fiscais', ['admin', 'rh']],
    ['audit', 'Auditoria', ['admin']]
  ];
  function allowed(r) { var n = NAV.filter(function (x) { return x[0] === r; })[0]; return n ? n[2].indexOf(S.role) >= 0 : r === 'slip'; }
  function home() { return S.role === 'colab' ? 'portal' : 'dash'; }
  function route() { var h = (location.hash || '#/' + home()).slice(2).split('/'); return { r: h[0] || home(), a: h[1], b: h[2] }; }
  function renderNav(cur) {
    var pend = S.requests.filter(canDecide).length + (S.runs[CUR].status === 'SUBMITTED' && S.role === 'admin' ? 1 : 0);
    $('#es-nav').innerHTML = '<ul>' + NAV.filter(function (n) { return n[2].indexOf(S.role) >= 0; }).map(function (n) {
      return '<li><a href="#/' + n[0] + '"' + (n[0] === cur ? ' aria-current="page"' : '') + '>' + n[1] + (n[0] === 'approvals' && pend ? ' <span class="pr-count">' + pend + '</span>' : '') + '</a></li>';
    }).join('') + '<li><a href="essential.html">Módulos do Essential ↗</a></li></ul><p class="es-nav__who">' + esc(name(me())) + '<br><small>' + ROLES[S.role] + '</small></p>';
  }
  function render() {
    var rt = route(); if (!allowed(rt.r)) rt = { r: home() };
    renderNav(rt.r);
    var m = $('#es-main'); m.innerHTML = (VIEWS[rt.r] || VIEWS[home()])(rt.a, rt.b);
    if (render.focus) { m.focus({ preventScroll: true }); render.focus = false; }
  }
  function badge(st, map) { return '<span class="es-badge es-badge--' + esc(st).toLowerCase() + '">' + esc(map[st] || st) + '</span>'; }
  function head(t, sub, actions) { return '<header class="es-head"><div><h1>' + t + '</h1>' + (sub ? '<p class="es-sub">' + sub + '</p>' : '') + '</div>' + (actions || '') + '</header>'; }
  function tile(label, val, href, note) { return '<a class="es-tile pr-tile" href="' + href + '"><span>' + label + '</span><b>' + val + '</b>' + (note ? '<small>' + note + '</small>' : '') + '</a>'; }

  // ---------- gráficos SVG (vidro) ----------
  function barChart(rows) { // rows: [[label, value]]
    var max = Math.max.apply(null, rows.map(function (r) { return r[1]; })) * 1.15, w = 560, h = 220, bw = w / rows.length;
    return '<svg class="pr-chart" viewBox="0 0 ' + w + ' ' + (h + 30) + '" role="img" aria-label="Custo total da massa salarial por mês">' +
      '<defs><linearGradient id="gb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7ff3ff" stop-opacity=".95"/><stop offset="1" stop-color="#2f5bff" stop-opacity=".45"/></linearGradient>' +
      '<linearGradient id="gv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d79bff" stop-opacity=".95"/><stop offset="1" stop-color="#a62beb" stop-opacity=".5"/></linearGradient>' +
      '<linearGradient id="gs" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".4" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>' +
      [0.25, 0.5, 0.75, 1].map(function (f) { return '<line x1="0" x2="' + w + '" y1="' + (h - h * f) + '" y2="' + (h - h * f) + '" stroke="rgba(255,255,255,.08)"/>'; }).join('') +
      rows.map(function (r, i) {
        var bh = h * r[1] / max, x = i * bw + bw * 0.2, cur = i === rows.length - 1;
        return '<rect x="' + x + '" y="' + (h - bh) + '" width="' + bw * 0.6 + '" height="' + bh + '" rx="8" fill="url(#' + (cur ? 'gv' : 'gb') + ')"/><rect x="' + x + '" y="' + (h - bh) + '" width="' + bw * 0.2 + '" height="' + bh + '" rx="6" fill="url(#gs)"/>' +
          '<text x="' + (x + bw * 0.3) + '" y="' + (h - bh - 8) + '" text-anchor="middle" class="pr-t">' + Math.round(r[1] / 1e3) + 'k</text><text x="' + (x + bw * 0.3) + '" y="' + (h + 20) + '" text-anchor="middle" class="pr-l">' + r[0] + '</text>';
      }).join('') + '</svg>';
  }
  var COLORS = ['#3be8ff', '#a62beb', '#ff4fd8', '#39ff88', '#ffc845', '#2f5bff'];
  function donut(parts) { // [[label, value]]
    var tot = parts.reduce(function (a, p) { return a + p[1]; }, 0), c = 2 * Math.PI * 70, off = 0;
    return '<div class="pr-donut"><svg viewBox="0 0 180 180" role="img" aria-label="Custo por unidade"><circle cx="90" cy="90" r="70" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="22"/>' +
      parts.map(function (p, i) { var len = c * p[1] / tot, s = '<circle cx="90" cy="90" r="70" fill="none" stroke="' + COLORS[i % 6] + '" stroke-opacity=".85" stroke-width="22" stroke-dasharray="' + len + ' ' + (c - len) + '" stroke-dashoffset="' + (-off) + '" transform="rotate(-90 90 90)"/>'; off += len; return s; }).join('') +
      '<circle cx="90" cy="90" r="58" fill="none" stroke="rgba(255,255,255,.25)"/><text x="90" y="88" text-anchor="middle" class="pr-t">' + kmzn(tot) + '</text><text x="90" y="106" text-anchor="middle" class="pr-l">custo/mês</text></svg>' +
      '<ul class="pr-legend">' + parts.map(function (p, i) { return '<li><i class="pr-sw pr-sw--' + i + '"></i>' + esc(p[0]) + ' <b>' + Math.round(p[1] / tot * 100) + '%</b></li>'; }).join('') + '</ul></div>';
  }
  function stack(t) { // composição do custo
    var parts = [['Líquido pago', t.net, 0], ['IRPS retido', t.irps, 2], ['INSS trabalhador', t.inssW, 1], ['INSS empresa', t.inssE, 4], ['Adiantamentos', t.advance, 3]];
    return '<div class="pr-stack" role="img" aria-label="Composição do custo total">' + parts.map(function (p) { return '<span class="pr-seg pr-sw--' + p[2] + ' pr-w' + Math.max(1, Math.round(p[1] / t.cost * 100)) + '" title="' + esc(p[0]) + '"></span>'; }).join('') + '</div><ul class="pr-legend pr-legend--row">' +
      parts.map(function (p) { return '<li><i class="pr-sw pr-sw--' + p[2] + '"></i>' + p[0] + ' <b>' + mzn(p[1]) + '</b></li>'; }).join('') + '</ul>';
  }

  // ---------- vistas ----------
  var VIEWS = {};
  VIEWS.dash = function () {
    var run = S.runs[CUR], t = totals(run), ps = periods(), prev = totals(S.runs[shiftP(CUR, -1)]);
    var delta = Math.round((t.cost - prev.cost) / prev.cost * 1000) / 10;
    var out = head('Painel de payroll', pLabel(CUR) + ' · ' + S.employees.length + ' colaboradores · ciclo ' + badge(run.status, RUN_ST));
    if (S.role === 'gestor') {
      var team = S.employees.filter(function (e) { return e.manager === me(); });
      return out + '<div class="es-alert">Como gestor vê apenas indicadores agregados da sua equipa; salários individuais são visíveis só para RH e Direcção.</div><div class="es-tiles">' +
        tile('Pessoas na equipa', team.length, '#/approvals') + tile('Horas extra pedidas', S.requests.filter(function (q) { return q.kind === 'overtime' && emp(q.emp).manager === me(); }).reduce(function (a, q) { return a + q.hours; }, 0) + ' h', '#/approvals') + tile('Pedidos para decidir', S.requests.filter(canDecide).length, '#/approvals') + '</div>';
    }
    out += '<div class="es-tiles">' + tile('Custo total da empresa', kmzn(t.cost), '#/payroll', (delta >= 0 ? '+' : '') + delta + '% face a ' + pLabel(shiftP(CUR, -1))) +
      tile('Massa salarial bruta', kmzn(t.gross), '#/payroll') + tile('INSS a entregar (7%)', mzn(t.inssW + t.inssE), '#/inss', 'Prazo: dia 10 de ' + pLabel(shiftP(CUR, 1))) +
      tile('IRPS a reter', mzn(t.irps), '#/irps') + tile('Horas extra (valor)', mzn(t.overtime), '#/payroll') + tile('Aprovações pendentes', S.requests.filter(function (q) { return q.status === 'PENDING_APPROVAL'; }).length, '#/approvals') + '</div>';
    out += '<div class="pr-grid"><section class="es-card"><h2>Custo da massa salarial · últimos 7 meses</h2>' + barChart(ps.slice(-7).map(function (p) { return [pLabel(p).slice(0, 3), totals(S.runs[p]).cost]; })) + '</section>' +
      '<section class="es-card"><h2>Custo por unidade · ' + pLabel(CUR) + '</h2>' + donut(Object.keys(t.byUnit).map(function (u) { return [u, t.byUnit[u]]; })) + '</section></div>' +
      '<section class="es-card"><h2>Para onde vai cada metical · ' + pLabel(CUR) + '</h2>' + stack(t) + '</section>';
    return out;
  };

  VIEWS.payroll = function (p) {
    p = p && S.runs[p] ? p : CUR; var run = S.runs[p], t = totals(run), open = run.status === 'DRAFT' || run.status === 'CALCULATED' || run.status === 'RETURNED';
    var acts = '<div class="es-quick">' + '<label class="es-f pr-inline"><span>Período</span><select id="pr-period">' + periods().slice().reverse().map(function (x) { return '<option value="' + x + '"' + (x === p ? ' selected' : '') + '>' + pLabel(x) + ' · ' + RUN_ST[S.runs[x].status] + '</option>'; }).join('') + '</select></label>';
    if (S.role === 'rh' && open) acts += '<button class="btn btn--sm" data-act="calc" data-id="' + p + '">Calcular</button>';
    if (S.role === 'rh' && run.status === 'CALCULATED') acts += '<button class="btn btn--sm" data-act="submit-run" data-id="' + p + '">Submeter para aprovação</button>';
    if (S.role === 'admin' && run.status === 'SUBMITTED') acts += '<a class="btn btn--sm" href="#/approvals">Rever e aprovar</a>';
    if (S.role === 'rh' && run.status === 'APPROVED') acts += '<button class="btn btn--sm" data-act="pay" data-id="' + p + '">Gerar ficheiro do banco e fechar</button>';
    acts += '<button class="btn btn--sm btn--ghost" data-act="csv" data-id="' + p + '">Exportar CSV</button></div>';
    var out = head('Payroll · ' + pLabel(p), 'Estado: ' + badge(run.status, RUN_ST) + (run.note ? ' · Nota da Direcção: ' + esc(run.note) : '') + (open ? ' · edite as variáveis e recalcule' : ' · bloqueado: alterações só por novo ciclo de correcção'), '') + acts;
    out += '<div class="es-tablewrap"><table class="es-table pr-table"><thead><tr><th>Colaborador</th><th>Base</th><th>Subsídios</th><th>H. extra</th><th>Faltas (d)</th><th>Bónus</th><th>Bruto</th><th>INSS 3%</th><th>IRPS</th><th>Adiant.</th><th>Líquido</th><th>INSS emp. 4%</th><th></th></tr></thead><tbody>' +
      S.employees.map(function (e) {
        var v = run.vars[e.id], s = slip(run, e.id), inp = function (k, val) { return open && S.role === 'rh' ? '<input class="pr-num" type="number" min="0" step="1" data-var="' + k + '" data-emp="' + e.id + '" value="' + val + '" aria-label="' + k + ' de ' + esc(e.name) + '">' : val; };
        return '<tr><td><b>' + esc(e.name) + '</b><br><small>' + esc(e.title) + ' · ' + e.dependents + ' dep.</small></td><td>' + mzn(s.base) + '</td><td>' + mzn(s.allowances) + '</td><td>' + inp('overtimeHours', v.overtimeHours) + 'h<br><small>' + mzn(s.overtime) + '</small></td><td>' + inp('absenceDays', v.absenceDays) + '</td><td>' + inp('bonus', v.bonus) + '</td><td><b>' + mzn(s.gross) + '</b></td><td>' + mzn(s.inssW) + '</td><td>' + mzn(s.irps) + '</td><td>' + mzn(s.advance) + '</td><td class="pr-net">' + mzn(s.net) + '</td><td>' + mzn(s.inssE) + '</td><td><a href="#/slip/' + p + '/' + e.id + '">Recibo</a></td></tr>';
      }).join('') + '</tbody><tfoot><tr><th>Total</th><th colspan="5"></th><th>' + mzn(t.gross) + '</th><th>' + mzn(t.inssW) + '</th><th>' + mzn(t.irps) + '</th><th>' + mzn(t.advance) + '</th><th>' + mzn(t.net) + '</th><th>' + mzn(t.inssE) + '</th><th></th></tr></tfoot></table></div>' +
      '<p class="es-sub">Regras: hora = salário base ÷ ' + S.cfg.monthHours + ' h; hora extra × ' + S.cfg.overtimeRate + '; falta = base ÷ 30 por dia; IRPS pela tabela do art. 65-A do CIRPS sobre o bruto. Separação de funções: quem submete não aprova.</p>';
    return out;
  };

  VIEWS.slip = function (p, id) {
    var run = S.runs[p], e = emp(id);
    if (!run || !e) return head('Recibo não encontrado');
    if (!isPay() && id !== me()) return head('Sem acesso', 'Só pode ver os seus próprios recibos.');
    var s = slip(run, id), row = function (l, v, neg) { return '<tr><td>' + l + '</td><td class="pr-r">' + (neg ? '− ' : '') + mzn(v) + '</td></tr>'; };
    return head('Recibo de vencimento', pLabel(p) + ' · ' + badge(run.status, RUN_ST), '<div class="es-quick"><button class="btn btn--sm btn--ghost" data-act="print">Imprimir / PDF</button><a class="btn btn--sm btn--ghost" href="#/' + (isPay() ? 'payroll/' + p : 'portal') + '">← Voltar</a></div>') +
      '<article class="es-card pr-slip"><header class="pr-slip__h"><div><b>Empresa Demo, Lda.</b><br><small>NUIT 400000000 · dados sintéticos</small></div><div class="pr-r"><b>' + esc(e.name) + '</b><br><small>' + esc(e.no) + ' · ' + esc(e.title) + '<br>NUIT ' + esc(e.nuit) + ' · ' + e.dependents + ' dependente(s)</small></div></header>' +
      '<table class="es-table"><tbody>' + row('Salário base', s.base) + row('Subsídios', s.allowances) + row('Horas extra', s.overtime) + row('Bónus', s.bonus) + (s.absence ? row('Faltas', s.absence, true) : '') +
      '<tr class="pr-sum"><td>Remuneração bruta</td><td class="pr-r">' + mzn(s.gross) + '</td></tr>' + row('INSS (3%)', s.inssW, true) + row('IRPS retido na fonte', s.irps, true) + (s.advance ? row('Adiantamento', s.advance, true) : '') +
      '<tr class="pr-sum pr-net"><td>Líquido a receber</td><td class="pr-r">' + mzn(s.net) + '</td></tr></tbody></table>' +
      '<p class="es-sub">Encargo da entidade empregadora (não descontado): INSS 4% = ' + mzn(s.inssE) + '. Transferência para NIB ' + esc(e.nib) + '.</p></article>';
  };

  VIEWS.inss = function () {
    var rows = periods().slice().reverse().map(function (p) { var t = totals(S.runs[p]), st = S.runs[p].status === 'PAID' ? 'Entregue' : 'A preparar'; return '<tr><td>' + pLabel(p) + '</td><td>' + mzn(t.gross) + '</td><td>' + mzn(t.inssW) + '</td><td>' + mzn(t.inssE) + '</td><td><b>' + mzn(t.inssW + t.inssE) + '</b></td><td>10 de ' + pLabel(shiftP(p, 1)) + '</td><td>' + st + '</td></tr>'; }).join('');
    var run = S.runs[CUR];
    return head('INSS · Segurança Social', 'Folha de remunerações mensal: 3% descontado ao trabalhador + 4% a cargo da empresa.', '<div class="es-quick"><button class="btn btn--sm btn--ghost" data-act="inss-csv">Folha de remunerações (CSV)</button></div>') +
      '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Mês</th><th>Remunerações</th><th>Trabalhador 3%</th><th>Empresa 4%</th><th>Total a entregar</th><th>Prazo</th><th>Estado</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<section class="es-card"><h2>Detalhe · ' + pLabel(CUR) + '</h2><table class="es-table"><thead><tr><th>Colaborador</th><th>N.º</th><th>Remuneração</th><th>3%</th><th>4%</th></tr></thead><tbody>' + S.employees.map(function (e) { var s = slip(run, e.id); return '<tr><td>' + esc(e.name) + '</td><td>' + e.no + '</td><td>' + mzn(s.gross) + '</td><td>' + mzn(s.inssW) + '</td><td>' + mzn(s.inssE) + '</td></tr>'; }).join('') + '</tbody></table></section>';
  };

  VIEWS.irps = function () {
    var run = S.runs[CUR];
    return head('IRPS · retenção na fonte', '1.ª categoria (trabalho dependente). Valores indicativos: confirme a tabela em vigor com o seu contabilista e a AT.', '<div class="es-quick"><button class="btn btn--sm btn--ghost" data-act="irps-csv">Declaração mensal (CSV)</button><a class="btn btn--sm btn--ghost" href="#/settings">Ver tabela</a></div>') +
      '<section class="es-card"><h2>Simulador</h2><div class="es-cols pr-sim"><label class="es-f"><span>Salário bruto mensal (MT)</span><input id="sim-g" type="number" min="0" step="100" value="45000"></label><label class="es-f"><span>Dependentes</span><select id="sim-d">' + [0, 1, 2, 3, 4].map(function (d) { return '<option>' + d + '</option>'; }).join('') + '</select></label><output id="sim-o" class="pr-simout" aria-live="polite"></output></div></section>' +
      '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Colaborador</th><th>NUIT</th><th>Dep.</th><th>Bruto</th><th>IRPS</th><th>Taxa efectiva</th></tr></thead><tbody>' + S.employees.map(function (e) { var s = slip(run, e.id); return '<tr><td>' + esc(e.name) + '</td><td>' + e.nuit + '</td><td>' + e.dependents + '</td><td>' + mzn(s.gross) + '</td><td>' + mzn(s.irps) + '</td><td>' + (s.gross ? (s.irps / s.gross * 100).toFixed(1) : 0) + '%</td></tr>'; }).join('') + '</tbody></table></div>';
  };

  function canDecide(q) {
    if (q.status !== 'PENDING_APPROVAL' || q.emp === me()) return false;
    if (q.kind === 'overtime') return S.role === 'gestor' ? emp(q.emp).manager === me() : isPay();
    if (q.kind === 'bank' || q.kind === 'advance') return S.role === 'rh' || S.role === 'admin';
    if (q.kind === 'salary') return S.role === 'admin';
    return false;
  }
  VIEWS.approvals = function () {
    var run = S.runs[CUR], out = head('Aprovações', 'Caixa única: payroll, horas extra, adiantamentos e alterações de dados. Cada decisão fica na auditoria.');
    if (run.status === 'SUBMITTED') {
      var t = totals(run), self = run.submittedBy === me();
      out += '<section class="es-card pr-hl"><h2>Payroll de ' + pLabel(CUR) + ' · ' + badge(run.status, RUN_ST) + '</h2><p>Submetido por ' + esc(name(run.submittedBy)) + '. Custo total ' + mzn(t.cost) + ' · líquido ' + mzn(t.net) + ' · INSS ' + mzn(t.inssW + t.inssE) + ' · IRPS ' + mzn(t.irps) + '.</p>' +
        (S.role === 'admin' && !self ? '<div class="es-actions"><button class="btn btn--sm" data-act="approve-run">Aprovar payroll</button><button class="btn btn--sm btn--ghost" data-act="return-run">Devolver com nota</button><a class="es-link" href="#/payroll">Ver detalhe</a></div>' : '<p class="es-sub">' + (self ? 'Separação de funções: não pode aprovar o que submeteu.' : 'Aguarda decisão da Direcção.') + '</p>') + '</section>';
    }
    var list = S.requests.filter(function (q) { return isPay() || q.emp === me() || (S.role === 'gestor' && emp(q.emp).manager === me()); });
    out += '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Pedido</th><th>Colaborador</th><th>Detalhe</th><th>Data</th><th>Estado</th><th></th></tr></thead><tbody>' + list.map(function (q) {
      var det = q.kind === 'advance' ? mzn(q.amount) : q.kind === 'overtime' ? q.hours + ' h' : q.kind === 'bank' ? 'Novo NIB ' + esc(q.nib) : mzn(q.amount);
      return '<tr><td>' + REQ_KIND[q.kind] + '</td><td>' + esc(name(q.emp)) + '</td><td>' + det + (q.note ? '<br><small>' + esc(q.note) + '</small>' : '') + '</td><td>' + esc(q.at) + '</td><td>' + badge(q.status, REQ_ST) + '</td><td>' + (canDecide(q) ? '<button class="btn btn--sm" data-act="req-ok" data-id="' + q.id + '">Aprovar</button> <button class="btn btn--sm btn--ghost" data-act="req-no" data-id="' + q.id + '">Rejeitar</button>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
    if (S.role === 'rh') out += '<section class="es-card"><h2>Propor alteração salarial</h2><form id="sal-form" class="es-cols"><label class="es-f"><span>Colaborador</span><select id="sal-e">' + S.employees.map(function (e) { return '<option value="' + e.id + '">' + esc(e.name) + ' · ' + mzn(e.base) + '</option>'; }).join('') + '</select></label><label class="es-f"><span>Novo salário base (MT)</span><input id="sal-v" type="number" min="1" required></label><label class="es-f"><span>Motivo</span><input id="sal-n" required maxlength="120"></label><button class="btn btn--sm">Enviar à Direcção</button></form></section>';
    return out;
  };

  VIEWS.portal = function () {
    var e = emp(me()), paid = periods().filter(function (p) { return S.runs[p].status === 'PAID'; }).reverse(), last = paid[0], s = slip(S.runs[last], e.id);
    var ytd = paid.filter(function (p) { return p.slice(0, 4) === last.slice(0, 4); }).reduce(function (a, p) { var x = slip(S.runs[p], e.id); a.g += x.gross; a.i += x.irps; a.n += x.inssW; return a; }, { g: 0, i: 0, n: 0 });
    var mine = S.requests.filter(function (q) { return q.emp === e.id; });
    return head('Olá, ' + esc(e.name.split(' ')[0]), 'O seu portal: recibos, dados e pedidos, no telemóvel ou no computador.') +
      '<div class="es-tiles">' + tile('Último líquido · ' + pLabel(last), mzn(s.net), '#/slip/' + last + '/' + e.id, 'Ver recibo') + tile('Bruto acumulado ' + last.slice(0, 4), kmzn(ytd.g), '#/portal') + tile('IRPS retido no ano', mzn(ytd.i), '#/portal') + tile('INSS descontado no ano', mzn(ytd.n), '#/portal') + '</div>' +
      '<div class="pr-grid"><section class="es-card"><h2>Os meus recibos</h2><ul class="es-list">' + paid.map(function (p) { return '<li><a href="#/slip/' + p + '/' + e.id + '">' + pLabel(p) + '</a> <span class="pr-r">' + mzn(slip(S.runs[p], e.id).net) + '</span></li>'; }).join('') + '</ul></section>' +
      '<section class="es-card"><h2>Os meus dados</h2><dl class="es-dl"><dt>N.º</dt><dd>' + e.no + '</dd><dt>NUIT</dt><dd>' + e.nuit + '</dd><dt>NIB</dt><dd>' + esc(e.nib) + '</dd><dt>Dependentes</dt><dd>' + e.dependents + '</dd></dl>' +
      '<h2>Fazer um pedido</h2><form id="req-form" class="es-form"><label class="es-f"><span>Tipo</span><select id="rq-k"><option value="advance">Adiantamento salarial</option><option value="overtime">Registo de horas extra</option><option value="bank">Alterar NIB</option></select></label><label class="es-f"><span>Valor (MT), horas ou novo NIB</span><input id="rq-v" required maxlength="40"></label><label class="es-f"><span>Nota</span><input id="rq-n" maxlength="120"></label><button class="btn btn--sm">Enviar pedido</button></form></section></div>' +
      (mine.length ? '<section class="es-card"><h2>Os meus pedidos</h2><ul class="es-list">' + mine.map(function (q) { return '<li>' + REQ_KIND[q.kind] + ' · ' + esc(q.at) + ' ' + badge(q.status, REQ_ST) + '</li>'; }).join('') + '</ul></section>' : '');
  };

  VIEWS.settings = function () {
    var t = S.irpsTable;
    return head('Definições fiscais', 'Parâmetros versionados por organização. Alterações ficam na auditoria e só valem para ciclos ainda não aprovados.') +
      '<section class="es-card"><h2>INSS e horas extra</h2><dl class="es-dl"><dt>INSS trabalhador</dt><dd>' + S.cfg.inssWorker * 100 + '%</dd><dt>INSS empresa</dt><dd>' + S.cfg.inssEmployer * 100 + '%</dd><dt>Horas/mês</dt><dd>' + S.cfg.monthHours + '</dd><dt>Factor hora extra</dt><dd>× ' + S.cfg.overtimeRate + '</dd></dl></section>' +
      '<section class="es-card"><h2>Tabela de retenção IRPS (CIRPS, art. 65-A)</h2><div class="es-tablewrap"><table class="es-table"><thead><tr><th>A partir de (MT)</th><th>0 dep.</th><th>1</th><th>2</th><th>3</th><th>4+</th><th>Coef.</th></tr></thead><tbody>' +
      t.slice(1).map(function (r) { return '<tr><td>' + r[0].toLocaleString('pt-PT') + '</td>' + r[1].map(function (v) { return '<td>' + (v == null ? '—' : v.toLocaleString('pt-PT')) + '</td>'; }).join('') + '<td>' + r[2] + '</td></tr>'; }).join('') +
      '</tbody></table></div><p class="es-sub">Fonte: tabela do art. 65-A do Código do IRPS (OCAM, 2024). Existem notícias de alterações para 2026: confirme com um contabilista antes de uso real.</p></section>';
  };

  VIEWS.audit = function () {
    return head('Auditoria', 'Registo append-only de todas as acções de payroll e aprovações.') + '<ol class="es-audit">' + S.audit.map(function (a) { return '<li><time>' + esc(new Date(a.at).toLocaleString('pt-PT')) + '</time><code>' + esc(a.action) + '</code><span>' + esc(a.detail) + '</span><small>' + esc(a.actor) + '</small></li>'; }).join('') + '</ol>';
  };

  // ---------- acções ----------
  function csv(rows, file) {
    var cell = function (v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    var data = '﻿# Protótipo — dados sintéticos\n' + rows.map(function (r) { return r.map(cell).join(','); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'text/csv;charset=utf-8' })); a.download = file; document.body.appendChild(a); a.click(); a.remove();
  }
  function act(a, id) {
    var run = S.runs[CUR];
    if (a === 'reset') { if (window.confirm('Repor todos os dados sintéticos?')) { localStorage.removeItem(KEY); load(); location.hash = '#/' + home(); render(); toast('Demo reposta.'); } return; }
    if (a === 'print') return window.print();
    if (a === 'calc') { var r = S.runs[id]; r.status = 'CALCULATED'; var t = totals(r); log('payroll.calculated', 'payroll_run', pLabel(id) + ' · custo ' + mzn(t.cost)); toast('Payroll calculado: líquido total ' + mzn(t.net) + '.'); }
    if (a === 'submit-run') { S.runs[id].status = 'SUBMITTED'; S.runs[id].submittedBy = me(); log('payroll.submitted', 'payroll_run', pLabel(id)); toast('Submetido à Direcção para aprovação.'); }
    if (a === 'approve-run') { if (run.submittedBy === me()) return toast('Não pode aprovar o que submeteu.', true); run.status = 'APPROVED'; run.approvedBy = me(); log('payroll.approved', 'payroll_run', pLabel(CUR)); toast('Payroll aprovado. O RH pode gerar o ficheiro do banco.'); }
    if (a === 'return-run') { var n = window.prompt('Nota para o RH (obrigatória):'); if (!n || !n.trim()) return toast('A devolução precisa de uma nota.', true); run.status = 'RETURNED'; run.note = n.trim().slice(0, 200); log('payroll.returned', 'payroll_run', pLabel(CUR) + ' · ' + run.note); toast('Devolvido ao RH.'); }
    if (a === 'pay') {
      var rr = S.runs[id]; rr.status = 'PAID'; rr.paidAt = id + '-25';
      csv([['nib', 'nome', 'valor_mzn', 'referencia']].concat(S.employees.map(function (e) { return [e.nib, e.name, slip(rr, e.id).net.toFixed(2), 'SAL ' + id]; })), 'tursiopsx-demo-banco-' + id + '.csv');
      log('payroll.paid', 'payroll_run', pLabel(id) + ' · ficheiro do banco gerado'); toast('Ficheiro do banco gerado e ciclo fechado. Recibos disponíveis no portal.');
      CUR = shiftP(CUR, 1); var cv = {}; S.employees.forEach(function (e) { cv[e.id] = { overtimeHours: 0, absenceDays: 0, bonus: 0, advance: 0 }; }); S.runs[CUR] = { period: CUR, status: 'DRAFT', vars: cv };
    }
    if (a === 'csv') { var r2 = S.runs[id]; csv([['numero', 'nome', 'bruto', 'inss_3', 'irps', 'liquido', 'inss_4']].concat(S.employees.map(function (e) { var s = slip(r2, e.id); return [e.no, e.name, s.gross, s.inssW, s.irps, s.net, s.inssE]; })), 'tursiopsx-demo-payroll-' + id + '.csv'); log('report.exported', 'payroll_run', pLabel(id)); }
    if (a === 'inss-csv') { csv([['numero', 'nome', 'nuit', 'remuneracao', 'trabalhador_3', 'empresa_4']].concat(S.employees.map(function (e) { var s = slip(run, e.id); return [e.no, e.name, e.nuit, s.gross, s.inssW, s.inssE]; })), 'tursiopsx-demo-inss-' + CUR + '.csv'); log('report.exported', 'inss', pLabel(CUR)); }
    if (a === 'irps-csv') { csv([['nuit', 'nome', 'dependentes', 'bruto', 'irps_retido']].concat(S.employees.map(function (e) { var s = slip(run, e.id); return [e.nuit, e.name, e.dependents, s.gross, s.irps]; })), 'tursiopsx-demo-irps-' + CUR + '.csv'); log('report.exported', 'irps', pLabel(CUR)); }
    if (a === 'req-ok' || a === 'req-no') {
      var q = S.requests.filter(function (x) { return x.id === id; })[0]; if (!q || !canDecide(q)) return toast('Sem permissão para decidir este pedido.', true);
      q.status = a === 'req-ok' ? 'APPROVED' : 'REJECTED'; q.decidedBy = me();
      if (q.status === 'APPROVED') {
        var v = S.runs[CUR].vars[q.emp], openRun = ['DRAFT', 'CALCULATED', 'RETURNED'].indexOf(S.runs[CUR].status) >= 0;
        if (q.kind === 'advance' && openRun) { v.advance += q.amount; S.runs[CUR].status = 'DRAFT'; }
        if (q.kind === 'overtime' && openRun) { v.overtimeHours = Math.max(v.overtimeHours, q.hours); S.runs[CUR].status = 'DRAFT'; }
        if (q.kind === 'bank') emp(q.emp).nib = q.nib;
        if (q.kind === 'salary') { emp(q.emp).base = q.amount; S.runs[CUR].status = 'DRAFT'; }
      }
      log('request.' + q.status.toLowerCase(), q.kind, REQ_KIND[q.kind] + ' · ' + name(q.emp)); toast('Pedido ' + (q.status === 'APPROVED' ? 'aprovado' : 'rejeitado') + '.');
    }
    save(); render();
  }
  document.addEventListener('click', function (ev) { var t = ev.target.closest('[data-act]'); if (t) act(t.getAttribute('data-act'), t.getAttribute('data-id')); });
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t.id === 'pr-period') { location.hash = '#/payroll/' + t.value; return; }
    if (t.hasAttribute('data-var')) { var run = S.runs[CUR]; run.vars[t.getAttribute('data-emp')][t.getAttribute('data-var')] = Math.max(0, +t.value || 0); if (run.status !== 'DRAFT') run.status = 'DRAFT'; log('payroll.variable_changed', 'payroll_run', name(t.getAttribute('data-emp')) + ' · ' + t.getAttribute('data-var') + ' = ' + t.value); save(); render(); toast('Variável guardada. Recalcule o payroll.'); }
  });
  document.addEventListener('input', function (ev) { if (ev.target.id === 'sim-g' || ev.target.id === 'sim-d') sim(); });
  function sim() { var o = $('#sim-o'); if (!o) return; var g = +$('#sim-g').value || 0, d = +$('#sim-d').value, s = P.payslip({ base: g, allowances: 0, dependents: d }, {}, { irpsTable: S.irpsTable }); o.innerHTML = 'IRPS <b>' + mzn(s.irps) + '</b> · INSS 3% <b>' + mzn(s.inssW) + '</b> · Líquido <b>' + mzn(s.net) + '</b>'; }
  document.addEventListener('submit', function (ev) {
    var f = ev.target; ev.preventDefault();
    if (f.id === 'req-form') {
      var k = $('#rq-k').value, v = $('#rq-v').value.trim(), q = { id: uid('q'), kind: k, emp: me(), note: $('#rq-n').value.trim().slice(0, 120), status: 'PENDING_APPROVAL', at: TODAY.toISOString().slice(0, 10) };
      if (k === 'advance') { q.amount = +v; if (!(q.amount > 0) || q.amount > emp(me()).base * 0.5) return toast('Indique um valor até 50% do salário base.', true); }
      if (k === 'overtime') { q.hours = +v; if (!(q.hours > 0 && q.hours <= 48)) return toast('Indique entre 1 e 48 horas.', true); }
      if (k === 'bank') { q.nib = v; if (!/^[\d ]{21,25}$/.test(v)) return toast('O NIB deve ter 21 dígitos.', true); }
      S.requests.unshift(q); log('request.created', k, REQ_KIND[k]); save(); render(); toast('Pedido enviado para aprovação.');
    }
    if (f.id === 'sal-form') {
      var amt = +$('#sal-v').value; if (!(amt > 0)) return toast('Valor inválido.', true);
      S.requests.unshift({ id: uid('q'), kind: 'salary', emp: $('#sal-e').value, amount: amt, note: $('#sal-n').value.trim().slice(0, 120), status: 'PENDING_APPROVAL', at: TODAY.toISOString().slice(0, 10) });
      log('request.created', 'salary', name($('#sal-e').value)); save(); render(); toast('Proposta enviada à Direcção.');
    }
  });
  window.addEventListener('hashchange', function () { render.focus = true; render(); sim(); document.body.classList.remove('es-nav-open'); $('#es-burger').setAttribute('aria-expanded', 'false'); });

  load();
  CUR = periods().filter(function (p) { return S.runs[p].status !== 'PAID'; }).pop() || CUR;
  var rs = $('#es-role'); rs.value = S.role;
  rs.addEventListener('change', function () { S.role = rs.value; log('demo.role_switched', 'session', 'Ver como ' + ROLES[S.role], 'demo'); save(); location.hash = '#/' + home(); render(); toast('A ver como ' + ROLES[S.role] + '.'); });
  $('#es-burger').addEventListener('click', function () { var o = document.body.classList.toggle('es-nav-open'); this.setAttribute('aria-expanded', String(o)); });
  if (!location.hash) location.hash = '#/' + home();
  render(); sim();
})();
