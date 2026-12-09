import { get, post, put, patch } from '../api.js';
import { h, clear, pageHead, rule, field, input, submitting, formData, optional, fmtDate, fmtNum, empty, toast, modal, todayIso } from '../ui.js';

const STAGE = {
  RECEIVED: ['Recebida', 'mute'], SCREENING: ['Triagem', 'warn'], INTERVIEW: ['Entrevista', 'warn'], OFFER: ['Proposta', 'warn'],
  HIRED: ['Contratado', 'ok'], REJECTED: ['Não seleccionado', 'mute'], WITHDRAWN: ['Desistiu', 'mute'],
};
const JOB = { DRAFT: ['Rascunho', 'mute'], OPEN: ['Aberta', 'ok'], CLOSED: ['Fechada', 'mute'] };
const SOURCE = { linkedin: 'LinkedIn', site: 'Site', whatsapp: 'WhatsApp', facebook: 'Facebook', email: 'Email', referral: 'Indicação', import: 'Importação', other: 'Outra' };
const REC = { advance: 'Avançar', hold: 'Em espera', reject: 'Não avançar' };
const CONTRACTS = ['Prazo indeterminado', 'Prazo certo', 'Prazo incerto', 'Estágio', 'Prestação de serviços'];
const tag = (map, k) => { const [l, t] = map[k] || [k, 'mute']; return h('span.chip.chip--' + t, l); };
const textarea = (name, props = {}) => h('textarea', { name, ...props });
const select = (name, opts, value) => h('select', { name }, opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
const bySource = (o) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${SOURCE[k] || k} ${n}`).join(' · ') || 'Sem candidaturas';

export async function render(el, ctx) {
  if (ctx.args[0] === 'nova') return jobForm(el, ctx);
  if (ctx.args[0] === 'candidatura' && ctx.args[1]) return applicationView(el, ctx, ctx.args[1]);
  if (ctx.args[0]) return jobView(el, ctx, ctx.args[0]);
  return list(el, ctx);
}

// ---------------- lista de vagas ----------------
async function list(el, ctx) {
  const manage = !!ctx.can('job.manage');
  const jobs = await get('/v1/jobs');
  el.append(pageHead('Empresa', 'Recrutamento',
    'Publique vagas com uma página própria, partilhe no LinkedIn, WhatsApp ou email e receba as candidaturas aqui, com a origem registada.',
    ...(manage ? [h('button.btn.btn--signal', { type: 'button', onclick: () => ctx.navigate('recrutamento/nova') }, 'Nova vaga')] : [])));
  if (manage) el.append(await settingsCard(jobs.publicSlug));
  el.append(rule('Vagas', String(jobs.items.length).padStart(2, '0')));
  if (!jobs.items.length) return el.append(empty(manage ? 'Ainda não criou vagas. Comece por "Nova vaga".' : 'Não há vagas atribuídas a si.'));
  el.append(h('ul.ruled', jobs.items.map((j) => h('li',
    h('a.main', { href: `#/recrutamento/${j.id}` }, h('strong', j.title), h('div.small.muted', `${j.location || 'Sem local'} · ${j.total} candidatura(s) · ${bySource(j.bySource)}`)),
    tag(JOB, j.status)))));
}

async function settingsCard(current) {
  const s = await get('/v1/recruiting/settings');
  const form = h('form.form', { novalidate: true },
    h('div.cols-2',
      field('Endereço público de carreiras', input('publicSlug', { required: true, value: s.publicSlug || s.suggestedSlug, autocomplete: 'off' }), `${location.origin}/carreiras/<endereço>`),
      field('Apagar candidatos não seleccionados após (dias)', input('retentionDays', { type: 'number', min: 30, max: 730, value: s.retentionDays }), 'Entre 30 e 730 dias. Aparece no texto de consentimento do candidato.')),
    h('button.btn.btn--sm', { type: 'submit' }, current ? 'Guardar' : 'Activar página de carreiras'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const d = formData(form);
    await put('/v1/recruiting/settings', { publicSlug: d.publicSlug, retentionDays: Number(d.retentionDays) });
    toast('Página de carreiras configurada.'); reload();
  }); });
  return h('details.card', { open: !current }, h('summary', h('strong', 'Página de carreiras'), current ? h('span.small.muted', `  ${location.origin}/carreiras/${current}`) : h('span.small.muted', '  por configurar')), form);
}

