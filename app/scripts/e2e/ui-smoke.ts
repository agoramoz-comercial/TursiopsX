/**
 * Teste de fumo da interface web num browser real (Playwright/Chromium), com dados sintéticos.
 * Percurso do piloto: registo → MFA → configuração (8 passos) → activação → convites →
 * colaborador pede férias → gestor aprova → exportação de relatório.
 *
 *   TEST_ADMIN_URL=postgres://postgres@localhost:5433/postgres npx tsx scripts/e2e/ui-smoke.ts [pasta-de-capturas]
 *
 * Termina com código ≠ 0 se algum passo falhar, se houver erros de JavaScript ou violações de CSP.
 */
import { createRequire } from 'node:module';
import { linkedinLines, makePdf } from '../../test/fixtures/pdf.js';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { freshDb, dropDb } from '../../test/setup.js';
import { buildApp } from '../../src/http/app.js';
import { LocalStore } from '../../src/files/store.js';
import { contentPolicy } from '../../src/files/scan.js';
import { processInvitations } from '../../src/http/routes/invitations.js';
import { startReportWorker } from '../../src/reports/build.js';
import { totp, stepAt } from '../../src/auth/totp.js';

const { chromium } = createRequire(import.meta.url)('playwright') as typeof import('playwright');
const SHOTS = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'tx-ui-'));
mkdirSync(SHOTS, { recursive: true });
const FIELD_KEY = Buffer.alloc(32, 7).toString('base64');
const PASS = 'Frase-longa-de-teste-sintetico-42';
const PORT = 3999, BASE = `http://127.0.0.1:${PORT}`;

const problems: string[] = [];
const step = (m: string) => console.log('•', m);

// TOTP: nunca reutilizar um passo (o servidor recusa replays)
const usedSteps = new Map<string, number>();
async function nextCode(secret: string) {
  let s = Math.max(stepAt(), (usedSteps.get(secret) ?? -1) + 1);
  while (s > stepAt() + 1) await new Promise((r) => setTimeout(r, 1000));
  usedSteps.set(secret, s);
  return totp(secret, s);
}

