import { get, post, put } from '../api.js';
import { h, pageHead, rule, field, input, submitting, formData, fmtDate, empty, toast, modal } from '../ui.js';

const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
const KIND = { process: 'Procedimento', tasks: 'Tarefas em curso', documents: 'Documentos', access: 'Equipamento e acessos', other: 'Outro' };
const HS = { OPEN: ['Em curso', 'warn'], DONE: ['Concluída', 'ok'], WAIVED: ['Excepção do RH', 'bad'], CANCELLED: ['Cancelada', 'mute'] };
const tag = ([l, t]) => h('span.chip.chip--' + t, l);
const area = (name, value = '', rows = 3) => h('textarea', { name, rows }, value || '');

// ---------------- Procedimentos ("Como faço") ----------------
export async function renderProcesses(el, ctx) {
  const [a, b] = ctx.args;
  if (a === 'novo') return docForm(el, ctx);
  if (a && b === 'editar') return docForm(el, ctx, await get(`/v1/processes/${a}`));
  if (a && b === 'versao' && ctx.args[2]) return versionView(el, a, ctx.args[2]);
  if (a) return docView(el, ctx, a);
  const q = ctx.query.get('q') || '';
  const list = await get('/v1/processes' + (q ? '?q=' + encodeURIComponent(q) : ''));
  el.append(pageHead('Empresa', 'Procedimentos', 'Como se faz cada coisa, passo a passo, com um dono responsável. Quando alguém sai, os procedimentos passam a outra pessoa: o conhecimento fica.',
    h('a.btn.btn--signal', { href: '#/procedimentos/novo' }, 'Novo procedimento')));
  const search = h('form.row', input('q', { type: 'search', value: q, placeholder: 'Procurar…', 'aria-label': 'Procurar procedimentos' }), h('button.btn.btn--sm.btn--ghost', { type: 'submit' }, 'Procurar'));
  search.addEventListener('submit', (ev) => { ev.preventDefault(); ctx.navigate('procedimentos?q=' + encodeURIComponent(formData(search).q)); });
  el.append(search);
  el.append(rule('Activos', String(list.items.length).padStart(2, '0')));
  if (!list.items.length) return el.append(empty(q ? 'Nada encontrado.' : 'Ainda não há procedimentos. Comece por um que faz todas as semanas.'));
  el.append(h('ul.ruled', list.items.map((d) => h('li',
    h('a.main', { href: `#/procedimentos/${d.id}` }, h('strong', d.title), h('div.small.muted', `${d.owner.fullName}${d.frequency ? ' · ' + d.frequency : ''} · v${d.version} · ${fmtDate(d.updatedAt)}`)),
    d.owner.leaving ? h('span.chip.chip--bad', 'Dono de saída') : null))));
}

async function docView(el, ctx, id) {
  const d = await get(`/v1/processes/${id}`);
  el.append(pageHead('Procedimento', d.title, `Dono: ${d.owner.fullName}${d.frequency ? ' · ' + d.frequency : ''} · versão ${d.version}`,
    ...(d.canEdit ? [h('a.btn.btn--sm', { href: `#/procedimentos/${id}/editar` }, 'Editar'), h('button.btn.btn--sm.btn--danger', { type: 'button', onclick: () => archive(ctx, d) }, 'Arquivar')] : []),
    h('a.btn.btn--sm.btn--ghost', { href: '#/procedimentos' }, 'Voltar')));
  if (d.purpose) el.append(h('p.lede', d.purpose));
  el.append(rule('Passos', String(d.steps.length).padStart(2, '0')));
  el.append(h('ol.steps', d.steps.map((s) => h('li', s.text))));
  el.append(h('div.cols-3',
    h('div.card', h('span.eyebrow', 'Ferramentas'), h('p.prose', d.tools || '—')),
    h('div.card', h('span.eyebrow', 'Contactos'), h('p.prose', d.contacts || '—')),
    h('div.card', h('span.eyebrow', 'Resultado esperado'), h('p.prose', d.expectedResult || '—'))));
  el.append(rule('Histórico', String(d.versions.length).padStart(2, '0')));
  el.append(h('ul.ruled', d.versions.map((v) => h('li', h('a.main', { href: `#/procedimentos/${id}/versao/${v.version}` }, h('strong', `v${v.version} · ${v.note || ''}`), h('div.small.muted', `${v.author} · ${fmtDate(v.at)}`))))));
}

async function versionView(el, id, n) {
  const v = await get(`/v1/processes/${id}/versions/${n}`);
  el.append(pageHead('Versão ' + n, v.title, `${v.note || ''} · ${fmtDate(v.at)}`, h('a.btn.btn--sm.btn--ghost', { href: `#/procedimentos/${id}` }, 'Versão actual')));
  el.append(h('ol.steps', v.steps.map((s) => h('li', s.text))));
}