// ---------------- criar / editar vaga ----------------
async function jobForm(el, ctx, job) {
  const [units, emps] = await Promise.all([get('/v1/org-units').catch(() => ({ items: [] })), get('/v1/employees').catch(() => ({ items: [] }))]);
  const locked = job && job.status !== 'DRAFT';
  el.append(pageHead('Recrutamento', job ? 'Editar vaga' : 'Nova vaga', 'Os critérios de avaliação são definidos antes de abrir a vaga e ficam fixos: todos os candidatos são avaliados da mesma forma.'));
  const critRows = h('div.stack');
  const addCrit = (c = { key: '', label: '', weight: 1 }) => critRows.append(h('div.cols-3.crit',
    field('Critério', input('critLabel', { value: c.label, placeholder: 'ex.: Excel', disabled: locked })),
    field('Peso (1–5)', input('critWeight', { type: 'number', min: 1, max: 5, value: c.weight, disabled: locked })),
    h('input', { type: 'hidden', name: 'critKey', value: c.key })));
  (job?.criteria?.length ? job.criteria : [{}, {}, {}].map(() => undefined)).forEach((c) => addCrit(c));
  const qRows = h('div.stack');
  const addQ = (q = { key: '', label: '' }) => qRows.append(h('div.q', field('Pergunta de triagem', input('qLabel', { value: q.label, placeholder: 'ex.: Quando pode começar?', disabled: locked })), h('input', { type: 'hidden', name: 'qKey', value: q.key })));
  (job?.questions || []).forEach(addQ);
  const form = h('form.form', { novalidate: true },
    field('Título', input('title', { required: true, value: job?.title || '', maxlength: 120 })),
    h('div.cols-2',
      field('Unidade', select('orgUnitId', [['', '—'], ...units.items.map((u) => [u.id, u.name])], job?.orgUnitId || '')),
      field('Gestor que recruta', select('hiringManagerEmployeeId', [['', '— Só o RH —'], ...emps.items.map((e) => [e.id, e.fullName])], job?.hiringManagerEmployeeId || ''), 'Vê e avalia as candidaturas desta vaga.')),
    h('div.cols-3',
      field('Tipo de contrato', select('contractType', CONTRACTS.map((c) => [c, c]), job?.contractType || 'Prazo certo')),
      field('Local', input('location', { value: job?.location || '', placeholder: 'ex.: Maputo' })),
      field('Candidaturas até', input('closesOn', { type: 'date', value: job?.closesOn || '', min: todayIso() }))),
    field('Descrição', textarea('description', { required: true, minlength: 20 }, job?.description || ''), 'O que a pessoa vai fazer. Aparece na página pública.'),
    field('Requisitos', textarea('requirements', {}, job?.requirements || '')),
    rule('Como vamos avaliar', '3–6'),
    h('p.small.muted', 'Escolha critérios observáveis. Cada nota no scorecard terá de ter evidência (um facto, um teste, uma resposta).'),
    critRows,
    locked ? h('p.small', 'Critérios fixos: a vaga já foi aberta.') : h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => critRows.children.length < 6 ? addCrit() : toast('Máximo 6 critérios.', true) }, '+ Critério'),
    rule('Perguntas de triagem', '0–3'),
    qRows,
    locked ? null : h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: () => qRows.children.length < 3 ? addQ() : toast('Máximo 3 perguntas.', true) }, '+ Pergunta'),
    h('div.row', h('button.btn.btn--signal', { type: 'submit' }, job ? 'Guardar' : 'Guardar rascunho'), h('a.btn.btn--ghost', { href: job ? `#/recrutamento/${job.id}` : '#/recrutamento' }, 'Cancelar')));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const d = formData(form);
    const keyOf = (label, used) => { let k = label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 26) || 'c'; while (used.has(k)) k += '_'; used.add(k); return k; };
    const body = optional({ title: d.title, orgUnitId: d.orgUnitId, location: d.location, contractType: d.contractType, description: d.description, requirements: d.requirements, closesOn: d.closesOn });
    body.hiringManagerEmployeeId = d.hiringManagerEmployeeId || null;
    if (!locked) {
      const used = new Set();
      const labels = [...form.querySelectorAll('[name=critLabel]')], weights = [...form.querySelectorAll('[name=critWeight]')], keys = [...form.querySelectorAll('[name=critKey]')];
      body.criteria = labels.map((l, i) => ({ label: l.value.trim(), weight: Number(weights[i].value) || 1, key: keys[i].value })).filter((c) => c.label)
        .map((c) => ({ ...c, key: c.key || keyOf(c.label, used) }));
      const qs = [...form.querySelectorAll('[name=qLabel]')], qk = [...form.querySelectorAll('[name=qKey]')];
      body.questions = qs.map((q, i) => ({ label: q.value.trim(), key: qk[i].value })).filter((q) => q.label).map((q) => ({ ...q, key: q.key || keyOf(q.label, used) }));
    }
    const r = job ? await patch(`/v1/jobs/${job.id}`, { ...body, version: job.version }) : await post('/v1/jobs', body);
    toast('Vaga guardada.'); ctx.navigate(`recrutamento/${r.id}`);
  }); });
  el.append(h('div.card', form));
}

