import { get } from '../api.js';
import { h, pageHead, rule, fmtDate, fmtNum, chip, empty } from '../ui.js';

const stat = (label, value, note, tone = '') => h('div.card' + tone, h('p.small' + (tone ? '' : '.muted'), label), h('p.stat', fmtNum(value)), note ? h('p.xs' + (tone === '.ink' ? '.muted' : '.muted'), note) : null);

export async function render(el, { session, can }) {
  const me = session.me;
  const d = can('tenant.read') ? await get('/v1/dashboard') : null;
  const first = me.user.fullName.split(' ')[0];
  el.append(pageHead('Início', `Olá, ${first}.`, d?.variant === 'organization' ? 'O que precisa de atenção na empresa hoje.' : d?.variant === 'team' ? 'A sua equipa e as suas férias.' : 'As suas férias e documentos.'));

  if (!me.user.mfaEnabled) el.append(h('div.notice.ink', { role: 'note' },
    h('p', h('strong', 'Proteja a sua conta. '), 'Active a verificação em dois passos. É obrigatória para administradores e para acções sensíveis. '),
    h('p', h('a', { href: '#/conta' }, 'Activar agora'))));

  if (d?.onboarding) {
    const o = d.onboarding;
    el.append(h('div.card.sunset.stack', { class: 'onb' },
      h('span.eyebrow', 'Configuração da empresa'),
      h('h2', `${o.stepsCompleted} de ${o.totalSteps} passos concluídos`),
      h('p', 'Quando terminar, active a empresa para os colaboradores começarem a usar.'),
      h('div.row', h('a.btn', { href: '#/onboarding' }, 'Continuar configuração'))));
  } else if (d?.notice) el.append(h('div.notice', d.notice));

  // ---- pessoal ----
  if (d?.me) {
    const b = d.me.leaveBalance;
    el.append(rule('As minhas férias', '01'));
    el.append(h('div.grid',
      b ? stat(`Dias disponíveis em ${b.cycle}`, b.available, `Atribuídos ${fmtNum(b.allocated)} · Usados ${fmtNum(b.used)} · Reservados ${fmtNum(b.reserved)}`, '.ink')
        : h('div.card', h('p.muted', 'Ainda não há saldo de férias para este ano. A política é definida pela sua empresa.')),
      h('div.card.stack',
        h('p.small.muted', 'Próximas férias'),
        d.me.upcomingLeave.length
          ? h('ul.ruled', d.me.upcomingLeave.map((l) => h('li', h('span.main', `${fmtDate(l.startDate)} – ${fmtDate(l.endDate)}`), h('span.small', `${fmtNum(l.days)} d`), chip(l.status))))
          : h('p', d.me.upcomingEmptyState),
        can('leave.request') ? h('a.btn.btn--signal', { href: '#/ferias/novo' }, 'Pedir férias') : null),
      h('div.card.stack', h('p.small.muted', 'Contrato'),
        d.me.contract ? [h('p.stat', { class: 'small-stat' }, d.me.contract.type), h('p.small', d.me.contract.endDate ? `Termina a ${fmtDate(d.me.contract.endDate)}` : 'Sem data de fim')]
          : h('p', 'Nenhum contrato publicado.'),
        h('a', { href: '#/documentos' }, 'Ver os meus documentos'))));
  }

  // ---- equipa / organização ----
  if (d && d.variant !== 'self') {
    el.append(rule(d.variant === 'organization' ? 'Empresa' : 'A minha equipa', '02'));
    const cards = [];
    if (d.approvals) {
      const n = d.approvals.waitingForYou ?? (d.approvals.leavePending + d.approvals.cancellationsPending);
      cards.push(h('div.card.stack', { class: n ? 'ocean' : '' }, h('p.small', 'Aprovações pendentes'), h('p.stat', fmtNum(n)),
        n ? h('a.btn.btn--white.btn--sm', { href: '#/aprovacoes' }, 'Rever pedidos') : h('p.xs', d.approvals.emptyState)));
    }
    if (d.headcount) cards.push(stat('Colaboradores', d.headcount.total, d.headcount.emptyState));
    if (d.absences) cards.push(stat('Ausentes hoje', d.absences.today, `${fmtNum(d.absences.next7Days)} nos próximos 7 dias`));
    if (d.contracts) cards.push(stat('Contratos a expirar (90 dias)', d.contracts.expiringIn90Days, d.contracts.expired ? `${d.contracts.expired} já expirados` : d.contracts.emptyState));
    if (d.documents) cards.push(stat('Documentos a expirar (60 dias)', d.documents.expiringIn60Days, d.documents.emptyState));
    if (d.profiles) cards.push(stat('Fichas incompletas', d.profiles.incomplete, d.profiles.emptyState));
    if (d.invitations) cards.push(stat('Convites por aceitar', d.invitations.pending, d.invitations.emptyState));
    el.append(cards.length ? h('div.grid', cards) : empty('Sem indicadores para mostrar.'));
  }
  if (d?.disclaimer) el.append(h('p.disclaimer', d.disclaimer));
}
