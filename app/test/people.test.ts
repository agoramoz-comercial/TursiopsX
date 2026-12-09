import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, login, loginWithMfa, makeApp, PASS } from './setup.js';
import { FieldCipher } from '../src/crypto/field.js';
import { readFileSync } from 'node:fs';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, units: Record<string, string> = {};
const ids: Record<string, string> = {};
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function user(email: string, roleKeys: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'Utilizador ' + email.split('@')[0], roleKeys, initialPassword: PASS });
  return r.body.id as string;
}
async function emp(c: Client, no: string, name: string, extra: Record<string, unknown> = {}) {
  const r = await c.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'Técnico', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.id as string;
}

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  const hrUser = await user('rh@alfa.example', ['hr']);
  const mgrUser = await user('gestor@alfa.example', ['manager']);
  const colUser = await user('colab@alfa.example', ['employee']);
  hr = await loginWithMfa(app, 'rh@alfa.example');
  for (const n of ['Direcção', 'Operações', 'Comercial']) units[n] = (await A.c.req('POST', '/v1/org-units', { name: n })).body.id;
  await A.c.req('PATCH', `/v1/org-units/${units['Operações']}`, { parentId: units['Direcção'], version: 1 });
  ids.dir = await emp(hr, 'D-001', 'Directora Geral', { orgUnitId: units['Direcção'], jobTitle: 'Directora' });
  ids.mgr = await emp(hr, 'D-002', 'Gestor Operações', { orgUnitId: units['Operações'], managerEmployeeId: ids.dir, userId: mgrUser, jobTitle: 'Chefe' });
  ids.col = await emp(hr, 'D-003', 'Colaboradora Campo', { orgUnitId: units['Operações'], managerEmployeeId: ids.mgr, userId: colUser, nuit: '400123456', workEmail: 'colab@alfa.example' });
  ids.sub = await emp(hr, 'D-004', 'Subordinado Indirecto', { orgUnitId: units['Operações'], managerEmployeeId: ids.col });
  ids.other = await emp(hr, 'D-005', 'Vendedora Comercial', { orgUnitId: units['Comercial'], managerEmployeeId: ids.dir });
  void hrUser;
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E1-1 estrutura organizacional', () => {
  it('bloqueia auto-dependência e ciclos no servidor', async () => {
    const self = await A.c.req('PATCH', `/v1/org-units/${units['Direcção']}`, { parentId: units['Direcção'], version: 1 });
    expect(self.status).toBe(409);
    const cyc = await A.c.req('PATCH', `/v1/org-units/${units['Direcção']}`, { parentId: units['Operações'], version: 1 });
    expect(cyc.body.error).toBe('cycle');
  });
  it('controlo de concorrência por versão', async () => {
    const r = await A.c.req('PATCH', `/v1/org-units/${units['Comercial']}`, { name: 'Vendas', version: 99 });
    expect(r.body.error).toBe('stale');
  });
  it('nomes duplicados recusados (sem distinção de maiúsculas)', async () => {
    expect((await A.c.req('POST', '/v1/org-units', { name: 'operações' })).body.error).toBe('duplicate');
  });
  it('lista com efectivos', async () => {
    const r = await A.c.req('GET', '/v1/org-units');
    expect(r.body.items.find((u: { name: string }) => u.name === 'Operações').headcount).toBe(3);
  });
});

describe('E1-2 criar colaborador', () => {
  it('valida datas, NUIT e telefone', async () => {
    const r = await hr.req('POST', '/v1/employees', { employeeNo: 'X1', fullName: 'Nome Teste', hireDate: '2024-02-30', jobTitle: 'T', contractType: 'Prazo certo', nuit: '12', phone: 'abc' });
    expect(r.status).toBe(400);
    expect(r.body.fields.map((f: { path: string }) => f.path).sort()).toEqual(['hireDate', 'nuit', 'phone']);
  });
  it('Idempotency-Key evita duplicados em duplo clique', async () => {
    const body = { employeeNo: 'D-010', fullName: 'Pessoa Idempotente', hireDate: day(30), jobTitle: 'Analista', contractType: 'Prazo certo' };
    const a = await hr.req('POST', '/v1/employees', body, { headers: { 'idempotency-key': 'k-1' } });
    const b = await hr.req('POST', '/v1/employees', body, { headers: { 'idempotency-key': 'k-1' } });
    expect(a.status).toBe(201); expect(a.body.status).toBe('DRAFT');
    expect(b.body).toMatchObject({ id: a.body.id, replayed: true });
  });
  it('número duplicado -> 409', async () => {
    expect((await hr.req('POST', '/v1/employees', { employeeNo: 'D-001', fullName: 'Outra Pessoa', hireDate: '2024-01-01', jobTitle: 'X', contractType: 'Prazo certo' })).status).toBe(409);
  });
});