// ---------------- vaga: partilha + pipeline ----------------
async function jobView(el, ctx, id) {
  if (ctx.args[1] === 'editar') return jobForm(el, ctx, await get(`/v1/jobs/${id}`));
  const manage = !!ctx.can('job.manage');
  const [j, apps] = await Promise.all([get(`/v1/jobs/${id}`), get(`/v1/jobs/${id}/applications`)]);
  const act = async (what) => {
    if (what === 'close' && !(await modal('Fechar vaga?', h('p', 'A página pública deixa de aceitar candidaturas. As candidaturas recebidas continuam aqui.'), { submit: 'Fechar vaga', danger: true }))) return;
    try { await post(`/v1/jobs/${id}/${what}`); toast(what === 'open' ? 'Vaga aberta. Partilhe o link.' : 'Vaga fechada.'); reload(); } catch (e) { toast(e.message, true); }
  };
  el.append(pageHead('Recrutamento', j.title, `${j.location || 'Sem local'} · ${j.contractType}${j.closesOn ? ' · até ' + fmtDate(j.closesOn) : ''}`,
    tag(JOB, j.status),
    ...(manage && j.status === 'DRAFT' ? [h('a.btn.btn--ghost.btn--sm', { href: `#/recrutamento/${id}/editar` }, 'Editar'), h('button.btn.btn--signal.btn--sm', { type: 'button', onclick: () => act('open') }, 'Abrir vaga')] : []),
    ...(manage && j.status === 'OPEN' ? [h('a.btn.btn--ghost.btn--sm', { href: `#/recrutamento/${id}/editar` }, 'Editar texto'), h('button.btn.btn--danger.btn--sm', { type: 'button', onclick: () => act('close') }, 'Fechar vaga')] : [])));

  if (j.share) el.append(shareCard(j));
  else if (j.status === 'DRAFT') el.append(h('div.notice', 'Rascunho: a vaga só fica visível e partilhável depois de "Abrir vaga". Precisa de 3 a 6 critérios e da página de carreiras configurada.'));

  el.append(h('div.cols-3',
    h('div.card', h('span.eyebrow', 'Candidaturas'), h('div.stat', fmtNum(apps.items.length))),
    h('div.card', h('span.eyebrow', 'Por origem'), h('p', bySource(j.bySource))),
    h('div.card', h('span.eyebrow', 'Critérios'), h('p.small', (j.criteria || []).map((c) => `${c.label} ×${c.weight}`).join(' · ') || '—'))));

  if (manage && j.status !== 'CLOSED') el.append(importCard(id));

  el.append(rule('Candidaturas', String(apps.items.length).padStart(2, '0')));
  if (!apps.items.length) return el.append(empty('Ainda sem candidaturas. Partilhe o link da vaga.'));
  const order = ['RECEIVED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'];
  for (const st of order) {
    const items = apps.items.filter((a) => a.stage === st);
    if (!items.length) continue;
    el.append(h('h3.small', `${STAGE[st][0]} (${items.length})`));
    el.append(h('ul.ruled', items.map((a) => h('li',
      h('a.main', { href: `#/recrutamento/candidatura/${a.id}` }, h('strong', a.fullName),
        h('div.small.muted', `${SOURCE[a.source] || a.source} · ${fmtDate(a.createdAt)} · ${a.hasCv ? 'com CV' : 'sem CV'}${a.linkedin ? ' · perfil LinkedIn' + (a.linkedin === 'parsed' ? ' por confirmar' : '') : ''} · ${a.scorecards} avaliação(ões)${a.avgScore != null ? ' · média ' + fmtNum(a.avgScore) + '/5' : ''}${a.scoredByMe ? '' : ' · por avaliar por si'}`)),
      tag(STAGE, a.stage)))));
  }
}