async function archive(ctx, d) {
  const why = input('reason', { 'aria-label': 'Motivo' });
  if (!(await modal('Arquivar procedimento?', h('div', h('p.small', 'Deixa de aparecer na lista, mas o histórico fica.'), field('Motivo', why)), { submit: 'Arquivar', danger: true }))) return;
  try { await post(`/v1/processes/${d.id}/archive`, { reason: why.value.trim() }); toast('Arquivado.'); ctx.navigate('procedimentos'); } catch (e) { toast(e.message, true); }
}

async function docForm(el, ctx, d) {
  const emps = (await get('/v1/employees').catch(() => ({ items: [] }))).items;
  el.append(pageHead('Procedimentos', d ? 'Editar procedimento' : 'Novo procedimento', 'Escreva para alguém que nunca fez isto: um passo por linha, com nomes de ficheiros, sistemas e pessoas.'));
  const steps = h('div.stack');
  const addStep = (t = '') => steps.append(field(`Passo ${steps.children.length + 1}`, input('step', { value: t, maxlength: 1000 })));
  (d?.steps?.length ? d.steps.map((s) => s.text) : ['', '', '']).forEach(addStep);
  const form = h('form.form', { novalidate: true },
    field('Título', input('title', { required: true, value: d?.title || '', placeholder: 'ex.: Fecho de caixa diário' })),
    field('Para que serve', area('purpose', d?.purpose, 2)),
    rule('Passo a passo'), steps,
    h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => addStep() }, '+ Passo'),
    h('div.cols-2', field('Frequência', input('frequency', { value: d?.frequency || '', placeholder: 'ex.: Diário, 17h' })),
      emps.length ? field('Dono', h('select', { name: 'ownerEmployeeId' }, h('option', { value: '' }, d ? d.owner.fullName : 'Eu'), emps.filter((e) => e.id !== d?.owner.id).map((e) => h('option', { value: e.id }, e.fullName))), 'Responsável por manter isto actualizado.') : null),
    field('Ferramentas e ficheiros', area('tools', d?.tools, 2)),
    field('Contactos (quem ajuda, fornecedores)', area('contacts', d?.contacts, 2)),
    field('Resultado esperado', area('expectedResult', d?.expectedResult, 2)),
    d ? field('O que mudou nesta versão', input('changeNote', { required: true, maxlength: 300 })) : null,
    h('div.row', h('button.btn.btn--signal', { type: 'submit' }, 'Guardar'), h('a.btn.btn--ghost', { href: d ? `#/procedimentos/${d.id}` : '#/procedimentos' }, 'Cancelar')));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const f = formData(form);
    const body = { title: f.title, purpose: f.purpose || null, steps: [...form.querySelectorAll('[name=step]')].map((i) => i.value.trim()).filter(Boolean).map((text) => ({ text })),
      frequency: f.frequency || null, tools: f.tools || null, contacts: f.contacts || null, expectedResult: f.expectedResult || null, ...(f.ownerEmployeeId ? { ownerEmployeeId: f.ownerEmployeeId } : {}) };
    const r = d ? await put(`/v1/processes/${d.id}`, { ...body, version: d.version, changeNote: f.changeNote }) : await post('/v1/processes', body);
    toast('Procedimento guardado.'); ctx.navigate(`procedimentos/${r.id}`);
  }); });
  el.append(h('div.card', form));
}

// ---------------- Passagens de testemunho ----------------
export async function renderHandovers(el, ctx) {
  if (ctx.args[0]) return handoverView(el, ctx, ctx.args[0]);
  const list = await get('/v1/handovers');
  el.append(pageHead('Equipa', 'Passagens de testemunho', 'Abrem quando alguém fica com "Cessação pendente". A cessação só fica concluída depois de cada procedimento ter novo dono, ou com excepção do RH registada.'));
  if (!list.items.length) return el.append(empty('Não há passagens.'));
  el.append(h('ul.ruled', list.items.map((x) => h('li',
    h('a.main', { href: `#/passagens/${x.id}` }, h('strong', x.employee.fullName), h('div.small.muted', `${x.done}/${x.total} itens · aberta ${fmtDate(x.openedAt)}${x.terminationDate ? ' · saída ' + fmtDate(x.terminationDate) : ''}`)),
    tag(HS[x.status])))));
}

