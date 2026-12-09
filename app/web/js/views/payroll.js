import { get, post, put, patch } from '../api.js';
import { h, clear, pageHead, rule, field, input, submitting, formData, fmtDate, empty, toast, modal } from '../ui.js';

const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
const ST = { DRAFT: ['Rascunho', 'mute'], CALCULATED: ['Calculado', 'warn'], SUBMITTED: ['Submetido · a aguardar aprovação', 'warn'], APPROVED: ['Aprovado', 'ok'], PAID: ['Pago', 'ok'] };
const tag = (s) => { const [l, t] = ST[s] || [s, 'mute']; return h('span.chip.chip--' + t, l); };
const MF = new Intl.NumberFormat('pt-MZ', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
export const mt = (n) => (n == null ? '—' : MF.format(n) + ' MT');
const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
export const periodLabel = (p) => { const [y, m] = p.split('-'); return `${MONTHS[Number(m) - 1]} ${y}`; };
const VALIDATE = 'Tabela de IRPS (CIRPS art. 65-A) e taxas de INSS a validar com contabilista antes de uso real.';
const num = (v) => (v === '' || v == null ? undefined : Number(String(v).replace(',', '.')));

// ---------------- Empresa: processamentos e fichas ----------------
export async function renderPayroll(el, ctx) {
  if (ctx.args[0]) return runView(el, ctx, ctx.args[0]);
  el.append(pageHead('Empresa', 'Payroll', 'Processamento mensal com INSS e IRPS. O RH prepara e submete; a direcção aprova. Quem submete nunca aprova.'));
  el.append(h('div.notice', VALIDATE));

  const runs = await get('/v1/payroll-runs');
  const next = new Date(); const def = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
  const form = h('form.form.row', { novalidate: true },
    field('Mês', input('period', { type: 'month', value: def, required: true })),
    h('button.btn.btn--signal', { type: 'submit' }, 'Novo processamento'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const r = await post('/v1/payroll-runs', { period: formData(form).period });
    toast(`Processamento de ${periodLabel(r.period)} criado com ${r.items.length} colaborador(es).`); ctx.navigate('payroll/' + r.id);
  }); });

  el.append(rule('Processamentos', String(runs.items.length).padStart(2, '0')));
  if (ctx.can('payroll.manage')) el.append(h('div.card', form));
  el.append(runs.items.length ? h('ul.ruled', runs.items.map((r) => h('li',
    h('a.main', { href: '#/payroll/' + r.id }, h('strong', periodLabel(r.period)), h('div.small.muted', `${r.headcount} colaborador(es) · líquido ${mt(r.net)}`)),
    tag(r.status)))) : empty('Ainda não há processamentos. Preencha as fichas salariais e crie o primeiro.'));

  const emps = await get('/v1/payroll/employees');
  el.append(rule('Fichas salariais', String(emps.items.length).padStart(2, '0')));
  if (!emps.items.length) return el.append(empty('Sem colaboradores activos.'));
  const missing = emps.items.filter((e) => e.baseSalary == null).length;
  if (missing) el.append(h('p.small.muted', `${missing} colaborador(es) sem ficha salarial não entram no processamento.`));
  el.append(h('div.table-wrap', h('table',
    h('thead', h('tr', ['N.º', 'Nome', 'Salário base', 'Subsídios', 'Dependentes', 'NIB', ''].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', emps.items.map((e) => h('tr',
      h('td', e.employeeNo), h('td', e.fullName), h('td', mt(e.baseSalary)), h('td', mt(e.allowances)), h('td', e.dependants ?? '—'),
      h('td', e.nibHint ? '•••• ' + e.nibHint : '—'),
      h('td', h('button.btn.btn--sm', { type: 'button', onclick: () => editPay(e) }, e.baseSalary == null ? 'Criar ficha' : 'Editar'))))))));
}