function nextWeekday(dow: number, minDays: number) {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + minDays);
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const plus = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function newPage(browser: Browser, name: string, mobile = false) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`[${name}] erro JS: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) problems.push(`[${name}] consola: ${m.text()}`); });
  page.on('requestfailed', (r) => { if (!/fonts\.(googleapis|gstatic)/.test(r.url())) problems.push(`[${name}] pedido falhou: ${r.url()}`); });
  page.on('response', (r) => { if (r.status() >= 500) problems.push(`[${name}] ${r.status()} ${r.url()}`); });
  // a fonte vem do Google Fonts; no ambiente de teste fica bloqueada (usa-se o fallback)
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  return page;
}
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true });
async function toastSays(page: Page, re: RegExp) { await page.locator('.toast', { hasText: re }).first().waitFor({ timeout: 8000 }); }

async function login(page: Page, email: string, secret?: string) {
  await page.goto(BASE + '/app/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Palavra-passe').fill(PASS);
  await page.getByRole('button', { name: 'Entrar' }).click();
  if (secret) { await page.getByLabel('Código de 6 dígitos').fill(await nextCode(secret)); await page.getByRole('button', { name: 'Verificar' }).click(); }
  await page.locator('#nav').waitFor({ state: 'attached' });
}
async function handleReauth(page: Page) {
  const dlg = page.getByRole('dialog', { name: 'Confirme a sua palavra-passe' });
  if (await dlg.isVisible().catch(() => false)) { await dlg.getByLabel('Palavra-passe').fill(PASS); await dlg.getByRole('button', { name: 'Confirmar' }).click(); }
}

const { db, dbName } = await freshDb();
const storeDir = mkdtempSync(join(tmpdir(), 'tx-ui-store-'));
const store = new LocalStore(storeDir);
const app = await buildApp({ db, cookieSecure: false, fieldKey: FIELD_KEY, store, scanners: [contentPolicy] });
await app.listen({ port: PORT, host: '127.0.0.1' });
const stopReports = startReportWorker(db, store, 500);
const mailbox = new Map<string, string>();
const sender = { async send(m: { to: string; text: string }) { const t = m.text.match(/aceitar-convite#(\S+)/); if (t) mailbox.set(m.to, t[1]!); } };
const browser = await chromium.launch();
let failed = false;

try {
  // ---------- 1. Registo e MFA do Administrador ----------
  const admin = await newPage(browser, 'admin');
  await admin.goto(BASE + '/app/');
  await shot(admin, '01-entrar');
  await admin.getByRole('link', { name: 'Criar conta de empresa' }).click();
  await admin.getByLabel('Nome da empresa').fill('Empresa Sintética, Lda');
  await admin.getByLabel('O seu nome completo').fill('Ana Administradora (sintético)');
  await admin.getByLabel('Email profissional').fill('admin@sintetico.test');
  await admin.getByLabel('Palavra-passe').fill(PASS);
  await admin.getByRole('button', { name: 'Criar conta' }).click();
  await toastSays(admin, /conta foi criada/);
  step('registo de empresa');
  await login(admin, 'admin@sintetico.test');
  await shot(admin, '02-inicio-sem-mfa');
  await admin.goto(BASE + '/app/#/conta');
  await admin.getByRole('button', { name: 'Activar verificação em dois passos' }).click();
  const secret = (await admin.locator('.secret').innerText()).replace(/\s/g, '');
  await admin.getByLabel('Código de 6 dígitos').fill(await nextCode(secret));
  await admin.getByRole('button', { name: 'Confirmar e activar' }).click();
  await toastSays(admin, /dois passos activa/);
  step('MFA activado');

  // ---------- 2. Assistente de configuração ----------
  await admin.goto(BASE + '/app/#/onboarding');
  await admin.getByLabel('Sector *').fill('Comércio');
  await admin.locator('label.pill', { hasText: '11-25' }).click();
  await admin.getByLabel('Província *').selectOption('Maputo Cidade');
  await admin.getByLabel('Cidade *').fill('Maputo');
  await shot(admin, '03-onboarding-passo-1');
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await handleReauth(admin);
  await admin.getByRole('heading', { name: /02 · Estrutura/ }).waitFor();
  await admin.getByLabel('Nome da unidade').fill('Administração');
  await admin.getByRole('button', { name: 'Adicionar unidade' }).click();
  await admin.locator('.ruled li', { hasText: 'Administração' }).waitFor();
  await admin.locator('label.pill', { hasText: 'Por departamentos' }).click();
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await admin.getByRole('heading', { name: /03 · Funções/ }).waitFor();
  await admin.getByRole('button', { name: 'Confirmar' }).click();
  await admin.getByRole('heading', { name: /04 · Férias/ }).waitFor();
  await admin.getByLabel('Dias de férias por ano').fill('12');
  await shot(admin, '04-onboarding-ferias');
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await admin.getByRole('heading', { name: /05 · Ausências/ }).waitFor();
  const sug5 = admin.getByRole('button', { name: /Adicionar sugestões/ });
  if (await sug5.isVisible()) { await sug5.click(); await admin.getByRole('heading', { name: /05 · Ausências/ }).waitFor(); }
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await admin.getByRole('heading', { name: /06 · Colaboradores/ }).waitFor();
  step('passos 1–5');

  // colaboradores: gestora e colaborador
  for (const [no, name, email, mgr] of [['001', 'Gestora Sintética', 'gestora@sintetico.test', ''], ['002', 'Colaborador Sintético', 'colab@sintetico.test', 'Gestora Sintética']] as const) {
    await admin.goto(BASE + '/app/#/colaboradores/novo');
    await admin.getByLabel('Número de colaborador').fill(no);
    await admin.getByLabel('Nome completo').fill(name);
    await admin.getByLabel('Email profissional').fill(email);
    await admin.getByLabel('Função').fill(mgr ? 'Técnico' : 'Directora');
    await admin.getByLabel('Unidade').selectOption({ label: 'Administração' });
    if (mgr) await admin.getByLabel('Chefia directa').selectOption({ label: mgr });
    if (no === '002') await shot(admin, '05-novo-colaborador');
    await admin.getByRole('button', { name: 'Criar colaborador' }).click();
    await admin.getByRole('heading', { name }).waitFor();
  }
  await shot(admin, '06-ficha-colaborador');
  await admin.goto(BASE + '/app/#/colaboradores');
  await admin.locator('.ruled li').nth(1).waitFor();
  await shot(admin, '07-lista-colaboradores');
  step('colaboradores criados');

  await admin.goto(BASE + '/app/#/onboarding/6');
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await admin.getByRole('heading', { name: /07 · Contratos/ }).waitFor();
  const sug7 = admin.getByRole('button', { name: /Adicionar sugestões/ });
  if (await sug7.isVisible()) { await sug7.click(); await admin.getByRole('heading', { name: /07 · Contratos/ }).waitFor(); }
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await admin.getByRole('heading', { name: /08 · Convites/ }).waitFor();
  // convites ligados às fichas
  for (const [label, role] of [['Gestora Sintética (001)', 'Gestor'], ['Colaborador Sintético (002)', null]] as const) {
    await admin.getByLabel('Ligar à ficha de colaborador').selectOption({ label });
    if (role) await admin.locator('label.pill', { hasText: new RegExp('^' + role + '$') }).click();
    await admin.getByRole('button', { name: 'Enviar convite' }).click();
    await toastSays(admin, /Convite criado/);
    await admin.getByRole('heading', { name: /08 · Convites/ }).waitFor();
  }
  await shot(admin, '08-onboarding-convites');
  await admin.getByRole('button', { name: 'Guardar e continuar' }).click();
  await admin.getByRole('heading', { name: /09 · Rever e activar/ }).waitFor();
  await shot(admin, '09-activar');
  await admin.getByRole('button', { name: 'Activar empresa' }).click();
  await admin.waitForTimeout(400); await handleReauth(admin);
  await admin.getByRole('heading', { name: 'A empresa está activa.' }).waitFor();
  step('empresa activada');

  // ---------- 3. Convites aceites ----------
  await processInvitations(db, FIELD_KEY, sender, BASE);
  const accept = async (email: string, name: string) => {
    const p = await newPage(browser, name, true);
    const token = mailbox.get(email); if (!token) throw new Error('convite não enviado para ' + email);
    await p.goto(`${BASE}/aceitar-convite#${token}`);
    if (name === 'colaborador') await shot(p, '10-aceitar-convite-telemovel');
    await p.getByLabel('Escolha uma palavra-passe').fill(PASS);
    await p.getByLabel('Repita a palavra-passe').fill(PASS);
    await p.getByRole('button', { name: 'Criar a minha conta' }).click();
    await toastSays(p, /Conta criada/);
    if (p.url().includes('#')) problems.push('o token do convite ficou no URL');
    await login(p, email);
    return p;
  };
  const manager = await accept('gestora@sintetico.test', 'gestora');
  const employee = await accept('colab@sintetico.test', 'colaborador');
  step('convites aceites');

  // ---------- 4. Pedido de férias (telemóvel) ----------
  await shot(employee, '11-inicio-colaborador-telemovel');
  await employee.getByRole('button', { name: 'Menu' }).click();
  await shot(employee, '12-menu-telemovel');
  await employee.getByRole('link', { name: 'As minhas férias' }).click();
  await employee.getByRole('link', { name: 'Pedir férias' }).first().click();
  const start = nextWeekday(1, 10);
  await employee.getByLabel('Primeiro dia', { exact: true }).fill(start);
  await employee.getByLabel('Primeiro dia', { exact: true }).dispatchEvent('change');
  await employee.getByLabel('Último dia', { exact: true }).fill(plus(start, 2));
  await employee.getByLabel('Último dia', { exact: true }).dispatchEvent('change');
  await employee.getByText('3 dia(s) úteis').waitFor();
  await shot(employee, '13-pedir-ferias-telemovel');
  await employee.getByRole('button', { name: 'Enviar pedido' }).click();
  await toastSays(employee, /Pedido enviado/);
  await employee.locator('.chip', { hasText: 'Pendente' }).waitFor();
  step('pedido de férias enviado');

  // ---------- 5. Aprovação ----------
  await manager.goto(BASE + '/app/#/aprovacoes');
  await manager.locator('.ruled li', { hasText: 'Colaborador Sintético' }).waitFor();
  await shot(manager, '14-aprovacoes-telemovel');
  await manager.getByRole('button', { name: 'Aprovar' }).click();
  await toastSays(manager, /Pedido aprovado/);
  await manager.goto(BASE + '/app/#/calendario?m=' + (new Date(start).getUTCMonth() - new Date().getUTCMonth() + 12 * (new Date(start).getUTCFullYear() - new Date().getUTCFullYear())));
  await manager.locator('.cal-row').first().waitFor();
  await shot(manager, '15-calendario-telemovel');
  await employee.goto(BASE + '/app/#/ferias'); await employee.reload();
  await employee.locator('.chip', { hasText: 'Aprovado' }).waitFor();
  step('pedido aprovado e visível ao colaborador');

  // ---------- 6. Painel e relatórios do Administrador ----------
  await admin.goto(BASE + '/app/#/');
  await admin.getByRole('heading', { name: /Olá, Ana/ }).waitFor();
  await shot(admin, '16-painel-admin');
  await admin.goto(BASE + '/app/#/relatorios');
  await admin.getByRole('button', { name: 'Ver resumo' }).click();
  await admin.getByText(/registo\(s\)/).waitFor();
  await admin.getByRole('button', { name: 'Exportar CSV' }).click();
  await handleReauth(admin);
  await admin.getByRole('button', { name: 'Descarregar' }).first().waitFor({ timeout: 15000 });
  await shot(admin, '17-relatorios');
  step('exportação pronta');

  // ---------- 8. Recrutamento: vaga → LinkedIn → candidatura pública (telemóvel) → scorecard → contratar ----------
  await admin.goto(BASE + '/app/#/recrutamento'); await admin.reload();
  await admin.getByLabel('Endereço público de carreiras').fill('sintetica');
  await admin.getByRole('button', { name: 'Activar página de carreiras' }).click();
  await toastSays(admin, /Página de carreiras configurada/);
  await admin.getByRole('button', { name: 'Nova vaga' }).click();
  await admin.getByLabel('Título').fill('Assistente Administrativo (sintético)');
  await admin.getByLabel('Local').fill('Maputo');
  await admin.getByLabel('Descrição').fill('Apoio administrativo e atendimento a clientes no escritório (vaga de demonstração).');
  const crit = admin.getByLabel('Critério');
  for (const [i, c] of ['Excel', 'Atendimento', 'Pontualidade'].entries()) await crit.nth(i).fill(c);
  await admin.getByRole('button', { name: '+ Pergunta' }).click();
  await admin.getByLabel('Pergunta de triagem').fill('Quando pode começar?');
  await shot(admin, '18-nova-vaga');
  await admin.getByRole('button', { name: 'Guardar rascunho' }).click();
  await toastSays(admin, /Vaga guardada/);
  await admin.getByRole('button', { name: 'Abrir vaga' }).click();
  await toastSays(admin, /Vaga aberta/);
  await admin.getByRole('link', { name: 'Publicar no LinkedIn' }).waitFor();
  const linkedinHref = await admin.getByRole('link', { name: 'Publicar no LinkedIn' }).getAttribute('href');
  if (!linkedinHref?.startsWith('https://www.linkedin.com/sharing/share-offsite/')) problems.push('link de partilha LinkedIn inválido: ' + linkedinHref);
  await shot(admin, '19-vaga-partilhar');
  const jobUrl = decodeURIComponent(linkedinHref!.split('url=')[1]!);
  step('vaga aberta e link do LinkedIn pronto');

  const cand = await newPage(browser, 'candidato', true);
  await cand.goto(jobUrl);
  await cand.getByRole('heading', { name: 'Assistente Administrativo (sintético)' }).waitFor();
  await cand.getByLabel('Nome completo').fill('Candidata Sintética');
  await cand.getByLabel('Email').fill('candidata@sintetico.test');
  await cand.getByLabel('Quando pode começar?').fill('Imediatamente');
  await cand.getByLabel(/CV \(PDF/).setInputFiles({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n') });
  await cand.getByLabel(/Perfil LinkedIn em PDF/).setInputFiles({ name: 'Profile.pdf', mimeType: 'application/pdf', buffer: makePdf(linkedinLines('pt'), { compress: true, cmap: true }) });
  await cand.getByRole('checkbox').check();
  await shot(cand, '20-candidatura-telemovel');
  await cand.waitForTimeout(3200);  // tempo mínimo de preenchimento (anti-robô)
  await cand.getByRole('button', { name: 'Enviar candidatura' }).click();
  await cand.getByRole('heading', { name: 'Obrigado!' }).waitFor();
  await shot(cand, '21-candidatura-enviada-telemovel');
  step('candidatura pública enviada com origem LinkedIn');

  await admin.reload();
  await admin.locator('.ruled li', { hasText: 'Candidata Sintética' }).getByText(/LinkedIn/).waitFor();
  await admin.getByRole('link', { name: /Candidata Sintética/ }).click();
  const liCard = admin.locator('.card', { hasText: 'Perfil LinkedIn (resumo)' });
  await liCard.getByText('Técnica Sénior de Contabilidade').waitFor();
  await liCard.getByRole('button', { name: 'Rever e confirmar' }).click();
  await liCard.getByLabel('Título').fill('Técnica de Contabilidade');
  await shot(admin, '22a-perfil-linkedin-rever');
  await liCard.getByRole('button', { name: 'Confirmar resumo' }).click();
  await toastSays(admin, /Resumo do LinkedIn confirmado/);
  await admin.locator('.card', { hasText: 'Perfil LinkedIn (resumo)' }).getByText(/Confirmado por/).waitFor();
  step('perfil LinkedIn (PDF) lido e confirmado pelo RH');
  const fs = admin.locator('fieldset.field');
  for (let i = 0; i < 3; i++) {
    await fs.nth(i).locator('label.pill', { hasText: String(3 + (i % 2)) }).click();
    await fs.nth(i).locator('textarea').fill(['Fez o exercício de Excel em 10 minutos.', 'Resolveu bem a simulação com cliente.', 'Chegou à hora marcada da entrevista.'][i]!);
  }
  await admin.getByRole('button', { name: 'Submeter avaliação' }).click();
  await toastSays(admin, /Avaliação guardada/);
  for (const to of ['Triagem', 'Entrevista', 'Proposta']) {
    await admin.getByLabel('Mudar para').selectOption({ label: to });
    await admin.getByRole('button', { name: 'Mudar fase' }).click();
    await toastSays(admin, /Fase actualizada/);
    await admin.reload();
  }
  await admin.goto(BASE + '/app/#/integracao'); await admin.reload();
  await admin.getByRole('button', { name: 'Criar modelo de exemplo 30-60-90' }).click();
  await toastSays(admin, /Modelo de exemplo criado/);
  await admin.goBack(); await admin.reload();
  await admin.getByLabel('N.º de colaborador').fill('S-900');
  await admin.getByLabel('Plano de integração').selectOption({ index: 1 });
  await admin.getByLabel('Supervisor do plano').selectOption({ label: 'Gestora Sintética' });
  await shot(admin, '22-candidatura-contratar');
  await admin.getByRole('button', { name: 'Criar ficha e contratar' }).click();
  await toastSays(admin, /plano de integração iniciado/);
  step('scorecard com evidência, fases e contratação');

  // ---------- 9. Integração "Dia 1": RH inicia plano → colaborador faz → supervisora confirma ----------
  await admin.goto(BASE + '/app/#/integracao'); await admin.reload();
  await admin.getByText('Iniciar plano de integração').click();
  await admin.getByLabel('Colaborador', { exact: true }).selectOption({ label: 'Colaborador Sintético (002)' });
  await admin.getByRole('button', { name: 'Iniciar plano' }).click();
  await toastSays(admin, /Plano iniciado/);
  await shot(admin, '23-plano-integracao-rh');
  await employee.goto(BASE + '/app/#/meu-plano'); await employee.reload();
  await employee.getByRole('heading', { name: 'O meu plano' }).waitFor();
  await shot(employee, '24-meu-plano-telemovel');
  const first = employee.locator('details.card', { hasText: 'Conhecer a equipa' });
  await first.getByRole('button', { name: 'Marcar como feita' }).click();
  await toastSays(employee, /Enviada ao supervisor/);
  const quiz = employee.locator('details.card', { hasText: 'Ler as regras internas' });
  await quiz.getByLabel('No TursiopsX, em "As minhas férias"').check();
  await quiz.locator('textarea').fill('Ao meu mentor ou à Gestora Sintética.');
  await quiz.getByRole('button', { name: 'Entregar teste' }).click();
  await toastSays(employee, /supervisor corrige/);
  step('colaborador marcou tarefa e entregou teste');
  await manager.goto(BASE + '/app/#/integracao'); await manager.reload();
  await manager.getByRole('link', { name: /Colaborador Sintético/ }).click();
  await manager.getByRole('button', { name: 'Confirmar' }).click();
  await toastSays(manager, /Tarefa confirmada/);
  await manager.reload();
  await manager.locator('label.pill', { hasText: /^Cumpre$/ }).first().click();
  await shot(manager, '25-corrigir-teste-telemovel');
  await manager.getByRole('button', { name: 'Guardar correcção' }).click();
  await toastSays(manager, /Corrigido: 100/);
  await employee.reload();
  await employee.locator('.chip', { hasText: 'Aprovado' }).first().waitFor();
  step('supervisora confirmou e corrigiu pela grelha');

  // ---------- 9b. Avaliação justa: ciclo → auto-avaliação → supervisora (com evidência) ----------
  await admin.goto(BASE + '/app/#/ciclos/novo'); await admin.reload();
  await admin.getByLabel('Nome', { exact: true }).fill('Ciclo sintético 2027');
  await admin.getByLabel('Início do período').fill('2027-01-01');
  await admin.getByLabel('Fim do período').fill('2027-06-30');
  for (const [i, [l, d]] of [['Qualidade', 'entregas sem erros que obriguem a refazer'], ['Prazos', 'cumpre os prazos acordados ou avisa antes'], ['Equipa', 'partilha informação e ajuda quando pedem']].entries()) {
    await admin.getByLabel('Critério').nth(i).fill(l); await admin.getByLabel('"Cumpre" quando…').nth(i).fill(d);
    if (i === 0) await admin.getByLabel('Peso (1–5)').nth(i).fill('2');
  }
  await admin.getByRole('button', { name: 'Criar rascunho' }).click();
  await toastSays(admin, /Ciclo criado/);
  await admin.getByText('Qualidade · peso 2').waitFor();
  await admin.getByLabel('Pessoa avaliada').selectOption({ label: 'Colaborador Sintético' });
  await admin.getByLabel('Revisor independente').selectOption({ label: 'Candidata Sintética' });
  await admin.getByRole('button', { name: 'Adicionar ao ciclo' }).click();
  await toastSays(admin, /Adicionado/);
  await admin.getByRole('button', { name: 'Abrir ciclo' }).click();
  await toastSays(admin, /Ciclo aberto/);
  await shot(admin, '26a-ciclo-avaliacao');
  for (const [pg, note] of [[employee, 4], [manager, 2]] as const) {
    await pg.goto(BASE + '/app/#/avaliacoes'); await pg.reload();
    await pg.locator('.ruled li', { hasText: 'Por fazer' }).first().locator('a').click();
    for (const c of ['Qualidade', 'Prazos', 'Equipa']) {
      const g = pg.getByRole('group', { name: c });
      await g.locator('label.pill', { hasText: c === 'Qualidade' ? new RegExp(`^${note} ·`) : /^3 ·/ }).click();
    }
    await pg.getByRole('button', { name: 'Submeter avaliação' }).click();
    await pg.getByText(/precisam de evidência.*: Qualidade\./).waitFor();
    await pg.getByRole('group', { name: 'Qualidade' }).locator('textarea').fill('Relatório de Março entregue com 2 erros corrigidos pela equipa (sintético).');
    if (pg === manager) await shot(pg, '26b-avaliar-com-evidencia-telemovel');
    await pg.getByRole('button', { name: 'Submeter avaliação' }).click();
    await pg.getByRole('button', { name: 'Submeter', exact: true }).click();
    await toastSays(pg, /Avaliação submetida/);
  }
  await employee.reload(); await employee.getByText('Submetidas: 2/3').waitFor();
  step('ciclo aberto; auto-avaliação e supervisora com evidência; independente pendente');

  // ---------- 10. Procedimento do colaborador → saída → passagem de testemunho → cessação ----------
  await employee.goto(BASE + '/app/#/procedimentos/novo'); await employee.reload();
  await employee.getByLabel('Título').fill('Arquivo de facturas (sintético)');
  const passos = employee.getByLabel(/^Passo \d/);
  for (const [i, t] of ['Abrir a pasta partilhada "Facturas"', 'Renomear o PDF com data e fornecedor', 'Mover para a pasta do mês'].entries()) await passos.nth(i).fill(t);
  await employee.getByLabel('Frequência').fill('Semanal, sexta-feira');
  await employee.getByRole('button', { name: 'Guardar' }).click();
  await toastSays(employee, /Procedimento guardado/);
  await shot(employee, '26-procedimento-telemovel');
  step('colaborador documentou um procedimento');
  await admin.goto(BASE + '/app/#/colaboradores'); await admin.reload();
  await admin.getByRole('link', { name: /Colaborador Sintético/ }).click();
  await admin.getByText('Saída', { exact: true }).click();
  await admin.getByLabel('Motivo').fill('Fim do contrato (sintético)');
  await admin.getByRole('button', { name: 'Registar' }).click();
  await toastSays(admin, /passagem de testemunho aberta/);
  const proc = admin.locator('.ruled li', { hasText: 'Arquivo de facturas' });
  await proc.getByLabel('Novo dono').selectOption({ label: 'Gestora Sintética' });
  await proc.getByLabel('Nota').fill('Revisto com o titular');
  await shot(admin, '27-passagem-testemunho');
  await proc.getByRole('button', { name: 'Aceitar passagem' }).click();
  await toastSays(admin, /Item concluído/);
  for (let i = 0; i < 3; i++) {
    await admin.locator('.ruled li').getByRole('button', { name: 'Marcar feito' }).first().click();
    await toastSays(admin, /Item concluído/);
  }
  await admin.getByRole('button', { name: 'Concluir passagem' }).click();
  await toastSays(admin, /Passagem concluída/);
  await admin.goto(BASE + '/app/#/colaboradores'); await admin.reload();
  await admin.getByRole('link', { name: /Colaborador Sintético/ }).click();
  await admin.getByLabel('Mudar para').selectOption('TERMINATED');
  await admin.getByLabel('Motivo').fill('Fim do contrato (sintético)');
  await admin.getByRole('button', { name: 'Registar' }).click();
  await toastSays(admin, /Estado actualizado/);
  step('passagem concluída e cessação registada');

  // ---------- 7. Segurança básica da página ----------
  const res = await admin.request.get(BASE + '/app/');
  const csp = res.headers()['content-security-policy'] ?? '';
  if (!csp.includes("script-src 'self'") || csp.includes('unsafe-inline')) problems.push('CSP da interface fraca: ' + csp);
  const traversal = await admin.request.get(BASE + '/app/..%2f..%2fpackage.json');
  if (traversal.status() === 200 && (await traversal.text()).includes('tursiopsx-essential')) problems.push('path traversal em /app/');
  step('CSP e ficheiros estáticos');
} catch (e) {
  failed = true;
  console.error('FALHOU:', (e as Error).message);
} finally {
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: join(SHOTS, 'zz-ultimo-' + Math.random().toString(36).slice(2, 6) + '.png') }).catch(() => {});
  await browser.close(); stopReports(); await app.close(); await db.end(); await dropDb(dbName);
}
if (problems.length) { failed = true; console.error('Problemas:\n- ' + problems.join('\n- ')); }
console.log(failed ? 'RESULTADO: FALHOU' : 'RESULTADO: OK', '· capturas em', SHOTS);
process.exit(failed ? 1 : 0);
