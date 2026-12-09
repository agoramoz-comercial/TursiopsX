import { get, post } from '../api.js';
import { h, pageHead, rule, field, input, submitting, formData, fmtDate, fmtNum, empty, toast, modal } from '../ui.js';

const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
const ST = { IN_PROGRESS: ['Em curso', 'warn'], CALIBRATION: ['Em calibração', 'warn'], PUBLISHED: ['Publicada', 'ok'], CONTESTED: ['Contestada', 'bad'], FINAL: ['Final', 'mute'],
  DRAFT: ['Rascunho', 'mute'], OPEN: ['Aberto', 'ok'], CLOSED: ['Fechado', 'mute'] };
const AS = { self: 'Auto-avaliação', supervisor: 'Como supervisor', independent: 'Como revisor independente', contest: 'Rever contestação' };
const tag = (k) => { const [l, t] = ST[k] || [k, 'mute']; return h('span.chip.chip--' + t, l); };
const wt = (c) => (c.weight && c.weight !== 1 ? ` · peso ${c.weight}` : '');
const SCALE = { 1: 'Muito abaixo', 2: 'Abaixo', 3: 'Cumpre', 4: 'Acima', 5: 'Muito acima' };

// ---------------- As minhas avaliações ----------------
export async function renderMine(el, ctx) {
  if (ctx.args[0]) return reviewView(el, ctx, ctx.args[0]);
  const list = await get('/v1/reviews');
  el.append(pageHead('Eu', 'Avaliações', 'Critérios definidos à partida, evidência em cada nota diferente de "cumpre", três vozes independentes e direito a contestar.'));
  if (!list.items.length) return el.append(empty('Não tem avaliações em curso.'));
  el.append(h('ul.ruled', list.items.map((r) => h('li',
    h('a.main', { href: `#/avaliacoes/${r.id}` }, h('strong', r.as === 'self' ? `A minha avaliação · ${r.cycle}` : `${r.employee} · ${r.cycle}`), h('div.small.muted', AS[r.as])),
    r.todo ? h('span.chip.chip--warn', 'Por fazer') : tag(r.status)))));
}

async function reviewView(el, ctx, id) {
  const r = await get(`/v1/reviews/${id}`);
  const me = r.viewer;
  el.append(pageHead(r.cycle.name, me.self ? 'A minha avaliação' : r.employee.fullName,
    `Supervisor: ${r.supervisor.fullName} · Revisor independente: ${r.reviewer.fullName}`, tag(r.status), h('a.btn.btn--sm.btn--ghost', { href: '#/avaliacoes' }, 'Voltar')));

  el.append(rule('Critérios (fixos desde a abertura)', String(r.criteria.length).padStart(2, '0')));
  el.append(h('ul.ruled', r.criteria.map((c) => h('li', h('div.main', h('strong', c.label + wt(c)), h('div.small.muted', '"Cumpre" = ' + c.description))))));

  const pending = r.myVoice && r.status === 'IN_PROGRESS' && r.cycle.status === 'OPEN' && !r.submitted.includes(r.myVoice);
  if (pending) el.append(ratingForm(r));
  else if (r.status === 'IN_PROGRESS') el.append(h('div.notice', `Submetidas: ${r.submitted.length}/3. ${me.self ? 'Vê as notas dos avaliadores quando a avaliação for publicada.' : 'As notas do outro avaliador aparecem depois de ambos submeterem.'}`));

  if (r.final) {
    el.append(rule(r.criteria.some((c) => (c.weight ?? 1) !== 1) ? 'Resultado (média ponderada)' : 'Resultado', fmtNum(r.overall) + ' / 5'));
    el.append(h('ul.ruled', r.criteria.map((c) => h('li', h('div.main', h('strong', c.label + wt(c))), h('span.stat.small', fmtNum(r.final[c.key]))))));
    if (r.calibrationNote) el.append(h('div.notice', h('strong', 'Calibração: '), r.calibrationNote));
  }
  if (r.voices.length) {
    el.append(rule('Notas e evidência', String(r.voices.length).padStart(2, '0')));
    el.append(h('div.cols-3', r.voices.map((v) => h('div.card', h('span.eyebrow', v.label), h('p.small.muted', `${v.author} · ${fmtDate(v.at)}`),
      h('ul.ruled', r.criteria.map((c) => h('li', h('div.main', h('strong', `${c.label}: ${v.ratings[c.key].score} · ${SCALE[v.ratings[c.key].score]}`), v.ratings[c.key].evidence ? h('div.small', v.ratings[c.key].evidence) : null))))))));
  }
  if (r.contest) el.append(h('div.card', h('span.eyebrow', 'Contestação'), h('p', r.contest.reason),
    h('p.small.muted', r.contest.reviewer ? `Revista por ${r.contest.reviewer.fullName}` : 'À espera que o RH nomeie um revisor (nunca o supervisor).'),
    r.contest.decision ? h('div.notice', h('strong', r.contest.decision === 'changed' ? 'Alterada: ' : 'Mantida: '), r.contest.note) : null));

  if (me.self && r.status === 'PUBLISHED') el.append(selfActions(r));
  if (me.hr && r.status === 'CALIBRATION' && !me.supervisor && !me.independent) el.append(finalForm(r, 'calibrate'));
  if (me.hr && r.status === 'CONTESTED' && !r.contest?.reviewer) el.append(await assignForm(r));
  if (me.contestReviewer && r.status === 'CONTESTED' && !r.contest?.decision) el.append(decideForm(r));
}

