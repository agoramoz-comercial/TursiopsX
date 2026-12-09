import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { computePay, irps, bankCsv } from '../src/payroll/engine.js';
import { adminWithMfa, Client, dropDb, freshDb, loginWithMfa, makeApp, PASS } from './setup.js';

describe('motor de payroll (puro)', () => {
  it('IRPS segue a tabela do art. 65-A (exemplos do motor do site)', () => {
    expect(irps(125000, 0)).toBe(23437.5);
    expect(irps(25000, 0)).toBe(612.5);
    expect(irps(20000, 0)).toBe(0);
    expect(irps(20750, 2)).toBe(0); // sem retenção para 2 dependentes neste escalão
    expect(irps(200000, 9)).toBe(irps(200000, 4)); // 4+ dependentes partilham a coluna
  });
  it('bruto, INSS 3%/4%, horas extra e faltas', () => {
    const r = computePay({ baseSalary: 39000, allowances: 1000, dependants: 1, overtimeHours: 10, absenceDays: 1, bonus: 0, otherDeductions: 500 });
    expect(r.overtimePay).toBe(3000); // 39000/195*1.5*10
    expect(r.absenceDeduction).toBe(1300);
    expect(r.gross).toBe(41700);
    expect(r.inssEmployee).toBe(1251); expect(r.inssEmployer).toBe(1668);
    expect(r.irps).toBe(irps(41700, 1));
    expect(r.net).toBe(Math.round((41700 - 1251 - r.irps - 500) * 100) / 100);
  });
  it('ficheiro do banco neutraliza fórmulas', () => {
    expect(bankCsv([{ employeeNo: '=1+1', name: 'A "B"', nib: null, net: 10 }])).toContain(`"'=1+1";"A ""B""";"";10.00`);
  });
});

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, col: Client;
const E = {} as Record<string, string>;
let runId = '';
const NIB = '000100000012345678901';
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => { const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  const mk = async (email: string, roles: string[]) => {
    const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
  };
  await mk('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  const uc = await mk('col@alfa.example', ['employee']); col = await loginWithMfa(app, 'col@alfa.example');
  const emp = async (no: string, name: string, extra: Record<string, unknown> = {}) => {
    const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
  };
  E.a = await emp('P-1', 'Ana Payroll', { userId: uc });
  E.b = await emp('P-2', 'Bento Payroll');
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('payroll real', () => {
  it('ficha salarial: só RH/admin; NIB cifrado e nunca devolvido', async () => {
    expect((await col.req('PUT', `/v1/employees/${E.a}/pay`, { baseSalary: 125000 })).status).toBe(403);
    expect((await hr.req('PUT', `/v1/employees/${E.a}/pay`, { baseSalary: 125000, dependants: 0, nib: NIB })).status).toBe(200);
    expect((await hr.req('PUT', `/v1/employees/${E.b}/pay`, { baseSalary: 25000, allowances: 0 })).status).toBe(200);
    expect((await hr.req('PUT', `/v1/employees/${E.b}/pay`, { baseSalary: 26000, version: 9 })).body.error).toBe('version_conflict');
    const g = await hr.req('GET', `/v1/employees/${E.a}/pay`);
    expect(g.body).toMatchObject({ baseSalary: 125000, nibHint: '8901' }); expect(JSON.stringify(g.body)).not.toContain(NIB);
    const list = (await hr.req('GET', '/v1/payroll/employees')).body.items;
    expect(list.find((e: any) => e.id === E.a)).toMatchObject({ baseSalary: 125000, nibHint: '8901' }); expect(JSON.stringify(list)).not.toContain(NIB);
    expect((await col.req('GET', '/v1/payroll/employees')).status).toBe(403);
    const raw = await owner((c) => c.query('select nib_enc from employee_pay where employee_id = $1', [E.a]));
    expect(raw.rows[0].nib_enc).not.toContain(NIB);
    const aud = await owner((c) => c.query("select diff::text d from audit_event where action like 'payroll.pay_%'"));
    for (const r of aud.rows) { expect(r.d).not.toContain(NIB); expect(r.d).not.toContain('125000'); }
  });

  it('ciclo: criar → editar → calcular → submeter; período único', async () => {
    const c = await hr.req('POST', '/v1/payroll-runs', { period: '2026-11' });
    expect(c.status).toBe(201); runId = c.body.id; expect(c.body.items).toHaveLength(2);
    expect((await hr.req('POST', '/v1/payroll-runs', { period: '2026-11' })).body.error).toBe('period_exists');
    expect((await hr.req('POST', `/v1/payroll-runs/${runId}/submit`)).body.error).toBe('invalid_state');
    const calc = await hr.req('POST', `/v1/payroll-runs/${runId}/calculate`);
    const ana = calc.body.items.find((i: any) => i.employeeNo === 'P-1');
    expect(ana).toMatchObject({ gross: 125000, inssEmployee: 3750, inssEmployer: 5000, irps: 23437.5, net: 97812.5 });
    const bento = calc.body.items.find((i: any) => i.employeeNo === 'P-2');
    const ed = await hr.req('PATCH', `/v1/payroll-runs/${runId}/items/${bento.id}`, { overtimeHours: 4 });
    expect(ed.body.status).toBe('DRAFT');
    const recalc = await hr.req('POST', `/v1/payroll-runs/${runId}/calculate`);
    expect(recalc.body.items.find((i: any) => i.employeeNo === 'P-2').overtimePay).toBeCloseTo(25000 / 195 * 1.5 * 4, 2);
    expect(recalc.body.totals.headcount).toBe(2);
    expect((await hr.req('POST', `/v1/payroll-runs/${runId}/submit`)).body.status).toBe('SUBMITTED');
    expect((await hr.req('PATCH', `/v1/payroll-runs/${runId}/items/${bento.id}`, { bonus: 100 })).body.error).toBe('locked');
  });

  it('separação de funções: RH não aprova; admin que submete não aprova o próprio', async () => {
    expect((await hr.req('POST', `/v1/payroll-runs/${runId}/approve`)).status).toBe(403);
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/return`, { note: 'curto' })).status).toBe(400);
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/return`, { note: 'Rever horas extra do Bento.' })).body.status).toBe('CALCULATED');
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/submit`)).body.status).toBe('SUBMITTED');
    const self = await A.c.req('POST', `/v1/payroll-runs/${runId}/approve`);
    expect(self.status).toBe(403); expect(self.body.error).toBe('segregation_of_duties');
    await expect(owner((c) => c.query("update payroll_run set approved_by = submitted_by, status = 'APPROVED'"))).rejects.toThrow(/payroll_sod/);
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/return`, { note: 'Devolvido para o RH submeter.' })).status).toBe(200);
    expect((await hr.req('POST', `/v1/payroll-runs/${runId}/submit`)).status).toBe(200);
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/approve`)).body.status).toBe('APPROVED');
  });

  it('aprovado é imutável; ficheiro do banco e declarações; pagamento', async () => {
    await expect(owner((c) => c.query('update payroll_item set net = 1'))).rejects.toThrow(/immutable/);
    await expect(owner((c) => c.query("update payroll_run set period = '2020-01'"))).rejects.toThrow(/immutable/);
    expect((await hr.req('GET', `/v1/payroll-runs/${runId}/bank.csv`)).status).toBe(403);
    const csv = await A.c.req('GET', `/v1/payroll-runs/${runId}/bank.csv`);
    expect(csv.headers['content-type']).toContain('text/csv'); expect(csv.raw.toString()).toContain(`"${NIB}";97812.50`);
    const d = await hr.req('GET', `/v1/payroll-runs/${runId}/declarations`);
    expect(d.body.dueDate).toBe('2026-12-10'); expect(d.body.inss.employee).toBe(3750 + d.body.inss.lines[1].employee);
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/pay`)).body.status).toBe('PAID');
    expect((await A.c.req('POST', `/v1/payroll-runs/${runId}/pay`)).body.error).toBe('invalid_state');
    const actions = (await owner((c) => c.query("select action from audit_event where resource_id = $1 order by seq", [runId]))).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['payroll.run_created', 'payroll.calculated', 'payroll.submitted', 'payroll.returned', 'payroll.approved', 'payroll.bank_file_exported', 'payroll.paid']));
  });

  it('portal: o colaborador vê só os seus recibos', async () => {
    const l = await col.req('GET', '/v1/me/payslips');
    expect(l.body.items).toHaveLength(1); expect(l.body.items[0]).toMatchObject({ period: '2026-11', net: 97812.5 });
    expect((await col.req('GET', `/v1/me/payslips/${l.body.items[0].id}`)).body).toMatchObject({ irps: 23437.5, fullName: 'Ana Payroll' });
    const other = (await A.c.req('GET', `/v1/payroll-runs/${runId}`)).body.items.find((i: any) => i.employeeNo === 'P-2').id;
    expect((await col.req('GET', `/v1/me/payslips/${other}`)).status).toBe(404);
    expect((await col.req('GET', `/v1/payroll-runs/${runId}`)).status).toBe(403);
  });

  it('isolamento entre empresas (RLS) e registo de tentativa', async () => {
    expect((await B.c.req('GET', `/v1/payroll-runs/${runId}`)).status).toBe(404);
    expect((await B.c.req('GET', '/v1/payroll-runs')).body.items).toHaveLength(0);
    const ev = await owner((c) => c.query("select 1 from security_event where kind = 'security.cross_tenant_attempt' and detail->>'resource' = 'payroll_run'"));
    expect(ev.rowCount).toBe(1);
  });
});
