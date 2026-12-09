import { get, post } from '../api.js';
import { h, clear, pageHead, rule, field, input, submitting, formData, optional, fmtDate, chip, empty, toast, todayIso } from '../ui.js';
import { openDocument } from './documents.js';

const CONTRACT_TYPES = ['Prazo certo', 'Prazo incerto', 'Prazo indeterminado', 'Estágio', 'Prestação de serviços'];
const MISSING = { full_name: 'nome', work_email: 'email profissional', phone: 'telefone', hire_date: 'data de admissão', org_unit: 'unidade', job_title: 'função', nuit: 'NUIT', emergency_contact: 'contacto de emergência' };
const TEMPLATE = 'numero;nome_completo;email;departamento;funcao;data_admissao;tipo_contrato\n';

export async function render(el, ctx) {
  const [a, b] = ctx.args;
  if (a === 'novo') return createForm(el, ctx);
  if (a === 'importar') return importView(el, ctx);
  if (a) return detail(el, ctx, a, b);
  return list(el, ctx);
}

async function list(el, ctx) {
  const manage = ctx.can('employee.manage');
  el.append(pageHead('Empresa', 'Colaboradores', null,
    manage ? h('a.btn.btn--signal', { href: '#/colaboradores/novo' }, 'Adicionar colaborador') : null,
    manage ? h('a.btn.btn--ghost', { href: '#/colaboradores/importar' }, 'Importar CSV') : null));
  const q = input('q', { type: 'search', placeholder: 'Nome, número ou função', 'aria-label': 'Pesquisar colaboradores', value: ctx.query.get('q') || '' });
  const status = h('select', { name: 'status', 'aria-label': 'Estado' },
    h('option', { value: '' }, 'Todos os estados'), ...['ACTIVE', 'INVITED', 'ONBOARDING', 'SUSPENDED', 'TERMINATION_PENDING', 'TERMINATED'].map((s) => h('option', { value: s }, s)));
  status.querySelectorAll('option').forEach((o) => { if (o.value) o.textContent = chip(o.value).textContent; });
  const results = h('div', { 'aria-live': 'polite' });
  const search = h('form.row', { role: 'search' }, h('div.spacer', q), status, h('button.btn', { type: 'submit' }, 'Pesquisar'));
  const load = async () => {
    const qs = new URLSearchParams(optional({ q: q.value.trim(), status: status.value }));
    const r = await get('/v1/employees?' + qs);
    if (!r.items.length) return clear(results, empty(q.value || status.value ? 'Nenhum colaborador encontrado.' : 'Ainda não há colaboradores. Adicione manualmente ou importe um ficheiro CSV.'));
    clear(results, h('p.small.muted', `${r.items.length} colaborador(es)`), h('ul.ruled', r.items.map((e) => h('li',
      h('span.n', e.employeeNo),
      h('a.main', { href: '#/colaboradores/' + e.id }, h('strong', e.fullName), h('div.small.muted', [e.jobTitle, e.orgUnit, e.manager && 'Chefia: ' + e.manager].filter(Boolean).join(' · '))),
      chip(e.status)))));
  };
  search.addEventListener('submit', (e) => { e.preventDefault(); load().catch((er) => toast(er.message, true)); });
  el.append(h('div.card.stack', search), h('div', { class: 'mt' }, results));
  await load();
}

