import { get, post } from '../api.js';
import { h, pageHead, rule, field, input, submitting, formData, fmtDate, fmtNum, empty, toast, modal, todayIso } from '../ui.js';

const TASK = { TODO: ['Por fazer', 'mute'], SUBMITTED: ['À espera do supervisor', 'warn'], CONFIRMED: ['Confirmada', 'ok'], REVISION: ['Revisão pedida', 'bad'],
  PASSED: ['Aprovado', 'ok'], PENDING_REVIEW: ['Em correcção', 'warn'], FAILED: ['Sem tentativas', 'bad'] };
const PH = { w1: 'Semana 1', d30: '30 dias', d60: '60 dias', d90: '90 dias' };
const tag = (k) => { const [l, t] = TASK[k] || [k, 'mute']; return h('span.chip.chip--' + t, l); };
const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
const bar = (pct) => h('div.progress', { role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { class: 'w' + Math.round(pct / 5) * 5 }));

// ---------------- "O meu plano" (colaborador) ----------------
export async function renderMine(el) {
  const { plan } = await get('/v1/me/learning-plan');
  if (!plan) {
    el.append(pageHead('Eu', 'O meu plano', 'Quando o RH iniciar o seu plano de integração, vê aqui o que fazer em cada semana.'));
    return el.append(empty('Ainda não tem plano de integração.'));
  }
  const cur = plan.phases.find((p) => p.key === plan.currentPhase);
  el.append(pageHead('Eu', 'O meu plano', plan.status === 'COMPLETED' ? 'Plano concluído. Parabéns!' : `Agora: ${cur?.label ?? '—'} · até ${fmtDate(cur?.due)}`));
  el.append(h('div.cols-3',
    h('div.card.ink', h('span.eyebrow', 'Progresso'), h('div.stat', `${plan.progress.pct}%`), bar(plan.progress.pct), h('p.small.muted', `${plan.progress.done} de ${plan.progress.total} tarefas`)),
    h('div.card', h('span.eyebrow', 'Supervisor'), h('p', plan.supervisor.fullName), h('p.xs.muted', 'Confirma as tarefas e corrige os testes, com base no critério de "feito" de cada uma.')),
    h('div.card', h('span.eyebrow', 'A quem perguntar'), h('p', plan.mentor?.fullName ?? plan.supervisor.fullName), h('p.xs.muted', plan.mentor ? 'Mentor: ajuda no dia-a-dia, não avalia.' : 'Sem mentor indicado.'))));
  phases(el, plan, true);
  checkins(el, plan);
}

// ---------------- "Integração" (supervisor / RH) ----------------
export async function renderTeam(el, ctx) {
  if (ctx.args[0]) return planDetail(el, ctx, ctx.args[0]);
  const hr = !!ctx.can('learning.manage');
  const list = await get('/v1/learning-plans');
  el.append(pageHead('Equipa', 'Integração', 'Planos de integração das pessoas que supervisiona ou acompanha: progresso, tarefas por confirmar e testes por corrigir.'));
  if (hr) el.append(await hrTools(ctx));
  el.append(rule('Planos', String(list.items.length).padStart(2, '0')));
  if (!list.items.length) return el.append(empty('Não há planos de integração para acompanhar.'));
  el.append(h('ul.ruled', list.items.map((p) => h('li',
    h('a.main', { href: `#/integracao/${p.id}` }, h('strong', p.employee),
      h('div.small.muted', `Início ${fmtDate(p.startDate)} · ${p.progress.done}/${p.progress.total} · ${p.currentPhase ? PH[p.currentPhase] : 'concluído'}${p.toReview ? ` · ${p.toReview} por rever` : ''}${p.overdue ? ` · ${p.overdue} em atraso` : ''} · ${{ supervisor: 'supervisiona', mentor: 'mentor', hr: 'RH' }[p.role]}`)),
    p.toReview ? h('span.chip.chip--warn', 'Rever') : p.status === 'COMPLETED' ? h('span.chip.chip--ok', 'Concluído') : bar(p.progress.pct)))));
}

async function planDetail(el, ctx, id) {
  const plan = await get(`/v1/learning-plans/${id}`);
  el.append(pageHead('Integração', plan.employee.fullName, `Início ${fmtDate(plan.startDate)} · supervisor ${plan.supervisor.fullName}${plan.mentor ? ' · mentor ' + plan.mentor.fullName : ''}`,
    h('span.chip.chip--' + (plan.status === 'COMPLETED' ? 'ok' : 'warn'), `${plan.progress.pct}%`),
    h('a.btn.btn--ghost.btn--sm', { href: '#/integracao' }, 'Voltar')));
  if (plan.viewer.mentor && !plan.viewer.supervisor && !plan.viewer.hr) el.append(h('div.notice', 'É mentor deste plano: acompanha e ajuda, mas não confirma tarefas nem corrige testes.'));
  phases(el, plan, false);
  checkins(el, plan);
  if (plan.viewer.supervisor || plan.viewer.hr) el.append(checkinForm(plan));
}

