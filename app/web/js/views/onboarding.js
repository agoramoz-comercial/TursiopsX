import { get, post, put, del } from '../api.js';
import { h, clear, pageHead, field, input, submitting, formData, chip, empty, toast } from '../ui.js';
import { inviteForm } from './invitations.js';

const LEAVE_DISCLAIMER = 'A política é definida pela sua organização. O TursiopsX não valida conformidade legal.';
const PROVINCES = ['Maputo Cidade', 'Maputo Província', 'Gaza', 'Inhambane', 'Sofala', 'Manica', 'Tete', 'Zambézia', 'Nampula', 'Cabo Delgado', 'Niassa'];
const BANDS = ['1-4', '5-10', '11-25', '26-50', '51+'];
// Sugestões editáveis (a empresa decide; não são regras legais)
const ABSENCE_SUGGESTIONS = [
  { name: 'Doença', requiresProof: true, confidentiality: 'highly_restricted' },
  { name: 'Falta justificada', requiresProof: true, confidentiality: 'confidential' },
  { name: 'Assuntos pessoais', requiresProof: false, confidentiality: 'internal', managerCanDecide: true },
];
const DOC_SUGGESTIONS = [
  { name: 'Contrato de trabalho', classification: 'confidential', required: true },
  { name: 'Documento de identificação', classification: 'confidential', required: true },
  { name: 'Certificados e formação', classification: 'internal', managerCanView: true },
];
const CONF = { internal: 'Interna', confidential: 'Confidencial', highly_restricted: 'Altamente restrita' };

