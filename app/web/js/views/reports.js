import { get, post, idemKey } from '../api.js';
import { h, clear, pageHead, rule, field, input, submitting, formData, optional, fmtDate, chip, empty, toast } from '../ui.js';

const TYPES = { employees: 'Colaboradores', leave: 'Férias', absences: 'Ausências', contracts: 'Contratos' };

export async function render(el) {
  el.append(pageHead('Empresa', 'Relatórios', 'Resumo no ecrã e exportação em CSV. Dados sensíveis (NUIT, documentos, justificativos) nunca são exportados.'));
  const type = h('select', { name: 'type' }, Object.entries(TYPES).map(([k, l]) => h('option', { value: k }, l)));
  const summary = h('div', { 'aria-live': 'polite' });
  let key = idemKey();
  const form = h('form.form', { novalidate: true },
    h('div.cols-2', field('Relatório', type), h('div.cols-2', field('De', input('from', { type: 'date' })), field('Até', input('to', { type: 'date' })))),
    h('div.row', h('button.btn', { type: 'button', onclick: () => showSummary() }, 'Ver resumo'), h('button.btn.btn--signal', { type: 'submit' }, 'Exportar CSV')));
  const params = () => optional(formData(form));
  async function showSummary() {
    const p = params();
    try {
      const s = await get(`/v1/reports/${p.type}/summary?` + new URLSearchParams(optional({ from: p.from, to: p.to })));
      clear(summary, h('div.card.stack', h('p', h('strong', `${s.total} registo(s)`), s.scope === 'team' ? ' · só a sua equipa' : ' · toda a empresa'),
        s.emptyState ? h('p.muted', s.emptyState) : h('ul.ruled', Object.entries(s.byStatus).map(([k, n]) => h('li', h('span.main', k), h('strong', n))))));
    } catch (e) { toast(e.message, true); }
  }
  form.addEventListener('change', () => { key = idemKey(); });
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    await post('/v1/reports/exports', params(), { headers: { 'idempotency-key': key } });
    toast('Exportação pedida. Fica pronta em instantes.'); key = idemKey(); await loadExports();
  }); });
  const exportsBox = h('div');
  async function loadExports() {
    const r = await get('/v1/reports/exports');
    if (!r.items.length) return clear(exportsBox, empty('Ainda não pediu exportações.'));
    clear(exportsBox, h('ul.ruled', r.items.map((x) => h('li',
      h('div.main', h('strong', TYPES[x.type] || x.type), h('div.small.muted', `${fmtDate(x.createdAt)}${x.params.from ? ` · ${fmtDate(x.params.from)} – ${fmtDate(x.params.to)}` : ''}${x.rowCount != null ? ` · ${x.rowCount} linhas` : ''}`)),
      chip(x.status),
      x.status === 'READY' ? h('button.btn.btn--sm', { type: 'button', onclick: () => download(x.id) }, 'Descarregar') : null))));
    if (r.items.some((x) => x.status === 'QUEUED' || x.status === 'RUNNING')) setTimeout(() => { if (exportsBox.isConnected) loadExports().catch(() => {}); }, 3000);
  }
  async function download(id) {
    try { const r = await post(`/v1/reports/exports/${id}/link`); window.location.assign(r.url); } catch (e) { toast(e.message, true); }
  }
  el.append(h('div.card', form), summary, rule('Exportações', null), exportsBox,
    h('p.xs.muted', 'Os ficheiros são apagados 24 horas depois de gerados. Não os reencaminhe por email.'));
  await loadExports();
}