function phases(el, plan, mine) {
  const reviewer = !mine && (plan.viewer.supervisor || plan.viewer.hr);
  for (const ph of plan.phases) {
    el.append(rule(`${ph.label} · até ${fmtDate(ph.due)}`, `${ph.done}/${ph.total}`));
    const items = plan.tasks.filter((t) => t.phase === ph.key);
    el.append(h('div.stack', items.map((t) => h('details.card', { open: (mine && !t.done && ph.key === plan.currentPhase) || (reviewer && (t.status === 'SUBMITTED' || t.status === 'PENDING_REVIEW')) },
      h('summary', h('strong', t.title), ' ', tag(t.status), t.kind === 'quiz' ? h('span.small.muted', '  · teste') : null),
      t.content ? h('p.prose', t.content) : null,
      h('p.small', h('strong', 'Feito quando: '), t.doneCriterion),
      t.evidence ? h('p.small.muted', 'Evidência: ' + t.evidence) : null,
      t.reviewNote ? h('div.notice' + (t.status === 'REVISION' ? '.bad' : ''), 'Supervisor: ' + t.reviewNote) : null,
      t.kind === 'quiz' ? quizBlock(plan, t, mine, reviewer) : taskActions(plan, t, mine, reviewer)))));
  }
}

function taskActions(plan, t, mine, reviewer) {
  if (mine && plan.status === 'ACTIVE' && (t.status === 'TODO' || t.status === 'REVISION')) {
    const f = h('form.form', { novalidate: true },
      field(t.requiresEvidence ? 'Evidência (obrigatória)' : 'Nota para o supervisor (opcional)', h('textarea', { name: 'evidence', rows: 2, maxlength: 2000, placeholder: 'O que fez, onde está o resultado, números…' })),
      h('button.btn.btn--signal.btn--sm', { type: 'submit' }, 'Marcar como feita'));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
      const e = formData(f).evidence; await post(`/v1/learning-plans/${plan.id}/tasks/${t.key}/submit`, e ? { evidence: e } : {}); toast('Enviada ao supervisor.'); reload();
    }); });
    return f;
  }
  if (reviewer && t.status === 'SUBMITTED') {
    const go = async (decision) => {
      let note;
      if (decision === 'revision') {
        const area = h('textarea', { rows: 3, maxlength: 1000, 'aria-label': 'O que falta' });
        if (!(await modal('Pedir revisão', h('div', h('p.small', 'Explique o que falta face ao critério: ' + t.doneCriterion), area), { submit: 'Pedir revisão' }))) return;
        note = area.value.trim();
      }
      try { const r = await post(`/v1/learning-plans/${plan.id}/tasks/${t.key}/review`, { decision, ...(note ? { note } : {}) }); toast(r.planCompleted ? 'Plano concluído!' : decision === 'confirm' ? 'Tarefa confirmada.' : 'Revisão pedida.'); reload(); }
      catch (e) { toast(e.message, true); }
    };
    return h('div.row', h('button.btn.btn--signal.btn--sm', { type: 'button', onclick: () => go('confirm') }, 'Confirmar'), h('button.btn.btn--ghost.btn--sm', { type: 'button', onclick: () => go('revision') }, 'Pedir revisão com motivo'));
  }
  return null;
}