describe('E1-3 histórico efectivo', () => {
  it('mudança de função cria novo registo e preserva o anterior', async () => {
    const r = await hr.req('POST', `/v1/employees/${ids.col}/assignments`, { effectiveFrom: day(-10), jobTitle: 'Técnica sénior', reason: 'Promoção' });
    expect(r.status).toBe(201);
    const h = (await hr.req('GET', `/v1/employees/${ids.col}/history`)).body.items;
    expect(h).toHaveLength(2);
    expect(h[0]).toMatchObject({ jobTitle: 'Técnico', effectiveTo: day(-10), reason: 'Admissão' });
    expect(h[1]).toMatchObject({ jobTitle: 'Técnica sénior', effectiveTo: null, reason: 'Promoção', manager: 'Gestor Operações' });
  });
  it('não reescreve o passado', async () => {
    const r = await hr.req('POST', `/v1/employees/${ids.col}/assignments`, { effectiveFrom: '2024-06-01', jobTitle: 'X', reason: 'Correcção' });
    expect(r.body.error).toBe('not_after_current');
  });
  it('bloqueia ciclo de chefias', async () => {
    const r = await hr.req('POST', `/v1/employees/${ids.mgr}/assignments`, { effectiveFrom: day(1), managerEmployeeId: ids.sub, reason: 'Reorganização' });
    expect(r.body.error).toBe('manager_cycle');
  });
  it('motivo obrigatório', async () => {
    expect((await hr.req('POST', `/v1/employees/${ids.col}/assignments`, { effectiveFrom: day(5), jobTitle: 'Y' })).status).toBe(400);
  });
});

describe('escopo de leitura (RBAC)', () => {
  it('gestor vê a equipa (directa e indirecta) e não o resto', async () => {
    const g = await login(app, 'gestor@alfa.example');
    const names = (await g.req('GET', '/v1/employees')).body.items.map((e: { fullName: string }) => e.fullName).sort();
    expect(names).toEqual(['Colaboradora Campo', 'Gestor Operações', 'Subordinado Indirecto']);
    expect((await g.req('GET', `/v1/employees/${ids.other}`)).status).toBe(403);
    const view = (await g.req('GET', `/v1/employees/${ids.col}`)).body;
    expect(view.sensitive).toBe('restricted'); expect(view.phone).toBeUndefined(); expect(view.current.contractType).toBeUndefined();
  });
  it('colaborador só se vê a si próprio', async () => {
    const c = await login(app, 'colab@alfa.example');
    expect((await c.req('GET', '/v1/employees')).body.items).toHaveLength(1);
    expect((await c.req('GET', `/v1/employees/${ids.mgr}`)).status).toBe(403);
  });
  it('admin gere colaboradores mas não vê dados sensíveis', async () => {
    const v = (await A.c.req('GET', `/v1/employees/${ids.col}`)).body;
    expect(v.sensitive).toBe('restricted');
    expect((await A.c.req('GET', `/v1/employees/${ids.col}?reveal=nuit`)).status).toBe(403);
  });
  it('cross-tenant -> 404', async () => {
    expect((await B.c.req('GET', `/v1/employees/${ids.col}`)).status).toBe(404);
    expect((await B.c.req('GET', '/v1/employees')).body.items).toHaveLength(0);
  });
});

describe('E1-5 perfil, mascaramento e cifra', () => {
  it('RH vê NUIT mascarado; revelar fica auditado', async () => {
    const v = (await hr.req('GET', `/v1/employees/${ids.col}`)).body;
    expect(v.sensitive.nuit).toBe('•••••3456');
    expect(v.completeness.percent).toBeGreaterThan(0); expect(v.completeness.missing).toContain('emergency_contact');
    const r = (await hr.req('GET', `/v1/employees/${ids.col}?reveal=nuit`)).body;
    expect(r.sensitive.nuit).toBe('400123456');
    const audit = (await A.c.req('GET', '/v1/audit?limit=200')).body.items.map((i: { action: string }) => i.action);
    expect(audit).toContain('employee.sensitive_viewed');
  });
  it('NUIT nunca fica em claro na base de dados e não decifra noutro tenant', async () => {
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    const row = (await a.query('select nuit_enc, tenant_id from employee_sensitive where employee_id = $1', [ids.col])).rows[0];
    await a.end();
    expect(row.nuit_enc).not.toContain('400123456');
    const fc = new FieldCipher(Buffer.alloc(32, 7).toString('base64'));
    expect(fc.decrypt(row.nuit_enc, row.tenant_id, 'nuit')).toBe('400123456');
    expect(() => fc.decrypt(row.nuit_enc, B.tenantId, 'nuit')).toThrow();
  });
  it('edição com versão desactualizada -> 409', async () => {
    expect((await hr.req('PATCH', `/v1/employees/${ids.sub}`, { version: 42, phone: '+258 84 000 0000' })).body.error).toBe('stale');
  });
});