function shareCard(j) {
  const copy = async (text, msg) => { try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Não foi possível copiar. Seleccione o texto manualmente.', true); } };
  return h('div.card.ink',
    h('span.eyebrow', 'Partilhar a vaga'),
    h('p', h('a', { href: j.share.publicUrl, target: '_blank', rel: 'noopener' }, j.share.publicUrl)),
    h('div.row',
      h('a.btn.btn--signal.btn--sm', { href: j.share.linkedin, target: '_blank', rel: 'noopener' }, 'Publicar no LinkedIn'),
      h('a.btn.btn--white.btn--sm', { href: j.share.whatsapp, target: '_blank', rel: 'noopener' }, 'WhatsApp'),
      h('a.btn.btn--white.btn--sm', { href: j.share.facebook, target: '_blank', rel: 'noopener' }, 'Facebook'),
      h('a.btn.btn--white.btn--sm', { href: j.share.email }, 'Email'),
      h('button.btn.btn--white.btn--sm', { type: 'button', onclick: () => copy(j.share.publicUrl, 'Link copiado.') }, 'Copiar link')),
    h('details', h('summary.small', 'Vaga gratuita no LinkedIn (candidatura no site da empresa)'),
      h('p.small.muted', 'Ao criar a vaga no LinkedIn, escolha receber candidaturas "num site externo" e cole este link. As candidaturas entram aqui marcadas como LinkedIn.'),
      h('div.row', h('code.small', j.share.linkedinJobUrl), h('button.btn.btn--white.btn--sm', { type: 'button', onclick: () => copy(j.share.linkedinJobUrl, 'Link para o LinkedIn copiado.') }, 'Copiar'))),
    h('p.xs.muted', 'O LinkedIn não oferece hoje integração aberta para publicar vagas ou importar candidaturas automaticamente. Usamos partilha e links com origem, sem recolha automática de dados do LinkedIn.'));
}

function importCard(id) {
  const form = h('form.form', { novalidate: true },
    field('Ficheiro CSV', h('input', { type: 'file', name: 'file', accept: '.csv,text/csv', required: true }), 'Colunas: nome (ou First Name/Last Name), email, telefone. Ex.: exportação do LinkedIn Recruiter ou de uma folha de cálculo.'),
    h('label.check', h('input', { type: 'checkbox', name: 'informed', value: '1' }), h('span', 'Confirmo que estas pessoas foram informadas de que os seus dados entram no nosso processo de recrutamento e do prazo de eliminação.')),
    h('button.btn.btn--sm', { type: 'submit' }, 'Importar'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const f = form.querySelector('[name=file]').files[0];
    if (!f) throw { message: 'Escolha o ficheiro CSV.' };
    if (!form.querySelector('[name=informed]').checked) throw { message: 'Confirme que os candidatos foram informados.' };
    const r = await post(`/v1/jobs/${id}/candidate-imports`, { csv: await f.text(), candidatesInformed: true });
    toast(`${r.created} importado(s), ${r.duplicates} repetido(s), ${r.errors.length} com erro.`); reload();
  }); });
  return h('details.card', h('summary', h('strong', 'Importar candidatos (CSV)')), form);
}