function quizBlock(plan, t, mine, reviewer) {
  const q = t.quiz; const out = h('div.stack');
  out.append(h('p.small.muted', `Nota mínima ${q.passPct}% · ${t.attempts.length} de ${q.maxAttempts} tentativa(s) usadas`));
  for (const a of t.attempts) out.append(h('p.small', `Tentativa ${a.attempt}: `, a.status === 'PENDING_REVIEW' ? 'em correcção' : `${fmtNum(a.scorePct)}% ${a.passed ? '· aprovado' : '· não aprovado'}`, a.gradeNote ? ` — ${a.gradeNote}` : ''));
  if (mine && plan.status === 'ACTIVE' && t.status === 'TODO') {
    const f = h('form.form', { novalidate: true }, q.questions.map((x) => x.type === 'single'
      ? h('fieldset.field', h('legend.label', x.prompt), h('div.stack', x.options.map((o, i) => h('label.check', h('input', { type: 'radio', name: x.key, value: i }), h('span', o)))))
      : field(x.prompt, h('textarea', { name: x.key, rows: 3, maxlength: 2000 }))),
      h('button.btn.btn--signal.btn--sm', { type: 'submit' }, 'Entregar teste'));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
      const answers = {};
      for (const x of q.questions) {
        if (x.type === 'single') { const c = f.querySelector(`[name="${x.key}"]:checked`); if (c) answers[x.key] = Number(c.value); }
        else { const v = f.querySelector(`[name="${x.key}"]`).value.trim(); if (v) answers[x.key] = v; }
      }
      if (Object.keys(answers).length < q.questions.length) throw { message: 'Responda a todas as perguntas.' };
      const r = await post(`/v1/learning-plans/${plan.id}/tasks/${t.key}/attempts`, { answers });
      toast(r.status === 'PENDING_REVIEW' ? 'Entregue. O supervisor corrige as respostas abertas.' : r.passed ? `Aprovado: ${fmtNum(r.scorePct)}%.` : `${fmtNum(r.scorePct)}%. Restam ${r.attemptsLeft} tentativa(s).`, !r.passed && r.status !== 'PENDING_REVIEW');
      reload();
    }); });
    out.append(f);
  }
  const pending = reviewer && t.attempts.find((a) => a.status === 'PENDING_REVIEW');
  if (pending) {
    const open = q.questions.filter((x) => x.type === 'short');
    const f = h('form.form', { novalidate: true },
      open.map((x) => h('fieldset.field', h('legend.label', x.prompt), h('p.small', h('strong', 'Resposta: '), String(pending.answers[x.key] ?? '')), h('p.small.muted', 'Grelha: ' + x.rubric),
        h('div.pills', [[0, 'Não cumpre'], [0.5, 'Parcial'], [1, 'Cumpre']].map(([v, l]) => h('label.pill', h('input', { type: 'radio', name: x.key, value: v }), h('span', l)))))),
      field('Justificação (obrigatória se retirar pontos)', h('textarea', { name: 'note', rows: 2, maxlength: 1000 })),
      h('p.xs.muted', 'As perguntas de escolha já foram corrigidas automaticamente e não podem ser alteradas.'),
      h('button.btn.btn--signal.btn--sm', { type: 'submit' }, 'Guardar correcção'));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
      const points = {};
      for (const x of open) { const c = f.querySelector(`[name="${x.key}"]:checked`); if (!c) throw { message: 'Corrija todas as respostas abertas.' }; points[x.key] = Number(c.value); }
      const note = formData(f).note;
      const r = await post(`/v1/learning-plans/${plan.id}/attempts/${pending.id}/grade`, { points, ...(note ? { note } : {}) });
      toast(`Corrigido: ${fmtNum(r.scorePct)}%${r.planCompleted ? ' · plano concluído' : ''}.`); reload();
    }); });
    out.append(f);
  }
  return out;
}

function checkins(el, plan) {
  if (!plan.checkins.length) return;
  el.append(rule('Check-ins', String(plan.checkins.length).padStart(2, '0')));
  el.append(h('ul.ruled', plan.checkins.map((c) => h('li', h('div.main', h('strong', `${PH[c.milestone]} · ${c.author}`), h('p', c.comment),
    c.nextSteps ? h('p.small', h('strong', 'Próximos passos: '), c.nextSteps) : null, h('p.xs.muted', fmtDate(c.at)))))));
}

function checkinForm(plan) {
  const done = new Set(plan.checkins.map((c) => c.milestone));
  const opts = Object.entries(PH).filter(([k]) => !done.has(k));
  if (!opts.length) return null;
  const f = h('form.form', { novalidate: true },
    field('Marco', h('select', { name: 'milestone' }, opts.map(([k, l]) => h('option', { value: k }, l)))),
    field('Como está a correr (factos, não impressões)', h('textarea', { name: 'comment', rows: 3, required: true, maxlength: 2000 })),
    field('Próximos passos', input('nextSteps', { maxlength: 1000 })),
    h('button.btn.btn--sm', { type: 'submit' }, 'Registar check-in'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const d = formData(f); await post(`/v1/learning-plans/${plan.id}/checkins`, { milestone: d.milestone, comment: d.comment, ...(d.nextSteps ? { nextSteps: d.nextSteps } : {}) });
    toast('Check-in registado. O colaborador vê-o no plano.'); reload();
  }); });
  return h('details.card', h('summary', h('strong', 'Novo check-in')), f);
}

