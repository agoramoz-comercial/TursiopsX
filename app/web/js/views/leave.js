import { get, post, put, idemKey } from '../api.js';
import { h, clear, pageHead, rule, field, input, submitting, formData, fmtDate, fmtNum, chip, empty, toast, modal, todayIso } from '../ui.js';

export async function render(el, ctx) {
  if (ctx.args[0] === 'novo') return requestForm(el, ctx);
  if (ctx.args[0] === 'editar' && ctx.args[1]) return requestForm(el, ctx, ctx.args[1]);
  const year = new Date().getUTCFullYear();
  const [bal, list] = await Promise.all([get('/v1/leave/balance?cycle=' + year).catch(() => null), get('/v1/leave/requests?scope=mine')]);
  el.append(pageHead('Férias', 'As minhas férias', null, h('a.btn.btn--signal', { href: '#/ferias/novo' }, 'Pedir férias')));
  if (bal) {
    el.append(h('div.grid',
      h('div.card.ink', h('p.small.muted', `Disponíveis em ${year}`), h('p.stat', fmtNum(bal.available))),
      h('div.card', h('p.small.muted', 'Atribuídos'), h('p.stat', fmtNum(bal.allocated))),
      h('div.card', h('p.small.muted', 'Usados'), h('p.stat', fmtNum(bal.used))),
      h('div.card', h('p.small.muted', 'Reservados (pedidos pendentes)'), h('p.stat', fmtNum(bal.reserved)))));
  }
  el.append(rule('Pedidos', String(list.items.length).padStart(2, '0')));
  if (!list.items.length) return el.append(empty('Ainda não fez pedidos de férias.'));
  const ul = h('ul.ruled');
  for (const r of list.items) {
    const actions = [];
    if (r.status === 'RETURNED_FOR_CHANGES') actions.push(h('a.btn.btn--sm', { href: `#/ferias/editar/${r.id}` }, 'Corrigir'));
    if (['PENDING_APPROVAL', 'RETURNED_FOR_CHANGES'].includes(r.status) || (r.status === 'APPROVED' && r.startDate > todayIso()))
      actions.push(h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => cancel(r, ctx) }, r.status === 'APPROVED' ? 'Pedir cancelamento' : 'Cancelar'));
    ul.append(h('li',
      h('div.main', h('strong', `${fmtDate(r.startDate)} – ${fmtDate(r.endDate)}`), h('div.small.muted', `${fmtNum(r.workingDays)} dia(s) úteis${r.note ? ' · ' + r.note : ''}`),
        r.decisionReason ? h('div.small', 'Motivo: ', r.decisionReason) : null),
      chip(r.status), actions));
  }
  el.append(ul);
}

async function cancel(r, ctx) {
  const approved = r.status === 'APPROVED';
  const ok = await modal(approved ? 'Pedir cancelamento?' : 'Cancelar pedido?',
    h('p', approved ? 'As férias já foram aprovadas. O cancelamento tem de ser aprovado pela chefia; até lá os dias continuam reservados.' : `Cancela o pedido de ${fmtDate(r.startDate)} a ${fmtDate(r.endDate)}. Os dias reservados voltam ao saldo.`),
    { submit: approved ? 'Pedir cancelamento' : 'Cancelar pedido', cancel: 'Voltar', danger: true });
  if (!ok) return;
  try { await post(`/v1/leave/requests/${r.id}/cancel`, { version: r.version }); toast(approved ? 'Cancelamento pedido.' : 'Pedido cancelado.'); ctx.navigate('ferias'); window.dispatchEvent(new HashChangeEvent('hashchange')); }
  catch (e) { toast(e.message, true); }
}

async function requestForm(el, ctx, editId) {
  const existing = editId ? await get('/v1/leave/requests/' + editId) : null;
  const key = idemKey();  // a mesma chave em reenvios do mesmo formulário: nunca cria dois pedidos
  const start = input('startDate', { type: 'date', required: true, min: todayIso(), value: existing?.startDate });
  const end = input('endDate', { type: 'date', required: true, min: todayIso(), value: existing?.endDate });
  const half = h('input', { type: 'checkbox', name: 'halfDayEnd', id: 'half', checked: existing?.halfDayEnd });
  const quoteBox = h('div', { 'aria-live': 'polite' });
  const form = h('form.form', { novalidate: true },
    h('div.cols-2', field('Primeiro dia', start), field('Último dia', end)),
    h('label.check', { for: 'half' }, half, 'O último dia é meio dia'),
    field('Nota para a chefia (opcional)', h('textarea', { name: 'note', maxlength: 300 }, existing?.note ?? '')),
    quoteBox,
    h('div.row', h('button.btn.btn--signal', { type: 'submit' }, editId ? 'Reenviar pedido' : 'Enviar pedido'), h('a.btn.btn--ghost', { href: '#/ferias' }, 'Voltar')));

  let timer;
  const body = () => { const d = formData(form); return { startDate: d.startDate, endDate: d.endDate, halfDayEnd: half.checked, ...(d.note ? { note: d.note } : {}) }; };
  const refreshQuote = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const b = body(); if (!b.startDate || !b.endDate) return clear(quoteBox);
      if (b.endDate < b.startDate) return clear(quoteBox, h('div.notice.bad', 'O último dia é anterior ao primeiro.'));
      try {
        const q = await post('/v1/leave/quote', b);
        clear(quoteBox, h('div.card.stack',
          h('p', h('strong', `${fmtNum(q.workingDays)} dia(s) úteis`), ' (fins-de-semana e feriados da empresa não contam).'),
          h('p.small', `Disponíveis: ${fmtNum(q.available)} · Depois deste pedido: `, h('strong', fmtNum(q.availableAfter))),
          q.availableAfter < 0 ? h('p.small', { class: 'err' }, 'Saldo insuficiente, a menos que a política da empresa permita saldo negativo.') : null));
      } catch (e) { clear(quoteBox, h('div.notice.bad', e.message)); }
    }, 300);
  };
  [start, end, half].forEach((i) => i.addEventListener('change', refreshQuote));
  start.addEventListener('change', () => { end.min = start.value; if (!end.value || end.value < start.value) end.value = start.value; });
  if (existing) refreshQuote();

  form.addEventListener('submit', (e) => { e.preventDefault(); submitting(form, async () => {
    if (editId) await put('/v1/leave/requests/' + editId, { ...body(), version: existing.version });
    else await post('/v1/leave/requests', body(), { headers: { 'idempotency-key': key } });
    toast(editId ? 'Pedido reenviado para aprovação.' : 'Pedido enviado. A sua chefia foi notificada.');
    ctx.navigate('ferias');
  }); });

  el.append(pageHead('Férias', editId ? 'Corrigir pedido' : 'Pedir férias', 'Os dias úteis são calculados segundo a política da sua empresa.'));
  if (existing?.decisionReason) el.append(h('div.notice', 'A chefia devolveu o pedido: ', existing.decisionReason));
  el.append(h('div.card', form));
}
