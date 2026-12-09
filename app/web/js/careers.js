// Página pública de carreiras: /carreiras/<empresa>[/<vaga>]?src=linkedin — sem sessão, sem cookies, sem rastreadores.
import { h, clear, field, input, toast } from './ui.js';

const root = document.getElementById('root');
const [, , org, job] = location.pathname.split('/').map(decodeURIComponent);
const src = new URLSearchParams(location.search).get('src') || 'site';

async function call(method, url, body, headers = {}) {
  const isBin = body instanceof Blob;
  const res = await fetch(url, { method, headers: { accept: 'application/json', ...(method !== 'GET' ? { 'x-tx-request': '1' } : {}), ...(body && !isBin ? { 'content-type': 'application/json' } : {}), ...(isBin ? { 'content-type': 'application/octet-stream' } : {}), ...headers },
    body: isBin ? body : body ? JSON.stringify(body) : undefined, credentials: 'omit', cache: 'no-store' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.message || 'Não foi possível concluir. Tente novamente.'), { status: res.status, data });
  return data;
}

const footer = () => h('footer.card.ink.careers-foot',
  h('p.xs', 'Página de candidaturas com tecnologia ', h('span.wordmark.wordmark--sm', h('span.w', 'Tursiops'), h('span.x', 'X')),
    '. Os seus dados são tratados pela organização que publica a vaga e não são vendidos nem partilhados com terceiros para publicidade.'));

async function listPage() {
  const d = await call('GET', `/v1/public/jobs/${encodeURIComponent(org)}`);
  document.title = `Carreiras · ${d.organization}`;
  clear(root, h('header.page-head', h('span.eyebrow', 'Carreiras'), h('h1', d.organization)),
    d.jobs.length ? h('ul.ruled', d.jobs.map((j) => h('li', h('a.main', { href: `/carreiras/${org}/${j.slug}?src=${encodeURIComponent(src)}` }, h('strong', j.title),
      h('div.small.muted', [j.location, j.contractType, j.closesOn ? 'até ' + j.closesOn : null].filter(Boolean).join(' · ')))))) : h('div.empty', 'De momento não há vagas abertas.'),
    footer());
}

async function jobPage() {
  const d = await call('GET', `/v1/public/jobs/${encodeURIComponent(org)}/${encodeURIComponent(job)}`);
  document.title = `${d.title} · ${d.organization}`;
  const cvInput = h('input', { type: 'file', name: 'cv', accept: '.pdf,.docx,application/pdf' });
  const liInput = h('input', { type: 'file', name: 'linkedin', accept: '.pdf,application/pdf' });
  const form = h('form.form.card', { novalidate: true },
    h('h2', 'Candidatar'),
    field('Nome completo', input('fullName', { required: true, autocomplete: 'name', maxlength: 160 })),
    h('div.cols-2',
      field('Email', input('email', { type: 'email', required: true, autocomplete: 'email' })),
      field('Telefone (opcional)', input('phone', { type: 'tel', autocomplete: 'tel', placeholder: '+258 84 123 4567' }))),
    d.questions.map((q) => field(q.label, h('textarea', { name: 'q_' + q.key, maxlength: 1000, rows: 3 }))),
    field('CV (PDF ou DOCX, até 5 MB)', cvInput),
    field('Perfil LinkedIn em PDF (opcional, até 5 MB)', liInput, 'No LinkedIn: o seu perfil → Mais (ou Recursos) → Guardar em PDF. Organizamos o texto para o RH ler mais depressa; quem decide são pessoas.'),
    h('div.hp', { 'aria-hidden': 'true' }, h('label', 'Website', h('input', { name: 'website', tabindex: '-1', autocomplete: 'off' }))),
    h('label.check', h('input', { type: 'checkbox', name: 'consent', required: true }), h('span', d.consentText)),
    h('p.status.small', { role: 'status', 'aria-live': 'polite' }),
    h('button.btn.btn--signal', { type: 'submit' }, 'Enviar candidatura'));
  const status = form.querySelector('.status');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const v = (n) => form.querySelector(`[name="${n}"]`).value.trim();
    if (!v('fullName') || !v('email')) return (status.textContent = 'Preencha o nome e o email.');
    if (!form.querySelector('[name=consent]').checked) return (status.textContent = 'Para se candidatar, aceite o tratamento dos dados.');
    const file = cvInput.files[0];
    if (file && (file.size > d.cv.maxBytes || !/\.(pdf|docx)$/i.test(file.name))) return (status.textContent = 'O CV deve ser PDF ou DOCX, até 5 MB.');
    const li = liInput.files[0];
    if (li && (li.size > d.cv.maxBytes || !/\.pdf$/i.test(li.name))) return (status.textContent = 'O perfil LinkedIn deve ser o PDF exportado do LinkedIn, até 5 MB.');
    btn.disabled = true; status.textContent = 'A enviar…';
    try {
      const answers = Object.fromEntries(d.questions.map((q) => [q.key, v('q_' + q.key)]).filter(([, x]) => x));
      const r = await call('POST', `/v1/public/jobs/${encodeURIComponent(org)}/${encodeURIComponent(job)}/apply`, {
        formToken: d.formToken, fullName: v('fullName'), email: v('email'), phone: v('phone').replace(/[\s-]/g, ''), answers, consent: true, src, website: v('website') || undefined,
      });
      if (file) { status.textContent = 'A enviar o CV…'; try { await call('POST', `/v1/public/uploads/${r.uploadToken}`, file, { 'x-file-name': file.name }); } catch (e) { toast('A candidatura foi recebida, mas o CV não: ' + e.message, true); } }
      if (li) { status.textContent = 'A enviar o perfil LinkedIn…'; try { await call('POST', `/v1/public/uploads/${r.linkedinUploadToken}`, li, { 'x-file-name': li.name }); } catch (e) { toast('A candidatura foi recebida, mas o perfil LinkedIn não: ' + e.message, true); } }
      clear(form, h('h2', 'Obrigado!'), h('p', r.message));
    } catch (e) {
      btn.disabled = false;
      status.textContent = e.data?.fields?.[0]?.message || e.message;
    }
  });
  clear(root,
    h('div.brand-bar', h('a', { href: `/carreiras/${org}?src=${encodeURIComponent(src)}` }, '← Todas as vagas'), h('span.muted', d.organization)),
    h('header.page-head', h('span.eyebrow', d.organization), h('h1', d.title), h('p.lede', [d.location, d.contractType, d.closesOn ? 'candidaturas até ' + d.closesOn : null].filter(Boolean).join(' · '))),
    h('section', h('p.prose', d.description)),
    d.requirements ? h('section', h('h2', 'Requisitos'), h('p.prose', d.requirements)) : null,
    form, footer());
}

(job ? jobPage() : listPage()).catch((e) => clear(root, h('header.page-head', h('span.eyebrow', 'Carreiras'), h('h1', e.status === 404 ? 'Vaga não encontrada' : 'Indisponível')),
  h('p', e.status === 404 ? 'Esta vaga já não está aberta ou o endereço está incorrecto.' : e.message)));
