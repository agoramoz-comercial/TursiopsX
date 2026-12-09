import { post, get } from '../api.js';
import { h, clear, field, input, submitting, formData, toast } from '../ui.js';

const DISCLAIMER = 'Empresa privada em pré-seed avançado, independente de qualquer entidade governamental.';

function frame(root, title, lede, ...content) {
  clear(root, h('div.auth',
    h('div.auth-art', { 'aria-hidden': 'true' },
      h('span.wordmark', h('span.w', 'Tursiops'), h('span.x', 'X')),
      h('div.field-sunset', h('p', 'Pessoas, férias e documentos da sua empresa, num só sítio.'))),
    h('main.auth-form#main', h('div.stack',
      h('h1', title), lede ? h('p.muted', lede) : null, ...content,
      h('p.xs.muted', DISCLAIMER)))));
  root.querySelector('input')?.focus();
}

export function loginView(root, { onDone, go }) {
  const form = h('form.form', { novalidate: true },
    field('Email', input('email', { type: 'email', autocomplete: 'username', required: true })),
    field('Palavra-passe', input('password', { type: 'password', autocomplete: 'current-password', required: true })),
    h('button.btn.btn--signal', { type: 'submit' }, 'Entrar'));
  form.addEventListener('submit', (e) => { e.preventDefault(); submitting(form, async () => {
    const r = await post('/v1/auth/login', formData(form), { quiet: true });
    r.mfaRequired ? mfaView(root, { onDone }) : onDone();
  }); });
  frame(root, 'Entrar', null, form,
    h('p.small', 'Ainda não tem conta da empresa? ', h('a', { href: '#/registar', onclick: (e) => { e.preventDefault(); go('signup'); } }, 'Criar conta de empresa')),
    h('p.xs.muted', 'Foi convidado(a)? Use o link que recebeu por email.'));
}

export function mfaView(root, { onDone }) {
  const form = h('form.form', { novalidate: true },
    field('Código de 6 dígitos', input('code', { inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: 6, class: 'code-input', required: true }),
      'Abra a sua aplicação autenticadora.'),
    h('button.btn.btn--signal', { type: 'submit' }, 'Verificar'));
  form.addEventListener('submit', (e) => { e.preventDefault(); submitting(form, async () => {
    await post('/v1/auth/mfa/verify', { code: formData(form).code }, { quiet: true }); onDone();
  }); });
  frame(root, 'Verificação em dois passos', null, form,
    h('p.xs.muted', 'Perdeu o acesso à aplicação? Peça ajuda ao Administrador da sua empresa. O suporte TursiopsX nunca pede o seu código.'));
}

export function signupView(root, { go }) {
  const form = h('form.form', { novalidate: true },
    field('Nome da empresa', input('organization', { required: true, autocomplete: 'organization' })),
    field('O seu nome completo', input('fullName', { required: true, autocomplete: 'name' })),
    field('Email profissional', input('email', { type: 'email', required: true, autocomplete: 'email' })),
    field('Palavra-passe', input('password', { type: 'password', required: true, autocomplete: 'new-password', minlength: 12 }), 'Pelo menos 12 caracteres. Uma frase longa é mais segura.'),
    h('button.btn.btn--signal', { type: 'submit' }, 'Criar conta'));
  form.addEventListener('submit', (e) => { e.preventDefault(); submitting(form, async () => {
    const r = await post('/v1/signup', formData(form), { quiet: true });
    toast(r.message); go('login');
  }); });
  frame(root, 'Criar conta de empresa', 'Fica como Administrador. A seguir, o assistente ajuda a configurar a empresa.', form,
    h('p.small', h('a', { href: '#/', onclick: (e) => { e.preventDefault(); go('login'); } }, 'Já tenho conta')));
}

export function acceptInviteView(root, { go }) {
  const token = location.hash.slice(1);
  // tirar o token do URL visível (e do histórico) assim que lido
  history.replaceState(null, '', '/app/');
  const form = h('form.form', { novalidate: true },
    field('Escolha uma palavra-passe', input('password', { type: 'password', required: true, autocomplete: 'new-password', minlength: 12 }), 'Pelo menos 12 caracteres.'),
    field('Repita a palavra-passe', input('confirm', { type: 'password', required: true, autocomplete: 'new-password' })),
    h('button.btn.btn--signal', { type: 'submit' }, 'Criar a minha conta'));
  form.addEventListener('submit', (e) => { e.preventDefault(); submitting(form, async () => {
    const d = formData(form);
    if (d.password !== d.confirm) throw { message: 'As palavras-passe não coincidem.', fields: { confirm: 'Não coincide.' } };
    const r = await post('/v1/invitations/accept', { token, password: d.password }, { quiet: true });
    toast(r.message || 'Conta criada.'); go('login');
  }); });
  if (!token || token.length < 20) return frame(root, 'Convite inválido', 'Este link está incompleto ou expirou. Peça um novo convite ao RH da sua empresa.',
    h('a.btn', { href: '/app/' }, 'Ir para a entrada'));
  frame(root, 'Aceitar convite', 'Crie a sua conta. Depois de entrar, active a verificação em dois passos.', form);
}

/** Configuração do MFA (TOTP) — usada na página "A minha conta" e quando uma acção a exige. */
export function mfaSetupCard(onEnabled) {
  const box = h('div.stack');
  const start = h('button.btn.btn--signal', { type: 'button' }, 'Activar verificação em dois passos');
  start.addEventListener('click', async () => {
    try {
      const s = await post('/v1/auth/mfa/setup');
      const form = h('form.form', { novalidate: true },
        field('Código de 6 dígitos', input('code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'code-input', required: true })),
        h('button.btn.btn--signal', { type: 'submit' }, 'Confirmar e activar'));
      form.addEventListener('submit', (e) => { e.preventDefault(); submitting(form, async () => {
        await post('/v1/auth/mfa/enable', { code: formData(form).code }); toast('Verificação em dois passos activa.'); onEnabled();
      }); });
      clear(box,
        h('p.small', '1. Na aplicação autenticadora (por exemplo, Google Authenticator, Microsoft Authenticator ou Aegis), escolha "introduzir chave manualmente" e escreva esta chave:'),
        h('p.secret', { 'aria-label': 'Chave secreta' }, s.secret.replace(/(.{4})/g, '$1 ').trim()),
        h('p.small', h('a', { href: s.otpauthUri }, 'Ou abra directamente no telemóvel'), ' (se a aplicação estiver neste dispositivo).'),
        h('p.small', '2. Introduza o código de 6 dígitos que aparece na aplicação.'), form,
        h('p.xs.muted', 'Não partilhe esta chave. Ela deixa de ser mostrada depois de activar.'));
      form.querySelector('input').focus();
    } catch (e) { toast(e.message, true); }
  });
  box.append(start);
  return box;
}

export async function whoami() {
  try { return await get('/v1/me', { quiet: true }); }
  catch (e) { if (e.code === 'unauthorized' || e.code === 'mfa_required') return { lost: e.code }; throw e; }
}
