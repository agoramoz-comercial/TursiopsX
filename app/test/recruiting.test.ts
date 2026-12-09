import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, loginWithMfa, makeApp, PASS } from './setup.js';
import { eraseCandidatesJob } from '../src/jobs/expiry.js';
import { linkedinLines, makePdf } from './fixtures/pdf.js';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, mgr: Client, col: Client, anon: Client;
let jobId = '', mgrEmp = '';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0x90)]);
const CRITERIA = [
  { key: 'excel', label: 'Excel', weight: 2 }, { key: 'atendimento', label: 'Atendimento', weight: 3 }, { key: 'pontualidade', label: 'Pontualidade', weight: 1 },
];
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => { const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };
async function user(email: string, roles: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
/** Abre o formulário público e espera o tempo mínimo de preenchimento (simulado recuando o relógio do token). */
async function form(src = 'linkedin') {
  const r = await anon.req('GET', '/v1/public/jobs/alfa/assistente-administrativo');
  expect(r.status).toBe(200);
  return { formToken: r.body.formToken as string, src };
}
const apply = (body: Record<string, unknown>, ip?: string) => anon.req('POST', '/v1/public/jobs/alfa/assistente-administrativo/apply', body, ip ? { headers: { 'x-forwarded-for': ip } } : {});

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  const um = await user('gestor@alfa.example', ['manager']); mgr = await loginWithMfa(app, 'gestor@alfa.example');
  await user('colab@alfa.example', ['employee']); col = await loginWithMfa(app, 'colab@alfa.example');
  mgrEmp = (await hr.req('POST', '/v1/employees', { employeeNo: 'G-1', fullName: 'Gestora', hireDate: '2024-01-15', jobTitle: 'Chefe', contractType: 'Prazo certo', userId: um })).body.id;
  anon = new Client(app);
  // páginas públicas só para organizações activas (activação completa é testada em onboarding.test)
  await owner((c) => c.query("update tenant set status = 'ACTIVE'"));
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E6-A vagas', () => {
  it('cria vaga em rascunho; sem critérios ou sem endereço público não abre', async () => {
    const r = await hr.req('POST', '/v1/jobs', { title: 'Assistente Administrativo', contractType: 'Prazo certo', location: 'Maputo', description: 'Apoio administrativo ao escritório de Maputo.', hiringManagerEmployeeId: mgrEmp, questions: [{ key: 'disponibilidade', label: 'Quando pode começar?' }] });
    expect(r.status).toBe(201); expect(r.body.status).toBe('DRAFT'); jobId = r.body.id;
    expect((await hr.req('POST', `/v1/jobs/${jobId}/open`)).body.error).toBe('criteria_required');
    const v = (await hr.req('PATCH', `/v1/jobs/${jobId}`, { criteria: CRITERIA, version: 1 })).body.version;
    expect(v).toBe(2);
    expect((await hr.req('POST', `/v1/jobs/${jobId}/open`)).body.error).toBe('public_slug_required');
    expect((await hr.req('PUT', '/v1/recruiting/settings', { publicSlug: 'alfa', retentionDays: 90 })).status).toBe(200);
    expect((await A.c.req('PUT', '/v1/recruiting/settings', { publicSlug: 'alfa', retentionDays: 90 })).status).toBe(200); // mesma org
    const o = await hr.req('POST', `/v1/jobs/${jobId}/open`);
    expect(o.body.status).toBe('OPEN');
  });

  it('outra organização não pode usar o mesmo endereço; critérios ficam fixos depois de abrir', async () => {
    expect((await B.c.req('PUT', '/v1/recruiting/settings', { publicSlug: 'alfa', retentionDays: 90 })).body.error).toBe('slug_taken');
    const j = (await hr.req('GET', `/v1/jobs/${jobId}`)).body;
    expect((await hr.req('PATCH', `/v1/jobs/${jobId}`, { criteria: CRITERIA.slice(0, 3).reverse(), version: j.version })).body.error).toBe('criteria_locked');
  });

  it('partilha N1: link LinkedIn com origem, WhatsApp, email', async () => {
    const j = (await hr.req('GET', `/v1/jobs/${jobId}`)).body;
    expect(j.share.linkedin).toMatch(/^https:\/\/www\.linkedin\.com\/sharing\/share-offsite\/\?url=/);
    expect(decodeURIComponent(j.share.linkedin)).toContain('/carreiras/alfa/assistente-administrativo?src=linkedin');
    expect(j.share.whatsapp).toMatch(/^https:\/\/wa\.me\//);
  });

  it('colaborador sem permissão não vê vagas; outra organização recebe 404', async () => {
    expect((await col.req('GET', '/v1/jobs')).status).toBe(403);
    expect((await B.c.req('GET', `/v1/jobs/${jobId}`)).status).toBe(404);
  });
});

