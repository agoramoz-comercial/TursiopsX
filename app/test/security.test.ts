/**
 * E5-1 Regressão de segurança (mapeada para docs/essential/10-ASVS-CHECKLIST.md).
 * Percorre o inventário real de rotas: uma rota nova fica automaticamente coberta.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import type { Db } from '../src/db.js';
import { withoutTenant } from '../src/db.js';
import { verifyChain } from '../src/audit/audit.js';
import { routeInventory } from '../src/http/policy.js';
import { adminWithMfa, Client, dropDb, freshDb, login, loginWithMfa, makeApp, PASS } from './setup.js';

let db: Db, dbName: string, adminUrl: string, app: FastifyInstance;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
const IDS: Record<string, string> = {};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
let k = 0; const idem = () => ({ headers: { 'idempotency-key': 'sec-key-' + (++k) + '-' + Date.now() } });
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => { const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };
const fill = (url: string, id: string) => url
  .replace(/:token/g, 'x'.repeat(40)).replace(/:n\b/g, '1').replace(/:day/g, '2026-01-01').replace(/:type/g, 'employees').replace(/:[a-zA-Z]+/g, id);

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  const must = (r: { status: number; body: any }, what: string) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  IDS.unit = must(await A.c.req('POST', '/v1/org-units', { name: 'Vendas' }), 'unit').id;
  IDS.user = must(await A.c.req('POST', '/v1/users', { email: 'col@alfa.example', fullName: 'Colaboradora', roleKeys: ['employee'], initialPassword: PASS }), 'user').id;
  must(await A.c.req('POST', '/v1/users', { email: 'rh@alfa.example', fullName: 'RH', roleKeys: ['hr'], initialPassword: PASS }), 'hr');
  const hr = await loginWithMfa(app, 'rh@alfa.example');
  IDS.employee = must(await hr.req('POST', '/v1/employees', { employeeNo: 'S-1', fullName: 'Colaboradora', hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', userId: IDS.user, orgUnitId: IDS.unit }), 'employee').id;
  must(await hr.req('POST', '/v1/leave/policy', { rules: { annualDays: 22 } }), 'policy');
  const cats = must(await hr.req('GET', '/v1/document-categories'), 'cats').items;
  IDS.document = must(await hr.req('POST', `/v1/documents?categoryId=${cats[0].id}&employeeId=${IDS.employee}&fileName=c.pdf&published=true`, PDF), 'doc').id;
  IDS.contract = must(await hr.req('POST', '/v1/contracts', { employeeId: IDS.employee, contractType: 'Prazo certo', startDate: '2025-01-01', endDate: '2026-12-31', documentId: IDS.document }), 'contract').id;
  const acats = must(await hr.req('GET', '/v1/absence-categories'), 'acats').items;
  IDS.absence = must(await hr.req('POST', '/v1/absences', { employeeId: IDS.employee, categoryId: acats[0].id, startDate: '2026-03-02', endDate: '2026-03-02' }), 'absence').id;
  IDS.invitation = must(await A.c.req('POST', '/v1/invitations', { email: 'nova@alfa.example', fullName: 'Nova', roleKeys: ['employee'] }, idem()), 'inv').id;
  IDS.report = must(await hr.req('POST', '/v1/reports/exports', { type: 'employees' }, idem()), 'report').id;
  const col = await login(app, 'col@alfa.example');
  IDS.leave = must(await col.req('POST', '/v1/leave/requests', { startDate: '2026-12-21', endDate: '2026-12-22', halfDayEnd: false }, idem()), 'leave').id;
  IDS.notification = (await owner((c) => c.query('select id from notification limit 1'))).rows[0]?.id ?? IDS.leave;
  await B.c.req('POST', '/v1/auth/reauth', { password: PASS });
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('V8 autorização — inventário de rotas', () => {
  it('todas as rotas têm política e o inventário cobre a API', () => {
    const r = routeInventory(app);
    expect(r.length).toBeGreaterThan(80);
    expect(r.every((x) => x.policy)).toBe(true);
  });

  it('IDOR: nenhuma rota com identificador devolve 2xx ou 5xx a outra organização', async () => {
    const withId = routeInventory(app).filter((r) => /:id\b/.test(r.url) && r.policy.auth === 'session');
    expect(withId.length).toBeGreaterThan(25);
    const before = await owner((c) => c.query("select (select count(*) from employee) e, (select sum(version) from employee) v, (select count(*) from document where status='AVAILABLE') d, (select count(*) from invitation where status='SENT') i, (select status from contract limit 1) k"));
    const leaks: string[] = [];
    for (const r of withId) for (const id of Object.values(IDS)) {
      const url = fill(r.url, id);
      const res = await B.c.req(r.method as 'GET', url, r.method === 'GET' ? undefined : { version: 1, reason: 'teste de segurança', decision: 'approve', roleKeys: ['employee'], status: 'ACTIVE' });
      if (res.status < 300 || res.status >= 500) leaks.push(`${r.method} ${r.url} [${id}] → ${res.status}`);
    }
    expect(leaks).toEqual([]);
    const after = await owner((c) => c.query("select (select count(*) from employee) e, (select sum(version) from employee) v, (select count(*) from document where status='AVAILABLE') d, (select count(*) from invitation where status='SENT') i, (select status from contract limit 1) k"));
    expect(after.rows[0]).toEqual(before.rows[0]);
    const ev = await owner((c) => c.query("select count(*)::int n from security_event where kind = 'security.cross_tenant_attempt'"));
    expect(ev.rows[0].n).toBeGreaterThan(5);
  });

  it('sem sessão: todas as rotas autenticadas devolvem 401', async () => {
    const anon = new Client(app); const bad: string[] = [];
    for (const r of routeInventory(app).filter((x) => x.policy.auth === 'session')) {
      const res = await anon.req(r.method as 'GET', fill(r.url, IDS.employee!), r.method === 'GET' ? undefined : {});
      if (res.status !== 401) bad.push(`${r.method} ${r.url} → ${res.status}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('V3/V4 sessões, CSRF e cabeçalhos', () => {
  it('CSRF: todas as rotas de escrita sem X-TX-Request → 403', async () => {
    const bad: string[] = [];
    for (const r of routeInventory(app).filter((x) => x.method !== 'GET')) {
      const res = await A.c.req(r.method as 'POST', fill(r.url, IDS.employee!), {}, { csrf: false });
      if (res.status !== 403 || res.body?.error !== 'csrf') bad.push(`${r.method} ${r.url} → ${res.status}`);
    }
    expect(bad).toEqual([]);
  });
  it('cabeçalhos de segurança em todas as respostas, incluindo erros', async () => {
    for (const r of [await A.c.req('GET', '/v1/me'), await A.c.req('GET', '/v1/nao-existe'), await new Client(app).req('GET', '/healthz')]) {
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['x-frame-options']).toBe('DENY');
      expect(r.headers['content-security-policy']).toMatch(/default-src 'none'/);
      expect(r.headers['strict-transport-security']).toMatch(/max-age=31536000/);
      expect(r.headers['permissions-policy']).toMatch(/camera=\(\)/);
      expect(r.headers['cache-control']).toBeDefined();
      expect(r.headers['x-powered-by']).toBeUndefined();
    }
  });
  it('cookie de sessão HttpOnly + SameSite=Strict (Secure em produção via COOKIE_SECURE)', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'col@alfa.example', password: PASS }, headers: { 'x-tx-request': '1' } });
    const c = String(r.headers['set-cookie']);
    expect(c).toMatch(/HttpOnly/i); expect(c).toMatch(/SameSite=Strict/i);
  });
  it('inactividade: Administrador expira aos 15 min, restantes aos 30 min', async () => {
    const col = await login(app, 'col@alfa.example');
    const adm = await adminWithMfa(app, 'Empresa Gama Lda', 'admin@gama.example');
    await owner((c) => c.query("update session set last_seen_at = now() - interval '16 minutes' where revoked_at is null and user_id in (select id from app_user where email in ('col@alfa.example','admin@gama.example'))"));
    expect((await adm.c.req('GET', '/v1/me')).status).toBe(401);
    expect((await col.req('GET', '/v1/me')).status).toBe(200);
  });
  it('erros não expõem detalhes internos', async () => {
    const r = await A.c.req('POST', '/v1/employees', { employeeNo: 1 });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toMatch(/stack|at \/|select |insert |pg_/i);
    expect(r.body.requestId).toBeTruthy();
  });
});

describe('V2/V6 autenticação e dados em repouso', () => {
  it('segredo MFA guardado só cifrado', async () => {
    const r = await owner((c) => c.query("select mfa_secret, mfa_secret_enc from app_user where email = 'admin@alfa.example'"));
    expect(r.rows[0].mfa_secret).toBeNull();
    expect(r.rows[0].mfa_secret_enc).toMatch(/^v1:/);
    expect(r.rows[0].mfa_secret_enc).not.toContain(A.secret);
  });
  it('segredo MFA antigo em texto é cifrado na primeira utilização e continua a funcionar', async () => {
    const { totp, stepAt } = await import('../src/auth/totp.js');
    await owner((c) => c.query("update app_user set mfa_secret = $1, mfa_secret_enc = null, mfa_last_step = null where email = 'admin@beta.example'", [B.secret]));
    const c = new Client(app);
    await c.req('POST', '/v1/auth/login', { email: 'admin@beta.example', password: PASS });
    expect((await c.req('POST', '/v1/auth/mfa/verify', { code: totp(B.secret, stepAt() + 1) })).status).toBe(200);
    const r = await owner((x) => x.query("select mfa_secret, mfa_secret_enc from app_user where email = 'admin@beta.example'"));
    expect(r.rows[0].mfa_secret).toBeNull(); expect(r.rows[0].mfa_secret_enc).toMatch(/^v1:/);
  });
  it('enumeração: login com email inexistente e palavra-passe errada dão a mesma resposta', async () => {
    const x = await new Client(app).req('POST', '/v1/auth/login', { email: 'nao@existe.example', password: 'qualquer-coisa-12' });
    const y = await new Client(app).req('POST', '/v1/auth/login', { email: 'col@alfa.example', password: 'qualquer-coisa-12' });
    expect(x.status).toBe(y.status); expect(x.body.message).toBe(y.body.message);
  });
  it('runtime sem BYPASSRLS e todas as tabelas de negócio com RLS forçado', async () => {
    const r = await owner((c) => c.query("select rolbypassrls, rolsuper from pg_roles where rolname = 'tx_app'"));
    expect(r.rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
    const t = await owner((c) => c.query(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join information_schema.columns col on col.table_name = c.relname and col.column_name = 'tenant_id'
      where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)`));
    expect(t.rows).toEqual([]);
  });
});

describe('V7 registo', () => {
  it('cadeia de auditoria íntegra em todas as organizações após toda a suite', async () => {
    const tenants = await withoutTenant(db, async (tx) => (await tx.query('select * from tenant_ids_for_jobs() id')).rows.map((r) => r.id));
    for (const t of tenants) {
      const { withTenant } = await import('../src/db.js');
      const v = await withTenant(db, t, (tx) => verifyChain(tx, t));
      expect(v.ok).toBe(true);
    }
  });
});