async function editPay(e) {
  const fd = await modal(`Ficha salarial · ${e.fullName}`, [
    field('Salário base (MT)', input('baseSalary', { inputmode: 'decimal', required: true, value: e.baseSalary ?? '' })),
    field('Subsídios fixos (MT)', input('allowances', { inputmode: 'decimal', value: e.allowances ?? 0 })),
    field('Dependentes', input('dependants', { type: 'number', min: 0, max: 20, value: e.dependants ?? 0 }), 'Para a coluna da tabela de IRPS (4 ou mais partilham a mesma).'),
    field('NIB', input('nib', { inputmode: 'numeric', autocomplete: 'off', maxlength: 21 }), e.nibHint ? `Actual termina em ${e.nibHint}. Deixe vazio para manter.` : '21 dígitos. Fica cifrado; nunca é mostrado por inteiro.'),
  ], { submit: 'Guardar' });
  if (!fd) return;
  try {
    const nib = String(fd.get('nib') || '').replace(/\s/g, '');
    await put(`/v1/employees/${e.id}/pay`, { baseSalary: num(fd.get('baseSalary')), allowances: num(fd.get('allowances')) ?? 0, dependants: Number(fd.get('dependants') || 0), ...(nib ? { nib } : {}), ...(e.version ? { version: e.version } : {}) });
    toast('Ficha salarial guardada.'); reload();
  } catch (err) { toast(err.message, true); }
}

async function runView(el, ctx, id) {
  const r = await get('/v1/payroll-runs/' + id);
  const me = ctx.session.me.user.id;
  const act = (label, fn, cls = '.btn') => h('button' + cls, { type: 'button', onclick: async (ev) => { ev.target.disabled = true; try { await fn(); } catch (e) { toast(e.message, true); } finally { ev.target.disabled = false; } } }, label);
  const step = (path, msg) => async () => { await post(`/v1/payroll-runs/${id}/${path}`); toast(msg); reload(); };
  const actions = [];
  const manage = ctx.can('payroll.manage'), approve = ctx.can('payroll.approve');
  if (manage && ['DRAFT', 'CALCULATED'].includes(r.status)) actions.push(act('Calcular', step('calculate', 'Processamento calculado.'), '.btn.btn--signal'));
  if (manage && r.status === 'CALCULATED') actions.push(act('Submeter para aprovação', step('submit', 'Submetido. A direcção vai rever.')));
  if (approve && r.status === 'SUBMITTED') {
    if (r.submittedBy !== me) actions.push(act('Aprovar', step('approve', 'Processamento aprovado.'), '.btn.btn--signal'));
    actions.push(act('Devolver', async () => {
      const fd = await modal('Devolver ao RH', field('O que tem de ser corrigido?', h('textarea', { name: 'note', rows: 3, required: true, minlength: 10 })), { submit: 'Devolver' });
      if (!fd) return; await post(`/v1/payroll-runs/${id}/return`, { note: fd.get('note') }); toast('Devolvido ao RH.'); reload();
    }));
  }
  if (approve && r.status === 'APPROVED') actions.push(act('Marcar como pago', async () => {
    if (!(await modal('Marcar como pago', h('p', 'Confirme que as transferências foram feitas. Depois disto o processamento fica fechado.'), { submit: 'Marcar como pago' }))) return;
    await step('pay', 'Processamento fechado como pago.')();
  }));
  if (approve && ['APPROVED', 'PAID'].includes(r.status)) actions.push(act('Ficheiro do banco (CSV)', () => downloadCsv(`/v1/payroll-runs/${id}/bank.csv`, `banco-${r.period}.csv`)));

  el.append(pageHead('Payroll', periodLabel(r.period), `${r.totals.headcount} colaborador(es)`, tag(r.status), h('a.btn.btn--sm.btn--ghost', { href: '#/payroll' }, 'Voltar')));
  if (r.returnNote) el.append(h('div.notice.bad', h('strong', 'Devolvido: '), r.returnNote));
  if (approve && r.status === 'SUBMITTED' && r.submittedBy === me) el.append(h('div.notice', 'Foi você que submeteu este processamento: outra pessoa com permissão de aprovação tem de o aprovar.'));
  if (r.status === 'DRAFT' && r.items.length) el.append(h('div.notice', 'Registe as variáveis do mês (horas extra, faltas, bónus) e calcule.'));
  if (actions.length) el.append(h('div.row', actions));

  const calc = r.items.some((i) => i.gross != null);
  el.append(h('div.cols-2.pay-kpis',
    kpi('Bruto', r.totals.gross, calc), kpi('Líquido a pagar', r.totals.net, calc),
    kpi('INSS (3% + 4%)', calc ? r.totals.inssEmployee + r.totals.inssEmployer : null, calc), kpi('IRPS retido', r.totals.irps, calc)));

  const editable = manage && ['DRAFT', 'CALCULATED'].includes(r.status);
  el.append(rule('Por colaborador', String(r.items.length).padStart(2, '0')));
  if (!r.items.length) el.append(empty('Nenhum colaborador com ficha salarial entrou neste processamento.'));
  else el.append(h('div.table-wrap', h('table.pay-table',
    h('thead', h('tr', ['Colaborador', 'Base', 'H. extra', 'Faltas', 'Bónus', 'Bruto', 'INSS 3%', 'IRPS', 'Outros desc.', 'Líquido', 'INSS ent. 4%', ''].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', r.items.map((i) => h('tr',
      h('td', h('strong', i.fullName), h('div.xs.muted', i.employeeNo)), h('td.n', mt(i.baseSalary + i.allowances)),
      h('td.n', i.overtimeHours ? `${i.overtimeHours} h` : '—'), h('td.n', i.absenceDays ? `${i.absenceDays} d` : '—'), h('td.n', mt(i.bonus)),
      h('td.n', mt(i.gross)), h('td.n', mt(i.inssEmployee)), h('td.n', mt(i.irps)), h('td.n', mt(i.otherDeductions)), h('td.n', h('strong', mt(i.net))), h('td.n', mt(i.inssEmployer)),
      h('td', editable ? h('button.btn.btn--sm', { type: 'button', onclick: () => editItem(id, i) }, 'Variáveis') : null)))))));

  if (['APPROVED', 'PAID'].includes(r.status)) {
    const box = h('div');
    el.append(rule('Declarações', null), h('div.row', h('button.btn', { type: 'button', onclick: async () => {
      try { renderDeclarations(box, await get(`/v1/payroll-runs/${id}/declarations`)); } catch (e) { toast(e.message, true); }
    } }, 'Ver INSS e IRPS do mês')), box);
  }
  el.append(h('p.xs.muted', VALIDATE + (r.approvedAt ? ` Aprovado em ${fmtDate(r.approvedAt)}.` : '')));
}