export async function render(el, ctx) {
  const ob = await get('/v1/onboarding');
  const n = Number(ctx.args[0]) || ob.nextStep || 9;
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const goNext = (resp) => { toast('Passo guardado.'); (resp?.warnings || []).forEach((w) => toast(w)); ctx.navigate('onboarding/' + Math.min(n + 1, 9)); };

  el.append(pageHead('Configurar empresa', ob.status === 'ACTIVE' ? 'Empresa activa' : 'Configuração da empresa',
    'Pode sair e continuar mais tarde, em qualquer dispositivo. Os passos marcados com * são obrigatórios.', chip(ob.status)));

  if (!ctx.session.me.user.mfaEnabled) {
    el.append(h('div.notice.ink', h('p', h('strong', 'Primeiro, active a verificação em dois passos. '), 'É obrigatória para configurar a empresa.'), h('p', h('a.btn.btn--signal.btn--sm', { href: '#/conta' }, 'Activar agora'))));
    return;
  }

  el.append(h('ol.steps', { 'aria-label': 'Passos' },
    ob.steps.map((s) => h('li', h('a', { href: '#/onboarding/' + s.n, class: s.status !== 'PENDING' ? 'done' : '', 'aria-current': s.n === n ? 'step' : null },
      h('span.num', String(s.n).padStart(2, '0')), h('span', s.title + (s.required ? ' *' : '')), h('span.sr-only', s.status !== 'PENDING' ? ' (concluído)' : '')))),
    h('li', h('a', { href: '#/onboarding/9', 'aria-current': n === 9 ? 'step' : null, class: ob.status === 'ACTIVE' ? 'done' : '' }, h('span.num', '09'), h('span', 'Activar')))));

  if (n === 9) return activation(el, ob, ctx, reload);
  const step = ob.steps.find((s) => s.n === n);
  const save = (body) => put('/v1/onboarding/steps/' + n, body, { headers: { 'if-match': String(step.version) } });
  const skip = async () => { try { await post(`/v1/onboarding/steps/${n}/skip`); goNext(); } catch (e) { toast(e.message, true); } };
  const card = h('div.card.stack');
  el.append(card);
  const footer = (form, label = 'Guardar e continuar') => h('div.row', h('button.btn.btn--signal', { type: 'submit' }, label),
    !step.required && step.status === 'PENDING' ? h('button.btn.btn--ghost', { type: 'button', onclick: skip }, 'Usar valores sugeridos e saltar') : null);
  const ackForm = (label) => {
    const f = h('form.form', footer(null, label));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => goNext(await save({ confirm: true }))); });
    return f;
  };
  card.append(h('h2', `${String(n).padStart(2, '0')} · ${step.title}`));
  if (step.status !== 'PENDING') card.append(h('p.small', chip(step.status), ' Pode rever e guardar novamente.'));

  switch (n) {
    case 1: {
      const t = (await get('/v1/me')).tenant;
      const d = step.data || {};
      const prov = h('select', { name: 'province', required: true }, h('option', { value: '' }, 'Escolha…'), PROVINCES.map((p) => h('option', { value: p, selected: d.province === p }, p)));
      const band = h('div.pills', { role: 'radiogroup', 'aria-label': 'Número de colaboradores' }, BANDS.map((b) => h('label.pill', h('input', { type: 'radio', name: 'employeeBand', value: b, checked: d.employeeBand === b }), h('span', b))));
      const f = h('form.form', { novalidate: true },
        h('div.cols-2', field('Nome legal *', input('legalName', { required: true, value: d.legalName || t.legal_name })), field('Nome comercial', input('tradeName', { value: d.tradeName }))),
        h('div.cols-2', field('NUIT da empresa', input('nuit', { inputmode: 'numeric', maxlength: 15 }), d.nuitProvided ? 'Já registado; preencha só para alterar.' : '9 dígitos.'), field('Sector *', input('sector', { required: true, value: d.sector }))),
        h('fieldset.field', h('legend.label', 'Número de colaboradores *'), band),
        h('div.cols-2', field('Província *', prov), field('Cidade *', input('city', { required: true, value: d.city }))),
        field('Endereço', input('address', { value: d.address })),
        h('div.cols-2', field('Email da empresa', input('email', { type: 'email', value: d.email })), field('Telefone', input('phone', { type: 'tel', value: d.phone, placeholder: '+258841234567' }))),
        footer());
      f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
        const b = Object.fromEntries(Object.entries(formData(f)).filter(([, v]) => v !== ''));
        goNext(await save(b));
      }); });
      card.append(f); break;
    }
    case 2: {
      const units = await get('/v1/org-units');
      const model = step.data?.model || (units.items.length ? 'departments' : 'simple');
      const opts = [['simple', 'Simples (sem departamentos)'], ['departments', 'Por departamentos'], ['branches', 'Por filiais']];
      const f = h('form.form',
        h('div.pills', { role: 'radiogroup', 'aria-label': 'Modelo de estrutura' }, opts.map(([v, l]) => h('label.pill', h('input', { type: 'radio', name: 'model', value: v, checked: v === model }), h('span', l)))),
        footer());
      f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => goNext(await save({ model: formData(f).model }))); });
      const unitForm = h('form.row', input('name', { required: true, placeholder: 'Ex.: Administração', 'aria-label': 'Nome da unidade' }), h('button.btn.btn--sm', { type: 'submit' }, 'Adicionar unidade'));
      unitForm.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(unitForm, async () => { await post('/v1/org-units', { name: formData(unitForm).name }); reload(); }); });
      card.append(f, h('h3', 'Unidades'), units.items.length ? h('ul.ruled', units.items.map((u) => h('li', h('span.main', u.name), u.code ? h('span.small.muted', u.code) : null))) : empty('Ainda sem unidades.'), unitForm);
      break;
    }
    case 3:
      card.append(h('p', 'Perfis disponíveis: Administrador, RH, RH (dados médicos), Gestor, Colaborador e Auditor. Cada pessoa recebe só o que precisa.'),
        h('p.small.muted', 'Atribui perfis ao enviar convites (passo 8). Confirme que há pelo menos um Administrador activo — você.'), ackForm('Confirmar'));
      break;
    case 4: {
      const pol = await get('/v1/leave/policy');
      const r = pol.current?.rules || { annualDays: 12, minNoticeDays: 0, halfDayAllowed: true, weekendDays: [0, 6] };
      const year = new Date().getUTCFullYear();
      const hol = await get('/v1/holidays?year=' + year);
      const days = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
      const f = h('form.form', { novalidate: true },
        h('div.notice', LEAVE_DISCLAIMER),
        pol.current ? h('p.small', `Política em vigor: versão ${pol.current.version}, desde ${pol.current.activeFrom}. Alterar cria uma nova versão; pedidos antigos mantêm a sua versão.`) : null,
        h('div.cols-2',
          field('Dias de férias por ano', input('annualDays', { type: 'number', min: 0, max: 60, step: 0.5, value: r.annualDays, required: true }), 'Definido pela empresa.'),
          field('Antecedência mínima (dias)', input('minNoticeDays', { type: 'number', min: 0, max: 180, value: r.minNoticeDays }))),
        h('fieldset.field', h('legend.label', 'Dias de descanso semanal (não contam)'), h('div.pills', days.map((d, i) => h('label.pill', h('input', { type: 'checkbox', name: 'weekendDays', value: i, checked: r.weekendDays.includes(i) }), h('span', d))))),
        h('label.check', h('input', { type: 'checkbox', name: 'halfDayAllowed', checked: r.halfDayAllowed }), 'Permitir meios dias'),
        footer());
      f.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(f, async () => {
        const d = formData(f);
        const rules = { ...r, annualDays: Number(d.annualDays), minNoticeDays: Number(d.minNoticeDays || 0), halfDayAllowed: !!f.querySelector('[name=halfDayAllowed]').checked,
          weekendDays: [...f.querySelectorAll('[name=weekendDays]:checked')].map((i) => Number(i.value)) };
        const same = pol.current && JSON.stringify(rules) === JSON.stringify({ ...pol.current.rules });
        goNext(await save(same ? {} : { rules }));
      }); });
      const hForm = h('form.row', input('day', { type: 'date', required: true, 'aria-label': 'Data do feriado' }), input('name', { required: true, placeholder: 'Nome do feriado', 'aria-label': 'Nome do feriado' }), h('button.btn.btn--sm', { type: 'submit' }, 'Adicionar feriado'));
      hForm.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(hForm, async () => { const d = formData(hForm); await put('/v1/holidays/' + d.day, { name: d.name }); reload(); }); });
      card.append(f, h('h3', `Feriados ${year}`), h('p.small.muted', hol.note),
        hol.items.length ? h('ul.ruled', hol.items.map((x) => h('li', h('span.small', x.day), h('span.main', x.name),
          h('button.btn.btn--sm.btn--ghost', { type: 'button', onclick: async () => { try { await del('/v1/holidays/' + x.day); reload(); } catch (e) { toast(e.message, true); } } }, 'Remover')))) : empty('Sem feriados configurados.'),
        hForm);
      break;
    }
    case 5: case 7: {
      const isAbs = n === 5;
      const url = isAbs ? '/v1/absence-categories' : '/v1/document-categories';
      const cats = await get(url);
      const suggestions = (isAbs ? ABSENCE_SUGGESTIONS : DOC_SUGGESTIONS).filter((s) => !cats.items.some((c) => c.name.toLowerCase() === s.name.toLowerCase()));
      const add = async (list) => { try { for (const s of list) await post(url, s); reload(); } catch (e) { toast(e.message, true); } };
      card.append(h('p', isAbs ? 'Tipos de ausência que os colaboradores podem comunicar. Justificativos de saúde ficam com acesso restrito.' : 'Tipos de documento guardados por colaborador, com quem pode ver cada tipo.'),
        cats.items.length ? h('ul.ruled', cats.items.map((c) => h('li', h('span.main', c.name), h('span.chip', CONF[c.confidentiality || c.classification] || '')))) : empty('Ainda sem categorias.'),
        suggestions.length ? h('div.row', h('button.btn.btn--ghost.btn--sm', { type: 'button', onclick: () => add(suggestions) }, 'Adicionar sugestões: ' + suggestions.map((s) => s.name).join(', '))) : null);
      const conf = h('select', { name: 'conf' }, Object.entries(CONF).map(([k, l]) => h('option', { value: k }, l)));
      const cf = h('form.row', input('name', { required: true, placeholder: 'Nova categoria', 'aria-label': 'Nome da categoria' }), conf, h('button.btn.btn--sm', { type: 'submit' }, 'Adicionar'));
      cf.addEventListener('submit', (ev) => { ev.preventDefault(); submitting(cf, async () => {
        const d = formData(cf);
        await post(url, isAbs ? { name: d.name, requiresProof: d.conf !== 'internal', confidentiality: d.conf } : { name: d.name, classification: d.conf });
        reload();
      }); });
      card.append(cf, ackForm());
      break;
    }
    case 6: {
      const emps = await get('/v1/employees');
      card.append(h('p', `${emps.items.length} colaborador(es) registados.`),
        h('div.row', h('a.btn.btn--sm', { href: '#/colaboradores/novo' }, 'Adicionar manualmente'), h('a.btn.btn--sm.btn--ghost', { href: '#/colaboradores/importar' }, 'Importar CSV')),
        ackForm());
      break;
    }
    case 8: {
      const [inv, emps] = await Promise.all([get('/v1/invitations'), get('/v1/employees')]);
      card.append(h('p', `${inv.items.length} convite(s) enviados.`), h('div.card', { class: 'inset' }, inviteForm(emps.items, reload)), ackForm());
      break;
    }
  }
}