// ---------------- RH: modelos e iniciar planos ----------------
export const EXAMPLE_TEMPLATE = {
  name: 'Modelo base 30-60-90 (exemplo — adapte)',
  description: 'Exemplo editável. Substitua as tarefas pelas da função.',
  body: { tasks: [
    { key: 'boas_vindas', phase: 'w1', title: 'Conhecer a equipa, o supervisor e o mentor', content: 'Conversa de 30 minutos com o supervisor sobre o papel, as expectativas e como pedir ajuda.', doneCriterion: 'Conversa feita e dúvidas iniciais registadas.', requiresEvidence: false },
    { key: 'acessos', phase: 'w1', title: 'Ter acesso às ferramentas de trabalho', doneCriterion: 'Entra em todas as ferramentas da função sem ajuda.', requiresEvidence: false },
    { key: 'regras', phase: 'w1', title: 'Ler as regras internas e a política de férias', content: 'Disponíveis em "Os meus documentos".', doneCriterion: 'Leu e passou no teste curto.', kind: 'quiz',
      quiz: { passPct: 70, maxAttempts: 3, questions: [
        { key: 'q1', type: 'single', prompt: 'Onde se pedem férias?', options: ['Por email ao RH', 'No TursiopsX, em "As minhas férias"', 'Oralmente à chefia'], answer: 1 },
        { key: 'q2', type: 'short', prompt: 'A quem recorre se tiver uma dúvida no primeiro mês?', rubric: 'Indica o mentor (ou o supervisor) pelo nome.' },
      ] } },
    { key: 'primeira_entrega', phase: 'd30', title: 'Primeira entrega autónoma da função', doneCriterion: 'Entrega concluída dentro do prazo combinado, com o resultado anexado ou descrito.', requiresEvidence: true },
    { key: 'processo_documentado', phase: 'd60', title: 'Documentar um procedimento que já domina', doneCriterion: 'Procedimento escrito, passo a passo, revisto pelo supervisor.', requiresEvidence: true },
    { key: 'objectivo_90', phase: 'd90', title: 'Atingir o objectivo dos 90 dias', doneCriterion: 'Objectivo mensurável combinado no check-in dos 30 dias atingido.', requiresEvidence: true },
  ] },
};

async function hrTools(ctx) {
  const [tpls, emps] = await Promise.all([get('/v1/learning-templates'), get('/v1/employees').catch(() => ({ items: [] }))]);
  const box = h('div.stack');
  if (!tpls.items.length) {
    box.append(h('div.notice', 'Ainda não há modelos. ', h('button.btn.btn--sm', { type: 'button', onclick: async () => {
      try { await post('/v1/learning-templates', EXAMPLE_TEMPLATE); toast('Modelo de exemplo criado. Adapte as tarefas à função.'); reload(); } catch (e) { toast(e.message, true); }
    } }, 'Criar modelo de exemplo 30-60-90')));
    return box;
  }
  const opt = (list, blank) => [h('option', { value: '' }, blank), ...list];
  const f = h('form.form', { novalidate: true },
    h('div.cols-2',
      field('Colaborador', h('select', { name: 'employeeId', required: true }, opt(emps.items.map((e) => h('option', { value: e.id }, `${e.fullName} (${e.employeeNo})`)), '—'))),
      field('Modelo', h('select', { name: 'templateId', required: true }, tpls.items.map((t) => h('option', { value: t.id }, `${t.name} · ${t.tasks} tarefas`))))),
    h('div.cols-3',
      field('Supervisor', h('select', { name: 'supervisorEmployeeId' }, opt(emps.items.map((e) => h('option', { value: e.id }, e.fullName)), 'Chefia actual')), 'Confirma tarefas e corrige testes.'),
      field('Mentor (opcional)', h('select', { name: 'mentorEmployeeId' }, opt(emps.items.map((e) => h('option', { value: e.id }, e.fullName)), '— Sem mentor —')), 'Ajuda no dia-a-dia; não pode ser o supervisor.'),
      field('Início', input('startDate', { type: 'date', value: todayIso(), required: true }))),
    h('button.btn.btn--signal.btn--sm', { type: 'submit' }, 'Iniciar plano'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const d = formData(f);
    if (!d.employeeId) throw { message: 'Escolha o colaborador.' };
    const r = await post('/v1/learning-plans', { employeeId: d.employeeId, templateId: d.templateId, startDate: d.startDate, ...(d.supervisorEmployeeId ? { supervisorEmployeeId: d.supervisorEmployeeId } : {}), ...(d.mentorEmployeeId ? { mentorEmployeeId: d.mentorEmployeeId } : {}) });
    toast('Plano iniciado. O colaborador foi notificado.'); ctx.navigate(`integracao/${r.id}`);
  }); });
  box.append(h('details.card', h('summary', h('strong', 'Iniciar plano de integração')), f));
  return box;
}