const kpi = (label, v, calc) => h('div.card', h('span.eyebrow', label), h('div.stat.pay-stat', calc ? mt(v) : '—'));

async function editItem(runId, i) {
  const fd = await modal(`Variáveis do mês · ${i.fullName}`, [
    field('Horas extra', input('overtimeHours', { inputmode: 'decimal', value: i.overtimeHours }), 'Pagas a 1,5 × (base ÷ 195) por hora.'),
    field('Dias de falta', input('absenceDays', { inputmode: 'decimal', value: i.absenceDays }), 'Descontados a base ÷ 30 por dia.'),
    field('Bónus (MT)', input('bonus', { inputmode: 'decimal', value: i.bonus })),
    field('Outros descontos (MT)', input('otherDeductions', { inputmode: 'decimal', value: i.otherDeductions }), 'Ex.: adiantamento já pago.'),
  ], { submit: 'Guardar' });
  if (!fd) return;
  try {
    await patch(`/v1/payroll-runs/${runId}/items/${i.id}`, { overtimeHours: num(fd.get('overtimeHours')) ?? 0, absenceDays: num(fd.get('absenceDays')) ?? 0, bonus: num(fd.get('bonus')) ?? 0, otherDeductions: num(fd.get('otherDeductions')) ?? 0 });
    toast('Guardado. Calcule de novo para actualizar os valores.'); reload();
  } catch (e) { toast(e.message, true); }
}