// ---------------- candidatura ----------------
async function applicationView(el, ctx, id) {
  const manage = !!ctx.can('job.manage');
  const a = await get(`/v1/applications/${id}`);
  el.append(pageHead(a.jobTitle, a.candidate.fullName, `${SOURCE[a.source] || a.source} · recebida ${fmtDate(a.createdAt)}`, tag(STAGE, a.stage),
    h('a.btn.btn--ghost.btn--sm', { href: `#/recrutamento/${a.jobId}` }, 'Voltar à vaga')));

  const cv = async () => { try { const r = await post(`/v1/applications/${id}/cv-link`); window.open(r.url, '_blank', 'noopener'); } catch (e) { toast(e.message, true); } };
  el.append(h('div.cols-2',
    h('div.card',
      h('span.eyebrow', 'Contacto'),
      h('p', a.candidate.email, h('br'), a.candidate.phone || 'Sem telefone'),
      a.hasCv ? h('button.btn.btn--sm', { type: 'button', onclick: cv }, 'Abrir CV') : h('p.small.muted', 'Sem CV.'),
      h('p.xs.muted', `Consentimento a ${fmtDate(a.candidate.consentAt)}. Dados apagados a partir de ${fmtDate(a.candidate.eraseAfter)} se não houver processo em curso.`),
      manage ? h('button.btn.btn--danger.btn--sm', { type: 'button', onclick: () => erase(a, ctx) }, 'Eliminar dados (pedido do candidato)') : null),
    h('div.card', h('span.eyebrow', 'Respostas'),
      a.answers.length ? h('dl', a.answers.flatMap((q) => [h('dt.small.muted', q.label), h('dd', q.answer || '—')])) : h('p.small.muted', 'Sem perguntas de triagem.'))));

  if (a.linkedin) el.append(linkedinCard(a, manage));
  if (manage && a.allowed.length) el.append(stageCard(a));
  if (manage && a.stage === 'OFFER') el.append(await hireCard(a, ctx));
  if (a.stage === 'HIRED' && a.hiredEmployeeId) el.append(h('div.notice', 'Contratado. ', h('a', { href: `#/colaboradores/${a.hiredEmployeeId}` }, 'Abrir ficha de colaborador'), '.'));

  el.append(rule('Scorecard', a.criteria.length));
  if (!['HIRED', 'REJECTED', 'WITHDRAWN'].includes(a.stage)) el.append(scoreForm(a));
  if (a.scorecards) el.append(h('ul.ruled', a.scorecards.map((s) => h('li', h('div.main', h('strong', `${s.reviewer} · ${fmtNum(s.weighted)}/5 · ${REC[s.recommendation]}`),
    h('ul.small', a.criteria.map((c) => h('li', `${c.label}: ${s.scores[c.key]?.score ?? '—'} — ${s.scores[c.key]?.evidence ?? ''}`))))))));
  else el.append(h('p.small.muted', 'As avaliações dos outros ficam visíveis depois de submeter a sua (avaliação independente).'));

  el.append(rule('Histórico'));
  el.append(h('ul.ruled', a.events.map((e) => h('li', h('div.main',
    h('strong', e.kind === 'stage' ? `${STAGE[e.from]?.[0] ?? '—'} → ${STAGE[e.to]?.[0] ?? e.to}` : { received: 'Candidatura recebida', cv: 'CV recebido', linkedin: 'Perfil LinkedIn', note: 'Nota', scorecard: 'Avaliação' }[e.kind]),
    h('div.small.muted', `${e.actor} · ${fmtDate(e.at)}${e.note ? ' · ' + e.note : ''}`))))));
  const note = h('form.form.row', input('note', { placeholder: 'Nota interna (não é enviada ao candidato)', maxlength: 1000 }), h('button.btn.btn--sm.btn--ghost', { type: 'submit' }, 'Adicionar nota'));
  note.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(note, async () => { await post(`/v1/applications/${id}/notes`, { note: formData(note).note }); reload(); }); });
  el.append(note);
}