async function detail(el, ctx, id) {
  const [e, hist, docs, contracts, bal] = await Promise.all([
    get('/v1/employees/' + id), get(`/v1/employees/${id}/history`).catch(() => null),
    get('/v1/documents?employeeId=' + id).catch(() => ({ items: [] })), get('/v1/contracts?employeeId=' + id).catch(() => ({ items: [] })),
    get('/v1/leave/balance?employeeId=' + id).catch(() => null)]);
  el.append(pageHead('Colaborador', e.fullName, [e.employeeNo, e.current?.jobTitle, e.current?.orgUnit].filter(Boolean).join(' · '), chip(e.status),
    h('a.btn.btn--ghost.btn--sm', { href: '#/colaboradores' }, '← Lista')));
  const row = (k, v) => h('li', h('span.main', k), h('span', v ?? '—'));
  el.append(rule('Dados', '01'), h('ul.ruled',
    row('Email profissional', e.workEmail), row('Telefone', e.phone), row('Admissão', fmtDate(e.hireDate)),
    row('Chefia', e.current?.manager), row('Tipo de contrato', e.current?.contractType),
    typeof e.sensitive === 'object' ? row('NUIT', e.sensitive.nuit || 'não registado') : null));
  if (ctx.can('employee.manage') && ['ACTIVE', 'SUSPENDED', 'TERMINATION_PENDING'].includes(e.status)) el.append(exitCard(e, ctx));
  if (e.completeness && e.completeness.missing?.length) el.append(h('div.notice', 'Ficha incompleta: falta ', e.completeness.missing.map((k) => MISSING[k] || k).join(', '), ` (${e.completeness.percent}% completa).`));
  if (bal) el.append(rule('Férias ' + bal.cycle, '02'), h('div.grid',
    h('div.card', h('p.small.muted', 'Disponíveis'), h('p.stat', bal.available)),
    h('div.card', h('p.small.muted', 'Usados'), h('p.stat', bal.used)),
    h('div.card', h('p.small.muted', 'Reservados'), h('p.stat', bal.reserved))));
  el.append(rule('Contratos e documentos', '03'));
  const items = [...contracts.items.map((k) => h('li', h('div.main', h('strong', k.contractType), h('div.small.muted', `${fmtDate(k.startDate)} – ${k.endDate ? fmtDate(k.endDate) : 'sem termo'}${k.expiring ? ' · a expirar' : ''}`)), h('span.chip', k.status))),
    ...docs.items.map((d) => h('li', h('div.main', h('strong', d.fileName), h('div.small.muted', d.category)), h('button.btn.btn--sm', { type: 'button', onclick: () => openDocument(d.id) }, 'Descarregar')))];
  el.append(items.length ? h('ul.ruled', items) : empty('Sem contratos nem documentos.'));
  if (hist?.items?.length) {
    el.append(rule('Histórico', '04'), h('ul.ruled', hist.items.slice(0, 20).map((x) => h('li',
      h('span.small', fmtDate(x.effectiveFrom)), h('div.main', h('strong', x.jobTitle || '—'), h('div.small.muted', [x.orgUnit, x.manager && 'Chefia: ' + x.manager, x.contractType, x.reason].filter(Boolean).join(' · ')))))));
  }
}

async function createForm(el, ctx) {
  const units = await get('/v1/org-units').catch(() => ({ items: [] }));
  const emps = await get('/v1/employees?status=ACTIVE').catch(() => ({ items: [] }));
  const form = h('form.form', { novalidate: true },
    h('div.cols-2',
      field('Número de colaborador', input('employeeNo', { required: true, maxlength: 30 })),
      field('Nome completo', input('fullName', { required: true, autocomplete: 'off' }))),
    h('div.cols-2',
      field('Email profissional', input('workEmail', { type: 'email' }), 'Necessário para enviar o convite.'),
      field('Telefone', input('phone', { type: 'tel', placeholder: '+258841234567' }), 'Formato internacional.')),
    h('div.cols-2',
      field('Função', input('jobTitle', { required: true })),
      field('Data de admissão', input('hireDate', { type: 'date', required: true, value: todayIso() }))),
    h('div.cols-2',
      field('Unidade', h('select', { name: 'orgUnitId' }, h('option', { value: '' }, '— Sem unidade —'), units.items.map((u) => h('option', { value: u.id }, u.name)))),
      field('Chefia directa', h('select', { name: 'managerEmployeeId' }, h('option', { value: '' }, '— Nenhuma —'), emps.items.map((m) => h('option', { value: m.id }, m.fullName))), 'Quem aprova as férias.')),
    field('Tipo de contrato', h('select', { name: 'contractType', required: true }, CONTRACT_TYPES.map((t) => h('option', { value: t }, t)))),
    h('details', h('summary', 'Dados confidenciais (opcional)'), h('div.cols-2', { class: 'mt' },
      field('NUIT', input('nuit', { inputmode: 'numeric', maxlength: 9 }), 'Guardado cifrado.'),
      field('Documento de identificação', input('idDocument', { maxlength: 40 }), 'Guardado cifrado.'))),
    h('div.row', h('button.btn.btn--signal', { type: 'submit' }, 'Criar colaborador'), h('a.btn.btn--ghost', { href: '#/colaboradores' }, 'Cancelar')));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const r = await post('/v1/employees', optional(formData(form)));
    toast('Colaborador criado.'); ctx.navigate('colaboradores/' + r.id);
  }); });
  el.append(pageHead('Empresa', 'Adicionar colaborador', 'Depois de criar, envie um convite para a pessoa entrar no TursiopsX.'), h('div.card', form));
}