function ratingForm(r) {
  const f = h('form.form', { novalidate: true },
    h('p.small.muted', '3 = cumpre. Notas acima ou abaixo precisam de evidência: um facto datado, um resultado, um documento. Depois de submeter, não pode alterar.'),
    r.criteria.map((c) => h('fieldset.field', h('legend.label', c.label),
      h('div.pills', [1, 2, 3, 4, 5].map((n) => h('label.pill', h('input', { type: 'radio', name: 's_' + c.key, value: n }), h('span', `${n} · ${SCALE[n]}`)))),
      h('textarea', { name: 'e_' + c.key, rows: 2, maxlength: 1000, placeholder: 'Evidência (obrigatória se a nota não for 3)' }))),
    h('button.btn.btn--signal', { type: 'submit' }, 'Submeter avaliação'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const ratings = {};
    for (const c of r.criteria) {
      const s = f.querySelector(`[name="s_${c.key}"]:checked`); if (!s) throw { message: `Dê uma nota a "${c.label}".` };
      ratings[c.key] = { score: Number(s.value), evidence: f.querySelector(`[name="e_${c.key}"]`).value.trim() };
    }
    const noEv = r.criteria.filter((c) => ratings[c.key].score !== 3 && ratings[c.key].evidence.length < 10).map((c) => c.label);
    if (noEv.length) throw { message: `Notas diferentes de "cumpre" precisam de evidência (facto datado, resultado, documento): ${noEv.join(', ')}.` };
    if (!(await modal('Submeter avaliação?', h('p', 'Depois de submetida, a avaliação não pode ser alterada.'), { submit: 'Submeter' }))) return;
    const res = await post(`/v1/reviews/${r.id}/ratings`, { ratings });
    toast(res.status === 'CALIBRATION' ? 'Submetida. Há divergência grande entre avaliadores: segue para calibração.' : res.status === 'PUBLISHED' ? 'Submetida. A avaliação foi publicada.' : 'Avaliação submetida.'); reload();
  }); });
  return h('div.card', h('span.eyebrow', AS[r.myVoice]), f);
}

