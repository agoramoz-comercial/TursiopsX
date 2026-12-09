import { get, put } from '../api.js';
import { h, pageHead, rule, toast } from '../ui.js';
import { mfaSetupCard } from './auth.js';

const KIND = {
  'leave.submitted': 'Novo pedido de férias para aprovar', 'leave.decided': 'Decisão sobre o meu pedido de férias', 'leave.cancellation': 'Pedidos de cancelamento de férias',
  'absence.reported': 'Ausências comunicadas', 'absence.decided': 'Decisão sobre ausência', 'delegation.assigned': 'Delegação de aprovações',
  'contract.expiring': 'Contrato a expirar', 'contract.expired': 'Contrato expirado', 'document.expiring': 'Documento a expirar',
  'tenant.activated': 'Empresa activada', 'report.ready': 'Relatório pronto',
};
const ROLE = { admin: 'Administrador', hr: 'RH', hr_medical: 'RH (dados médicos)', manager: 'Gestor', employee: 'Colaborador', auditor: 'Auditor' };

export async function render(el, { session, refreshMe }) {
  const { user, roles } = session.me;
  el.append(pageHead('Conta', 'A minha conta', `${user.fullName} · ${user.email}`));
  el.append(rule('Perfis', '01'), h('div.pills', (roles || []).map((r) => h('span.chip', ROLE[r] || r))));

  el.append(rule('Verificação em dois passos', '02'));
  el.append(user.mfaEnabled
    ? h('div.notice', 'Activa. Ao entrar, é pedido o código da sua aplicação autenticadora. Se perder o telemóvel, fale com o Administrador da empresa.')
    : h('div.card', mfaSetupCard(refreshMe)));

  // dados pessoais que o próprio pode alterar
  const emp = await get('/v1/me/employee').catch(() => null);
  if (emp) {
    el.append(rule('Os meus dados', '03'));
    el.append(h('ul.ruled',
      h('li', h('span.main', 'Número'), h('span', emp.employeeNo ?? '—')),
      h('li', h('span.main', 'Função'), h('span', emp.jobTitle ?? emp.current?.jobTitle ?? '—')),
      h('li', h('span.main', 'Email profissional'), h('span', emp.workEmail ?? '—')),
      h('li', h('span.main', 'Telefone'), h('span', emp.phone ?? '—'))));
    el.append(h('p.small.muted', 'Encontrou um erro nos seus dados? Peça a correcção ao RH. Cada alteração fica registada.'));
  }

  // preferências de notificação (por tipo, email)
  const pref = await get('/v1/notification-preferences').catch(() => null);
  if (pref?.items?.length) {
    el.append(rule('Notificações por email', '04'));
    const list = h('ul.ruled');
    for (const it of pref.items) {
      const cb = h('input', { type: 'checkbox', checked: it.email });
      cb.addEventListener('change', async () => {
        it.email = cb.checked;
        try { await put('/v1/notification-preferences', { items: pref.items }); toast('Preferência guardada.'); }
        catch (e) { it.email = cb.checked = !cb.checked; toast(e.message, true); }
      });
      list.append(h('li', h('label.check', cb, KIND[it.kind] || it.kind)));
    }
    el.append(list);
  }
}
