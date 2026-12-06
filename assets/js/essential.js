/* Tursiops X Essential — protótipo clicável (dados sintéticos, sem servidor).
   Simula regras do pacote docs/essential: estados, permissões, saldos, auditoria.
   No produto real todas as regras são validadas no servidor. */
(function () {
  'use strict';
  var KEY = 'tx_es_demo';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var uid = function (p) { return p + Math.random().toString(36).slice(2, 9); };
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var iso = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  var parse = function (s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); };
  var addDays = function (d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; };
  var TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);
  var fmt = function (s) { if (!s) return '—'; var d = parse(s); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(); };

  var ROLES = { admin: 'Administrador', rh: 'RH', gestor: 'Gestor', colab: 'Colaborador' };
  var ME = { admin: 'e1', rh: 'e2', gestor: 'e3', colab: 'e4' };
  var LEAVE_ST = { PENDING_APPROVAL: 'Pendente', APPROVED: 'Aprovado', REJECTED: 'Rejeitado', RETURNED_FOR_CHANGES: 'Devolvido', CANCELLED: 'Cancelado' };
  var ABS_ST = { UNDER_REVIEW: 'Em análise', JUSTIFIED: 'Justificada', UNJUSTIFIED: 'Injustificada', RETURNED: 'Devolvida' };
  var CONF = { internal: 'Interno', confidential: 'Confidencial', highly_restricted: 'Altamente restrito' };

  function holidays(y) { // configurável por organização; confirmar anualmente
    return ['01-01', '02-03', '04-07', '05-01', '06-25', '09-07', '09-25', '10-04', '12-25'].map(function (m) { return y + '-' + m; });
  }

  function seed() {
    var y = TODAY.getFullYear();
    var emp = function (id, no, name, unit, title, mgr, hire, email) { return { id: id, no: no, name: name, unit: unit, title: title, manager: mgr, hire: hire, email: email, status: 'ACTIVE', nuit: '1' + no.replace(/\D/g, '').padStart(8, '0'), history: [{ from: hire, what: 'Admissão — ' + title + ' (' + unit + ')', reason: 'Contratação' }] }; };
    var e = [
      emp('e1', 'D-001', 'Carla Nhantumbo', 'Direcção', 'Directora-geral', null, '2019-02-01', 'carla@demo.example'),
      emp('e2', 'D-002', 'Helena Cossa', 'Administração', 'Responsável de RH', 'e1', '2020-06-15', 'helena@demo.example'),
      emp('e3', 'D-003', 'Jorge Macuácua', 'Operações', 'Chefe de operações', 'e1', '2021-01-10', 'jorge@demo.example'),
      emp('e4', 'D-004', 'Inês Tembe', 'Operações', 'Técnica de campo', 'e3', '2023-04-03', 'ines@demo.example'),
      emp('e5', 'D-005', 'Nelson Chissano', 'Operações', 'Motorista', 'e3', '2022-09-01', 'nelson@demo.example'),
      emp('e6', 'D-006', 'Rosa Sitoe', 'Comercial', 'Vendedora', 'e2', '2024-02-19', 'rosa@demo.example')
    ];
    var bal = {}; e.forEach(function (x) { bal[x.id] = { allocated: 22, used: x.id === 'e5' ? 5 : 0, reserved: 0 }; });
    var s = {
      v: 1, role: 'admin',
      tenant: { status: 'IN_PROGRESS', step: 1, legal: '', trade: '', nuit: '', sector: '', province: '', city: '', email: '', phone: '', tz: 'Africa/Maputo', mfa: false, nuitRule: '^\\d{9}$' },
      units: [{ id: 'u1', name: 'Direcção', parent: '' }, { id: 'u2', name: 'Administração', parent: 'u1' }, { id: 'u3', name: 'Operações', parent: 'u1' }, { id: 'u4', name: 'Comercial', parent: 'u1' }],
      userRoles: { e1: 'admin', e2: 'rh', e3: 'gestor', e4: 'colab', e5: 'colab', e6: 'colab' },
      policy: { days: 22, notice: 7, halfDay: true, negative: false, version: 1 },
      absCats: [
        { id: 'c1', name: 'Doença', proof: true, conf: 'highly_restricted', mgrSees: false },
        { id: 'c2', name: 'Assistência familiar', proof: true, conf: 'confidential', mgrSees: false },
        { id: 'c3', name: 'Justificada', proof: false, conf: 'internal', mgrSees: true },
        { id: 'c4', name: 'Injustificada', proof: false, conf: 'internal', mgrSees: true },
        { id: 'c5', name: 'Autorizada pela empresa', proof: false, conf: 'internal', mgrSees: true }
      ],
      docCats: [
        { id: 'd1', name: 'Contrato de trabalho', required: true, alert: 90, conf: 'confidential' },
        { id: 'd2', name: 'Documento de identificação', required: true, alert: 60, conf: 'confidential' },
        { id: 'd3', name: 'Certificado / formação', required: false, alert: 30, conf: 'internal' }
      ],
      employees: e, balances: bal, invites: [], imports: [],
      leaves: [
        { id: 'l1', emp: 'e3', from: iso(addDays(TODAY, 20)), to: iso(addDays(TODAY, 24)), days: 0, status: 'PENDING_APPROVAL', note: 'Viagem familiar', key: 'seed-1', decided: null },
        { id: 'l2', emp: 'e5', from: iso(addDays(TODAY, -40)), to: iso(addDays(TODAY, -34)), days: 5, status: 'APPROVED', note: '', key: 'seed-2', decided: 'e3' }
      ],
      absences: [
        { id: 'a1', emp: 'e4', cat: 'c1', from: iso(addDays(TODAY, -6)), to: iso(addDays(TODAY, -5)), status: 'UNDER_REVIEW', doc: 'atestado-sintetico.pdf', note: 'Consulta médica' },
        { id: 'a2', emp: 'e5', cat: 'c3', from: iso(addDays(TODAY, -12)), to: iso(addDays(TODAY, -12)), status: 'JUSTIFIED', doc: null, note: 'Assunto pessoal' }
      ],
      contracts: [
        { id: 'k1', emp: 'e4', type: 'Prazo certo', start: '2025-01-01', end: iso(addDays(TODAY, 25)), status: 'ACTIVE', prior: null, reason: '', v: 1 },
        { id: 'k2', emp: 'e5', type: 'Prazo certo', start: '2024-09-01', end: iso(addDays(TODAY, 80)), status: 'ACTIVE', prior: null, reason: '', v: 1 },
        { id: 'k3', emp: 'e6', type: 'Prazo certo', start: '2024-02-19', end: iso(addDays(TODAY, 6)), status: 'ACTIVE', prior: null, reason: '', v: 1 },
        { id: 'k4', emp: 'e2', type: 'Prazo indeterminado', start: '2020-06-15', end: '', status: 'ACTIVE', prior: null, reason: '', v: 1 }
      ],
      documents: [
        { id: 'f1', emp: 'e4', cat: 'd2', name: 'bi-sintetico.pdf', mime: 'application/pdf', size: 182344, sha: 'demo', status: 'AVAILABLE', expires: iso(addDays(TODAY, 45)) }
      ],
      audit: []
    };
    s.leaves[0].days = workingDays(s.leaves[0].from, s.leaves[0].to, false);
    bal.e3.reserved = s.leaves[0].days;
    return s;
  }

  var S, viewStep = null;
  function load() {
    try { S = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) { S = null; }
    if (!S || S.v !== 1) { S = seed(); log('demo.seeded', 'tenant', 'Dados sintéticos criados', 'system'); save(); }
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (_) {} }
  function me() { return ME[S.role]; }
  function emp(id) { return S.employees.filter(function (x) { return x.id === id; })[0]; }
  function name(id) { var e = emp(id); return e ? e.name : '—'; }
  function log(action, res, detail, actor) {
    S.audit.unshift({ at: new Date().toISOString(), actor: actor || (S.role ? name(ME[S.role]) + ' (' + ROLES[S.role] + ')' : 'sistema'), action: action, res: res, detail: detail });
  }
  function toast(msg, bad) { var t = $('#es-toast'); t.textContent = msg; t.className = 'es-toast is-on' + (bad ? ' is-bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(function () { t.className = 'es-toast'; }, 4200); }

  // ---------- regras (no produto: servidor) ----------
  function teamOf(mgr) { // subordinados directos e indirectos
    var out = [], q = [mgr];
    while (q.length) { var m = q.shift(); S.employees.forEach(function (e) { if (e.manager === m && out.indexOf(e.id) < 0) { out.push(e.id); q.push(e.id); } }); }
    return out;
  }
  function canSee(empId) {
    if (S.role === 'admin' || S.role === 'rh') return true;
    if (empId === me()) return true;
    return S.role === 'gestor' && teamOf(me()).indexOf(empId) >= 0;
  }
  function approverFor(empId) { var e = emp(empId); return e && e.manager; }
  function canDecideLeave(l) {
    if (l.emp === me()) return { ok: false, why: 'Não pode aprovar o seu próprio pedido. O pedido segue para o nível seguinte.' };
    if (S.role === 'rh' || S.role === 'admin') return { ok: true };
    if (S.role === 'gestor' && teamOf(me()).indexOf(l.emp) >= 0) return { ok: true };
    return { ok: false, why: 'Sem permissão para decidir este pedido.' };
  }
  function workingDays(from, to, half) {
    var a = parse(from), b = parse(to), n = 0, hs = holidays(a.getFullYear()).concat(holidays(b.getFullYear()));
    for (var d = new Date(a); d <= b; d = addDays(d, 1)) { var w = d.getDay(); if (w !== 0 && w !== 6 && hs.indexOf(iso(d)) < 0) n++; }
    return half && n > 0 ? n - 0.5 : n;
  }
  function available(empId) { var b = S.balances[empId] || { allocated: 0, used: 0, reserved: 0 }; return b.allocated - b.used - b.reserved; }
  function absVisibleDoc(a) {
    var c = S.absCats.filter(function (x) { return x.id === a.cat; })[0];
    if (a.emp === me()) return true;
    if (S.role === 'rh') return true; // em produção: papel rh.medico para altamente restrito
    if (S.role === 'gestor') return c && c.mgrSees;
    return false; // admin sem permissão pii por defeito
  }
  function catName(list, id) { var c = list.filter(function (x) { return x.id === id; })[0]; return c ? c.name : '—'; }

  // ---------- navegação ----------
  var NAV = [
    ['setup', 'Configuração', ['admin']],
    ['dash', 'Início', ['admin', 'rh', 'gestor', 'colab']],
    ['people', 'Pessoas', ['admin', 'rh', 'gestor']],
    ['me', 'O meu perfil', ['gestor', 'colab', 'rh']],
    ['leave', 'Férias', ['admin', 'rh', 'gestor', 'colab']],
    ['absences', 'Ausências', ['admin', 'rh', 'gestor', 'colab']],
    ['calendar', 'Calendário', ['admin', 'rh', 'gestor', 'colab']],
    ['contracts', 'Contratos', ['admin', 'rh', 'colab']],
    ['documents', 'Documentos', ['admin', 'rh', 'colab']],
    ['reports', 'Relatórios', ['admin', 'rh', 'gestor']],
    ['audit', 'Auditoria', ['admin']]
  ];
  function allowed(r) { var n = NAV.filter(function (x) { return x[0] === r; })[0]; return !n || n[2].indexOf(S.role) >= 0; }
  function route() { var h = (location.hash || '#/dash').slice(2).split('/'); return { r: h[0] || 'dash', id: h[1] }; }
  function renderNav(cur) {
    $('#es-nav').innerHTML = '<ul>' + NAV.filter(function (n) { return n[2].indexOf(S.role) >= 0; }).map(function (n) {
      return '<li><a href="#/' + n[0] + '"' + (n[0] === cur ? ' aria-current="page"' : '') + '>' + n[1] + (n[0] === 'setup' && S.tenant.status !== 'ACTIVE' ? ' <span class="es-dot" aria-label="por concluir"></span>' : '') + '</a></li>';
    }).join('') + '</ul><p class="es-nav__who">' + esc(name(me())) + '<br><small>' + ROLES[S.role] + '</small></p>';
  }
  function render() {
    var rt = route(); if (!allowed(rt.r)) { rt = { r: 'dash' }; }
    renderNav(rt.r);
    var m = $('#es-main'), fn = VIEWS[rt.r] || VIEWS.dash;
    m.innerHTML = fn(rt.id);
    if (render.focus) { m.focus({ preventScroll: true }); render.focus = false; }
    if (AFTER[rt.r]) AFTER[rt.r](rt.id);
  }
  function badge(st, map) { return '<span class="es-badge es-badge--' + esc(st).toLowerCase() + '">' + esc(map[st] || st) + '</span>'; }
  function empty(t) { return '<div class="es-empty"><p>' + t + '</p></div>'; }
  function head(t, sub, actions) { return '<header class="es-head"><div><h1>' + t + '</h1>' + (sub ? '<p class="es-sub">' + sub + '</p>' : '') + '</div>' + (actions || '') + '</header>'; }

  // ---------- vistas ----------
  var VIEWS = {}, AFTER = {};

  VIEWS.dash = function () {
    var out = head('Bom dia, ' + esc(name(me()).split(' ')[0]), 'Painel de ' + ROLES[S.role] + ' · ' + fmt(iso(TODAY)));
    if (S.tenant.status !== 'ACTIVE' && S.role === 'admin') out += '<div class="es-alert">A configuração da empresa ainda não está concluída (passo ' + S.tenant.step + ' de 9). <a href="#/setup">Continuar configuração →</a></div>';
    var pend = S.leaves.filter(function (l) { return l.status === 'PENDING_APPROVAL' && canDecideLeave(l).ok; });
    var exp = S.contracts.filter(function (k) { return k.status === 'ACTIVE' && k.end && daysTo(k.end) <= 90 && canSee(k.emp); });
    var abs = S.absences.filter(function (a) { return a.status === 'UNDER_REVIEW' && canSee(a.emp) && a.emp !== me(); });
    var tiles = [];
    if (S.role !== 'colab') tiles.push(['Pedidos para decidir', pend.length, '#/leave']);
    tiles.push(['Dias de férias disponíveis', available(me()), '#/leave']);
    if (S.role === 'admin' || S.role === 'rh') { tiles.push(['Contratos a terminar (90 d)', exp.length, '#/contracts']); tiles.push(['Colaboradores activos', S.employees.filter(function (e) { return e.status === 'ACTIVE'; }).length, '#/people']); }
    if (S.role !== 'colab') tiles.push(['Ausências em análise', abs.length, '#/absences']);
    out += '<div class="es-tiles">' + tiles.map(function (t) { return '<a class="es-tile" href="' + t[2] + '"><b>' + t[1] + '</b><span>' + t[0] + '</span></a>'; }).join('') + '</div>';
    out += '<section class="es-card"><h2>Acções rápidas</h2><div class="es-quick">' +
      '<a class="btn" href="#/leave/new">Pedir férias</a>' +
      '<a class="btn btn--ghost" href="#/absences/new">Comunicar ausência</a>' +
      (S.role === 'admin' || S.role === 'rh' ? '<a class="btn btn--ghost" href="#/people/new">Adicionar colaborador</a>' : '') + '</div></section>';
    if (pend.length) out += '<section class="es-card"><h2>A aguardar a sua decisão</h2>' + leaveTable(pend) + '</section>';
    if (exp.length) out += '<section class="es-card"><h2>Alertas de contratos</h2><ul class="es-list">' + exp.map(function (k) { return '<li>' + alertChip(k.end) + ' ' + esc(name(k.emp)) + ' — termina a ' + fmt(k.end) + '</li>'; }).join('') + '</ul></section>';
    return out;
  };
  function daysTo(s) { return Math.round((parse(s) - TODAY) / 864e5); }
  function alertChip(end) { var d = daysTo(end), b = d < 0 ? 'expirado' : d <= 7 ? '7' : d <= 30 ? '30' : d <= 60 ? '60' : '90'; return '<span class="es-chip es-chip--' + b + '">' + (d < 0 ? 'Expirado' : '≤ ' + b + ' dias') + '</span>'; }

  // ---------- onboarding ----------
  var STEPS = ['Empresa', 'Estrutura', 'Funções', 'Férias', 'Ausências', 'Colaboradores', 'Documentos', 'Convites', 'Revisão'];
  VIEWS.setup = function () {
    var t = S.tenant, st = (viewStep && viewStep < t.step) ? viewStep : t.step;
    var out = head('Configuração da empresa', 'Estado: <b data-testid="tenant-status">' + esc(t.status) + '</b> · o progresso é guardado a cada passo');
    out += '<ol class="es-stepper">' + STEPS.map(function (n, i) { return '<li class="' + (i + 1 === st ? 'is-cur' : i + 1 < st ? 'is-done' : '') + '"><button type="button" data-act="goto-step" data-n="' + (i + 1) + '"' + (i + 1 > t.step && t.status !== 'ACTIVE' ? ' disabled' : '') + '><span>' + (i + 1) + '</span>' + n + '</button></li>'; }).join('') + '</ol>';
    if (t.status === 'ACTIVE') return out + '<section class="es-card es-success"><h2>Operação pronta ✓</h2><p>A empresa foi activada. Foi gravado um snapshot da configuração e o evento <code>tenant.activated</code> na auditoria.</p><p><a class="btn" href="#/dash">Ir para o painel</a></p></section>';
    out += '<form class="es-card es-form" id="setup-form" novalidate data-step="' + st + '">' + STEPV[st]() +
      '<p class="es-err" id="setup-err" role="alert"></p><div class="es-actions">' + (st > 1 ? '<button type="button" class="btn btn--ghost" data-act="goto-step" data-n="' + (st - 1) + '">← Voltar</button>' : '<span></span>') +
      (st < 9 ? '<button class="btn" type="submit">Guardar e continuar</button>' : '<button class="btn" type="submit" data-testid="activate">Activar empresa</button>') + '</div></form>';
    return out;
  };
  function fld(id, label, val, attrs, hint) { return '<label class="es-f"><span>' + label + '</span><input id="' + id + '" name="' + id + '" value="' + esc(val) + '" ' + (attrs || '') + '>' + (hint ? '<small>' + hint + '</small>' : '') + '</label>'; }
  function sel(id, label, opts, val) { return '<label class="es-f"><span>' + label + '</span><select id="' + id + '" name="' + id + '">' + opts.map(function (o) { var v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o; return '<option value="' + esc(v) + '"' + (v === val ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('') + '</select></label>'; }
  var PROV = ['', 'Maputo Cidade', 'Maputo Província', 'Gaza', 'Inhambane', 'Sofala', 'Manica', 'Tete', 'Zambézia', 'Nampula', 'Cabo Delgado', 'Niassa'];
  var STEPV = {
    1: function () { var t = S.tenant; return '<h2>1 · Empresa</h2><div class="es-grid2">' +
      fld('legal', 'Nome legal *', t.legal, 'required autocomplete="organization"') + fld('trade', 'Nome comercial', t.trade) +
      fld('nuit', 'NUIT', t.nuit, 'inputmode="numeric"', 'Validação por regra configurável (por defeito, 9 dígitos).') +
      sel('sector', 'Sector *', ['', 'Comércio', 'Serviços', 'Construção', 'Logística', 'Saúde', 'Educação', 'ONG', 'Outro'], t.sector) +
      sel('province', 'Província *', PROV, t.province) + fld('city', 'Distrito / cidade *', t.city, 'required') +
      fld('email', 'Email institucional', t.email, 'type="email" autocomplete="email"') + fld('phone', 'Telefone', t.phone, 'type="tel" placeholder="+258 84 000 0000"', 'Formato internacional.') +
      sel('tz', 'Fuso horário', [['Africa/Maputo', 'Africa/Maputo (CAT, UTC+2)']], t.tz) + '</div>'; },
    2: function () { return '<h2>2 · Estrutura</h2><p class="es-sub">Uma unidade não pode depender de si própria nem criar ciclos.</p><table class="es-table"><thead><tr><th>Unidade</th><th>Depende de</th></tr></thead><tbody>' +
      S.units.map(function (u) { return '<tr><td>' + esc(u.name) + '</td><td><select data-unit="' + u.id + '" aria-label="Unidade superior de ' + esc(u.name) + '"><option value="">— (topo)</option>' + S.units.map(function (p) { return '<option value="' + p.id + '"' + (p.id === u.parent ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') + '</select></td></tr>'; }).join('') +
      '</tbody></table><div class="es-inline">' + fld('newunit', 'Nova unidade', '') + '<button type="button" class="btn btn--ghost" data-act="add-unit">Adicionar</button></div><div class="es-org" aria-label="Pré-visualização do organograma">' + orgTree('') + '</div>'; },
    3: function () { return '<h2>3 · Funções e permissões</h2><p class="es-sub">Perfis prontos: Administrador, RH, Gestor, Colaborador. Tem de existir pelo menos um Administrador.</p><table class="es-table"><thead><tr><th>Pessoa</th><th>Função</th></tr></thead><tbody>' +
      S.employees.map(function (e) { return '<tr><td>' + esc(e.name) + '</td><td><select data-urole="' + e.id + '" aria-label="Função de ' + esc(e.name) + '">' + Object.keys(ROLES).map(function (r) { return '<option value="' + r + '"' + (S.userRoles[e.id] === r ? ' selected' : '') + '>' + ROLES[r] + '</option>'; }).join('') + '</select></td></tr>'; }).join('') + '</tbody></table>'; },
    4: function () { var p = S.policy; return '<h2>4 · Política de férias</h2><div class="es-alert">A política é definida pela sua organização. O Tursiops X não valida conformidade legal.</div><div class="es-grid2">' +
      fld('pdays', 'Dias por ciclo anual *', p.days, 'type="number" min="1" max="60" required') + fld('pnotice', 'Antecedência mínima (dias)', p.notice, 'type="number" min="0" max="90"') +
      '<label class="es-c"><input type="checkbox" id="phalf"' + (p.halfDay ? ' checked' : '') + '> Permitir meio dia</label><label class="es-c"><input type="checkbox" id="pneg"' + (p.negative ? ' checked' : '') + '> Permitir saldo negativo</label></div>' +
      '<p class="es-sub">Fins de semana e feriados não contam. Feriados (configuráveis, confirmar anualmente): ' + holidays(TODAY.getFullYear()).map(fmt).join(', ') + '.</p>'; },
    5: function () { return '<h2>5 · Categorias de ausência</h2><table class="es-table"><thead><tr><th>Categoria</th><th>Justificativo</th><th>Confidencialidade</th><th>Gestor vê justificativo</th></tr></thead><tbody>' +
      S.absCats.map(function (c) { return '<tr><td>' + esc(c.name) + '</td><td><input type="checkbox" data-cproof="' + c.id + '"' + (c.proof ? ' checked' : '') + ' aria-label="Exige justificativo"></td><td><select data-cconf="' + c.id + '" aria-label="Confidencialidade">' + Object.keys(CONF).map(function (k) { return '<option value="' + k + '"' + (k === c.conf ? ' selected' : '') + '>' + CONF[k] + '</option>'; }).join('') + '</select></td><td><input type="checkbox" data-cmgr="' + c.id + '"' + (c.mgrSees ? ' checked' : '') + ' aria-label="Gestor vê justificativo"' + (c.conf === 'highly_restricted' ? ' disabled' : '') + '></td></tr>'; }).join('') + '</tbody></table><small>Categorias altamente restritas nunca mostram o justificativo ao gestor — apenas o estado.</small>'; },
    6: function () { var last = S.imports[0]; return '<h2>6 · Colaboradores</h2><p class="es-sub">Já existem ' + S.employees.length + ' colaboradores sintéticos. Importe mais a partir de CSV — se houver erros, <b>nenhum</b> registo é importado.</p>' +
      '<p><a class="btn btn--ghost" href="assets/essential-import-modelo.csv" download>Descarregar modelo CSV</a></p><label class="es-f"><span>Ficheiro CSV</span><input type="file" id="csv" accept=".csv,text/csv"></label><div id="imp-report" aria-live="polite">' + (last ? importReport(last) : '') + '</div>'; },
    7: function () { return '<h2>7 · Contratos e documentos</h2><table class="es-table"><thead><tr><th>Categoria</th><th>Obrigatório</th><th>Alerta (dias antes)</th><th>Classificação</th></tr></thead><tbody>' +
      S.docCats.map(function (c) { return '<tr><td>' + esc(c.name) + '</td><td><input type="checkbox" data-dreq="' + c.id + '"' + (c.required ? ' checked' : '') + ' aria-label="Obrigatório"></td><td><select data-dalert="' + c.id + '" aria-label="Alerta">' + [90, 60, 30, 7].map(function (d) { return '<option' + (d === c.alert ? ' selected' : '') + '>' + d + '</option>'; }).join('') + '</select></td><td>' + CONF[c.conf] + '</td></tr>'; }).join('') + '</tbody></table>'; },
    8: function () { return '<h2>8 · Convites</h2><p class="es-sub">Convites expiram em 7 dias; máximo 3 reenvios.</p><table class="es-table"><thead><tr><th></th><th>Pessoa</th><th>Email</th><th>Estado</th></tr></thead><tbody>' +
      S.employees.filter(function (e) { return e.id !== 'e1'; }).map(function (e) { var inv = S.invites.filter(function (i) { return i.emp === e.id; })[0]; return '<tr><td><input type="checkbox" data-inv="' + e.id + '"' + (inv ? ' disabled checked' : '') + ' aria-label="Convidar ' + esc(e.name) + '"></td><td>' + esc(e.name) + '</td><td>' + esc(e.email) + '</td><td>' + (inv ? 'Enviado' : '—') + '</td></tr>'; }).join('') + '</tbody></table><button type="button" class="btn btn--ghost" data-act="send-invites">Enviar convites seleccionados</button>'; },
    9: function () { var c = checklist(); return '<h2>9 · Revisão e activação</h2><ul class="es-check">' + c.map(function (i) { return '<li class="' + (i[1] ? 'ok' : 'no') + '">' + (i[1] ? '✓' : '✗') + ' ' + i[0] + '</li>'; }).join('') + '</ul>' +
      '<label class="es-c"><input type="checkbox" id="mfa"' + (S.tenant.mfa ? ' checked' : '') + '> Activei a autenticação de dois factores (simulado)</label><p class="es-sub">Ao activar: snapshot imutável da configuração + evento de auditoria. Requer re-autenticação no produto real.</p>'; }
  };
  function orgTree(parent) { var k = S.units.filter(function (u) { return (u.parent || '') === parent; }); return k.length ? '<ul>' + k.map(function (u) { return '<li>' + esc(u.name) + orgTree(u.id) + '</li>'; }).join('') + '</ul>' : ''; }
  function checklist() {
    var t = S.tenant, admins = Object.keys(S.userRoles).filter(function (k) { return S.userRoles[k] === 'admin'; }).length;
    return [['Dados da empresa', !!(t.legal && t.sector && t.province && t.city)], ['Administrador com MFA', t.mfa], ['Estrutura sem ciclos', !hasCycle()], ['Política de férias válida', S.policy.days > 0], ['Categorias de ausência', S.absCats.length > 0], ['Colaboradores', S.employees.length > 0], ['Pelo menos um administrador', admins >= 1], ['Convites (opcional)', true]];
  }
  function hasCycle() { return S.units.some(function (u) { var seen = {}, c = u; while (c && c.parent) { if (seen[c.id]) return true; seen[c.id] = 1; c = S.units.filter(function (x) { return x.id === c.parent; })[0]; } return false; }); }

  function submitStep(form) {
    var st = +form.getAttribute('data-step'), err = $('#setup-err'), t = S.tenant, v = function (id) { var el = $('#' + id, form); return el ? el.value.trim() : ''; };
    var fail = function (m) { err.textContent = m; toast(m, true); return false; };
    err.textContent = '';
    if (st === 1) {
      if (!v('legal')) return fail('Indique o nome legal da empresa.');
      if (v('nuit') && !new RegExp(t.nuitRule).test(v('nuit'))) return fail('O NUIT deve ter 9 dígitos (regra configurável).');
      if (!v('sector') || !v('province') || !v('city')) return fail('Preencha sector, província e distrito/cidade.');
      if (v('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v('email'))) return fail('Email institucional inválido.');
      if (v('phone') && !/^\+?[0-9 ]{9,16}$/.test(v('phone'))) return fail('Telefone inválido. Use o formato +258 84 000 0000.');
      ['legal', 'trade', 'nuit', 'sector', 'province', 'city', 'email', 'phone', 'tz'].forEach(function (k) { t[k] = v(k); });
    }
    if (st === 2) {
      var old = S.units.map(function (u) { return u.parent; });
      form.querySelectorAll('[data-unit]').forEach(function (s) { var u = S.units.filter(function (x) { return x.id === s.getAttribute('data-unit'); })[0]; u.parent = s.value === u.id ? '__self' : s.value; });
      if (S.units.some(function (u) { return u.parent === '__self'; }) || hasCycle()) { S.units.forEach(function (u, i) { u.parent = old[i]; }); return fail('Uma unidade não pode depender de si própria nem criar um ciclo.'); }
      log('structure.changed', 'org_unit', S.units.length + ' unidades');
    }
    if (st === 3) {
      var nr = {}; form.querySelectorAll('[data-urole]').forEach(function (s) { nr[s.getAttribute('data-urole')] = s.value; });
      if (!Object.keys(nr).some(function (k) { return nr[k] === 'admin'; })) return fail('Não é possível remover o último Administrador.');
      S.userRoles = nr; log('role.changed', 'role', 'Funções revistas');
    }
    if (st === 4) {
      var d = +v('pdays'); if (!(d >= 1 && d <= 60)) return fail('Indique os dias por ciclo (1–60).');
      S.policy = { days: d, notice: +v('pnotice') || 0, halfDay: $('#phalf').checked, negative: $('#pneg').checked, version: S.policy.version + 1 };
      Object.keys(S.balances).forEach(function (k) { S.balances[k].allocated = d; });
      log('policy.versioned', 'leave_policy', 'Versão ' + S.policy.version);
    }
    if (st === 5) S.absCats.forEach(function (c) { c.proof = $('[data-cproof="' + c.id + '"]').checked; c.conf = $('[data-cconf="' + c.id + '"]').value; c.mgrSees = c.conf !== 'highly_restricted' && $('[data-cmgr="' + c.id + '"]').checked; });
    if (st === 7) S.docCats.forEach(function (c) { c.required = $('[data-dreq="' + c.id + '"]').checked; c.alert = +$('[data-dalert="' + c.id + '"]').value; });
    if (st === 9) {
      S.tenant.mfa = $('#mfa').checked;
      var miss = checklist().filter(function (i) { return !i[1]; });
      if (miss.length) return fail('Falta concluir: ' + miss.map(function (i) { return i[0]; }).join(', ') + '.');
      if (!window.confirm('Activar a empresa? Será gravado um snapshot da configuração.')) return false;
      t.status = 'ACTIVE'; log('tenant.activated', 'tenant', 'Snapshot cfg-' + Date.now().toString(36));
      save(); toast('Empresa activada. Operação pronta.'); render(); return true;
    }
    log('onboarding.step_saved', 'tenant', 'Passo ' + st + ' · ' + STEPS[st - 1]);
    t.step = Math.max(t.step, st + 1); viewStep = st + 1 < t.step ? st + 1 : null; if (st === 8 && t.status === 'IN_PROGRESS') t.status = 'READY_FOR_REVIEW';
    save(); toast('Passo ' + st + ' guardado.'); render.focus = true; render();
    return true;
  }

  // ---------- importação CSV ----------
  function csvRows(txt) {
    var rows = [], row = [], f = '', q = false;
    for (var i = 0; i < txt.length; i++) {
      var c = txt[i];
      if (q) { if (c === '"' && txt[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter(function (r) { return r.join('').trim(); });
  }
  function validDate(s) { if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; var d = parse(s); return iso(d) === s; }
  async function sha256(buf) { var h = await crypto.subtle.digest('SHA-256', buf); return Array.from(new Uint8Array(h)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join(''); }
  async function handleCsv(file) {
    if (file.size > 2e6) return toast('Ficheiro demasiado grande (máx. 2 MB).', true);
    var buf = await file.arrayBuffer(), hash = await sha256(buf), txt = new TextDecoder().decode(buf);
    var rows = csvRows(txt), hdr = (rows.shift() || []).map(function (h) { return h.trim(); });
    var need = ['numero', 'nome_completo', 'email', 'departamento', 'funcao', 'data_admissao', 'tipo_contrato'];
    var rep = { id: uid('imp'), hash: hash, file: file.name, valid: [], warnings: [], errors: [], dup: [], status: 'VALIDATED' };
    if (need.some(function (n) { return hdr.indexOf(n) < 0; })) { rep.errors.push({ line: 1, msg: 'Cabeçalho inválido. Use o modelo.' }); }
    else {
      var seenNo = {}, seenEm = {};
      rows.forEach(function (r, i) {
        var o = {}; hdr.forEach(function (h, j) { o[h] = (r[j] || '').trim(); }); var ln = i + 2, errs = [];
        if (!o.numero) errs.push('número em falta'); if (!o.nome_completo) errs.push('nome em falta');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(o.email)) errs.push('email inválido');
        if (!validDate(o.data_admissao)) errs.push('data de admissão inválida (AAAA-MM-DD)');
        var dupE = S.employees.some(function (e) { return e.no === o.numero || e.email === o.email; }) || seenNo[o.numero] || seenEm[o.email];
        if (dupE) rep.dup.push({ line: ln, msg: o.numero + ' / ' + o.email });
        else if (errs.length) rep.errors.push({ line: ln, msg: errs.join('; ') });
        else { if (!S.units.some(function (u) { return u.name === o.departamento; })) rep.warnings.push({ line: ln, msg: 'departamento "' + o.departamento + '" será criado' }); rep.valid.push(o); }
        seenNo[o.numero] = 1; seenEm[o.email] = 1;
      });
    }
    if (S.imports.some(function (x) { return x.hash === hash && x.status === 'CONFIRMED'; })) rep.already = true;
    S.imports.unshift(rep); log('import.validated', 'import_job', file.name + ': ' + rep.valid.length + ' válidas, ' + rep.errors.length + ' erros, ' + rep.dup.length + ' duplicados');
    save(); $('#imp-report').innerHTML = importReport(rep);
  }
  function importReport(r) {
    var blocked = r.errors.length > 0, li = function (a) { return a.map(function (x) { return '<li>Linha ' + x.line + ': ' + esc(x.msg) + '</li>'; }).join(''); };
    return '<div class="es-report" data-testid="import-report"><p><b>' + esc(r.file) + '</b> · ' + r.valid.length + ' válidas · ' + r.warnings.length + ' avisos · ' + r.errors.length + ' erros · ' + r.dup.length + ' duplicados</p>' +
      (r.errors.length ? '<ul class="es-bad">' + li(r.errors) + '</ul>' : '') + (r.dup.length ? '<ul class="es-warn">' + li(r.dup.map(function (d) { return { line: d.line, msg: 'duplicado ignorado — ' + d.msg }; })) + '</ul>' : '') + (r.warnings.length ? '<ul class="es-warn">' + li(r.warnings) + '</ul>' : '') +
      (r.status === 'CONFIRMED' ? '<p class="es-ok">Importação concluída.</p>' : r.already ? '<p class="es-warn">Este ficheiro já foi importado. Não serão criados duplicados.</p>' : blocked ? '<p class="es-bad" role="alert">Encontrámos ' + r.errors.length + ' linha(s) que precisam de correção. Nenhum registo inválido foi importado.</p>' :
        '<button type="button" class="btn" data-act="confirm-import" data-id="' + r.id + '"' + (r.valid.length ? '' : ' disabled') + '>Confirmar importação de ' + r.valid.length + '</button>') + '</div>';
  }
  function confirmImport(id) {
    var r = S.imports.filter(function (x) { return x.id === id; })[0]; if (!r || r.errors.length || r.status === 'CONFIRMED' || r.already) return;
    r.valid.forEach(function (o) {
      if (!S.units.some(function (u) { return u.name === o.departamento; })) S.units.push({ id: uid('u'), name: o.departamento, parent: 'u1' });
      var id2 = uid('e'); S.employees.push({ id: id2, no: o.numero, name: o.nome_completo, unit: o.departamento, title: o.funcao, manager: null, hire: o.data_admissao, email: o.email, status: 'DRAFT', nuit: '', history: [{ from: o.data_admissao, what: 'Importado — ' + o.funcao, reason: 'Importação CSV' }] });
      S.userRoles[id2] = 'colab'; S.balances[id2] = { allocated: S.policy.days, used: 0, reserved: 0 };
    });
    r.status = 'CONFIRMED'; log('import.confirmed', 'import_job', r.valid.length + ' colaboradores criados'); save(); render(); toast('Importação concluída: ' + r.valid.length + ' colaboradores.');
  }

  // ---------- pessoas ----------
  VIEWS.people = function (id) {
    if (id === 'new') return personWizard();
    if (id) return profile(id);
    var list = S.employees.filter(function (e) { return canSee(e.id); });
    var out = head('Pessoas', list.length + ' visíveis para ' + ROLES[S.role], S.role === 'admin' || S.role === 'rh' ? '<a class="btn" href="#/people/new">Adicionar colaborador</a>' : '');
    if (!list.length) return out + empty('Comece por adicionar o primeiro colaborador ou importe a sua equipa a partir de Excel.');
    return out + '<label class="es-f es-search"><span>Pesquisar</span><input id="psearch" type="search" placeholder="Nome, função ou unidade"></label><div class="es-tablewrap"><table class="es-table" id="ptable"><thead><tr><th>Nome</th><th>Função</th><th>Unidade</th><th>Gestor</th><th>Estado</th></tr></thead><tbody>' +
      list.map(function (e) { return '<tr data-q="' + esc((e.name + ' ' + e.title + ' ' + e.unit).toLowerCase()) + '"><td><a href="#/people/' + e.id + '">' + esc(e.name) + '</a></td><td>' + esc(e.title) + '</td><td>' + esc(e.unit) + '</td><td>' + esc(name(e.manager)) + '</td><td>' + badge(e.status, { ACTIVE: 'Activo', DRAFT: 'Rascunho', INVITED: 'Convidado' }) + '</td></tr>'; }).join('') + '</tbody></table></div>';
  };
  AFTER.people = function () { var s = $('#psearch'); if (s) s.addEventListener('input', function () { var q = s.value.toLowerCase(); document.querySelectorAll('#ptable tbody tr').forEach(function (tr) { tr.hidden = tr.getAttribute('data-q').indexOf(q) < 0; }); }); };
  VIEWS.me = function () { return profile(me()); };
  function profile(id) {
    var e = emp(id); if (!e || !canSee(id)) return head('Perfil') + empty('Colaborador não encontrado.');
    var full = S.role === 'admin' || S.role === 'rh' || id === me(), fields = [e.name, e.title, e.unit, e.email, e.hire, e.nuit], comp = Math.round(fields.filter(Boolean).length / fields.length * 100), b = S.balances[id] || {};
    return head(esc(e.name), esc(e.title) + ' · ' + esc(e.unit) + ' · ' + badge(e.status, { ACTIVE: 'Activo', DRAFT: 'Rascunho' })) +
      '<div class="es-cols"><section class="es-card"><h2>Dados</h2><dl class="es-dl"><dt>N.º</dt><dd>' + esc(e.no) + '</dd><dt>Email</dt><dd>' + esc(e.email) + '</dd><dt>Gestor</dt><dd>' + esc(name(e.manager)) + '</dd><dt>Admissão</dt><dd>' + fmt(e.hire) + '</dd><dt>NUIT</dt><dd>' + (full ? (e.nuit ? '•••••' + esc(e.nuit.slice(-4)) : '—') : '<i>Restrito</i>') + '</dd></dl>' +
      '<p>Completude do perfil</p><div class="es-meter" role="meter" aria-valuenow="' + comp + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + comp + '%"></i></div><small>' + comp + '%</small></section>' +
      '<section class="es-card"><h2>Férias</h2><dl class="es-dl"><dt>Atribuídos</dt><dd>' + b.allocated + '</dd><dt>Usados</dt><dd>' + b.used + '</dd><dt>Reservados</dt><dd>' + b.reserved + '</dd><dt>Disponíveis</dt><dd><b>' + available(id) + '</b></dd></dl></section></div>' +
      '<section class="es-card"><h2>Histórico efectivo</h2><ol class="es-timeline">' + e.history.map(function (h) { return '<li><time>' + fmt(h.from) + '</time> ' + esc(h.what) + ' <small>· ' + esc(h.reason) + '</small></li>'; }).join('') + '</ol></section>';
  }
  var wiz = null;
  function personWizard() {
    if (!(S.role === 'admin' || S.role === 'rh')) return empty('Sem permissão.');
    wiz = wiz || { step: 1, d: { name: '', email: '', title: '', unit: 'Operações', manager: '', hire: iso(TODAY), type: 'Prazo certo', end: '' } };
    var d = wiz.d, n = wiz.step, T = ['Identificação', 'Contacto', 'Função', 'Contrato', 'Revisão'];
    var body = {
      1: fld('w_name', 'Nome completo *', d.name, 'required'),
      2: fld('w_email', 'Email profissional *', d.email, 'type="email" required'),
      3: fld('w_title', 'Função *', d.title, 'required') + sel('w_unit', 'Unidade', S.units.map(function (u) { return u.name; }), d.unit) + sel('w_manager', 'Gestor', [['', '—']].concat(S.employees.map(function (e) { return [e.id, e.name]; })), d.manager),
      4: fld('w_hire', 'Data de admissão *', d.hire, 'type="date" required') + sel('w_type', 'Tipo de contrato', ['Prazo certo', 'Prazo incerto', 'Prazo indeterminado'], d.type) + fld('w_end', 'Fim do contrato', d.end, 'type="date"'),
      5: '<dl class="es-dl"><dt>Nome</dt><dd>' + esc(d.name) + '</dd><dt>Email</dt><dd>' + esc(d.email) + '</dd><dt>Função</dt><dd>' + esc(d.title) + ' · ' + esc(d.unit) + '</dd><dt>Gestor</dt><dd>' + esc(name(d.manager)) + '</dd><dt>Contrato</dt><dd>' + esc(d.type) + ' desde ' + fmt(d.hire) + (d.end ? ' até ' + fmt(d.end) : '') + '</dd></dl>'
    }[n];
    return head('Adicionar colaborador', 'Etapa ' + n + ' de 5 · ' + T[n - 1]) + '<ol class="es-stepper es-stepper--sm">' + T.map(function (t, i) { return '<li class="' + (i + 1 === n ? 'is-cur' : i + 1 < n ? 'is-done' : '') + '"><span>' + (i + 1) + '</span>' + t + '</li>'; }).join('') + '</ol>' +
      '<form class="es-card es-form" id="wiz-form" novalidate>' + body + '<p class="es-err" id="wiz-err" role="alert"></p><div class="es-actions">' + (n > 1 ? '<button type="button" class="btn btn--ghost" data-act="wiz-back">← Voltar</button>' : '<a class="btn btn--ghost" href="#/people" data-act="wiz-cancel">Cancelar</a>') + '<button class="btn" type="submit">' + (n < 5 ? 'Continuar' : 'Criar colaborador') + '</button></div></form>';
  }
  function wizSubmit() {
    var d = wiz.d, n = wiz.step, v = function (id) { var el = $('#' + id); return el ? el.value.trim() : ''; }, err = $('#wiz-err'), fail = function (m) { err.textContent = m; return false; };
    if (n === 1) { if (v('w_name').length < 3) return fail('Indique o nome completo.'); d.name = v('w_name'); }
    if (n === 2) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v('w_email'))) return fail('Email inválido.'); if (S.employees.some(function (e) { return e.email === v('w_email'); })) return fail('Já existe um colaborador com este email.'); d.email = v('w_email'); }
    if (n === 3) { if (!v('w_title')) return fail('Indique a função.'); d.title = v('w_title'); d.unit = v('w_unit'); d.manager = v('w_manager'); }
    if (n === 4) { if (!validDate(v('w_hire'))) return fail('Data de admissão inválida.'); if (v('w_end') && v('w_end') <= v('w_hire')) return fail('O fim do contrato deve ser posterior à admissão.'); d.hire = v('w_hire'); d.type = v('w_type'); d.end = v('w_end'); }
    if (n === 5) {
      var id = uid('e'), no = 'D-' + pad(S.employees.length + 1).padStart(3, '0');
      S.employees.push({ id: id, no: no, name: d.name, unit: d.unit, title: d.title, manager: d.manager || null, hire: d.hire, email: d.email, status: 'ACTIVE', nuit: '', history: [{ from: d.hire, what: 'Admissão — ' + d.title + ' (' + d.unit + ')', reason: 'Contratação' }] });
      S.userRoles[id] = 'colab'; S.balances[id] = { allocated: S.policy.days, used: 0, reserved: 0 };
      S.contracts.push({ id: uid('k'), emp: id, type: d.type, start: d.hire, end: d.end, status: 'ACTIVE', prior: null, reason: '', v: 1 });
      log('employee.created', 'employee', d.name); wiz = null; save(); toast('Colaborador criado.'); location.hash = '#/people/' + id; return true;
    }
    wiz.step++; render(); return true;
  }

  // ---------- férias ----------
  function leaveTable(list, withActions) {
    if (!list.length) return empty('Ainda não há pedidos.');
    return '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Colaborador</th><th>Período</th><th>Dias úteis</th><th>Estado</th><th></th></tr></thead><tbody>' + list.map(function (l) {
      var c = canDecideLeave(l), act = l.status === 'PENDING_APPROVAL' && (S.role !== 'colab') ? (c.ok ? '<button class="btn btn--sm" data-act="approve" data-id="' + l.id + '">Aprovar</button> <button class="btn btn--ghost btn--sm" data-act="reject" data-id="' + l.id + '">Rejeitar</button> <button class="btn btn--ghost btn--sm" data-act="return" data-id="' + l.id + '">Devolver</button>' : (l.emp === me() ? '<button class="btn btn--ghost btn--sm" data-act="approve" data-id="' + l.id + '" data-testid="self-approve">Aprovar</button>' : '')) : '';
      if (l.emp === me() && (l.status === 'PENDING_APPROVAL' || l.status === 'RETURNED_FOR_CHANGES')) act += ' <button class="btn btn--ghost btn--sm" data-act="cancel-leave" data-id="' + l.id + '">Cancelar</button>';
      return '<tr><td>' + esc(name(l.emp)) + '</td><td>' + fmt(l.from) + ' → ' + fmt(l.to) + (l.note ? '<br><small>' + esc(l.note) + '</small>' : '') + (l.reason ? '<br><small>Motivo: ' + esc(l.reason) + '</small>' : '') + '</td><td>' + l.days + '</td><td>' + badge(l.status, LEAVE_ST) + '</td><td class="es-act">' + act + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  }
  VIEWS.leave = function (id) {
    if (id === 'new') return leaveForm();
    var b = S.balances[me()] || {};
    var mine = S.leaves.filter(function (l) { return l.emp === me(); });
    var others = S.leaves.filter(function (l) { return l.emp !== me() && canSee(l.emp); });
    return head('Férias', 'Política v' + S.policy.version + ' · ' + S.policy.days + ' dias por ciclo (definida pela organização)', '<a class="btn" href="#/leave/new">Pedir férias</a>') +
      '<div class="es-tiles"><div class="es-tile"><b data-testid="bal-available">' + available(me()) + '</b><span>Disponíveis</span></div><div class="es-tile"><b>' + b.reserved + '</b><span>Reservados (pendentes)</span></div><div class="es-tile"><b>' + b.used + '</b><span>Usados</span></div><div class="es-tile"><b>' + b.allocated + '</b><span>Atribuídos</span></div></div>' +
      (S.role !== 'colab' ? '<section class="es-card"><h2>' + (S.role === 'gestor' ? 'Pedidos da equipa' : 'Todos os pedidos') + '</h2>' + leaveTable(others) + '</section>' : '') +
      '<section class="es-card"><h2>Os meus pedidos</h2>' + leaveTable(mine) + '</section>';
  };
  function leaveForm() {
    var f = iso(addDays(TODAY, Math.max(S.policy.notice, 1) + 7)), t = iso(addDays(parse(f), 4));
    return head('Pedir férias', 'Disponíveis: <b>' + available(me()) + '</b> dias · aprovador: ' + esc(name(approverFor(me())) || 'RH')) +
      '<form class="es-card es-form" id="leave-form" novalidate><input type="hidden" id="l_key" value="' + uid('idem-') + '"><div class="es-grid2">' + fld('l_from', 'Início *', f, 'type="date" required') + fld('l_to', 'Fim *', t, 'type="date" required') + '</div>' +
      (S.policy.halfDay ? '<label class="es-c"><input type="checkbox" id="l_half"> Último dia é meio dia</label>' : '') + fld('l_note', 'Observação', '', 'maxlength="200"') +
      '<p class="es-calc" id="l_calc" aria-live="polite"></p><p class="es-err" id="leave-err" role="alert"></p><div class="es-actions"><a class="btn btn--ghost" href="#/leave">Cancelar</a><button class="btn" type="submit" id="l_submit">Submeter pedido</button></div></form>';
  }
  AFTER.leave = function (id) {
    if (id !== 'new') return;
    var calc = function () { var a = $('#l_from').value, b = $('#l_to').value, o = $('#l_calc'); if (!validDate(a) || !validDate(b) || b < a) { o.textContent = ''; return; } var n = workingDays(a, b, $('#l_half') && $('#l_half').checked); o.textContent = n + ' dia(s) úteis (exclui fins de semana e feriados configurados). Saldo após o pedido: ' + (available(me()) - n) + '.'; };
    ['l_from', 'l_to', 'l_half'].forEach(function (k) { var el = $('#' + k); if (el) el.addEventListener('change', calc); }); calc();
  };
  function submitLeave() {
    var btn = $('#l_submit'), err = $('#leave-err'), a = $('#l_from').value, b = $('#l_to').value, key = $('#l_key').value, fail = function (m) { err.textContent = m; btn.disabled = false; return false; };
    if (btn.disabled) return false; btn.disabled = true; // bloqueio de double-submit
    if (S.leaves.some(function (l) { return l.key === key; })) return fail('Este pedido já foi submetido.');
    if (!validDate(a) || !validDate(b)) return fail('Datas inválidas.');
    if (b < a) return fail('A data de fim deve ser igual ou posterior à de início.');
    if (daysTo(a) < S.policy.notice) return fail('A política exige pelo menos ' + S.policy.notice + ' dias de antecedência.');
    var n = workingDays(a, b, $('#l_half') && $('#l_half').checked);
    if (n <= 0) return fail('O período escolhido não tem dias úteis.');
    if (S.leaves.some(function (l) { return l.emp === me() && ['PENDING_APPROVAL', 'APPROVED'].indexOf(l.status) >= 0 && !(b < l.from || a > l.to); })) return fail('Já existe um pedido neste período.');
    if (n > available(me()) && !S.policy.negative) return fail('Saldo insuficiente: pede ' + n + ' dias e tem ' + available(me()) + ' disponíveis.');
    var l = { id: uid('l'), emp: me(), from: a, to: b, days: n, status: 'PENDING_APPROVAL', note: $('#l_note').value.trim().slice(0, 200), key: key, decided: null };
    S.leaves.unshift(l); S.balances[me()].reserved += n;
    log('leave.submitted', 'leave_request', n + ' dias · ' + fmt(a) + '–' + fmt(b)); save();
    toast('Pedido submetido. ' + n + ' dias reservados; aguarda ' + (name(approverFor(me())) || 'RH') + '.'); location.hash = '#/leave';
    return true;
  }
  function decide(id, kind) {
    var l = S.leaves.filter(function (x) { return x.id === id; })[0]; if (!l) return;
    if (l.status !== 'PENDING_APPROVAL') return toast('Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.', true);
    var c = canDecideLeave(l); if (!c.ok) { log('leave.self_approval_blocked', 'leave_request', name(l.emp)); save(); return toast(c.why, true); }
    var reason = '';
    if (kind !== 'approve') { reason = (window.prompt(kind === 'reject' ? 'Motivo da rejeição (obrigatório):' : 'O que deve ser alterado? (obrigatório)') || '').trim(); if (!reason) return toast('O motivo é obrigatório.', true); }
    var bal = S.balances[l.emp];
    if (kind === 'approve') { l.status = 'APPROVED'; bal.reserved -= l.days; bal.used += l.days; }
    if (kind === 'reject') { l.status = 'REJECTED'; bal.reserved -= l.days; }
    if (kind === 'return') { l.status = 'RETURNED_FOR_CHANGES'; }
    l.reason = reason; l.decided = me();
    log('leave.' + l.status.toLowerCase(), 'leave_request', name(l.emp) + ' · ' + l.days + ' dias' + (reason ? ' · ' + reason : '')); save(); render();
    toast({ approve: 'Pedido aprovado. Saldo actualizado.', reject: 'Pedido rejeitado. Reserva libertada.', return: 'Pedido devolvido para alteração.' }[kind]);
  }
  function cancelLeave(id) {
    var l = S.leaves.filter(function (x) { return x.id === id; })[0]; if (!l || l.emp !== me()) return;
    S.balances[l.emp].reserved -= l.days; l.status = 'CANCELLED'; log('leave.cancelled', 'leave_request', l.days + ' dias'); save(); render(); toast('Pedido cancelado. Dias devolvidos.');
  }

  // ---------- ausências ----------
  VIEWS.absences = function (id) {
    if (id === 'new') return '<form class="es-card es-form" id="abs-form" novalidate>' + head('Comunicar ausência') + '<div class="es-grid2">' + sel('a_cat', 'Categoria', S.absCats.map(function (c) { return [c.id, c.name]; }), 'c3') + fld('a_from', 'Data *', iso(TODAY), 'type="date" required') + '</div>' + fld('a_note', 'Observação', '', 'maxlength="200"') + '<label class="es-f"><span>Justificativo (opcional)</span><input type="file" id="a_file" accept=".pdf,.png,.jpg,.jpeg"></label><small>Justificativos clínicos são altamente restritos: o seu gestor verá apenas o estado.</small><p class="es-err" id="abs-err" role="alert"></p><div class="es-actions"><a class="btn btn--ghost" href="#/absences">Cancelar</a><button class="btn" type="submit">Comunicar</button></div></form>';
    var list = S.absences.filter(function (a) { return canSee(a.emp); });
    return head('Faltas e ausências', '', '<a class="btn" href="#/absences/new">Comunicar ausência</a>') + (list.length ? '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Colaborador</th><th>Categoria</th><th>Data</th><th>Justificativo</th><th>Estado</th><th></th></tr></thead><tbody>' + list.map(function (a) {
      var c = S.absCats.filter(function (x) { return x.id === a.cat; })[0] || {}, vis = absVisibleDoc(a);
      var doc = !a.doc ? '—' : vis ? '📎 ' + esc(a.doc) + ' <small>(' + CONF[c.conf] + ')</small>' : '<span class="es-lock" data-testid="doc-restricted">🔒 Restrito — apenas estado</span>';
      var canDec = a.status === 'UNDER_REVIEW' && a.emp !== me() && (S.role === 'rh' || (S.role === 'gestor' && c.mgrSees && teamOf(me()).indexOf(a.emp) >= 0));
      return '<tr><td>' + esc(name(a.emp)) + '</td><td>' + esc(c.name || '') + '</td><td>' + fmt(a.from) + '</td><td>' + doc + '</td><td>' + badge(a.status, ABS_ST) + '</td><td class="es-act">' + (canDec ? '<button class="btn btn--sm" data-act="abs-ok" data-id="' + a.id + '">Justificar</button> <button class="btn btn--ghost btn--sm" data-act="abs-no" data-id="' + a.id + '">Injustificar</button>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>' : empty('Sem ausências registadas.'));
  };
  function absDecide(id, ok) { var a = S.absences.filter(function (x) { return x.id === id; })[0]; if (!a) return; a.status = ok ? 'JUSTIFIED' : 'UNJUSTIFIED'; log('absence.' + a.status.toLowerCase(), 'absence', name(a.emp)); save(); render(); toast('Ausência ' + (ok ? 'justificada' : 'marcada como injustificada') + '.'); }
  async function submitAbs() {
    var f = $('#a_file').files[0], err = $('#abs-err'), docName = null;
    if (!validDate($('#a_from').value)) { err.textContent = 'Data inválida.'; return; }
    if (f) { var chk = await inspectFile(f); if (!chk.ok) { err.textContent = chk.msg; return; } docName = f.name; }
    var cat = S.absCats.filter(function (c) { return c.id === $('#a_cat').value; })[0];
    if (cat.proof && !f) { err.textContent = 'Esta categoria exige justificativo.'; return; }
    S.absences.unshift({ id: uid('a'), emp: me(), cat: cat.id, from: $('#a_from').value, to: $('#a_from').value, status: 'UNDER_REVIEW', doc: docName, note: $('#a_note').value.trim().slice(0, 200) });
    log('absence.reported', 'absence', cat.name); save(); toast('Ausência comunicada.'); location.hash = '#/absences';
  }

  // ---------- calendário ----------
  var calMonth = null;
  VIEWS.calendar = function () {
    calMonth = calMonth || new Date(TODAY.getFullYear(), TODAY.getMonth(), 1);
    var y = calMonth.getFullYear(), m = calMonth.getMonth(), first = (new Date(y, m, 1).getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate(), hs = holidays(y);
    var ev = S.leaves.filter(function (l) { return canSee(l.emp) && (l.status === 'APPROVED' || l.status === 'PENDING_APPROVAL'); });
    var ab = S.absences.filter(function (a) { return canSee(a.emp); });
    var cells = ''; for (var i = 0; i < first; i++) cells += '<div class="es-day is-pad"></div>';
    for (var d = 1; d <= days; d++) {
      var s = y + '-' + pad(m + 1) + '-' + pad(d), wd = new Date(y, m, d).getDay();
      var items = ev.filter(function (l) { return s >= l.from && s <= l.to; }).map(function (l) { return '<span class="es-ev es-ev--' + (l.status === 'APPROVED' ? 'ok' : 'pend') + '">' + esc(name(l.emp).split(' ')[0]) + '</span>'; })
        .concat(ab.filter(function (a) { return s >= a.from && s <= a.to; }).map(function (a) { return '<span class="es-ev es-ev--abs">' + esc(name(a.emp).split(' ')[0]) + '</span>'; }));
      cells += '<div class="es-day' + (wd === 0 || wd === 6 ? ' is-we' : '') + (hs.indexOf(s) >= 0 ? ' is-hol' : '') + (s === iso(TODAY) ? ' is-today' : '') + '"><b>' + d + '</b>' + items.join('') + '</div>';
    }
    var mn = calMonth.toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' });
    return head('Calendário da equipa', '<span class="es-ev es-ev--ok">Aprovado</span> <span class="es-ev es-ev--pend">Pendente</span> <span class="es-ev es-ev--abs">Ausência</span> · feriados a tracejado', '<div class="es-inline"><button class="btn btn--ghost btn--sm" data-act="cal" data-d="-1" aria-label="Mês anterior">←</button><b class="es-month">' + mn + '</b><button class="btn btn--ghost btn--sm" data-act="cal" data-d="1" aria-label="Mês seguinte">→</button></div>') +
      '<div class="es-cal" role="grid" aria-label="' + mn + '">' + ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map(function (w) { return '<div class="es-dow">' + w + '</div>'; }).join('') + cells + '</div>';
  };

  // ---------- contratos ----------
  VIEWS.contracts = function () {
    var list = S.contracts.filter(function (k) { return S.role === 'colab' ? k.emp === me() : true; });
    return head('Contratos', 'Versões nunca são apagadas; substituir exige motivo. Alertas a 90/60/30/7 dias.') + (list.length ? '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Colaborador</th><th>Tipo</th><th>Vigência</th><th>Versão</th><th>Estado</th><th></th></tr></thead><tbody>' + list.map(function (k) {
      return '<tr><td>' + esc(name(k.emp)) + '</td><td>' + esc(k.type) + '</td><td>' + fmt(k.start) + ' → ' + (k.end ? fmt(k.end) + ' ' + (k.status === 'ACTIVE' && daysTo(k.end) <= 90 ? alertChip(k.end) : '') : 'sem termo') + '</td><td>v' + k.v + (k.prior ? ' <small>(substitui v' + (k.v - 1) + ')</small>' : '') + (k.reason ? '<br><small>' + esc(k.reason) + '</small>' : '') + '</td><td>' + badge(k.status, { ACTIVE: 'Activo', SUPERSEDED: 'Substituído' }) + '</td><td>' + (k.status === 'ACTIVE' && S.role !== 'colab' ? '<button class="btn btn--ghost btn--sm" data-act="renew" data-id="' + k.id + '">Nova versão</button>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>' : empty('Nenhum contrato registado.'));
  };
  function renew(id) {
    if (!(S.role === 'admin' || S.role === 'rh')) return toast('Sem permissão.', true);
    var k = S.contracts.filter(function (x) { return x.id === id; })[0]; if (!k || k.status !== 'ACTIVE') return;
    var reason = (window.prompt('Motivo da nova versão (obrigatório):', 'Renovação') || '').trim(); if (!reason) return toast('O motivo é obrigatório para substituir um contrato.', true);
    var end = (window.prompt('Nova data de fim (AAAA-MM-DD) ou vazio para sem termo:', iso(addDays(parse(k.end || iso(TODAY)), 365))) || '').trim();
    if (end && !validDate(end)) return toast('Data inválida.', true);
    k.status = 'SUPERSEDED';
    S.contracts.push({ id: uid('k'), emp: k.emp, type: end ? k.type : 'Prazo indeterminado', start: iso(TODAY), end: end, status: 'ACTIVE', prior: k.id, reason: reason, v: k.v + 1 });
    log('contract.versioned', 'contract', name(k.emp) + ' v' + (k.v + 1) + ' · ' + reason); save(); render(); toast('Nova versão criada. A anterior foi preservada.');
  }

  // ---------- documentos ----------
  var MAGIC = [['pdf', 'application/pdf', [0x25, 0x50, 0x44, 0x46]], ['png', 'image/png', [0x89, 0x50, 0x4E, 0x47]], ['jpg', 'image/jpeg', [0xFF, 0xD8, 0xFF]], ['jpeg', 'image/jpeg', [0xFF, 0xD8, 0xFF]], ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', [0x50, 0x4B, 0x03, 0x04]]];
  async function inspectFile(f) {
    if (f.size > 10 * 1024 * 1024) return { ok: false, msg: 'Ficheiro acima de 10 MB.' };
    var ext = (f.name.split('.').pop() || '').toLowerCase(), rule = MAGIC.filter(function (m) { return m[0] === ext; })[0];
    if (!rule) return { ok: false, msg: 'Tipo não permitido. Aceites: PDF, PNG, JPEG, DOCX.' };
    var buf = await f.arrayBuffer(), b = new Uint8Array(buf.slice(0, 8));
    if (!rule[2].every(function (x, i) { return b[i] === x; })) return { ok: false, msg: 'Rejeitado: o conteúdo não corresponde à extensão .' + ext + ' (assinatura do ficheiro inválida).' };
    return { ok: true, mime: rule[1], sha: await sha256(buf) };
  }
  VIEWS.documents = function () {
    var list = S.documents.filter(function (d) { return S.role === 'colab' ? d.emp === me() : true; });
    return head('Documentos', 'Pipeline simulada: quarentena → verificação de assinatura → hash SHA-256 → disponível.') +
      (S.role !== 'colab' ? '<form class="es-card es-form" id="doc-form" novalidate><div class="es-grid2">' + sel('d_emp', 'Colaborador', S.employees.map(function (e) { return [e.id, e.name]; }), 'e4') + sel('d_cat', 'Categoria', S.docCats.map(function (c) { return [c.id, c.name]; }), 'd3') + fld('d_exp', 'Expira em', '', 'type="date"') + '<label class="es-f"><span>Ficheiro *</span><input type="file" id="d_file" accept=".pdf,.png,.jpg,.jpeg,.docx"></label></div><p class="es-err" id="doc-err" role="alert"></p><div class="es-actions"><span></span><button class="btn" type="submit">Carregar</button></div></form>' : '') +
      (list.length ? '<div class="es-tablewrap"><table class="es-table"><thead><tr><th>Documento</th><th>Colaborador</th><th>Categoria</th><th>SHA-256</th><th>Expira</th><th>Estado</th></tr></thead><tbody>' + list.map(function (d) {
        return '<tr><td>' + esc(d.name) + '<br><small>' + esc(d.mime) + ' · ' + Math.round(d.size / 1024) + ' KB</small></td><td>' + esc(name(d.emp)) + '</td><td>' + esc(catName(S.docCats, d.cat)) + '</td><td><code title="' + esc(d.sha) + '">' + esc(d.sha.slice(0, 12)) + '…</code></td><td>' + (d.expires ? fmt(d.expires) + ' ' + (daysTo(d.expires) <= 90 ? alertChip(d.expires) : '') : '—') + '</td><td>' + badge(d.status, { AVAILABLE: 'Disponível', QUARANTINED: 'Em quarentena' }) + '</td></tr>';
      }).join('') + '</tbody></table></div>' : empty('Sem documentos.'));
  };
  async function submitDoc() {
    var f = $('#d_file').files[0], err = $('#doc-err'); err.textContent = '';
    if (!f) { err.textContent = 'Escolha um ficheiro.'; return; }
    var chk = await inspectFile(f);
    if (!chk.ok) { err.textContent = chk.msg; log('document.rejected', 'document', f.name + ' · assinatura/tipo inválido'); save(); toast(chk.msg, true); return; }
    var d = { id: uid('f'), emp: $('#d_emp').value, cat: $('#d_cat').value, name: f.name.replace(/[^\w.\- ]/g, '_').slice(0, 120), mime: chk.mime, size: f.size, sha: chk.sha, status: 'QUARANTINED', expires: $('#d_exp').value };
    S.documents.unshift(d); log('document.uploaded', 'document', d.name + ' · quarentena'); save(); render(); toast('Ficheiro em quarentena para verificação…');
    setTimeout(function () { d.status = 'AVAILABLE'; log('document.clean', 'document', d.name + ' · disponível'); save(); if (route().r === 'documents') render(); }, 900);
  }

  // ---------- relatórios / auditoria ----------
  VIEWS.reports = function () {
    return head('Relatórios', 'Exportações excluem campos sensíveis (NUIT, documentos, justificativos) por defeito e ficam registadas na auditoria.') +
      '<div class="es-tiles">' + [['employees', 'Colaboradores'], ['leave', 'Férias'], ['absences', 'Ausências (sem justificativos)'], ['contracts', 'Contratos']].map(function (r) { return '<button class="es-tile" data-act="export" data-r="' + r[0] + '"><b>CSV</b><span>' + r[1] + '</span></button>'; }).join('') + '</div>';
  };
  function csvCell(v) { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; }
  function exportCsv(kind) {
    var rows;
    if (kind === 'employees') rows = [['numero', 'nome', 'funcao', 'unidade', 'gestor', 'admissao', 'estado']].concat(S.employees.filter(function (e) { return canSee(e.id); }).map(function (e) { return [e.no, e.name, e.title, e.unit, name(e.manager), e.hire, e.status]; }));
    if (kind === 'leave') rows = [['colaborador', 'inicio', 'fim', 'dias_uteis', 'estado']].concat(S.leaves.filter(function (l) { return canSee(l.emp); }).map(function (l) { return [name(l.emp), l.from, l.to, l.days, l.status]; }));
    if (kind === 'absences') rows = [['colaborador', 'categoria', 'data', 'estado']].concat(S.absences.filter(function (a) { return canSee(a.emp); }).map(function (a) { return [name(a.emp), catName(S.absCats, a.cat), a.from, a.status]; }));
    if (kind === 'contracts') rows = [['colaborador', 'tipo', 'inicio', 'fim', 'versao', 'estado']].concat(S.contracts.filter(function (k) { return canSee(k.emp); }).map(function (k) { return [name(k.emp), k.type, k.start, k.end, k.v, k.status]; }));
    var csv = '﻿# Protótipo — dados sintéticos\n' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'tursiopsx-demo-' + kind + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    log('report.exported', 'report', kind + ' · ' + (rows.length - 1) + ' linhas'); save(); toast('Exportação gerada (' + (rows.length - 1) + ' linhas).');
  }
  VIEWS.audit = function () {
    return head('Auditoria', 'Registo append-only: não pode ser editado nem apagado.') + '<ol class="es-audit" data-testid="audit">' + S.audit.map(function (a) { return '<li><time>' + esc(new Date(a.at).toLocaleString('pt-PT')) + '</time><code>' + esc(a.action) + '</code><span>' + esc(a.detail) + '</span><small>' + esc(a.actor) + '</small></li>'; }).join('') + '</ol>';
  };

  // ---------- eventos ----------
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-act]'); if (!t) return;
    var a = t.getAttribute('data-act'), id = t.getAttribute('data-id');
    if (a === 'reset') { if (window.confirm('Repor todos os dados sintéticos?')) { localStorage.removeItem(KEY); wiz = null; calMonth = null; load(); location.hash = '#/dash'; render(); toast('Demo reposta.'); } }
    if (a === 'goto-step') { var n = +t.getAttribute('data-n'); if (n <= S.tenant.step) gotoStep(n); }
    if (a === 'add-unit') { var nm = $('#newunit').value.trim(); if (!nm) return toast('Indique o nome da unidade.', true); if (S.units.some(function (u) { return u.name.toLowerCase() === nm.toLowerCase(); })) return toast('Já existe uma unidade com este nome.', true); S.units.push({ id: uid('u'), name: nm.slice(0, 60), parent: 'u1' }); save(); render(); }
    if (a === 'send-invites') { var c = 0; document.querySelectorAll('[data-inv]:checked:not(:disabled)').forEach(function (x) { S.invites.push({ emp: x.getAttribute('data-inv'), at: iso(TODAY), status: 'SENT' }); c++; }); if (!c) return toast('Seleccione pelo menos uma pessoa.', true); log('invitation.sent', 'invitation', c + ' convites'); save(); render(); toast(c + ' convite(s) enviado(s) (simulado).'); }
    if (a === 'confirm-import') confirmImport(id);
    if (a === 'wiz-back') { wiz.step--; render(); }
    if (a === 'wiz-cancel') wiz = null;
    if (a === 'approve' || a === 'reject' || a === 'return') decide(id, a);
    if (a === 'cancel-leave') cancelLeave(id);
    if (a === 'abs-ok' || a === 'abs-no') absDecide(id, a === 'abs-ok');
    if (a === 'renew') renew(id);
    if (a === 'export') exportCsv(t.getAttribute('data-r'));
    if (a === 'cal') { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + +t.getAttribute('data-d'), 1); render(); }
  });
  function gotoStep(n) { viewStep = n; render.focus = true; render(); }

  document.addEventListener('submit', function (ev) {
    var f = ev.target; ev.preventDefault();
    if (f.id === 'setup-form') submitStep(f);
    if (f.id === 'wiz-form') wizSubmit();
    if (f.id === 'leave-form') submitLeave();
    if (f.id === 'abs-form') submitAbs();
    if (f.id === 'doc-form') submitDoc();
  });
  document.addEventListener('change', function (ev) { if (ev.target.id === 'csv' && ev.target.files[0]) handleCsv(ev.target.files[0]).catch(function () { toast('Não foi possível ler o ficheiro.', true); }); });
  window.addEventListener('hashchange', function () { render.focus = true; render(); document.body.classList.remove('es-nav-open'); $('#es-burger').setAttribute('aria-expanded', 'false'); });

  load();
  var rs = $('#es-role'); rs.value = S.role;
  rs.addEventListener('change', function () { S.role = rs.value; log('demo.role_switched', 'session', 'Ver como ' + ROLES[S.role], 'demo'); save(); if (!allowed(route().r)) location.hash = '#/dash'; render(); toast('A ver como ' + ROLES[S.role] + '.'); });
  $('#es-burger').addEventListener('click', function () { var o = document.body.classList.toggle('es-nav-open'); this.setAttribute('aria-expanded', String(o)); });
  if (!location.hash) location.hash = S.tenant.status === 'ACTIVE' ? '#/dash' : '#/setup';
  render();
})();
