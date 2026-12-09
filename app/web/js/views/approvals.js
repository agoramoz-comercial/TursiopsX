import { get, post } from '../api.js';
import { h, pageHead, rule, fmtDate, fmtNum, chip, empty, toast, modal, field } from '../ui.js';

export async function render(el, ctx) {
  const list = await get('/v1/leave/requests?scope=team');
  const pending = list.items.filter((r) => r.status === 'PENDING_APPROVAL');
  const cancels = list.items.filter((r) => r.status === 'CANCELLATION_REQUESTED');
  el.append(pageHead('Equipa', 'Aprovações', 'Ninguém aprova o próprio pedido. Rejeitar ou devolver exige motivo.'));

  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const decide = async (r, decision) => {
    let reason;
    if (decision !== 'approve') {
      const fd = await modal(decision === 'reject' ? 'Rejeitar pedido' : 'Devolver para correcção',
        [h('p.small', `${r.employeeName}: ${fmtDate(r.startDate)} – ${fmtDate(r.endDate)}`),
         field('Motivo (o colaborador vai ver)', h('textarea', { name: 'reason', required: true, minlength: 3, maxlength: 300 }))],
        { submit: decision === 'reject' ? 'Rejeitar' : 'Devolver', danger: decision === 'reject' });
      if (!fd) return;
      reason = String(fd.get('reason') || '').trim();
      if (reason.length < 3) return toast('O motivo é obrigatório.', true);
    }
    try {
      await post(`/v1/leave/requests/${r.id}/decision`, { decision, version: r.version, ...(reason ? { reason } : {}) });
      toast({ approve: 'Pedido aprovado.', reject: 'Pedido rejeitado.', return: 'Pedido devolvido ao colaborador.' }[decision]); reload();
    } catch (e) { toast(e.message, true); if (e.code === 'stale') reload(); }
  };
  const decideCancel = async (r, approve) => {
    try { await post(`/v1/leave/requests/${r.id}/cancellation-decision`, { approve, version: r.version }); toast(approve ? 'Cancelamento aprovado; os dias voltam ao saldo.' : 'Cancelamento recusado; as férias mantêm-se.'); reload(); }
    catch (e) { toast(e.message, true); }
  };

  el.append(rule('Pedidos de férias', String(pending.length).padStart(2, '0')));
  if (!pending.length) el.append(empty('Não tem aprovações pendentes.'));
  else el.append(h('ul.ruled', pending.map((r) => h('li',
    h('div.main', h('strong', r.employeeName), h('div.small', `${fmtDate(r.startDate)} – ${fmtDate(r.endDate)} · ${fmtNum(r.workingDays)} dia(s) úteis`), r.note ? h('div.small.muted', '“', r.note, '”') : null),
    h('div.row',
      h('button.btn.btn--sm.btn--signal', { type: 'button', onclick: () => decide(r, 'approve') }, 'Aprovar'),
      h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => decide(r, 'return') }, 'Devolver'),
      h('button.btn.btn--sm.btn--danger', { type: 'button', onclick: () => decide(r, 'reject') }, 'Rejeitar'))))));

  if (cancels.length) {
    el.append(rule('Pedidos de cancelamento', String(cancels.length).padStart(2, '0')));
    el.append(h('ul.ruled', cancels.map((r) => h('li',
      h('div.main', h('strong', r.employeeName), h('div.small', `${fmtDate(r.startDate)} – ${fmtDate(r.endDate)} · ${fmtNum(r.workingDays)} dia(s)`)),
      h('div.row', h('button.btn.btn--sm', { type: 'button', onclick: () => decideCancel(r, true) }, 'Aceitar cancelamento'),
        h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => decideCancel(r, false) }, 'Manter férias'))))));
  }

  const decided = list.items.filter((r) => !['PENDING_APPROVAL', 'CANCELLATION_REQUESTED'].includes(r.status)).slice(0, 20);
  if (decided.length) {
    el.append(rule('Histórico recente', null));
    el.append(h('ul.ruled', decided.map((r) => h('li', h('div.main', h('strong', r.employeeName), h('div.small.muted', `${fmtDate(r.startDate)} – ${fmtDate(r.endDate)}`)), chip(r.status)))));
  }
}
