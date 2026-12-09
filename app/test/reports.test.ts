import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, login, loginWithMfa, makeApp, PASS, STORE_DIR } from './setup.js';
import { cell, processReports, toCsv } from '../src/reports/build.js';
import { LocalStore } from '../src/files/store.js';

let db: Db, dbName: string, app: FastifyInstance;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, med: Client, mgr: Client, col: Client;
const E: Record<string, string> = {}, CAT: Record<string, string> = {};
const store = new LocalStore(STORE_DIR);
const drain = () => processReports(db, store);
let k = 0; const idem = (key?: string) => ({ headers: { 'idempotency-key': key ?? 'rep-key-' + (++k) + '-' + Date.now() } });
const thisYear = new Date().getUTCFullYear();
const csvText = (raw: Buffer) => raw.toString('utf8');

async function user(email: string, roles: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
  if (r.status !== 201) throw new Error(`create ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id as string;
}
async function emp(no: string, name: string, extra: Record<string, unknown>) {
  const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
async function exportCsv(c: Client, body: Record<string, unknown>) {
  const r = await c.req('POST', '/v1/reports/exports', body, idem());
  if (r.status !== 202) throw new Error(JSON.stringify(r.body));
  await drain();
  const st = await c.req('GET', `/v1/reports/exports/${r.body.id}`);
  const l = await c.req('POST', `/v1/reports/exports/${r.body.id}/link`, {});
  const f = await new Client(app).req('GET', l.body.url);
  return { id: r.body.id as string, status: st.body, file: f, csv: csvText(f.raw) };
}

beforeAll(async () => {
  ({ db, dbName } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  await user('med@alfa.example', ['hr', 'hr_medical']); med = await loginWithMfa(app, 'med@alfa.example');
  const um = await user('gestor@alfa.example', ['manager']), uc = await user('colab@alfa.example', ['employee']);
  E.mgr = await emp('R-1', 'Gestora Ana', { userId: um });
  E.col = await emp('R-2', '=HYPERLINK("http://x")', { managerEmployeeId: E.mgr, userId: uc, nuit: '400111222' });
  E.other = await emp('R-3', 'Outra Pessoa', {});
  mgr = await loginWithMfa(app, 'gestor@alfa.example'); col = await login(app, 'colab@alfa.example');
  for (const c of (await hr.req('GET', '/v1/absence-categories')).body.items) CAT[c.name] = c.id;
  const today = new Date().toISOString().slice(0, 10);
  const mk = async (e: string, cat: string) => { const r = await hr.req('POST', '/v1/absences', { employeeId: e, categoryId: CAT[cat], startDate: today, endDate: today }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); };
  await mk(E.col!, 'Doença'); await mk(E.other!, 'Assistência familiar'); await mk(E.mgr!, 'Justificada');
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('utilitários CSV', () => {
  it('neutraliza fórmulas e escapa aspas; BOM e separador ;', () => {
    expect(cell('=1+1')).toBe(`"'=1+1"`); expect(cell('+258')).toBe(`"'+258"`); expect(cell('-x')).toBe(`"'-x"`); expect(cell('@SUM')).toBe(`"'@SUM"`);
    expect(cell('a"b')).toBe('"a""b"');
    const b = toCsv(['A', 'B'], [[1, null]]).toString('utf8');
    expect(b.startsWith('﻿"A";"B"\r\n"1";""')).toBe(true);
  });
});

describe('E4-3 exportação assíncrona', () => {
  it('exige Idempotency-Key, devolve 202 em fila e não duplica', async () => {
    expect((await hr.req('POST', '/v1/reports/exports', { type: 'employees' })).body.error).toBe('idempotency_key_required');
    const h = idem('same-key-123456');
    const a = await hr.req('POST', '/v1/reports/exports', { type: 'employees' }, h);
    expect(a.status).toBe(202); expect(a.body.status).toBe('QUEUED');
    const b = await hr.req('POST', '/v1/reports/exports', { type: 'employees' }, h);
    expect(b.body.replayed).toBe(true); expect(b.body.id).toBe(a.body.id);
    expect((await hr.req('POST', `/v1/reports/exports/${a.body.id}/link`, {})).body.error).toBe('not_ready');
  });
  it('colaboradores: CSV sem dados sensíveis e com fórmulas neutralizadas', async () => {
    const r = await exportCsv(hr, { type: 'employees' });
    expect(r.status.status).toBe('READY'); expect(r.status.rowCount).toBe(3); expect(r.status.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(r.file.status).toBe(200);
    expect(r.file.headers['content-type']).toMatch(/text\/csv/);
    expect(r.file.headers['content-disposition']).toMatch(/attachment; filename="tursiopsx-employees-/);
    expect(r.file.headers['cache-control']).toBe('private, no-store');
    expect(r.csv).not.toContain('400111222');
    expect(r.csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(r.csv).not.toMatch(/NUIT/i);
  });
  it('ausências: categorias não internas aparecem como "Ausência" para RH sem perfil clínico', async () => {
    const r = await exportCsv(hr, { type: 'absences' });
    expect(r.csv).not.toContain('Doença');
    expect(r.csv).toContain('Assistência familiar');   // RH tem absence.read_confidential
    expect(r.csv).toContain('Justificada');
    expect(r.csv).toContain('"Ausência"');
  });
  it('perfil clínico vê a categoria altamente restrita (nunca o justificativo)', async () => {
    const r = await exportCsv(med, { type: 'absences' });
    expect(r.csv).toContain('Doença');
  });
  it('gestor: escopo congelado na equipa', async () => {
    const r = await exportCsv(mgr, { type: 'employees' });
    expect(r.status.scope).toBe('team');
    expect(r.csv).toContain('R-2'); expect(r.csv).not.toContain('R-3'); expect(r.csv).not.toContain('R-1');
    const a = await exportCsv(mgr, { type: 'absences' });
    expect(a.csv).not.toContain('Doença'); expect(a.csv).not.toContain('Outra Pessoa');
  });
  it('colaborador sem report.export não exporta', async () => {
    expect((await col.req('POST', '/v1/reports/exports', { type: 'employees' }, idem())).status).toBe(403);
  });
  it('só quem pediu vê a exportação; outra organização → 404 + evento de segurança', async () => {
    const r = await hr.req('POST', '/v1/reports/exports', { type: 'contracts' }, idem());
    await drain();
    expect((await A.c.req('GET', `/v1/reports/exports/${r.body.id}`)).status).toBe(404);
    expect((await B.c.req('GET', `/v1/reports/exports/${r.body.id}`)).status).toBe(404);
    expect((await B.c.req('POST', `/v1/reports/exports/${r.body.id}/link`, {})).status).toBe(404);
  });
  it('link adulterado ou de documento não abre exportação', async () => {
    const r = await exportCsv(hr, { type: 'leave', from: `${thisYear}-01-01`, to: `${thisYear}-12-31` });
    const l = (await hr.req('POST', `/v1/reports/exports/${r.id}/link`, {})).body.url as string;
    expect((await new Client(app).req('GET', l.slice(0, -2) + 'xx')).status).toBe(404);
    expect((await new Client(app).req('GET', l.replace('/v1/report-files/', '/v1/files/'))).status).toBe(404);
  });
  it('período inválido é rejeitado', async () => {
    expect((await hr.req('POST', '/v1/reports/exports', { type: 'leave', from: '2026-12-31', to: '2026-01-01' }, idem())).status).toBe(400);
  });
  it('pedido, geração e download ficam auditados', async () => {
    const acts = (await A.c.req('GET', '/v1/audit?limit=200')).body.items.map((a: { action: string }) => a.action);
    expect(acts).toEqual(expect.arrayContaining(['report.requested', 'report.generated', 'report.link_issued', 'report.downloaded']));
  });
  it('expiração: ficheiros com mais de 24 h são apagados', async () => {
    const r = await exportCsv(hr, { type: 'employees' });
    const pg = (await import('pg')).default;
    const own = new pg.Client({ connectionString: (process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5433/postgres').replace(/\/[^/]*$/, '/' + dbName) });
    await own.connect();
    const key = (await own.query("update report_export set expires_at = now() - interval '1 minute' where id = $1 returning storage_key", [r.id])).rows[0].storage_key;
    await own.end();
    expect((await hr.req('GET', `/v1/reports/exports/${r.id}`)).body.status).toBe('EXPIRED');
    const out = await drain();
    expect(out.expired).toBeGreaterThanOrEqual(1);
    expect(await store.get('private', key)).toBeNull();
    expect((await hr.req('POST', `/v1/reports/exports/${r.id}/link`, {})).body.error).toBe('not_ready');
  });
  it('resumo síncrono com estado vazio', async () => {
    const s = (await hr.req('GET', '/v1/reports/absences/summary')).body;
    expect(s.total).toBe(3); expect(s.emptyState).toBeNull();
    const e = (await hr.req('GET', '/v1/reports/leave/summary')).body;
    expect(e.total).toBe(0); expect(e.emptyState).toMatch(/Ainda não há dados/);
    expect((await hr.req('GET', '/v1/reports/salarios/summary')).status).toBe(404);
  });
});

describe('E4-2 dashboards por função', () => {
  it('RH: visão da organização', async () => {
    const d = (await hr.req('GET', '/v1/dashboard')).body;
    expect(d.variant).toBe('organization');
    expect(d.headcount.total).toBe(3);
    expect(d.absences.today).toBe(3);
    expect(d.approvals).toMatchObject({ leavePending: 0 });
    expect(d.approvals.emptyState).toMatch(/Não tem aprovações pendentes/);
    expect(d.contracts.emptyState).toMatch(/Nenhum contrato/);
    expect(d.disclaimer).toMatch(/não afiliada/);
  });
  it('Admin: inclui convites e fichas incompletas', async () => {
    const d = (await A.c.req('GET', '/v1/dashboard')).body;
    expect(d.invitations).toBeDefined(); expect(d.profiles.incomplete).toBeGreaterThanOrEqual(1);
  });
  it('gestor: só a equipa, sem categorias de ausência', async () => {
    const d = (await mgr.req('GET', '/v1/dashboard')).body;
    expect(d.variant).toBe('team');
    expect(d.headcount.total).toBe(1);
    expect(d.absences.today).toBe(1);
    expect(JSON.stringify(d)).not.toMatch(/Doença|Assistência|Outra Pessoa/);
    expect(d.approvals.waitingForYou).toBe(0);
    expect(d.invitations).toBeUndefined();
  });
  it('colaborador: só os próprios blocos', async () => {
    const d = (await col.req('GET', '/v1/dashboard')).body;
    expect(d.variant).toBe('self');
    expect(d.headcount).toBeUndefined(); expect(d.approvals).toBeUndefined();
    expect(d.me.upcomingEmptyState).toBe('Não tem férias marcadas.');
    expect(typeof d.unreadNotifications).toBe('number');
  });
  it('organização não activa mostra o aviso de configuração', async () => {
    expect((await col.req('GET', '/v1/dashboard')).body.notice).toBe('Configure a empresa para ver indicadores.');
    expect((await col.req('GET', '/v1/dashboard')).body.onboarding).toBeUndefined();
  });
});