function renderDeclarations(box, d) {
  clear(box, h('div.cols-2',
    h('div.card.stack', h('span.eyebrow', 'INSS · folha de remunerações'),
      h('p', `${d.inss.workers} trabalhador(es) · base ${mt(d.inss.base)}`),
      h('ul.ruled', h('li', h('span.main', 'Trabalhadores (3%)'), h('strong', mt(d.inss.employee))), h('li', h('span.main', 'Entidade (4%)'), h('strong', mt(d.inss.employer))), h('li', h('span.main', 'Total a pagar'), h('strong', mt(d.inss.total))))),
    h('div.card.stack', h('span.eyebrow', 'IRPS · retenções na fonte'),
      h('ul.ruled.pay-lines', d.irps.lines.map((l) => h('li', h('span.main', `${l.fullName} · ${l.dependants} dep.`), h('strong', mt(l.irps))))),
      h('p', h('strong', 'Total retido: '), mt(d.irps.withheld)))),
    h('p.small', h('strong', 'Prazo de entrega: '), fmtDate(d.dueDate), ' · ', d.note));
}

async function downloadCsv(url, name) {
  const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b.message || 'Não foi possível gerar o ficheiro.'); }
  const href = URL.createObjectURL(await res.blob());
  const a = h('a', { href, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
  toast('Ficheiro gerado. Contém NIBs: não o reencaminhe por email.');
}

// ---------------- Eu: os meus recibos ----------------
export async function renderPayslips(el, ctx) {
  if (ctx.args[0]) return payslipView(el, ctx.args[0]);
  el.append(pageHead('Eu', 'Os meus recibos', 'Recibos de vencimento dos meses aprovados pela empresa.'));
  const r = await get('/v1/me/payslips');
  if (!r.items.length) return el.append(empty('Ainda não tem recibos disponíveis.'));
  el.append(h('ul.ruled', r.items.map((x) => h('li',
    h('a.main', { href: '#/recibos/' + x.id }, h('strong', periodLabel(x.period)), h('div.small.muted', `Bruto ${mt(x.gross)}`)),
    h('strong', mt(x.net))))));
}

async function payslipView(el, id) {
  const s = await get('/v1/me/payslips/' + id);
  const line = (l, v, minus) => h('li', h('span.main', l), h('strong', (minus && v ? '− ' : '') + mt(v)));
  el.append(pageHead('Recibo de vencimento', periodLabel(s.period), `${s.fullName} · n.º ${s.employeeNo}`,
    h('button.btn.btn--sm', { type: 'button', onclick: () => window.print() }, 'Imprimir'), h('a.btn.btn--sm.btn--ghost.no-print', { href: '#/recibos' }, 'Voltar')));
  el.append(h('div.cols-2',
    h('div.card.stack', h('span.eyebrow', 'Abonos'), h('ul.ruled.pay-lines',
      line('Salário base', s.baseSalary), line('Subsídios', s.allowances),
      s.overtimePay ? line(`Horas extra (${s.overtimeHours} h)`, s.overtimePay) : null, s.bonus ? line('Bónus', s.bonus) : null,
      s.absenceDeduction ? line(`Faltas (${s.absenceDays} d)`, s.absenceDeduction, true) : null, line('Remuneração bruta', s.gross))),
    h('div.card.stack', h('span.eyebrow', 'Descontos'), h('ul.ruled.pay-lines',
      line('INSS (3%)', s.inssEmployee, true), line(`IRPS (${s.dependants} dependente(s))`, s.irps, true),
      s.otherDeductions ? line('Outros descontos', s.otherDeductions, true) : null))));
  el.append(h('div.card.ink.pay-net', h('span.eyebrow', 'Líquido a receber'), h('div.stat', mt(s.net))));
  el.append(h('p.xs.muted', `A empresa contribui ainda com ${mt(s.inssEmployer)} para o INSS (4%), que não é descontado ao seu salário.`));
}