function selfActions(r) {
  const accept = async () => { try { await post(`/v1/reviews/${r.id}/accept`); toast('Avaliação aceite.'); reload(); } catch (e) { toast(e.message, true); } };
  const contest = async () => {
    const why = h('textarea', { rows: 4, 'aria-label': 'Motivo' });
    if (!(await modal('Contestar avaliação', h('div', h('p.small', 'Diga o que contesta e porquê, com factos. Quem revê é nomeado pelo RH e nunca é o seu supervisor.'), field('Motivo', why)), { submit: 'Contestar' }))) return;
    try { await post(`/v1/reviews/${r.id}/contest`, { reason: why.value.trim() }); toast('Contestação enviada ao RH.'); reload(); } catch (e) { toast(e.message, true); }
  };
  return h('div.card.ink', h('p', `Pode aceitar ou contestar até ${fmtDate(r.contestDeadline)}. Sem resposta, a avaliação fica final.`),
    h('div.row', h('button.btn.btn--signal', { type: 'button', onclick: accept }, 'Aceitar'), h('button.btn.btn--white', { type: 'button', onclick: contest }, 'Contestar')));
}

function finalForm(r, mode) {
  const sv = r.voices.find((v) => v.voice === 'supervisor'), iv = r.voices.find((v) => v.voice === 'independent');
  const f = h('form.form', { novalidate: true },
    mode === 'decide' ? field('Decisão', h('select', { name: 'decision' }, h('option', { value: 'upheld' }, 'Manter a avaliação'), h('option', { value: 'changed' }, 'Alterar as notas finais'))) : null,
    r.criteria.map((c) => field(`${c.label}${sv && iv ? ` (supervisor ${sv.ratings[c.key].score} · independente ${iv.ratings[c.key].score})` : ''}${r.gaps?.includes(c.key) ? ' — divergência' : ''}`,
      h('select', { name: 'f_' + c.key }, [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map((n) => h('option', { value: n, selected: (r.final?.[c.key] ?? 3) === n }, String(n)))))),
    field(mode === 'decide' ? 'Fundamentação' : 'Decisão e motivo da calibração', h('textarea', { name: 'note', rows: 3, required: true, maxlength: 2000 })),
    h('button.btn.btn--signal', { type: 'submit' }, mode === 'decide' ? 'Registar decisão' : 'Publicar com calibração'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const d = formData(f);
    const final = Object.fromEntries(r.criteria.map((c) => [c.key, Number(d['f_' + c.key])]));
    if (mode === 'decide') await post(`/v1/reviews/${r.id}/contest/decide`, { decision: d.decision, note: d.note, ...(d.decision === 'changed' ? { final } : {}) });
    else await post(`/v1/reviews/${r.id}/calibrate`, { final, note: d.note });
    toast(mode === 'decide' ? 'Decisão registada.' : 'Calibrada e publicada.'); reload();
  }); });
  return h('div.card', h('span.eyebrow', mode === 'decide' ? 'Decidir a contestação' : 'Calibração'), f);
}
const decideForm = (r) => finalForm(r, 'decide');

async function assignForm(r) {
  const emps = (await get('/v1/employees?status=ACTIVE').catch(() => ({ items: [] }))).items.filter((e) => ![r.employee.id, r.supervisor.id].includes(e.id));
  const f = h('form.form.row', { novalidate: true }, h('select', { name: 'reviewerEmployeeId', 'aria-label': 'Revisor da contestação' }, emps.map((e) => h('option', { value: e.id }, e.fullName))), h('button.btn.btn--sm', { type: 'submit' }, 'Nomear revisor'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => { await post(`/v1/reviews/${r.id}/contest/assign`, formData(f)); toast('Revisor nomeado.'); reload(); }); });
  return h('div.card', h('span.eyebrow', 'Contestação: nomear revisor (não pode ser o supervisor)'), f);
}

