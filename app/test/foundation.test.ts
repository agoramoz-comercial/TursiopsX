import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { withTenant } from '../src/db.js';
import { adminWithMfa, Client, code, dropDb, freshDb, makeApp, PASS } from './setup.js';
import { verifyTotp, totp, stepAt } from '../src/auth/totp.js';
import { passwordProblem, hashPassword, verifyPassword } from '../src/auth/password.js';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('primitivas', () => {
  it('palavra-passe: política e scrypt', async () => {
    expect(passwordProblem('curta')).toMatch(/12/);
    expect(passwordProblem('ana.silva-2026-longa', { email: 'ana.silva@x.mz' })).toMatch(/email/);
    const h = await hashPassword(PASS);
    expect(await verifyPassword(PASS, h)).toBe(true);
    expect(await verifyPassword(PASS + 'x', h)).toBe(false);
  });
  it('TOTP: vector RFC 6238 e anti-replay', () => {
    // RFC 6238 SHA1, segredo "12345678901234567890", T=59s -> 94287082 (8 dígitos) => 287082
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    expect(totp(secret, 1)).toBe('287082');
    const s = stepAt(), c = totp(secret, s);
    expect(verifyTotp(secret, c, null)).toBe(s);
    expect(verifyTotp(secret, c, s)).toBeNull();
  });
});

describe('catálogo', () => {
  it('permissões na BD = catálogo no código', async () => {
    const { PERMISSIONS } = await import('../src/authz/catalog.js');
    const c = await db.connect();
    try { const rows = (await c.query('select code from permission order by code')).rows.map((r) => r.code); expect(rows).toEqual(Object.keys(PERMISSIONS).sort()); }
    finally { c.release(); }
  });
});

describe('isolamento multiempresa (RLS)', () => {
  it('a role da aplicação não vê nada sem app.tenant_id', async () => {
    const c = await db.connect();
    try { expect((await c.query('select count(*)::int n from app_user')).rows[0].n).toBe(0); expect((await c.query('select count(*)::int n from audit_event')).rows[0].n).toBe(0); }
    finally { c.release(); }
  });
  it('com tenant A, mesmo SQL sem filtro só devolve dados de A', async () => {
    const rows = await withTenant(db, A.tenantId, async (tx) => (await tx.query('select tenant_id from app_user')).rows);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.tenant_id === A.tenantId)).toBe(true);
  });
  it('não é possível escrever linhas de outro tenant', async () => {
    await expect(withTenant(db, A.tenantId, (tx) => tx.query(
      "insert into role (tenant_id, key, name) values ($1, 'x', 'x')", [B.tenantId]))).rejects.toThrow(/row-level security/);
  });
  it('IDOR: A pede utilizador de B -> 404 genérico + evento de segurança', async () => {
    const r = await A.c.req('GET', '/v1/users/' + B.userId);
    expect(r.status).toBe(404);
    expect(r.body.message).toBe('Recurso não encontrado.');
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    const n = (await a.query("select count(*)::int n from security_event where kind = 'security.cross_tenant_attempt' and actor_tenant_id = $1", [A.tenantId])).rows[0].n;
    await a.end();
    expect(n).toBe(1);
  });
  it('id inexistente e id malformado respondem igual (sem enumeração)', async () => {
    const x = await A.c.req('GET', '/v1/users/00000000-0000-4000-8000-000000000000');
    const y = await A.c.req('GET', '/v1/users/nao-e-uuid');
    expect([x.status, y.status]).toEqual([404, 404]);
  });
  it('lista de utilizadores de A não contém B', async () => {
    const r = await A.c.req('GET', '/v1/users');
    expect(r.body.items.map((u: { id: string }) => u.id)).not.toContain(B.userId);
  });
});