describe('E6-A candidatura pública', () => {
  let appId = '';
  it('página pública lista vagas abertas e devolve texto de consentimento', async () => {
    const l = await anon.req('GET', '/v1/public/jobs/alfa');
    expect(l.body.organization).toBe('Empresa Alfa Lda');
    expect(l.body.jobs.map((j: { slug: string }) => j.slug)).toEqual(['assistente-administrativo']);
    const d = await anon.req('GET', '/v1/public/jobs/alfa/assistente-administrativo');
    expect(d.body.consentText).toContain('90 dias');
    expect(d.body).not.toHaveProperty('criteria');
    expect((await anon.req('GET', '/v1/public/jobs/nao-existe')).status).toBe(404);
  });

  it('envio rápido demais ou com honeypot: mesma resposta, nada gravado', async () => {
    const f = await form();
    const r = await apply({ ...f, fullName: 'Robô', email: 'bot@x.example', consent: true });
    expect(r.status).toBe(202);
    const h = await apply({ ...f, fullName: 'Robô', email: 'bot2@x.example', consent: true, website: 'http://spam' });
    expect(h.status).toBe(202); expect(h.body.message).toBe(r.body.message);
    expect(await owner((c) => c.query('select count(*)::int n from candidate')).then((x) => x.rows[0].n)).toBe(0);
  });

  it('sem consentimento é recusado', async () => {
    const f = await form();
    const r = await apply({ ...f, fullName: 'Ana', email: 'ana@x.example', consent: false });
    expect(r.status).toBe(400);
  });

  it('candidatura válida regista origem linkedin; repetida não enumera', async () => {
    const f = await form();
    await new Promise((r) => setTimeout(r, 3100));
    const r = await apply({ ...f, fullName: 'Ana Machava', email: 'ana@x.example', phone: '+258841234567', answers: { disponibilidade: 'Imediata', extra: 'ignorada' }, consent: true });
    expect(r.status).toBe(202); expect(r.body.uploadToken).toBeTruthy();
    const again = await apply({ ...f, fullName: 'Outra', email: 'ana@x.example', consent: true });
    expect(again.status).toBe(202); expect(again.body.message).toBe(r.body.message);
    // CV: executável recusado, PDF aceite, segundo envio recusado
    const bad = await anon.req('POST', `/v1/public/uploads/${r.body.uploadToken}`, EXE, { headers: { 'x-file-name': 'cv.pdf' } });
    expect(bad.status).toBe(422);
    const ok = await anon.req('POST', `/v1/public/uploads/${r.body.uploadToken}`, PDF, { headers: { 'x-file-name': 'cv.pdf' } });
    expect(ok.status).toBe(202);
    expect((await anon.req('POST', `/v1/public/uploads/${r.body.uploadToken}`, PDF, { headers: { 'x-file-name': 'cv.pdf' } })).status).toBe(409);
    // token do repetido é um engodo: aceita sem gravar
    expect((await anon.req('POST', `/v1/public/uploads/${again.body.uploadToken}`, PDF, { headers: { 'x-file-name': 'cv.pdf' } })).status).toBe(202);
    const list = (await hr.req('GET', `/v1/jobs/${jobId}/applications`)).body.items;
    expect(list).toHaveLength(1); expect(list[0].source).toBe('linkedin'); expect(list[0].hasCv).toBe(true); expect(list[0].fullName).toBe('Ana Machava');
    appId = list[0].id;
    const j = (await hr.req('GET', `/v1/jobs/${jobId}`)).body;
    expect(j.bySource).toEqual({ linkedin: 1 });
  }, 10_000);

  it('CV fica fora da gestão de documentos e só sai por link assinado', async () => {
    expect((await hr.req('GET', '/v1/documents')).body.items).toHaveLength(0);
    expect((await hr.req('GET', '/v1/document-categories')).body.items.some((c: { name: string }) => c.name.includes('sistema'))).toBe(false);
    const l = await hr.req('POST', `/v1/applications/${appId}/cv-link`);
    expect(l.status).toBe(200);
    const f = await anon.req('GET', l.body.url);
    expect(f.status).toBe(200); expect(f.headers['content-type']).toBe('application/pdf');
  });

  it('scorecard exige evidência e todos os critérios; avançar exige scorecard', async () => {
    const d = (await hr.req('GET', `/v1/applications/${appId}`)).body;
    expect(d.answers).toEqual([{ key: 'disponibilidade', label: 'Quando pode começar?', answer: 'Imediata' }]);
    let v = (await hr.req('POST', `/v1/applications/${appId}/stage`, { to: 'SCREENING', version: d.version })).body.version;
    expect((await hr.req('POST', `/v1/applications/${appId}/stage`, { to: 'INTERVIEW', version: v })).body.error).toBe('scorecard_required');
    const noEv = await hr.req('PUT', `/v1/applications/${appId}/scorecard`, { scores: { excel: { score: 4, evidence: 'bom' } }, recommendation: 'advance' });
    expect(noEv.status).toBe(400);
    const partial = await hr.req('PUT', `/v1/applications/${appId}/scorecard`, { scores: { excel: { score: 4, evidence: 'Fez a prova de Excel em 12 min.' } }, recommendation: 'advance' });
    expect(partial.body.error).toBe('criteria_missing');
    const full = { excel: { score: 4, evidence: 'Fez a prova de Excel em 12 min.' }, atendimento: { score: 5, evidence: 'Simulação de cliente difícil resolvida.' }, pontualidade: { score: 3, evidence: 'Chegou à hora marcada da entrevista.' } };
    const s = await hr.req('PUT', `/v1/applications/${appId}/scorecard`, { scores: full, recommendation: 'advance' });
    expect(s.body.weighted).toBeCloseTo((4 * 2 + 5 * 3 + 3) / 6, 2);
    v = (await hr.req('POST', `/v1/applications/${appId}/stage`, { to: 'INTERVIEW', version: v })).body.version;
    expect(v).toBeGreaterThan(0);
  });

  it('avaliação independente: o gestor da vaga não vê notas dos outros antes de avaliar', async () => {
    const before = (await mgr.req('GET', `/v1/applications/${appId}`)).body;
    expect(before.scorecards).toBeNull();
    const row = (await mgr.req('GET', `/v1/jobs/${jobId}/applications`)).body.items[0];
    expect(row.avgScore).toBeNull();
    await mgr.req('PUT', `/v1/applications/${appId}/scorecard`, { recommendation: 'hold', scores: {
      excel: { score: 3, evidence: 'Conhece fórmulas básicas, não tabelas dinâmicas.' }, atendimento: { score: 4, evidence: 'Respondeu bem às perguntas de cenário.' }, pontualidade: { score: 3, evidence: 'Chegou à hora marcada.' } } });
    expect((await mgr.req('GET', `/v1/applications/${appId}`)).body.scorecards).toHaveLength(2);
    // gestor não muda fases nem contrata
    expect((await mgr.req('POST', `/v1/applications/${appId}/stage`, { to: 'OFFER', version: 1 })).status).toBe(403);
  });

  it('contratar cria ficha, vínculo e regista histórico', async () => {
    let d = (await hr.req('GET', `/v1/applications/${appId}`)).body;
    expect((await hr.req('POST', `/v1/applications/${appId}/hire`, { employeeNo: 'A-100', hireDate: '2026-01-05', version: d.version })).body.error).toBe('not_offer');
    await hr.req('POST', `/v1/applications/${appId}/stage`, { to: 'OFFER', version: d.version });
    d = (await hr.req('GET', `/v1/applications/${appId}`)).body;
    const h = await hr.req('POST', `/v1/applications/${appId}/hire`, { employeeNo: 'A-100', hireDate: '2026-01-05', version: d.version });
    expect(h.status).toBe(200); expect(h.body.employeeId).toBeTruthy();
    expect(h.body.inviteSkipped).toBe(true); // RH sem users.manage: convite pelo administrador
    const e = (await hr.req('GET', `/v1/employees/${h.body.employeeId}`)).body;
    expect(e.fullName ?? e.full_name).toBe('Ana Machava');
    d = (await hr.req('GET', `/v1/applications/${appId}`)).body;
    expect(d.stage).toBe('HIRED');
    expect(d.events.map((x: { kind: string }) => x.kind)).toEqual(['received', 'cv', 'stage', 'scorecard', 'stage', 'scorecard', 'stage', 'stage']);
    await expect(owner((c) => c.query('update application_event set note = $1', ['x']))).rejects.toThrow(/append-only/);
  });
});

