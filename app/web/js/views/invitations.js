import { get, post, idemKey } from '../api.js';
import { h, pageHead, rule, field, input, submitting, formData, fmtDate, chip, empty, toast, modal } from '../ui.js';

export const ROLES = [['employee', 'Colaborador'], ['manager', 'Gestor'], ['hr', 'RH'], ['hr_medical', 'RH (dados médicos)'], ['auditor', 'Auditor'], ['admin', 'Administrador']];

export function inviteForm(employees, onDone) {
  const empSel = h('select', { name: 'employeeId' }, h('option', { value: '' }, '— Sem ficha (só acesso) —'),
    employees.map((e) => h('option', { value: e.id, 'data-email': e.workEmail || '', 'data-name': e.fullName }, `${e.fullName} (${e.employeeNo})`)));
  const email = input('email', { type: 'email', required: true }), name = input('fullName', { required: true });
  empSel.addEventListener('change', () => { const o = empSel.selectedOptions[0]; if (o.dataset.email) email.value = o.dataset.email; if (o.dataset.name) name.value = o.dataset.name; });
  const form = h('form.form', { novalidate: true },
    field('Ligar à ficha de colaborador', empSel, 'Necessário para a pessoa pedir férias e ver os seus documentos.'),
    h('div.cols-2', field('Nome', name), field('Email', email)),
    h('fieldset.field', h('legend.label', 'Perfis'), h('div.pills', ROLES.map(([k, l]) => h('label.pill', h('input', { type: 'checkbox', name: 'roleKeys', value: k, checked: k === 'employee' }), h('span', l))))),
    h('p.xs.muted', 'Dê só o perfil necessário. O convite expira em 7 dias e pode ser reenviado até 3 vezes.'),
    h('button.btn.btn--signal', { type: 'submit' }, 'Enviar convite'));
  let key = idemKey();  // muda quando o formulário muda: reenvio do mesmo convite não duplica
  form.addEventListener('input', () => { key = idemKey(); });
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const d = formData(form);
    const roleKeys = [...form.querySelectorAll('[name=roleKeys]:checked')].map((i) => i.value);
    if (!roleKeys.length) throw { message: 'Escolha pelo menos um perfil.' };
    await post('/v1/invitations', { email: d.email, fullName: d.fullName, roleKeys, ...(d.employeeId ? { employeeId: d.employeeId } : {}) }, { headers: { 'idempotency-key': key } });
    toast('Convite criado. O email sai em instantes.'); onDone();
  }); });
  return form;
}

export async function render(el) {
  const [inv, emps] = await Promise.all([get('/v1/invitations'), get('/v1/employees').catch(() => ({ items: [] }))]);
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  el.append(pageHead('Empresa', 'Convites', 'Convide colaboradores para criarem a sua conta. O link só funciona uma vez.'));
  el.append(h('div.card', inviteForm(emps.items, reload)));
  el.append(rule('Enviados', String(inv.items.length).padStart(2, '0')));
  if (!inv.items.length) return el.append(empty('Ainda não enviou convites.'));
  const act = async (i, what) => {
    if (what === 'revoke' && !(await modal('Revogar convite?', h('p', `O link enviado a ${i.email} deixa de funcionar.`), { submit: 'Revogar', danger: true }))) return;
    try { await post(`/v1/invitations/${i.id}/${what}`, { version: i.version }); toast(what === 'resend' ? 'Convite reenviado; o link anterior deixou de funcionar.' : 'Convite revogado.'); reload(); }
    catch (e) { toast(e.message, true); }
  };
  el.append(h('ul.ruled', inv.items.map((i) => h('li',
    h('div.main', h('strong', i.fullName), h('div.small.muted', `${i.email} · ${i.roleKeys.map((k) => (ROLES.find((r) => r[0] === k) || [k, k])[1]).join(', ')} · expira ${fmtDate(i.expiresAt)}`)),
    chip(i.status),
    i.status === 'SENT' ? h('div.row',
      h('button.btn.btn--sm.btn--ghost', { type: 'button', disabled: i.resendCount >= 3, onclick: () => act(i, 'resend') }, `Reenviar (${3 - i.resendCount})`),
      h('button.btn.btn--sm.btn--danger', { type: 'button', onclick: () => act(i, 'revoke') }, 'Revogar')) : null))));
}