describe('autenticação e sessões', () => {
  it('signup não revela se o email existe', async () => {
    const c = new Client(app);
    const r = await c.req('POST', '/v1/signup', { organization: 'Outra', fullName: 'Fulano', email: 'admin@alfa.example', password: PASS });
    expect(r.status).toBe(202);
  });
  it('login errado e email inexistente dão a mesma resposta', async () => {
    const c = new Client(app);
    const x = await c.req('POST', '/v1/auth/login', { email: 'admin@alfa.example', password: 'errada-errada-1' });
    const y = await c.req('POST', '/v1/auth/login', { email: 'ninguem@alfa.example', password: 'errada-errada-1' });
    expect(x.status).toBe(401); expect(y.status).toBe(401); expect(x.body.message).toBe(y.body.message);
  });
  it('MFA activo: sessão nova fica bloqueada até ao código', async () => {
    const c = new Client(app);
    const l = await c.req('POST', '/v1/auth/login', { email: 'admin@alfa.example', password: PASS });
    expect(l.body.mfaRequired).toBe(true);
    expect((await c.req('GET', '/v1/me')).body.error).toBe('mfa_required');
    expect((await c.req('POST', '/v1/auth/mfa/verify', { code: '000000' })).status).toBe(401);
    expect((await c.req('POST', '/v1/auth/mfa/verify', { code: code(A.secret, 1) })).status).toBe(200);
    expect((await c.req('GET', '/v1/me')).status).toBe(200);
  });
  it('cookie: HttpOnly + SameSite=Strict; token rodado após MFA', async () => {
    const c = new Client(app);
    const l = await c.req('POST', '/v1/auth/login', { email: 'admin@beta.example', password: PASS });
    expect(String(l.headers['set-cookie'])).toMatch(/HttpOnly/); expect(String(l.headers['set-cookie'])).toMatch(/SameSite=Strict/);
    const before = c.cookie;
    // passo já usado pelo enable não é aceite; usamos o próximo
    await c.req('POST', '/v1/auth/mfa/verify', { code: code(B.secret, 1) });
    expect(c.cookie).not.toBe(before);
    const old = new Client(app); old.cookie = before;
    expect((await old.req('GET', '/v1/me')).status).toBe(401);
  });
  it('CSRF: pedido de escrita sem cabeçalho é recusado', async () => {
    const r = await A.c.req('POST', '/v1/auth/reauth', { password: PASS }, { csrf: false });
    expect(r.status).toBe(403); expect(r.body.error).toBe('csrf');
  });
  it('bloqueio após 5 falhas', async () => {
    const c = new Client(app), email = 'lock@alfa.example';
    await A.c.req('POST', '/v1/users', { email, fullName: 'Conta Bloqueio', roleKeys: ['employee'], initialPassword: PASS });
    for (let i = 0; i < 5; i++) await c.req('POST', '/v1/auth/login', { email, password: 'errada-errada-' + i });
    expect((await c.req('POST', '/v1/auth/login', { email, password: PASS })).status).toBe(401);
  });
  it('rate limit por IP no login (429)', async () => {
    const strict = await makeApp(db, { loginPerIpPerMin: 3 });
    const c = new Client(strict); const st: number[] = [];
    for (let i = 0; i < 4; i++) st.push((await c.req('POST', '/v1/auth/login', { email: 'ninguem' + i + '@x.example', password: 'errada-errada-1' })).status);
    await strict.close();
    expect(st).toEqual([401, 401, 401, 429]);
  });
  it('logout revoga a sessão', async () => {
    const c = new Client(app);
    await A.c.req('POST', '/v1/users', { email: 'out@alfa.example', fullName: 'Conta Saída', roleKeys: ['employee'], initialPassword: PASS });
    await c.req('POST', '/v1/auth/login', { email: 'out@alfa.example', password: PASS });
    const tok = c.cookie;
    await c.req('POST', '/v1/auth/logout');
    const x = new Client(app); x.cookie = tok;
    expect((await x.req('GET', '/v1/me')).status).toBe(401);
  });
});

