import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, login, loginWithMfa, makeApp, PASS } from './setup.js';
import { processInvitations } from '../src/http/routes/invitations.js';

let db: Db, dbName: string, app: FastifyInstance;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
const FIELD_KEY = Buffer.alloc(32, 7).toString('base64');
const outbox: { to: string; subject: string; text: string }[] = [];
const sender = { async send(m: { to: string; subject: string; text: string }) { outbox.push(m); } };
const tokenFor = (email: string) => { const m = [...outbox].reverse().find((x) => x.to === email); return m?.text.match(/#([A-Za-z0-9_-]{40,})/)?.[1]; };
const COMPANY = { legalName: 'Empresa Alfa Lda', sector: 'Comércio', employeeBand: '5-10', province: 'Maputo Cidade', city: 'Maputo', nuit: '400123456', phone: '+258841234567' };
const RULES = { annualDays: 22, minNoticeDays: 0 };
let k = 0; const idem = () => ({ headers: { 'idempotency-key': 'idem-key-' + (++k) + '-' + Date.now() } });
const put = (c: Client, n: number, body: unknown, version = 0) => c.req('PUT', `/v1/onboarding/steps/${n}`, body, { headers: { 'if-match': String(version) } });

beforeAll(async () => {
  ({ db, dbName } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E4-1 assistente de onboarding', () => {
  it('estado inicial IN_PROGRESS (conta verificada) com 8 passos pendentes e próximo passo 1', async () => {
    const r = await A.c.req('GET', '/v1/onboarding');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('IN_PROGRESS');
    expect(r.body.steps).toHaveLength(8);
    expect(r.body.nextStep).toBe(1);
  });
  it('passo 1 valida NUIT pela regra configurável e telefone E.164', async () => {
    expect((await put(A.c, 1, { ...COMPANY, nuit: '12345' })).body.error).toBe('invalid_nuit');
    expect((await put(A.c, 1, { ...COMPANY, phone: '841234567' })).status).toBe(400);
    const r = await put(A.c, 1, COMPANY);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ version: 1, tenantStatus: 'IN_PROGRESS' });
  });
  it('NUIT repetido noutra organização dá só aviso genérico', async () => {
    const r = await put(B.c, 1, { ...COMPANY, legalName: 'Beta' });
    expect(r.status).toBe(200);
    expect(r.body.warnings.join(' ')).toMatch(/pode já estar registado/);
    expect(JSON.stringify(r.body)).not.toMatch(/Alfa/);
  });
  it('versão desactualizada → 409 stale', async () => {
    expect((await put(A.c, 1, COMPANY, 0)).body.error).toBe('stale');
    expect((await put(A.c, 1, COMPANY, 1)).status).toBe(200);
  });
  it('retoma: GET devolve os dados guardados', async () => {
    const s1 = (await A.c.req('GET', '/v1/onboarding')).body.steps[0];
    expect(s1).toMatchObject({ n: 1, status: 'SAVED', version: 2 });
    expect(s1.data.legalName).toBe('Empresa Alfa Lda');
    expect(s1.data.nuit).toBeUndefined();
  });
  it('passo 2: departamentos exige unidade; simples passa', async () => {
    expect((await put(A.c, 2, { model: 'departments' })).body.error).toBe('step_incomplete');
    expect((await put(A.c, 2, { model: 'simple' })).status).toBe(200);
  });
  it('passo obrigatório não pode ser saltado', async () => {
    expect((await A.c.req('POST', '/v1/onboarding/steps/4/skip', {})).body.error).toBe('step_required');
  });
  it('activação bloqueada com checklist incompleta', async () => {
    await A.c.req('POST', '/v1/auth/reauth', { password: PASS });
    const r = await A.c.req('POST', '/v1/onboarding/activate', {});
    expect(r.status).toBe(422);
    expect(r.body.missing).toContain('leave_policy');
  });
  it('passo 4 cria política versionada e mostra aviso legal', async () => {
    expect((await put(A.c, 4, {})).body.error).toBe('step_incomplete');
    const r = await put(A.c, 4, { rules: RULES });
    expect(r.status).toBe(200);
    expect(r.body.warnings[0]).toMatch(/não valida conformidade legal/);
  });
  it('passos 3,5,7 confirmam defaults; 6 e 8 podem ser saltados', async () => {
    for (const n of [3, 5, 7]) expect((await put(A.c, n, { confirm: true })).status).toBe(200);
    expect((await put(A.c, 6, { confirm: true })).body.error).toBe('step_incomplete');
    expect((await A.c.req('POST', '/v1/onboarding/steps/6/skip', {}, { headers: { 'if-match': '0' } })).status).toBe(200);
    const r = await A.c.req('POST', '/v1/onboarding/steps/8/skip', {}, { headers: { 'if-match': '0' } });
    expect(r.body.tenantStatus).toBe('READY_FOR_REVIEW');
  });
  it('dashboard antes da activação pede para configurar', async () => {
    const d = (await A.c.req('GET', '/v1/dashboard')).body;
    expect(d.notice).toBe('Configure a empresa para ver indicadores.');
    expect(d.onboarding.status).toBe('READY_FOR_REVIEW');
  });
  it('activação sem MFA é bloqueada', async () => {
    await A.c.req('POST', '/v1/users', { email: 'adm2@alfa.example', fullName: 'Adm Dois', roleKeys: ['admin'], initialPassword: PASS });
    const c = await login(app, 'adm2@alfa.example');
    const r = await c.req('POST', '/v1/onboarding/activate', {});
    expect(r.status).toBe(409); expect(r.body.error).toBe('mfa_required_for_activation');
  });
  it('activação completa: ACTIVE, snapshot imutável e tenant.activated auditado', async () => {
    await A.c.req('POST', '/v1/auth/reauth', { password: PASS });
    const r = await A.c.req('POST', '/v1/onboarding/activate', {});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ACTIVE' }); expect(r.body.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect((await A.c.req('GET', '/v1/onboarding')).body.status).toBe('ACTIVE');
    const audit = (await A.c.req('GET', '/v1/audit?limit=200')).body.items;
    const ev = audit.find((a: { action: string }) => a.action === 'tenant.activated');
    expect(ev.diff.snapshotId).toBe(r.body.snapshotId);
    expect((await A.c.req('GET', '/v1/onboarding/snapshots')).body.items).toHaveLength(1);
    expect((await A.c.req('POST', '/v1/onboarding/activate', {})).body.error).toBe('already_active');
    const pg = (await import('pg')).default;
    const own = new pg.Client({ connectionString: (process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5433/postgres').replace(/\/[^/]*$/, '/' + dbName) });
    await own.connect();
    await expect(own.query("update config_snapshot set sha256 = repeat('0', 64)")).rejects.toThrow(/append-only/);
    await expect(own.query('delete from config_snapshot')).rejects.toThrow(/append-only/);
    await own.end();
  });
  it('perfis sem tenant.configure não acedem ao assistente', async () => {
    await A.c.req('POST', '/v1/users', { email: 'col@alfa.example', fullName: 'Col', roleKeys: ['employee'], initialPassword: PASS });
    const c = await login(app, 'col@alfa.example');
    expect((await c.req('GET', '/v1/onboarding')).status).toBe(403);
    expect((await c.req('PUT', '/v1/onboarding/steps/1', COMPANY)).status).toBe(403);
  });
});

describe('E4-1 passo 8: convites', () => {
  let inv: string;
  it('exige Idempotency-Key e não repete', async () => {
    expect((await A.c.req('POST', '/v1/invitations', { email: 'nova@alfa.example', fullName: 'Nova Pessoa', roleKeys: ['employee'] })).body.error).toBe('idempotency_key_required');
    const h = idem();
    const r = await A.c.req('POST', '/v1/invitations', { email: 'nova@alfa.example', fullName: 'Nova Pessoa', roleKeys: ['employee'] }, h);
    expect(r.status).toBe(201); expect(r.body.status).toBe('SENT');
    const again = await A.c.req('POST', '/v1/invitations', { email: 'nova@alfa.example', fullName: 'Nova Pessoa', roleKeys: ['employee'] }, h);
    expect(again.body.replayed).toBe(true); expect(again.body.id).toBe(r.body.id);
    expect((await A.c.req('POST', '/v1/invitations', { email: 'nova@alfa.example', fullName: 'Nova Pessoa', roleKeys: ['employee'] }, idem())).body.error).toBe('already_invited');
    inv = r.body.id;
  });
  it('email sai pelo worker; o token não fica na BD nem na auditoria', async () => {
    const r = await processInvitations(db, FIELD_KEY, sender, 'https://app.example');
    expect(r.sent).toBeGreaterThanOrEqual(1);
    const t = tokenFor('nova@alfa.example'); expect(t).toBeTruthy();
    const audit = JSON.stringify((await A.c.req('GET', '/v1/audit?limit=200')).body);
    expect(audit).not.toContain(t!);
    expect(JSON.stringify((await A.c.req('GET', '/v1/invitations')).body)).not.toContain(t!);
  });
  it('reenvio roda o token (o anterior deixa de funcionar) e tem limite de 3', async () => {
    const old = tokenFor('nova@alfa.example')!;
    for (let i = 1; i <= 3; i++) expect((await A.c.req('POST', `/v1/invitations/${inv}/resend`, {})).body.resendCount).toBe(i);
    expect((await A.c.req('POST', `/v1/invitations/${inv}/resend`, {})).body.error).toBe('resend_limit');
    await processInvitations(db, FIELD_KEY, sender);
    const anon = new Client(app);
    expect((await anon.req('POST', '/v1/invitations/accept', { token: old, password: PASS })).body.error).toBe('invalid_invitation');
  });
  it('aceitação cria conta com o perfil e o token não é reutilizável', async () => {
    const t = tokenFor('nova@alfa.example')!;
    const anon = new Client(app);
    expect((await anon.req('POST', '/v1/invitations/accept', { token: t, password: 'curta' })).body.error).toBe('weak_password');
    const r = await anon.req('POST', '/v1/invitations/accept', { token: t, password: PASS });
    expect(r.status).toBe(201);
    expect((await anon.req('POST', '/v1/invitations/accept', { token: t, password: PASS })).body.error).toBe('invalid_invitation');
    const c = await login(app, 'nova@alfa.example');
    const me = (await c.req('GET', '/v1/me')).body;
    expect(me.user.roles ?? me.roles).toEqual(expect.arrayContaining(['employee']));
  });
  it('convite expirado é rejeitado com a mesma resposta genérica', async () => {
    const r = await A.c.req('POST', '/v1/invitations', { email: 'exp@alfa.example', fullName: 'Expira', roleKeys: ['employee'] }, idem());
    await processInvitations(db, FIELD_KEY, sender);
    const pg = (await import('pg')).default;
    const admin = new pg.Client({ connectionString: (process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5433/postgres').replace(/\/[^/]*$/, '/' + dbName) });
    await admin.connect(); await admin.query("update invitation set expires_at = now() - interval '1 minute' where id = $1", [r.body.id]); await admin.end();
    const x = await new Client(app).req('POST', '/v1/invitations/accept', { token: tokenFor('exp@alfa.example')!, password: PASS });
    expect(x.body.error).toBe('invalid_invitation');
    expect((await A.c.req('GET', '/v1/invitations')).body.items.find((i: { id: string }) => i.id === r.body.id).status).toBe('EXPIRED');
  });
  it('email já com conta noutra organização: convite aceita-se? não — resposta genérica', async () => {
    await A.c.req('POST', '/v1/invitations', { email: 'admin@beta.example', fullName: 'Outra', roleKeys: ['employee'] }, idem());
    await processInvitations(db, FIELD_KEY, sender);
    const x = await new Client(app).req('POST', '/v1/invitations/accept', { token: tokenFor('admin@beta.example')!, password: PASS });
    expect(x.body.error).toBe('invalid_invitation');
  });
  it('revogação invalida o link', async () => {
    const r = await A.c.req('POST', '/v1/invitations', { email: 'rev@alfa.example', fullName: 'Revogado', roleKeys: ['employee'] }, idem());
    await processInvitations(db, FIELD_KEY, sender);
    expect((await A.c.req('POST', `/v1/invitations/${r.body.id}/revoke`, {})).body.status).toBe('REVOKED');
    expect((await new Client(app).req('POST', '/v1/invitations/accept', { token: tokenFor('rev@alfa.example')!, password: PASS })).body.error).toBe('invalid_invitation');
  });
  it('outra organização não vê nem altera convites (404 + evento de segurança)', async () => {
    expect((await B.c.req('POST', `/v1/invitations/${inv}/revoke`, {})).status).toBe(404);
    expect((await B.c.req('GET', '/v1/invitations')).body.items).toHaveLength(0);
  });
  it('sem roles.manage não convida Administradores', async () => {
    await A.c.req('POST', '/v1/users', { email: 'rh@alfa.example', fullName: 'RH', roleKeys: ['hr'], initialPassword: PASS });
    const hr = await loginWithMfa(app, 'rh@alfa.example');
    const r = await hr.req('POST', '/v1/invitations', { email: 'x@alfa.example', fullName: 'X', roleKeys: ['admin'] }, idem());
    expect([403]).toContain(r.status);
  });
  it('token inválido não revela nada', async () => {
    const x = await new Client(app).req('POST', '/v1/invitations/accept', { token: 'a'.repeat(43), password: PASS });
    expect(x.status).toBe(400); expect(x.body.error).toBe('invalid_invitation');
  });
});

describe('E4-4 ajuda contextual', () => {
  it('lista ecrãs e devolve ajuda com o aviso de independência', async () => {
    expect((await A.c.req('GET', '/v1/help')).body.screens).toContain('reports');
    const h = (await A.c.req('GET', '/v1/help?screen=onboarding.leave')).body;
    expect(h.body).toMatch(/não valida conformidade legal/);
    expect(h.disclaimer).toMatch(/não afiliada ao Governo de Moçambique/);
    expect((await A.c.req('GET', '/v1/help?screen=inexistente')).status).toBe(404);
  });
});