async function handoverView(el, ctx, id) {
  const x = await get(`/v1/handovers/${id}`);
  const manage = x.viewer.hr || x.viewer.manager;
  const open = x.status === 'OPEN';
  const pending = x.items.filter((i) => i.status === 'PENDING').length;
  el.append(pageHead('Passagem de testemunho', x.employee.fullName, `${x.items.length - pending}/${x.items.length} itens concluídos`, tag(HS[x.status]), h('a.btn.btn--sm.btn--ghost', { href: '#/passagens' }, 'Voltar')));
  if (x.waiverReason) el.append(h('div.notice.bad', 'Excepção do RH: ' + x.waiverReason));
  if (x.viewer.leaving && open) el.append(h('div.notice', 'Ajude quem fica: acrescente tarefas em curso e reveja os seus procedimentos. A sua chefia confirma cada item.'));
  const emps = manage && open ? (await get('/v1/employees').catch(() => ({ items: [] }))).items.filter((e) => e.id !== x.employee.id && ['ACTIVE', 'ONBOARDING', 'INVITED'].includes(e.status)) : [];
  el.append(h('ul.ruled', x.items.map((i) => h('li',
    h('div.main', h('strong', i.title), h('div.small.muted', KIND[i.kind] + (i.status === 'DONE' ? ` · ${i.newOwner ? 'passou para ' + i.newOwner.fullName + ' · ' : ''}${i.doneBy} · ${fmtDate(i.doneAt)}${i.note ? ' · ' + i.note : ''}` : '')),
      i.processId ? h('a.small', { href: `#/procedimentos/${i.processId}` }, 'Ver procedimento') : null),
    i.status === 'DONE' ? h('span.chip.chip--ok', 'Feito') : manage && open ? itemForm(x, i, emps) : h('span.chip.chip--mute', 'Por fazer')))));
  if (open) el.append(addItemForm(x));
  if (manage && open) el.append(h('div.row',
    h('button.btn.btn--signal', { type: 'button', disabled: pending > 0, onclick: async () => {
      try { await post(`/v1/handovers/${id}/close`); toast('Passagem concluída. A cessação pode ser registada.'); reload(); } catch (e) { toast(e.message, true); }
    } }, pending ? `Concluir passagem (faltam ${pending})` : 'Concluir passagem'),
    x.viewer.hr ? h('button.btn.btn--danger', { type: 'button', onclick: () => waive(x) }, 'Registar excepção') : null));
}

function itemForm(x, i, emps) {
  const f = h('form.row', { novalidate: true },
    h('select', { name: 'newOwnerEmployeeId', 'aria-label': 'Novo dono' }, h('option', { value: '' }, i.kind === 'process' ? 'Novo dono…' : 'Entregue a… (opcional)'), emps.map((e) => h('option', { value: e.id }, e.fullName))),
    input('note', { placeholder: 'Nota', 'aria-label': 'Nota', maxlength: 1000 }),
    h('button.btn.btn--sm', { type: 'submit' }, i.kind === 'process' ? 'Aceitar passagem' : 'Marcar feito'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
    const d = formData(f);
    await post(`/v1/handovers/${x.id}/items/${i.id}/complete`, { ...(d.newOwnerEmployeeId ? { newOwnerEmployeeId: d.newOwnerEmployeeId } : {}), ...(d.note ? { note: d.note } : {}) });
    toast('Item concluído.'); reload();
  }); });
  return f;
}

function addItemForm(x) {
  const f = h('form.form', { novalidate: true },
    h('div.cols-2', field('Tipo', h('select', { name: 'kind' }, ['tasks', 'documents', 'access', 'other'].map((k) => h('option', { value: k }, KIND[k])))), field('Descrição', input('title', { required: true, maxlength: 200, placeholder: 'ex.: Proposta ao cliente X a meio' }))),
    h('button.btn.btn--sm.btn--ghost', { type: 'submit' }, 'Acrescentar item'));
  f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => { const d = formData(f); await post(`/v1/handovers/${x.id}/items`, d); toast('Item acrescentado.'); reload(); }); });
  return h('details.card', h('summary', h('strong', 'Acrescentar item')), f);
}

async function waive(x) {
  const why = h('textarea', { rows: 3, 'aria-label': 'Motivo' });
  if (!(await modal('Registar excepção?', h('div', h('p.small', 'A cessação fica desbloqueada sem a passagem completa. O motivo e quem decidiu ficam na auditoria; procedimentos sem novo dono ficam marcados para reatribuir.'), field('Motivo', why)), { submit: 'Registar excepção', danger: true }))) return;
  try { await post(`/v1/handovers/${x.id}/waive`, { reason: why.value.trim() }); toast('Excepção registada.'); reload(); } catch (e) { toast(e.message, true); }
}