describe('E6-A retenção e importação', () => {
  it('importação CSV (N2) cria candidaturas com origem import; erros por linha', async () => {
    const csv = 'First Name,Last Name,Email Address,Phone Number\nJoão,Mabunda,joao@x.example,+258 84 111 2222\nSem,Email,,\n';
    const r = await hr.req('POST', `/v1/jobs/${jobId}/candidate-imports`, { csv, candidatesInformed: true });
    expect(r.body.created).toBe(1); expect(r.body.errors).toHaveLength(1);
    expect((await hr.req('POST', `/v1/jobs/${jobId}/candidate-imports`, { csv })).status).toBe(400);
  });

  it('não seleccionados são apagados após o prazo, com CV; processos em curso ficam', async () => {
    const items = (await hr.req('GET', `/v1/jobs/${jobId}/applications`)).body.items;
    const joao = items.find((x: { fullName: string }) => x.fullName.startsWith('João'));
    await hr.req('POST', `/v1/applications/${joao.id}/stage`, { to: 'REJECTED', reason: 'Sem experiência exigida', version: joao.version });
    await owner((c) => c.query("update candidate set erase_after = current_date - 1"));
    const r = await eraseCandidatesJob(db);
    // João (rejeitado) e Ana (contratada: já é colaboradora) saem; a ficha de colaboradora fica
    expect(r.candidates).toBe(2); expect(r.documents).toBe(2); // CV aceite + ficheiro recusado
    expect(await owner((c) => c.query('select count(*)::int n from candidate')).then((x) => x.rows[0].n)).toBe(0);
    expect(await owner((c) => c.query("select count(*)::int n from document d join document_category k on k.id = d.category_id where k.system_key = 'candidate_cv'")).then((x) => x.rows[0].n)).toBe(0);
    expect(await owner((c) => c.query("select count(*)::int n from employee where employee_no = 'A-100'")).then((x) => x.rows[0].n)).toBe(1);
    const audit = await owner((c) => c.query("select diff from audit_event where action = 'candidate.erased_retention'"));
    expect(JSON.stringify(audit.rows)).not.toContain('João');
  });

  it('candidatura em curso não é apagada mesmo com prazo passado', async () => {
    const f = await form('whatsapp');
    await new Promise((r) => setTimeout(r, 3100));
    // limite por IP: o 6.º envio em 10 min a partir do mesmo endereço é recusado
    expect((await apply({ ...f, fullName: 'Rita Cossa', email: 'rita@x.example', consent: true })).status).toBe(429);
    expect((await apply({ ...f, fullName: 'Rita Cossa', email: 'rita@x.example', consent: true }, '10.0.0.9')).status).toBe(202);
    await owner((c) => c.query("update candidate set erase_after = current_date - 1"));
    expect((await eraseCandidatesJob(db)).candidates).toBe(0);
    const items = (await hr.req('GET', `/v1/jobs/${jobId}/applications`)).body.items;
    expect(items.find((x: { fullName: string }) => x.fullName === 'Rita Cossa').source).toBe('whatsapp');
  }, 10_000);

  it('E7: PDF do perfil LinkedIn — anexo, leitura, confirmação pelo RH, eliminação', async () => {
    const f = await form();
    await new Promise((r) => setTimeout(r, 3100));
    const r = await apply({ ...f, fullName: 'Ana Sintética Exemplo', email: 'ana.li@x.example', consent: true }, '10.0.0.20');
    expect(r.status).toBe(202); expect(r.body.linkedinUploadToken).toBeTruthy();
    const LI = makePdf(linkedinLines('pt'), { compress: true, cmap: true });
    const up = (tok: string, body: Buffer, name: string) => anon.req('POST', `/v1/public/uploads/${tok}`, body, { headers: { 'x-file-name': name, 'x-forwarded-for': '10.0.0.20' } });
    expect((await up(r.body.linkedinUploadToken, LI, 'perfil.docx')).status).toBe(422); // só PDF
    expect((await up(r.body.linkedinUploadToken, LI, 'Profile.pdf')).status).toBe(202);
    expect((await up(r.body.linkedinUploadToken, LI, 'Profile.pdf')).status).toBe(409);
    expect((await up(r.body.uploadToken, LI, 'cv.pdf')).status).toBe(202); // mesmo PDF como CV: reutilizado, não é "duplicado"
    const items = (await hr.req('GET', `/v1/jobs/${jobId}/applications`)).body.items;
    const it1 = items.find((x: { fullName: string }) => x.fullName === 'Ana Sintética Exemplo');
    expect(it1.linkedin).toBe('parsed'); expect(it1.hasCv).toBe(true);
    let a = (await hr.req('GET', `/v1/applications/${it1.id}`)).body;
    expect(a.linkedin.status).toBe('PARSED'); expect(a.linkedin.confirmedAt).toBeNull();
    expect(a.linkedin.profile.experience).toHaveLength(3); expect(a.linkedin.profile.education[0].school).toBe('Universidade Sintética');
    expect(await owner((c) => c.query('select count(distinct d.id)::int n from application a join document d on d.id in (a.cv_document_id, a.linkedin_document_id) where a.id = $1', [it1.id])).then((x) => x.rows[0].n)).toBe(1);
    // confirmar: sem permissão 403; versão antiga 409; RH corrige e confirma
    const fixed = { ...a.linkedin.profile, headline: 'Técnica de Contabilidade' };
    expect((await col.req('PUT', `/v1/applications/${it1.id}/linkedin`, { profile: fixed, version: a.version })).status).toBe(403);
    expect((await hr.req('PUT', `/v1/applications/${it1.id}/linkedin`, { profile: { ...fixed, extra: 1 }, version: a.version })).status).toBe(400);
    expect((await hr.req('PUT', `/v1/applications/${it1.id}/linkedin`, { profile: fixed, version: a.version - 1 })).status).toBe(409);
    expect((await hr.req('PUT', `/v1/applications/${it1.id}/linkedin`, { profile: fixed, version: a.version })).status).toBe(200);
    a = (await hr.req('GET', `/v1/applications/${it1.id}`)).body;
    expect(a.linkedin.confirmedAt).toBeTruthy(); expect(a.linkedin.confirmedBy).toBeTruthy(); expect(a.linkedin.profile.headline).toBe('Técnica de Contabilidade');
    expect(a.events.some((e: { note: string }) => /confirmado/.test(e.note ?? ''))).toBe(true);
    const l = await hr.req('POST', `/v1/applications/${it1.id}/linkedin-link`);
    expect(l.status).toBe(200); expect((await anon.req('GET', l.body.url)).headers['content-type']).toBe('application/pdf');
    expect((await B.c.req('POST', `/v1/applications/${it1.id}/linkedin-link`)).status).toBe(404);

    // PDF que não é do LinkedIn: fica como anexo, sem resumo
    const f2 = await form();
    await new Promise((res) => setTimeout(res, 3100));
    const r2 = await apply({ ...f2, fullName: 'Bento Sintético', email: 'bento.li@x.example', consent: true }, '10.0.0.21');
    expect((await up(r2.body.linkedinUploadToken, makePdf([{ text: 'Curriculum de Bento', size: 18 }, { text: 'Experiência variada', size: 11 }]), 'b.pdf')).status).toBe(202);
    const b = (await hr.req('GET', `/v1/applications/${(await hr.req('GET', `/v1/jobs/${jobId}/applications`)).body.items.find((x: { fullName: string }) => x.fullName === 'Bento Sintético').id}`)).body;
    expect(b.linkedin).toMatchObject({ status: 'UNRECOGNIZED', profile: null });
    expect((await hr.req('PUT', `/v1/applications/${b.id}/linkedin`, { profile: fixed, version: b.version })).status).toBe(409);

    // eliminação do candidato apaga também o PDF do LinkedIn
    for (const x of [a, b]) expect((await hr.req('POST', `/v1/applications/${x.id}/stage`, { to: 'REJECTED', reason: 'Teste E7', version: (await hr.req('GET', `/v1/applications/${x.id}`)).body.version })).status).toBe(200);
    await owner((c) => c.query("update candidate set erase_after = current_date - 1 where email in ('ana.li@x.example','bento.li@x.example')"));
    expect((await eraseCandidatesJob(db)).documents).toBe(2);
  }, 20_000);

  it('vaga fechada sai da página pública', async () => {
    expect((await hr.req('POST', `/v1/jobs/${jobId}/close`)).body.status).toBe('CLOSED');
    expect((await anon.req('GET', '/v1/public/jobs/alfa')).body.jobs).toHaveLength(0);
    expect((await anon.req('GET', '/v1/public/jobs/alfa/assistente-administrativo')).status).toBe(404);
  });
});