function stageCard(a) {
  const form = h('form.form', { novalidate: true },
    h('div.cols-2', field('Mudar para', select('to', a.allowed.map((s) => [s, STAGE[s][0]]), a.allowed[0])), field('Motivo / nota', input('reason', { placeholder: 'Obrigatório para "Não seleccionado"' }))),
    h('button.btn.btn--sm', { type: 'submit' }, 'Mudar fase'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const d = formData(form);
    await post(`/v1/applications/${a.id}/stage`, optional({ to: d.to, version: a.version, reason: d.to === 'REJECTED' ? d.reason : undefined, note: d.to !== 'REJECTED' ? d.reason : undefined }));
    toast('Fase actualizada.'); reload();
  }); });
  return h('div.card', h('span.eyebrow', 'Fase'), form);
}

function scoreForm(a) {
  const mine = a.myScorecard;
  const form = h('form.form', { novalidate: true },
    a.criteria.map((c) => h('fieldset.field',
      h('legend.label', `${c.label} (peso ${c.weight})`),
      h('div.pills', [1, 2, 3, 4, 5].map((n) => h('label.pill', h('input', { type: 'radio', name: 'score_' + c.key, value: n, checked: mine?.scores[c.key]?.score === n }), h('span', String(n))))),
      textarea('ev_' + c.key, { placeholder: 'Evidência: o que viu ou ouviu (facto, resultado de teste, resposta). Obrigatório.', rows: 2 }, mine?.scores[c.key]?.evidence || ''))),
    field('Recomendação', select('recommendation', Object.entries(REC), mine?.recommendation || 'advance')),
    h('button.btn.btn--signal.btn--sm', { type: 'submit' }, mine ? 'Actualizar a minha avaliação' : 'Submeter avaliação'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const scores = {};
    for (const c of a.criteria) {
      const s = form.querySelector(`[name="score_${c.key}"]:checked`);
      if (!s) throw { message: `Dê uma nota a "${c.label}".` };
      scores[c.key] = { score: Number(s.value), evidence: form.querySelector(`[name="ev_${c.key}"]`).value.trim() };
    }
    const r = await put(`/v1/applications/${a.id}/scorecard`, { scores, recommendation: formData(form).recommendation });
    toast(`Avaliação guardada: ${fmtNum(r.weighted)}/5.`); reload();
  }); });
  return h('div.card', h('p.small.muted', '1 = muito abaixo · 3 = cumpre · 5 = muito acima. Avalie só o que observou.'), form);
}