describe('E1-6 portal do colaborador', () => {
  it('actualiza o próprio telefone e contacto de emergência (cifrado)', async () => {
    const c = await login(app, 'colab@alfa.example');
    expect((await c.req('PATCH', '/v1/me/employee', { phone: '+258 84 111 2222', emergencyContact: { name: 'Mãe Campo', phone: '+258 82 333 4444', relation: 'Mãe' } })).status).toBe(200);
    const me = (await c.req('GET', `/v1/employees/${ids.col}?reveal=emergencyContact`)).body;
    expect(me.phone).toBe('+258 84 111 2222');
    expect(me.sensitive.emergencyContact.name).toBe('Mãe Campo');
  });
  it('não pode alterar campos fora da lista (ex.: função)', async () => {
    const c = await login(app, 'colab@alfa.example');
    expect((await c.req('PATCH', '/v1/me/employee', { jobTitle: 'Directora' })).status).toBe(400);
    expect((await c.req('POST', '/v1/employees', {})).status).toBe(403);
  });
});

describe('estados do colaborador', () => {
  it('transições inválidas são recusadas', async () => {
    const v = (await hr.req('GET', `/v1/employees/${ids.sub}`)).body.version;
    expect((await hr.req('POST', `/v1/employees/${ids.sub}/status`, { to: 'ARCHIVED', reason: 'Teste', version: v })).body.error).toBe('invalid_transition');
  });
  it('cessação revoga o acesso do utilizador ligado', async () => {
    const c = await login(app, 'colab@alfa.example');
    const v = (await hr.req('GET', `/v1/employees/${ids.col}`)).body.version;
    expect((await hr.req('POST', `/v1/employees/${ids.col}/status`, { to: 'TERMINATED', reason: 'Fim de contrato', version: v })).status).toBe(200);
    expect((await c.req('GET', '/v1/me')).status).toBe(401);
  });
});

describe('E1-4 importação CSV', () => {
  const tpl = readFileSync(new URL('../../assets/essential-import-modelo.csv', import.meta.url), 'utf8');
  it('ficheiro com erros: relatório, nada importado, confirmação recusada', async () => {
    const r = await hr.req('POST', '/v1/employee-imports', { fileName: 'modelo.csv', csv: tpl });
    expect(r.status).toBe(201); expect(r.body.canConfirm).toBe(false);
    expect(r.body.report.errors.length).toBeGreaterThan(0); expect(r.body.report.duplicates.length).toBe(1);
    expect(r.body.message).toMatch(/Nenhum registo inválido foi importado/);
    expect((await hr.req('POST', `/v1/employee-imports/${r.body.id}/confirm`)).body.error).toBe('import_has_errors');
    expect((await hr.req('GET', '/v1/employees?q=Sintético')).body.items).toHaveLength(0);
  });
  it('ficheiro válido: importa tudo, cria unidade em falta; repetir não duplica', async () => {
    const csv = 'numero,nome_completo,email,departamento,funcao,data_admissao,tipo_contrato\nI-1,"Silva, Ana",ana@imp.example,Logística,Motorista,2025-02-01,Prazo certo\nI-2,Bruno Imp,bruno@imp.example,Operações,Técnico,2025-03-01,Prazo indeterminado\n';
    const v = await hr.req('POST', '/v1/employee-imports', { csv });
    expect(v.body.report.warnings[0].message).toMatch(/Logística/);
    const c = await hr.req('POST', `/v1/employee-imports/${v.body.id}/confirm`);
    expect(c.body.created).toBe(2);
    expect((await hr.req('POST', `/v1/employee-imports/${v.body.id}/confirm`)).body.replayed).toBe(true);
    const again = await hr.req('POST', '/v1/employee-imports', { csv });
    expect(again.body.report.alreadyImported).toBe(true); expect(again.body.canConfirm).toBe(false);
    const ana = (await hr.req('GET', '/v1/employees?q=Silva')).body.items[0];
    expect(ana).toMatchObject({ fullName: 'Silva, Ana', status: 'DRAFT', orgUnit: 'Logística' });
  });
  it('recusa fórmulas (CSV injection)', async () => {
    const r = await hr.req('POST', '/v1/employee-imports', { csv: 'numero,nome_completo,email,departamento,funcao,data_admissao,tipo_contrato\nZ-1,=HYPERLINK("x"),z@imp.example,,T,2025-01-01,Prazo certo\n' });
    expect(r.body.report.errors[0].message).toMatch(/fórmula/);
  });
  it('gestor não pode importar', async () => {
    const g = await login(app, 'gestor@alfa.example');
    expect((await g.req('POST', '/v1/employee-imports', { csv: 'a' })).status).toBe(403);
  });
});

describe('auditoria E1', () => {
  it('cadeia íntegra e acções registadas', async () => {
    const acts = (await A.c.req('GET', '/v1/audit?limit=200')).body.items.map((i: { action: string }) => i.action);
    for (const a of ['structure.unit_created', 'employee.created', 'employee.assignment_changed', 'employee.self_updated', 'employee.status_changed', 'import.validated', 'import.confirmed']) expect(acts).toContain(a);
    expect((await A.c.req('GET', '/v1/audit/verify')).body.ok).toBe(true);
  });
});