function activation(el, ob, ctx, reload) {
  const card = h('div.card.stack');
  if (ob.status === 'ACTIVE') {
    card.append(h('h2', 'A empresa está activa.'), h('p', 'A configuração ficou registada num registo imutável. Alterações futuras criam novas versões.'),
      h('div.row', h('a.btn', { href: '#/convites' }, 'Convidar colaboradores'), h('a.btn.btn--ghost', { href: '#/' }, 'Ir para o início')));
    return el.append(card);
  }
  const btn = h('button.btn.btn--signal', { type: 'button', disabled: !ob.readyToActivate }, 'Activar empresa');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await post('/v1/onboarding/activate'); toast('Empresa activada.'); await ctx.refreshMe(); ctx.navigate('onboarding/9'); }
    catch (e) { toast(e.message, true); btn.disabled = false; }
  });
  card.append(h('h2', '09 · Rever e activar'),
    h('ul.ruled', ob.checklist.map((i) => h('li', h('span.main', i.label), h('span.chip.chip--' + (i.ok ? 'ok' : 'mute'), i.ok ? 'Feito' : 'Em falta')))),
    h('p.small.muted', 'Ao activar, é pedida a sua palavra-passe. A configuração fica registada e os colaboradores convidados passam a poder usar o TursiopsX.'),
    btn);
  el.append(card);
}
