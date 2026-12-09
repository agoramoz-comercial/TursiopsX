import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, login, loginWithMfa, makeApp, PASS, STORE_DIR } from './setup.js';
import { detect, safeName } from '../src/files/detect.js';
import { LinkSigner } from '../src/files/links.js';
import { runExpiryAlerts } from '../src/jobs/expiry.js';
import { addDays } from '../src/time/workdays.js';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, mgr: Client, col: Client, med: Client;
const E: Record<string, string> = {}; const C: Record<string, string> = {};
const today = new Date().toISOString().slice(0, 10);

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PDF2 = Buffer.from('%PDF-1.4\n% versão 2 do contrato\n%%EOF\n');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0x90)]);
const PDF_JS = Buffer.from('%PDF-1.4\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\n%%EOF');
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const zip = (...names: string[]) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(names.join('\0'))]);
const DOCX = zip('[Content_Types].xml', 'word/document.xml');
const DOCM = zip('[Content_Types].xml', 'word/document.xml', 'word/vbaProject.bin');
const ZIP = zip('payload/evil.js');

const up = (c: Client, buf: Buffer, q: Record<string, string | undefined>) =>
  c.req('POST', '/v1/documents?' + new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => e[1] !== undefined)), buf);
async function user(email: string, roles: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
  if (r.status !== 201) throw new Error(`create ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id as string;
}
async function emp(no: string, name: string, extra: Record<string, unknown>) {
  const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  await user('med@alfa.example', ['hr', 'hr_medical']); med = await loginWithMfa(app, 'med@alfa.example');
  const um = await user('gestor@alfa.example', ['manager']), uc = await user('colab@alfa.example', ['employee']);
  E.mgr = await emp('D-1', 'Gestor', { userId: um });
  E.col = await emp('D-2', 'Colaboradora', { managerEmployeeId: E.mgr, userId: uc });
  E.other = await emp('D-3', 'Outra Pessoa', {});
  mgr = await login(app, 'gestor@alfa.example'); col = await login(app, 'colab@alfa.example');
  for (const c of (await hr.req('GET', '/v1/document-categories')).body.items) C[c.name] = c.id;
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E3-1 pipeline de ficheiros', () => {
  it('detecção pelo conteúdo', () => {
    expect([detect(PDF), detect(PNG), detect(DOCX), detect(EXE), detect(ZIP)]).toEqual(['pdf', 'png', 'docx', null, null]);
    expect(safeName('../../etc/passwd\u0000.pdf')).toBe('passwd.pdf');
  });
  it('PDF válido: disponível, com SHA-256 e tipo detectado', async () => {
    const r = await up(hr, PDF, { categoryId: C['Contrato de trabalho'], employeeId: E.col, fileName: 'contrato.pdf', published: 'true' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'AVAILABLE', mime: 'application/pdf' });
    expect(r.body.sha256).toMatch(/^[a-f0-9]{64}$/);
    E.doc = r.body.id;
  });
  it.each([
    ['.exe renomeado para .pdf', EXE, 'fatura.pdf', /não corresponde a nenhum tipo/],
    ['PDF com JavaScript', PDF_JS, 'x.pdf', /conteúdo activo/],
    ['assinatura EICAR', Buffer.concat([Buffer.from('%PDF-1.4\n'), EICAR]), 'x.pdf', /malware/],
    ['DOCX com macros', DOCM, 'x.docx', /macros/],
    ['PNG com extensão .pdf', PNG, 'foto.pdf', /assinatura de png/],
    ['extensão não permitida', PDF, 'script.html', /Tipo não permitido/],
    ['ZIP genérico como .docx', ZIP, 'x.docx', /não corresponde/],
  ])('rejeita: %s (422, registado, ficheiro apagado)', async (_n, buf, name, msg) => {
    const r = await up(hr, buf as Buffer, { categoryId: C['Certificado / formação'], employeeId: E.col, fileName: name as string });
    expect(r.status).toBe(422); expect(r.body.message).toMatch(msg as RegExp);
    expect((await hr.req('GET', `/v1/documents/${r.body.id}`)).body.status).toBe('REJECTED');
  });
  it('quarentena fica vazia; só ficheiros aprovados estão no armazenamento privado', () => {
    const q = (() => { try { return readdirSync(join(STORE_DIR, 'quarantine')); } catch { return []; } })();
    expect(q).toHaveLength(0);
    expect(readdirSync(join(STORE_DIR, 'private')).length).toBeGreaterThan(0);
  });
  it('duplicado na mesma categoria é recusado', async () => {
    const r = await up(hr, PDF, { categoryId: C['Contrato de trabalho'], employeeId: E.col, fileName: 'copia.pdf' });
    expect(r.body.message).toMatch(/duplicado/);
  });
  it('limites: vazio, tipo de conteúdo errado, sem CSRF', async () => {
    expect((await up(hr, Buffer.alloc(0), { categoryId: C['Certificado / formação'], fileName: 'a.pdf' })).status).toBe(400);
    expect((await hr.req('POST', '/v1/documents?categoryId=' + C['Certificado / formação'] + '&fileName=a.pdf', { x: 1 })).status).toBe(415);
    expect((await hr.req('POST', '/v1/documents?fileName=a.pdf', PDF, { csrf: false })).status).toBe(403);
  });
  it('ficheiro acima de 10 MB -> 413', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 10, 0x20)]);
    expect((await up(hr, big, { categoryId: C['Certificado / formação'], fileName: 'big.pdf' })).status).toBe(413);
  });
});

describe('E3-2 categorias e visibilidade', () => {
  it('confidencial não pode ser visível ao gestor', async () => {
    expect((await hr.req('POST', '/v1/document-categories', { name: 'Avaliação', classification: 'confidential', managerCanView: true })).status).toBe(400);
  });
  it('colaborador carrega o próprio documento em categoria permitida, não noutras nem para outros', async () => {
    expect((await up(col, PNG, { categoryId: C['Certificado / formação'], employeeId: E.col, fileName: 'certificado.png' })).status).toBe(201);
    expect((await up(col, DOCX, { categoryId: C['Contrato de trabalho'], employeeId: E.col, fileName: 'c.docx' })).status).toBe(403);
    expect((await up(col, DOCX, { categoryId: C['Certificado / formação'], employeeId: E.other, fileName: 'c.docx' })).status).toBe(403);
  });
  it('gestor vê certificados (interno) da equipa, mas não o contrato (confidencial) — que para ele não existe', async () => {
    const list = (await mgr.req('GET', `/v1/documents?employeeId=${E.col}`)).body.items.map((d: { category: string }) => d.category);
    expect(list).toEqual(['Certificado / formação']);
    expect((await mgr.req('GET', `/v1/documents/${E.doc}`)).status).toBe(404);
  });
  it('atestado (altamente restrito): RH comum não vê; RH saúde vê; o próprio vê', async () => {
    const r = await up(col, PDF2, { categoryId: C['Atestado médico'], employeeId: E.col, fileName: 'atestado.pdf' });
    expect(r.status).toBe(201);
    expect((await hr.req('GET', `/v1/documents/${r.body.id}`)).status).toBe(404);
    expect((await med.req('GET', `/v1/documents/${r.body.id}`)).status).toBe(200);
    expect((await col.req('GET', `/v1/documents/${r.body.id}`)).status).toBe(200);
  });
  it('documento não publicado não aparece ao colaborador', async () => {
    const r = await up(hr, DOCX, { categoryId: C['Documento de identificação'], employeeId: E.col, fileName: 'bi.docx' });
    expect((await col.req('GET', `/v1/documents/${r.body.id}`)).status).toBe(404);
  });
  it('outra empresa: 404', async () => {
    expect((await B.c.req('GET', `/v1/documents/${E.doc}`)).status).toBe(404);
    expect((await B.c.req('POST', `/v1/documents/${E.doc}/link`, {})).status).toBe(404);
  });
});

describe('E3-5 URLs assinadas temporárias', () => {
  let url: string;
  it('link emitido só a quem pode ver; descarrega como anexo, com cabeçalhos isolados', async () => {
    expect((await mgr.req('POST', `/v1/documents/${E.doc}/link`, {})).status).toBe(404);
    const l = await col.req('POST', `/v1/documents/${E.doc}/link`, {});
    expect(l.body.expiresInSeconds).toBe(300); url = l.body.url;
    const f = await new Client(app).req('GET', url);
    expect(f.status).toBe(200);
    expect(Buffer.compare(f.raw, PDF)).toBe(0);
    expect(f.headers['content-disposition']).toMatch(/^attachment; filename="contrato.pdf"/);
    expect(f.headers['content-security-policy']).toMatch(/sandbox/);
    expect(f.headers['x-content-type-options']).toBe('nosniff');
  });
  it('token adulterado ou expirado -> 404', async () => {
    const [body, sig] = url.split('/').pop()!.split('.');
    expect((await new Client(app).req('GET', `/v1/files/${body}.${sig!.slice(0, -2)}xx`)).status).toBe(404);
    const s = new LinkSigner(Buffer.alloc(32, 7).toString('base64'));
    const old = s.sign({ d: E.doc!, t: A.tenantId, u: A.userId, disp: 'attachment' }, Date.now() - 10 * 60_000);
    expect((await new Client(app).req('GET', `/v1/files/${old}`)).status).toBe(404);
  });
  it('utilizador desactivado: link deixa de funcionar', async () => {
    const tmpUser = await user('temp@alfa.example', ['hr']);
    const t = await loginWithMfa(app, 'temp@alfa.example');
    const l = (await t.req('POST', `/v1/documents/${E.doc}/link`, {})).body.url;
    await A.c.req('POST', '/v1/auth/reauth', { password: PASS });
    await A.c.req('POST', `/v1/users/${tmpUser}/disable`);
    expect((await new Client(app).req('GET', l)).status).toBe(404);
  });
  it('emissão de link fica auditada', async () => {
    const acts = (await A.c.req('GET', '/v1/audit?limit=200')).body.items.map((a: { action: string }) => a.action);
    expect(acts).toEqual(expect.arrayContaining(['document.uploaded', 'document.rejected', 'document.link_issued']));
  });
});

describe('E3-1 substituição', () => {
  it('nova versão marca a anterior como substituída e liga-as', async () => {
    const r = await hr.req('POST', `/v1/documents/${E.doc}/replace?fileName=contrato-v2.pdf&published=true`, PDF2);
    expect(r.status).toBe(201);
    expect((await hr.req('GET', `/v1/documents/${E.doc}`)).body.status).toBe('REPLACED');
    expect((await hr.req('GET', `/v1/documents/${r.body.id}`)).body.replacesId).toBe(E.doc);
    E.doc2 = r.body.id;
  });
});

describe('E3-3 contratos versionados', () => {
  let k1: string;
  it('valida termos por tipo', async () => {
    expect((await hr.req('POST', '/v1/contracts', { employeeId: E.col, contractType: 'Prazo certo', startDate: '2025-01-01' })).status).toBe(400);
    expect((await hr.req('POST', '/v1/contracts', { employeeId: E.col, contractType: 'Prazo indeterminado', startDate: '2025-01-01', endDate: '2026-01-01' })).status).toBe(400);
    expect((await hr.req('POST', '/v1/contracts', { employeeId: E.col, contractType: 'Prazo certo', startDate: '2025-01-01', endDate: '2025-12-31', documentId: E.doc })).body.error).toBe('invalid_document');
  });
  it('rascunho → activo; segundo activo para a mesma pessoa é recusado', async () => {
    const d = await hr.req('POST', '/v1/contracts', { employeeId: E.col, contractType: 'Prazo certo', startDate: '2025-01-01', endDate: addDays(today, 25), documentId: E.doc2, published: true });
    k1 = d.body.id;
    expect((await col.req('GET', `/v1/contracts/${k1}`)).status).toBe(404); // rascunho não é visível ao colaborador
    expect((await hr.req('POST', `/v1/contracts/${k1}/activate`, { version: 1 })).body.status).toBe('ACTIVE');
    const d2 = await hr.req('POST', '/v1/contracts', { employeeId: E.col, contractType: 'Prazo indeterminado', startDate: '2026-01-01' });
    expect((await hr.req('POST', `/v1/contracts/${d2.body.id}/activate`, { version: 1 })).body.error).toBe('already_active');
  });
  it('contrato activo não é editável (API e BD)', async () => {
    expect((await hr.req('PATCH', `/v1/contracts/${k1}`, { contractType: 'Prazo certo', startDate: '2025-01-01', endDate: '2030-01-01', version: 2 })).body.error).toBe('immutable');
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    await expect(a.query("update contract set end_date = '2030-01-01' where id = $1", [k1])).rejects.toThrow(/immutable/);
    await expect(a.query('delete from contract where id = $1', [k1])).rejects.toThrow(/never deleted/);
    await a.end();
  });
  it('nova versão exige motivo, preserva a anterior e forma cadeia', async () => {
    expect((await hr.req('POST', `/v1/contracts/${k1}/versions`, { contractType: 'Prazo certo', startDate: addDays(today, 26), endDate: addDays(today, 400), version: 2 })).status).toBe(400);
    const v = await hr.req('POST', `/v1/contracts/${k1}/versions`, { contractType: 'Prazo certo', startDate: addDays(today, 26), endDate: addDays(today, 400), reason: 'Renovação por 1 ano', published: true, version: 2 });
    expect(v.body).toMatchObject({ versionNo: 2, priorVersionId: k1 });
    expect((await hr.req('GET', `/v1/contracts/${k1}`)).body.status).toBe('SUPERSEDED');
    const h = (await col.req('GET', `/v1/contracts/${v.body.id}/history`)).body.items;
    expect(h.map((x: { versionNo: number; status: string }) => [x.versionNo, x.status])).toEqual([[1, 'SUPERSEDED'], [2, 'ACTIVE']]);
    expect(h[1].changeReason).toBe('Renovação por 1 ano');
    E.k2 = v.body.id;
  });
  it('colaborador vê só os próprios contratos publicados; gestor não vê contratos', async () => {
    expect((await col.req('GET', '/v1/contracts')).body.items.every((k: { employeeId: string }) => k.employeeId === E.col)).toBe(true);
    expect((await mgr.req('GET', `/v1/contracts/${E.k2}`)).status).toBe(404);
    expect((await mgr.req('POST', '/v1/contracts', { employeeId: E.col, contractType: 'Prazo indeterminado', startDate: '2026-01-01' })).status).toBe(403);
  });
});

describe('E3-4 alertas de expiração', () => {
  let short: string;
  beforeAll(async () => {
    const d = await hr.req('POST', '/v1/contracts', { employeeId: E.other, contractType: 'Prazo certo', startDate: '2024-01-01', endDate: addDays(today, 25) });
    await hr.req('POST', `/v1/contracts/${d.body.id}/activate`, { version: 1 }); short = d.body.id;
  });
  it('lista "a terminar" com dias e indicador', async () => {
    const it = (await hr.req('GET', '/v1/contracts?expiringWithinDays=30')).body.items.find((k: { id: string }) => k.id === short);
    expect(it).toMatchObject({ daysToEnd: 25, expiring: true });
  });
  it('job envia um alerta por limiar (idempotente) e ao gestor também', async () => {
    const r1 = await runExpiryAlerts(db, today);
    const r2 = await runExpiryAlerts(db, today);
    expect(r1.alerts).toBeGreaterThanOrEqual(1); expect(r2.alerts).toBe(0);
    const t = (await hr.req('GET', '/v1/notifications')).body.items.map((n: { title: string }) => n.title);
    expect(t).toContain('Contrato termina em 25 dia(s)');
    // passa o limiar de 7 dias: novo alerta
    const r3 = await runExpiryAlerts(db, addDays(today, 20));
    expect(r3.alerts).toBeGreaterThanOrEqual(1);
  });
  it('limiares configuráveis', async () => {
    expect((await hr.req('PUT', '/v1/settings/alerts', { contractAlertDays: [7, 120, 45, 120] })).body.contractAlertDays).toEqual([120, 45, 7]);
  });
  it('fim ultrapassado → EXPIRED (sistema, auditado)', async () => {
    const r = await runExpiryAlerts(db, addDays(today, 30));
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect((await hr.req('GET', `/v1/contracts/${short}`)).body.status).toBe('EXPIRED');
    const acts = (await A.c.req('GET', '/v1/audit?limit=200')).body.items;
    expect(acts.find((a: { action: string }) => a.action === 'contract.expired').actor_type).toBe('system');
    expect((await A.c.req('GET', '/v1/audit/verify')).body.ok).toBe(true);
  });
  it('alertas de outra empresa não se misturam', async () => {
    expect((await B.c.req('GET', '/v1/notifications')).body.items).toHaveLength(0);
  });
});