// ---------------- perfil LinkedIn (E7) ----------------
function linkedinCard(a, manage) {
  const li = a.linkedin, p = li.profile;
  const open = async () => { try { const r = await post(`/v1/applications/${a.id}/linkedin-link`); window.open(r.url, '_blank', 'noopener'); } catch (e) { toast(e.message, true); } };
  const pdf = h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: open }, 'Abrir PDF do LinkedIn');
  if (li.status !== 'PARSED') return h('div.card', h('span.eyebrow', 'Perfil LinkedIn'), h('p.small.muted', 'O PDF foi recebido mas não tem o formato do "Guardar em PDF" do LinkedIn. Fica como anexo.'), pdf);
  const head = h('p.small.muted', li.confirmedAt ? `Confirmado por ${li.confirmedBy} a ${fmtDate(li.confirmedAt)}.` : 'Lido automaticamente do PDF enviado pelo candidato. Confirme com o PDF antes de usar: a leitura pode falhar. Não há pontuação automática.');
  const view = h('div',
    p.name || p.headline ? h('p', h('strong', p.name || ''), p.headline ? h('br') : null, p.headline || '', p.location ? h('span.muted', ' · ' + p.location) : null) : null,
    p.summary ? h('p.small', p.summary) : null,
    p.experience.length ? h('div', h('span.eyebrow', 'Experiência'), h('ul.ruled', p.experience.map((x) => h('li', h('div.main', h('strong', x.title), h('div.small.muted', [x.organization, x.period].filter(Boolean).join(' · '))))))) : null,
    p.education.length ? h('div', h('span.eyebrow', 'Formação'), h('ul.ruled', p.education.map((x) => h('li', h('div.main', h('strong', x.school), h('div.small.muted', [x.detail, x.period].filter(Boolean).join(' · '))))))) : null,
    p.skills.length ? h('p.small', h('strong', 'Competências: '), p.skills.join(' · ')) : null,
    p.languages.length ? h('p.small', h('strong', 'Línguas: '), p.languages.join(' · ')) : null,
    p.linkedinUrl ? h('p.xs.muted', p.linkedinUrl) : null);
  const actions = h('div.row', pdf, manage ? h('button.btn.btn--sm', { type: 'button', onclick: () => edit() }, li.confirmedAt ? 'Corrigir' : 'Rever e confirmar') : null);
  const card = h('div.card', h('span.eyebrow', 'Perfil LinkedIn (resumo)'), head, view, actions);
  const edit = () => {
    const lines = (arr, fmt) => arr.map(fmt).join('\n');
    const f = h('form.form', { novalidate: true },
      h('div.cols-2', field('Nome', input('name', { value: p.name || '' })), field('Localização', input('location', { value: p.location || '' }))),
      field('Título', input('headline', { value: p.headline || '' })),
      field('Resumo', h('textarea', { name: 'summary', rows: 3, maxlength: 2000 }, p.summary || '')),
      field('Experiência', h('textarea', { name: 'experience', rows: Math.max(3, p.experience.length + 1) }, lines(p.experience, (x) => [x.title, x.organization || '', x.period || ''].join(' | '))), 'Uma por linha: função | organização | período'),
      field('Formação', h('textarea', { name: 'education', rows: Math.max(2, p.education.length + 1) }, lines(p.education, (x) => [x.school, x.detail || '', x.period || ''].join(' | '))), 'Uma por linha: escola | curso | período'),
      h('div.cols-2', field('Competências', h('textarea', { name: 'skills', rows: 3 }, p.skills.join('\n')), 'Uma por linha'), field('Línguas', h('textarea', { name: 'languages', rows: 3 }, p.languages.join('\n')), 'Uma por linha')),
      h('div.row', h('button.btn.btn--signal', { type: 'submit' }, 'Confirmar resumo'), h('button.btn.btn--ghost', { type: 'button', onclick: () => { f.replaceWith(view); actions.hidden = false; } }, 'Cancelar')));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
      const d = formData(f), rows = (t) => (t || '').split('\n').map((x) => x.trim()).filter(Boolean);
      const cells = (t) => rows(t).map((r) => r.split('|').map((x) => x.trim()));
      const nz = (x) => x || null;
      const profile = { ...p, name: nz(d.name), headline: nz(d.headline), location: nz(d.location), summary: nz(d.summary), skills: rows(d.skills), languages: rows(d.languages),
        experience: cells(d.experience).map(([t, o, pe]) => ({ title: t, organization: nz(o), period: nz(pe) })),
        education: cells(d.education).map(([s, de, pe]) => ({ school: s, detail: nz(de), period: nz(pe) })) };
      await put(`/v1/applications/${a.id}/linkedin`, { profile, version: a.version });
      toast('Resumo do LinkedIn confirmado.'); window.dispatchEvent(new HashChangeEvent('hashchange'));
    }); });
    view.replaceWith(f); actions.hidden = true;
  };
  return card;
}

