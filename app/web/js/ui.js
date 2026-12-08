// Utilitários de interface. Todo o conteúdo dinâmico entra como texto (textContent), nunca como HTML.

/** Cria um elemento: h('div.card#id', { onclick, attrs... }, ...filhos). */
export function h(tag, props, ...children) {
  if (props == null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) { children.unshift(props); props = {}; }
  const [, name = 'div', rest = ''] = tag.match(/^([a-z0-9-]*)(.*)$/i) || [];
  const el = document.createElement(name || 'div');
  for (const m of rest.matchAll(/([.#])([^.#]+)/g)) m[1] === '.' ? el.classList.add(m[2]) : (el.id = m[2]);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const clear = (el, ...children) => { el.replaceChildren(); append(el, children); return el; };

export function toast(msg, bad = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div.toast', { role: bad ? 'alert' : 'status', class: bad ? 'bad' : '' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 4500);
}

/** Diálogo modal acessível (dialog nativo). Resolve com o valor de submit ou null. */
export function modal(title, body, { submit = 'Confirmar', cancel = 'Cancelar', danger = false } = {}) {
  return new Promise((resolve) => {
    const form = h('form.form', { method: 'dialog' });
    const d = h('dialog', { 'aria-labelledby': 'dlg-title' }, h('h3#dlg-title', title), form);
    append(form, [body, h('div.row', h('button.btn' + (danger ? '.btn--danger' : ''), { type: 'submit', value: 'ok' }, submit), h('button.btn.btn--ghost', { type: 'button', onclick: () => d.close('') }, cancel))]);
    d.addEventListener('close', () => { const ok = d.returnValue === 'ok'; d.remove(); resolve(ok ? new FormData(form) : null); });
    document.body.append(d); d.showModal();
    d.querySelector('input,textarea,select')?.focus();
  });
}

/** Campo de formulário com rótulo, ajuda e erro associados (aria-describedby). */
let uid = 0;
export function field(label, input, hint) {
  const id = input.id || (input.id = 'f' + ++uid);
  const hintEl = hint ? h('span.hint', { id: id + '-h' }, hint) : null;
  const errEl = h('span.err', { id: id + '-e', 'aria-live': 'polite' });
  input.setAttribute('aria-describedby', [hintEl && id + '-h', id + '-e'].filter(Boolean).join(' '));
  return h('div.field', { 'data-name': input.name }, h('label', { for: id }, label), input, hintEl, errEl);
}
export const input = (name, props = {}) => h('input', { name, type: 'text', ...props });

/** Mostra os erros devolvidos pela API junto de cada campo e um resumo no topo do formulário. */
export function showErrors(form, err) {
  form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
  form.querySelectorAll('.err').forEach((e) => (e.textContent = ''));
  form.querySelector('.form-error')?.remove();
  const fields = err?.fields || {};
  let first = null;
  for (const [path, msg] of Object.entries(fields)) {
    const name = path.split('.').pop();
    const inp = form.querySelector(`[name="${CSS.escape(path)}"], [name="${CSS.escape(name)}"]`);
    if (!inp) continue;
    inp.setAttribute('aria-invalid', 'true');
    const e = form.querySelector('#' + CSS.escape(inp.id + '-e')); if (e) e.textContent = msg;
    first ??= inp;
  }
  if (err) {
    const box = h('div.notice.bad.form-error', { role: 'alert', tabindex: '-1' }, err.message || 'Verifique os dados.');
    form.prepend(box);
    (first || box).focus();
  }
}

/** Envia um formulário com botão em estado ocupado e erros por campo. */
export async function submitting(form, fn) {
  const btn = form.querySelector('[type=submit]');
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try { showErrors(form, null); return await fn(); }
  catch (e) { showErrors(form, e); }
  finally { if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); } }
}

export const formData = (form) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
export const optional = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null));

const DF = new Intl.DateTimeFormat('pt-MZ', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const fmtDate = (iso) => (iso ? DF.format(new Date(iso.length === 10 ? iso + 'T00:00:00Z' : iso)) : '—');
export const fmtNum = (n) => (n == null ? '—' : new Intl.NumberFormat('pt-MZ', { maximumFractionDigits: 1 }).format(n));
export const todayIso = () => new Date().toISOString().slice(0, 10);

export const STATUS = {
  PENDING_APPROVAL: ['Pendente', 'warn'], APPROVED: ['Aprovado', 'ok'], REJECTED: ['Rejeitado', 'bad'], RETURNED_FOR_CHANGES: ['Devolvido', 'warn'],
  CANCELLED: ['Cancelado', 'mute'], CANCELLATION_REQUESTED: ['Cancelamento pedido', 'warn'], COMPLETED: ['Concluído', 'mute'],
  ACTIVE: ['Activo', 'ok'], INVITED: ['Convidado', 'warn'], ONBOARDING: ['Em integração', 'warn'], SUSPENDED: ['Suspenso', 'bad'],
  TERMINATION_PENDING: ['Cessação pendente', 'warn'], TERMINATED: ['Cessado', 'mute'], ARCHIVED: ['Arquivado', 'mute'],
  SENT: ['Enviado', 'warn'], ACCEPTED: ['Aceite', 'ok'], REVOKED: ['Revogado', 'mute'], EXPIRED: ['Expirado', 'mute'],
  QUEUED: ['Em fila', 'warn'], RUNNING: ['A gerar', 'warn'], READY: ['Pronto', 'ok'], FAILED: ['Falhou', 'bad'],
  AVAILABLE: ['Disponível', 'ok'], QUARANTINE: ['Em verificação', 'warn'], REJECTED_FILE: ['Recusado', 'bad'],
  PENDING: ['Por fazer', 'mute'], SAVED: ['Guardado', 'ok'], SKIPPED_DEFAULT: ['Valores sugeridos', 'ok'],
  NOT_STARTED: ['Não iniciado', 'mute'], ACTIVATION_PENDING: ['A activar', 'warn'], IN_PROGRESS: ['Em configuração', 'warn'], READY_FOR_REVIEW: ['Pronto a activar', 'ok'], BLOCKED: ['Bloqueado', 'bad'],
};
export function chip(status) {
  const [label, tone] = STATUS[status] || [status, 'mute'];
  return h('span.chip.chip--' + tone, label);
}
export const empty = (msg) => h('div.empty', msg);
export function pageHead(eyebrow, title, lede, ...actions) {
  return h('header.page-head', h('span.eyebrow', eyebrow), h('h1', title), lede ? h('p.lede', lede) : null, actions.length ? h('div.row', actions) : null);
}
export const rule = (label, idx) => h('div.section-rule', h('span.eyebrow', label), idx ? h('span.index', `( ${idx} )`) : null);
