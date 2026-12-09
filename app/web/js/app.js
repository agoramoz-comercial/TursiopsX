import { configureApi, post } from './api.js';
import { h, clear, modal, toast, field, input } from './ui.js';
import { loginView, mfaView, signupView, acceptInviteView, whoami } from './views/auth.js';

const root = document.getElementById('root');
export const session = { me: null };

/** Permissão concedida (devolve o escopo: 'tenant' | 'team' | 'self' | ...). */
export const can = (perm) => session.me?.permissions?.[perm];

// ---------- rotas (hash) ----------
const ROUTES = [
  { path: '', label: 'Início', group: 'Eu', load: () => import('./views/home.js') },
  { path: 'ferias', label: 'As minhas férias', group: 'Eu', show: () => can('leave.request'), load: () => import('./views/leave.js') },
  { path: 'meu-plano', label: 'O meu plano', group: 'Eu', load: () => import('./views/learning.js').then((m) => ({ render: m.renderMine })) },
  { path: 'avaliacoes', label: 'Avaliações', group: 'Eu', load: () => import('./views/reviews.js').then((m) => ({ render: m.renderMine })) },
  { path: 'recibos', label: 'Os meus recibos', group: 'Eu', load: () => import('./views/payroll.js').then((m) => ({ render: m.renderPayslips })) },
  { path: 'documentos', label: 'Os meus documentos', group: 'Eu', load: () => import('./views/documents.js') },
  { path: 'aprovacoes', label: 'Aprovações', group: 'Equipa', show: () => can('leave.approve'), load: () => import('./views/approvals.js') },
  { path: 'integracao', label: 'Integração', group: 'Equipa', show: () => can('learning.manage') || can('leave.approve') === 'team', load: () => import('./views/learning.js').then((m) => ({ render: m.renderTeam })) },
  { path: 'passagens', label: 'Passagens', group: 'Equipa', show: () => can('process.manage') || can('leave.approve') === 'team', load: () => import('./views/knowledge.js').then((m) => ({ render: m.renderHandovers })) },
  { path: 'calendario', label: 'Calendário', group: 'Equipa', show: () => can('leave.approve') || can('employee.read'), load: () => import('./views/calendar.js') },
  { path: 'colaboradores', label: 'Colaboradores', group: 'Empresa', show: () => can('employee.read') === 'tenant', load: () => import('./views/people.js') },
  { path: 'convites', label: 'Convites', group: 'Empresa', show: () => can('users.manage'), load: () => import('./views/invitations.js') },
  { path: 'recrutamento', label: 'Recrutamento', group: 'Empresa', show: () => can('candidate.read'), load: () => import('./views/recruiting.js') },
  { path: 'procedimentos', label: 'Procedimentos', group: 'Empresa', show: () => can('tenant.read'), load: () => import('./views/knowledge.js').then((m) => ({ render: m.renderProcesses })) },
  { path: 'ciclos', label: 'Ciclos de avaliação', group: 'Empresa', show: () => can('review.manage'), load: () => import('./views/reviews.js').then((m) => ({ render: m.renderCycles })) },
  { path: 'payroll', label: 'Payroll', group: 'Empresa', show: () => can('payroll.manage') || can('payroll.approve'), load: () => import('./views/payroll.js').then((m) => ({ render: m.renderPayroll })) },
  { path: 'relatorios', label: 'Relatórios', group: 'Empresa', show: () => can('report.export'), load: () => import('./views/reports.js') },
  { path: 'onboarding', label: 'Configurar empresa', group: 'Empresa', show: () => can('tenant.configure'), load: () => import('./views/onboarding.js') },
  { path: 'conta', label: 'A minha conta', group: 'Conta', load: () => import('./views/account.js') },
];

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  return { base: parts[0] || '', args: parts.slice(1), query: new URLSearchParams(location.hash.split('?')[1] || '') };
}
export const navigate = (path) => { location.hash = '#/' + path; };