async function hireCard(a, ctx) {
  const tpls = ctx.can('learning.manage') ? (await get('/v1/learning-templates').catch(() => ({ items: [] }))).items.filter((t) => t.active) : [];
  const emps = tpls.length ? (await get('/v1/employees').catch(() => ({ items: [] }))).items : [];
  const form = h('form.form', { novalidate: true },
    h('div.cols-3',
      field('N.º de colaborador', input('employeeNo', { required: true })),
      field('Data de admissão', input('hireDate', { type: 'date', required: true, value: todayIso() })),
      field('Email de trabalho', input('workEmail', { type: 'email', value: a.candidate.email }))),
    tpls.length ? h('div.cols-2',
      field('Plano de integração', h('select', { name: 'learningTemplateId' }, h('option', { value: '' }, '— Sem plano —'), tpls.map((t) => h('option', { value: t.id }, t.name))), 'Começa na data de admissão; supervisor = gestor que recruta.'),
      field('Supervisor do plano', h('select', { name: 'supervisorEmployeeId' }, h('option', { value: '' }, '— Gestor que recruta —'), emps.map((e) => h('option', { value: e.id }, e.fullName))), 'Obrigatório se a vaga não tiver gestor.'),
      field('Mentor (opcional)', h('select', { name: 'mentorEmployeeId' }, h('option', { value: '' }, '—'), emps.map((e) => h('option', { value: e.id }, e.fullName))))) : null,
    ctx.can('users.manage') ? h('label.check', h('input', { type: 'checkbox', name: 'invite', value: '1', checked: true }), h('span', 'Enviar convite de acesso (perfil Colaborador)')) : h('p.xs.muted', 'O convite de acesso é enviado por um Administrador em Convites.'),
    h('button.btn.btn--signal', { type: 'submit' }, 'Criar ficha e contratar'));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(form, async () => {
    const d = formData(form);
    const r = await post(`/v1/applications/${a.id}/hire`, optional({ employeeNo: d.employeeNo, hireDate: d.hireDate, workEmail: d.workEmail, learningTemplateId: d.learningTemplateId, supervisorEmployeeId: d.supervisorEmployeeId, mentorEmployeeId: d.mentorEmployeeId, invite: !!form.querySelector('[name=invite]')?.checked, version: a.version }));
    toast(`Ficha criada${r.invitationId ? ', convite enviado' : ''}${r.planId ? ', plano de integração iniciado' : ''}.`); ctx.navigate(`colaboradores/${r.employeeId}`);
  }); });
  return h('div.card.ocean', h('span.eyebrow', 'Contratar'), form);
}

async function erase(a, ctx) {
  if (!(await modal('Eliminar dados do candidato?', h('p', `Apaga ${a.candidate.fullName}, o CV e todas as candidaturas desta pessoa. Não é reversível.`), { submit: 'Eliminar', danger: true }))) return;
  try { await post(`/v1/candidates/${a.candidate.id}/erase`); toast('Dados eliminados.'); ctx.navigate(`recrutamento/${a.jobId}`); } catch (e) { toast(e.message, true); }
}