async function importView(el, ctx) {
  el.append(pageHead('Empresa', 'Importar colaboradores', 'Valide primeiro; se houver erros, nada é importado. Máximo de 1000 linhas.'));
  const tpl = h('a.btn.btn--ghost.btn--sm', { download: 'modelo-colaboradores.csv' }, 'Descarregar modelo CSV');
  tpl.href = URL.createObjectURL(new Blob(['﻿' + TEMPLATE + '001;Nome Exemplo (sintético);exemplo@empresa.co.mz;Administração;Técnico;2025-01-15;Prazo indeterminado\n'], { type: 'text/csv' }));
  const file = h('input', { type: 'file', name: 'file', accept: '.csv,text/csv', required: true });
  const report = h('div', { 'aria-live': 'polite' });
  const form = h('form.form', { novalidate: true },
    h('p.small', 'Colunas: ', h('code', TEMPLATE.trim()), '. Datas em AAAA-MM-DD. Tipos de contrato: ', CONTRACT_TYPES.join(', '), '.'),
    h('div.row', tpl), field('Ficheiro CSV', file), h('button.btn', { type: 'submit' }, 'Validar ficheiro'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const f = file.files[0]; if (!f) throw { message: 'Escolha um ficheiro.', fields: { file: 'Obrigatório.' } };
    if (f.size > 2_000_000) throw { message: 'Ficheiro demasiado grande (máx. 2 MB).' };
    const r = await post('/v1/employee-imports', { fileName: f.name, csv: (await f.text()).replace(/^﻿/, '') });
    const rep = r.report;
    const lines = (arr, title, cls) => arr.length ? [h('h3', title), h('ul.ruled', arr.slice(0, 100).map((x) => h('li', h('span.n', 'L' + x.line), h('span.main' + (cls || ''), x.message))))] : null;
    const confirm = h('button.btn.btn--signal', { type: 'button', disabled: !r.canConfirm }, `Importar ${rep.valid} colaborador(es)`);
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      try { const c = await post(`/v1/employee-imports/${r.id}/confirm`); toast(`${c.created} colaborador(es) importado(s).`); ctx.navigate('colaboradores'); }
      catch (e) { toast(e.message, true); confirm.disabled = false; }
    });
    clear(report, h('div.card.stack',
      h('p', h('strong', `${rep.valid} linha(s) válidas`), ` · ${rep.errors.length} com erros · ${rep.duplicates.length} duplicadas`),
      r.message ? h('div.notice' + (rep.errors.length ? '.bad' : ''), r.message) : null,
      lines(rep.errors, 'Erros a corrigir'), lines(rep.duplicates, 'Já existem (ignoradas)'), lines(rep.warnings, 'Avisos'),
      h('div.row', confirm)));
  }); });
  el.append(h('div.card', form), report);
}

/** Saída: cessação pendente abre a passagem de testemunho; cessado só depois de concluída (ou excepção do RH). */
function exitCard(e, ctx) {
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const opts = e.status === 'TERMINATION_PENDING' ? [['TERMINATED', 'Cessado (concluir saída)'], ['ACTIVE', 'Anular saída (volta a Activo)']] : [['TERMINATION_PENDING', 'Cessação pendente (abre passagem)'], ['TERMINATED', 'Cessado (saída imediata)']];
  const f = h('form.form', { novalidate: true },
    h('div.cols-3',
      field('Mudar para', h('select', { name: 'to' }, opts.map(([v, l]) => h('option', { value: v }, l)))),
      field('Data de saída', input('effectiveDate', { type: 'date', value: e.status === 'TERMINATION_PENDING' ? todayIso() : tomorrow })),
      field('Motivo', input('reason', { required: true, maxlength: 300 }))),
    h('button.btn.btn--sm.btn--danger', { type: 'submit' }, 'Registar'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const d = formData(f);
    const r = await post(`/v1/employees/${e.id}/status`, { to: d.to, reason: d.reason, version: e.version, ...(d.to !== 'ACTIVE' && d.effectiveDate ? { effectiveDate: d.effectiveDate } : {}) });
    if (r.handoverId) { toast('Cessação pendente: passagem de testemunho aberta.'); return ctx.navigate('passagens/' + r.handoverId); }
    toast('Estado actualizado.'); reload();
  }); });
  return h('details.card', { open: e.status === 'TERMINATION_PENDING' }, h('summary', h('strong', 'Saída')),
    h('p.small.muted', 'A saída só fica concluída depois da passagem de testemunho: cada procedimento desta pessoa passa a ter novo dono.'),
    e.status === 'TERMINATION_PENDING' && ctx.can('process.manage') ? h('p', h('a', { href: '#/passagens' }, 'Ver passagem de testemunho')) : null, f);
}
