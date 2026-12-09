import { get, post } from '../api.js';
import { h, pageHead, rule, fmtDate, chip, empty, toast } from '../ui.js';

const CT = { ACTIVE: ['Em vigor', 'ok'], DRAFT: ['Rascunho', 'mute'], EXPIRED: ['Expirado', 'bad'], TERMINATED: ['Cessado', 'mute'], SUPERSEDED: ['Substituído', 'mute'] };
const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

/** Pede um link assinado (válido 5 min) e abre-o; o ficheiro nunca fica com URL permanente. */
export async function openDocument(id, disposition = 'attachment') {
  try { const r = await post(`/v1/documents/${id}/link`, { disposition }); window.location.assign(r.url); }
  catch (e) { toast(e.message, true); }
}

export async function render(el) {
  const me = await get('/v1/me/employee').catch(() => null);
  el.append(pageHead('Documentos', 'Os meus documentos', 'Documentos e contratos que a sua empresa partilhou consigo. Cada download fica registado.'));
  if (!me) return el.append(empty('A sua conta não está ligada a uma ficha de colaborador.'));
  const [docs, contracts] = await Promise.all([get('/v1/documents?employeeId=' + me.id), get('/v1/contracts?employeeId=' + me.id)]);

  el.append(rule('Contratos', String(contracts.items.length).padStart(2, '0')));
  if (!contracts.items.length) el.append(empty('Nenhum contrato publicado.'));
  else el.append(h('ul.ruled', contracts.items.map((k) => {
    const [label, tone] = CT[k.status] || [k.status, 'mute'];
    return h('li',
      h('div.main', h('strong', k.contractType), h('div.small.muted', `${fmtDate(k.startDate)} – ${k.endDate ? fmtDate(k.endDate) : 'sem termo'} · versão ${k.versionNo}`)),
      h('span.chip.chip--' + tone, label),
      k.documentId ? h('button.btn.btn--sm', { type: 'button', onclick: () => openDocument(k.documentId) }, 'Descarregar') : null);
  })));

  el.append(rule('Documentos', String(docs.items.length).padStart(2, '0')));
  if (!docs.items.length) el.append(empty('Ainda não há documentos partilhados consigo.'));
  else el.append(h('ul.ruled', docs.items.map((d) => h('li',
    h('div.main', h('strong', d.fileName), h('div.small.muted', `${d.category} · ${size(d.sizeBytes)}${d.expiresOn ? ' · expira a ' + fmtDate(d.expiresOn) : ''}`)),
    chip(d.status),
    h('button.btn.btn--sm', { type: 'button', onclick: () => openDocument(d.id) }, 'Descarregar')))));
}