// ---------------- Ciclos (RH) ----------------
export async function renderCycles(el, ctx) {
  if (ctx.args[0] === 'novo') return cycleForm(el, ctx);
  if (ctx.args[0]) return cycleView(el, ctx, ctx.args[0]);
  const list = await get('/v1/review-cycles');
  el.append(pageHead('Empresa', 'Ciclos de avaliação', 'Defina os critérios e os pesos antes de abrir. Depois de aberto, nada muda a meio.', h('a.btn.btn--signal', { href: '#/ciclos/novo' }, 'Novo ciclo')));
  if (!list.items.length) return el.append(empty('Ainda não há ciclos.'));
  el.append(h('ul.ruled', list.items.map((c) => h('li', h('a.main', { href: `#/ciclos/${c.id}` }, h('strong', c.name), h('div.small.muted', `${fmtDate(c.periodStart)} – ${fmtDate(c.periodEnd)} · ${c.reviews} pessoa(s) · ${c.criteria.length} critérios`)), tag(c.status)))));
}

function cycleForm(el, ctx) {
  el.append(pageHead('Ciclos', 'Novo ciclo', 'Cada critério precisa da descrição do que é "cumpre": é contra isso que todos avaliam.'));
  const rows = h('div.stack');
  const add = () => rows.append(h('div.cols-3.crit', field('Critério', input('cl', { placeholder: 'ex.: Qualidade' })), field('"Cumpre" quando…', input('cd', { placeholder: 'ex.: entregas sem erros que obriguem a refazer' })),
    field('Peso (1–5)', input('cw', { type: 'number', min: 1, max: 5, value: 1 }))));
  add(); add(); add();
  const f = h('form.form', { novalidate: true },
    field('Nome', input('name', { required: true, placeholder: 'ex.: 2027 · 1.º semestre' })),
    h('div.cols-3', field('Início do período', input('periodStart', { type: 'date', required: true })), field('Fim do período', input('periodEnd', { type: 'date', required: true })),
      field('Dias para contestar', input('contestDays', { type: 'number', min: 5, max: 30, value: 10 }))),
    rule('Critérios', '3–8'), rows, h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => rows.children.length < 8 ? add() : toast('Máximo 8.', true) }, '+ Critério'),
    h('button.btn.btn--signal', { type: 'submit' }, 'Criar rascunho'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const d = formData(f); const used = new Set();
    const ls = [...f.querySelectorAll('[name=cl]')], ds = [...f.querySelectorAll('[name=cd]')], ws = [...f.querySelectorAll('[name=cw]')];
    const criteria = ls.map((l, i) => ({ label: l.value.trim(), description: ds[i].value.trim(), weight: Number(ws[i].value) || 1 })).filter((c) => c.label).map((c) => {
      let k = c.label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 26) || 'c'; while (used.has(k)) k += '_'; used.add(k); return { key: k, ...c };
    });
    const r = await post('/v1/review-cycles', { name: d.name, periodStart: d.periodStart, periodEnd: d.periodEnd, contestDays: Number(d.contestDays) || 10, criteria });
    toast('Ciclo criado.'); ctx.navigate('ciclos/' + r.id);
  }); });
  el.append(h('div.card', f));
}