let nav, main, menuBtn;
function renderShell() {
  const { me } = session;
  menuBtn = h('button.menu-btn', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'nav', onclick: () => toggleMenu() }, 'Menu');
  nav = h('nav.nav#nav', { 'aria-label': 'Navegação principal' });
  let group = null;
  for (const r of ROUTES) {
    if (r.show && !r.show()) continue;
    if (r.group !== group) { group = r.group; nav.append(h('span.nav-sep', group)); }
    nav.append(h('a', { href: '#/' + r.path, 'data-path': r.path, onclick: () => { toggleMenu(false); if (location.hash === '#/' + r.path) route(); } }, r.label));
  }
  nav.append(h('div.nav-foot', h('div', me.user.fullName), h('div', me.tenant?.legal_name || me.tenant?.legalName || me.tenant?.name || ''),
    h('button.btn.btn--sm.btn--white', { type: 'button', onclick: logout, class: 'logout' }, 'Sair')));
  main = h('main#main', { tabindex: '-1' });
  clear(root, h('div.shell',
    h('header.rail', h('a.wordmark', { href: '#/', 'aria-label': 'TursiopsX — início' }, h('span.w', 'Tursiops'), h('span.x', 'X')), menuBtn, nav),
    main));
}
function toggleMenu(force) {
  const open = force ?? !nav.classList.contains('open');
  nav.classList.toggle('open', open); menuBtn.setAttribute('aria-expanded', String(open));
}

let renderSeq = 0;
async function route() {
  if (!session.me) return;
  const { base, args, query } = parseHash();
  const r = ROUTES.find((x) => x.path === base && (!x.show || x.show())) || ROUTES[0];
  nav.querySelectorAll('a').forEach((a) => (a.dataset.path === r.path ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const seq = ++renderSeq;
  clear(main, h('p.muted', { role: 'status' }, 'A carregar…'));
  try {
    const mod = await r.load();
    if (seq !== renderSeq) return;
    const view = h('div');
    await mod.render(view, { args, query, session, can, navigate, refreshMe });
    if (seq !== renderSeq) return;
    clear(main, view);
    document.title = `${r.label} · TursiopsX`;
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (e) {
    if (seq !== renderSeq) return;
    clear(main, h('div.notice.bad', { role: 'alert' }, e.message || 'Não foi possível carregar esta página.'));
  }
}

async function refreshMe() {
  const me = await whoami();
  if (me.lost) { session.me = null; return start(me.lost); }
  session.me = me;
  renderShell(); route();
}

async function logout() {
  try { await post('/v1/auth/logout', {}, { quiet: true }); } catch { /* sessão já terminada */ }
  session.me = null; location.hash = ''; start();
}

function start(lost) {
  const go = (v) => (v === 'signup' ? signupView(root, { go }) : loginView(root, { onDone: refreshMe, go }));
  if (location.pathname === '/aceitar-convite') return acceptInviteView(root, { go });
  if (lost === 'mfa_required') return mfaView(root, { onDone: refreshMe });
  if (location.hash === '#/registar') return signupView(root, { go });
  loginView(root, { onDone: refreshMe, go });
}

configureApi({
  async reauthPrompt() {
    const pw = input('password', { type: 'password', autocomplete: 'current-password', required: true });
    const fd = await modal('Confirme a sua palavra-passe', [h('p.small.muted', 'Esta acção é sensível. Confirme que é você.'), field('Palavra-passe', pw)]);
    if (!fd) return false;
    try { await post('/v1/auth/reauth', { password: fd.get('password') }); return true; }
    catch (e) { toast(e.message, true); return false; }
  },
  onSessionLost(code) {
    if (!session.me) return;
    session.me = null; toast(code === 'mfa_required' ? 'Confirme o código de verificação.' : 'A sua sessão terminou. Entre novamente.', true); start(code);
  },
});

window.addEventListener('hashchange', route);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav?.classList.contains('open')) { toggleMenu(false); menuBtn.focus(); } });
if (location.pathname === '/aceitar-convite') start(); else refreshMe();