describe('autorização (RBAC, default deny)', () => {
  let emp: Client, empId: string;
  beforeAll(async () => {
    empId = (await A.c.req('POST', '/v1/users', { email: 'colab@alfa.example', fullName: 'Colaboradora Um', roleKeys: ['employee'], initialPassword: PASS })).body.id;
    emp = new Client(app); await emp.req('POST', '/v1/auth/login', { email: 'colab@alfa.example', password: PASS });
  });
  it('colaborador vê-se a si próprio mas não lista utilizadores nem auditoria', async () => {
    expect((await emp.req('GET', '/v1/users/' + empId)).status).toBe(200);
    expect((await emp.req('GET', '/v1/users/' + A.userId)).status).toBe(403);
    expect((await emp.req('GET', '/v1/users')).status).toBe(403);
    expect((await emp.req('GET', '/v1/audit')).status).toBe(403);
  });
  it('acções privilegiadas exigem MFA activo', async () => {
    const c = new Client(app);
    await new Client(app).req('POST', '/v1/signup', { organization: 'Gama', fullName: 'Admin Gama', email: 'admin@gama.example', password: PASS });
    await c.req('POST', '/v1/auth/login', { email: 'admin@gama.example', password: PASS });
    const r = await c.req('POST', '/v1/users', { email: 'x@gama.example', fullName: 'Pessoa X', roleKeys: ['employee'], initialPassword: PASS });
    expect(r.body.error).toBe('mfa_enrollment_required');
  });
  it('alterar funções exige re-autenticação recente', async () => {
    await withTenant(db, A.tenantId, (tx) => tx.query("update session set authenticated_at = now() - interval '1 hour' where user_id = $1", [A.userId]));
    expect((await A.c.req('PUT', `/v1/users/${empId}/roles`, { roleKeys: ['manager'] })).body.error).toBe('reauth_required');
    await A.c.req('POST', '/v1/auth/reauth', { password: PASS });
    expect((await A.c.req('PUT', `/v1/users/${empId}/roles`, { roleKeys: ['manager'] })).status).toBe(200);
  });
  it('alteração de funções tem efeito imediato na sessão existente', async () => {
    await A.c.req('PUT', `/v1/users/${empId}/roles`, { roleKeys: ['auditor'] });
    expect((await emp.req('GET', '/v1/users')).status).toBe(200);
    await A.c.req('PUT', `/v1/users/${empId}/roles`, { roleKeys: ['employee'] });
    expect((await emp.req('GET', '/v1/users')).status).toBe(403);
  });
  it('não é possível remover o último Administrador', async () => {
    const r = await A.c.req('PUT', `/v1/users/${A.userId}/roles`, { roleKeys: ['hr'] });
    expect(r.status).toBe(409); expect(r.body.error).toBe('last_admin');
  });
  it('desactivar utilizador revoga sessões imediatamente', async () => {
    expect((await A.c.req('POST', `/v1/users/${empId}/disable`)).status).toBe(200);
    expect((await emp.req('GET', '/v1/me')).status).toBe(401);
    expect((await A.c.req('POST', `/v1/users/${A.userId}/disable`)).body.error).toBe('self_disable');
  });
  it('todas as rotas declaram política (falha no arranque caso contrário)', async () => {
    const Fastify = (await import('fastify')).default;
    const { enforcePolicyRegistration } = await import('../src/http/policy.js');
    const f = Fastify(); enforcePolicyRegistration(f);
    expect(() => f.get('/sem-politica', async () => 'x')).toThrow(/no policy/);
    await f.close();
  });
});

describe('auditoria', () => {
  it('regista acções com cadeia de hash válida', async () => {
    const r = await A.c.req('GET', '/v1/audit?limit=200');
    const actions = r.body.items.map((i: { action: string }) => i.action);
    for (const a of ['tenant.created', 'auth.mfa_enabled', 'user.created', 'role.changed', 'user.disabled', 'auth.login']) expect(actions).toContain(a);
    const v = await A.c.req('GET', '/v1/audit/verify');
    expect(v.body.ok).toBe(true); expect(v.body.count).toBeGreaterThan(5);
  });
  it('é append-only, mesmo para a role dona', async () => {
    await expect(withTenant(db, A.tenantId, (tx) => tx.query("update audit_event set action = 'x'"))).rejects.toThrow();
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    await expect(a.query('delete from audit_event')).rejects.toThrow(/append-only/);
    await a.end();
  });
  it('adulteração é detectada pela verificação', async () => {
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    await a.query('alter table audit_event disable trigger audit_no_update');
    await a.query("update audit_event set action = 'forjado' where tenant_id = $1 and seq = 2", [B.tenantId]);
    await a.query('alter table audit_event enable trigger audit_no_update');
    await a.end();
    const v = await B.c.req('GET', '/v1/audit/verify');
    expect(v.body).toMatchObject({ ok: false, brokenAt: 2 });
  });
  it('respostas têm cabeçalhos de segurança e erros sem stack', async () => {
    const r = await A.c.req('GET', '/v1/nao-existe');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(r.body)).not.toMatch(/at .*\.ts/);
  });
});