async function cycleView(el, ctx, id) {
  const [c, emps] = await Promise.all([get(`/v1/review-cycles/${id}`), get('/v1/employees?status=ACTIVE').catch(() => ({ items: [] }))]);
  const act = async (what) => { try { await post(`/v1/review-cycles/${id}/${what}`); toast(what === 'open' ? 'Ciclo aberto. As pessoas foram notificadas.' : 'Ciclo fechado.'); reload(); } catch (e) { toast(e.message, true); } };
  el.append(pageHead('Ciclo de avaliação', c.name, `${fmtDate(c.periodStart)} – ${fmtDate(c.periodEnd)} · contestação em ${c.contestDays} dias`, tag(c.status),
    c.status === 'DRAFT' ? h('button.btn.btn--signal.btn--sm', { type: 'button', onclick: () => act('open') }, 'Abrir ciclo') : null,
    c.status === 'OPEN' ? h('button.btn.btn--ghost.btn--sm', { type: 'button', onclick: () => act('close') }, 'Fechar ciclo') : null,
    h('a.btn.btn--sm.btn--ghost', { href: '#/ciclos' }, 'Voltar')));
  el.append(h('ul.ruled', c.criteria.map((x) => h('li', h('div.main', h('strong', x.label + wt(x)), h('div.small.muted', '"Cumpre" = ' + x.description))))));
  if (c.status !== 'CLOSED') {
    const opt = (blank) => [h('option', { value: '' }, blank), ...emps.items.map((e) => h('option', { value: e.id }, e.fullName))];
    const f = h('form.form', { novalidate: true }, h('div.cols-3',
      field('Pessoa avaliada', h('select', { name: 'employeeId' }, opt('—'))),
      field('Supervisor', h('select', { name: 'supervisorEmployeeId' }, opt('Chefia actual'))),
      field('Revisor independente', h('select', { name: 'reviewerEmployeeId' }, opt('—')), 'Outra chefia ou RH: nunca o supervisor.')),
      h('button.btn.btn--sm', { type: 'submit' }, 'Adicionar ao ciclo'));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
      const d = formData(f); if (!d.employeeId || !d.reviewerEmployeeId) throw { message: 'Escolha a pessoa e o revisor independente.' };
      await post(`/v1/review-cycles/${id}/reviews`, { employeeId: d.employeeId, reviewerEmployeeId: d.reviewerEmployeeId, ...(d.supervisorEmployeeId ? { supervisorEmployeeId: d.supervisorEmployeeId } : {}) });
      toast('Adicionado.'); reload();
    }); });
    el.append(h('details.card', { open: !c.reviews.length }, h('summary', h('strong', 'Adicionar pessoas')), f));
  }
  el.append(rule('Avaliações', String(c.reviews.length).padStart(2, '0')));
  if (!c.reviews.length) el.append(empty('Ainda sem pessoas neste ciclo.'));
  else el.append(h('ul.ruled', c.reviews.map((r) => h('li', h('a.main', { href: `#/avaliacoes/${r.id}` }, h('strong', r.employee),
    h('div.small.muted', `Supervisor ${r.supervisor} · independente ${r.reviewer} · ${r.submitted.length}/3 submetidas${r.overall != null ? ' · ' + fmtNum(r.overall) + '/5' : ''}`)), tag(r.status)))));
  if (c.status !== 'DRAFT') {
    const s = await get(`/v1/review-cycles/${id}/signals`);
    el.append(rule('Sinais para verificação', 'RH'));
    el.append(h('p.small.muted', s.note + ` Desvios só com ${s.minReviews}+ avaliações por supervisor.`));
    const flagged = s.deviation.filter((d) => d.flag);
    el.append(h('ul.ruled',
      flagged.length ? flagged.map((d) => h('li', h('div.main', h('strong', d.supervisor), h('div.small.muted', `${d.reviews} avaliações · em média ${fmtNum(Math.abs(d.meanGap))} nível(is) ${d.flag === 'mais_severo' ? 'abaixo' : 'acima'} do revisor independente`)), h('span.chip.chip--warn', d.flag === 'mais_severo' ? 'Mais severo' : 'Mais benevolente'))) : h('li', h('div.main', 'Sem desvios sistemáticos entre supervisores e revisores independentes.')),
      s.retaliation.map((x) => h('li', h('div.main', h('strong', `Descida após contestação · ${x.supervisor}`), h('div.small.muted', `${x.cases} caso(s) em que a nota deste supervisor desceu ≥ 1 nível depois de a pessoa ter contestado no ciclo anterior. Verificar com as avaliações e a evidência antes de qualquer conclusão.`)), h('span.chip.chip--bad', 'Verificar')))));
  }
}
