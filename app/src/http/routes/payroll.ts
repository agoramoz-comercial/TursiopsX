import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { withoutTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { FieldCipher } from '../../crypto/field.js';
import { selfEmployeeId } from '../../people/service.js';
import { bankCsv, computePay, DEFAULT_RULES, TRANSITIONS, type Rules } from '../../payroll/engine.js';

const uuid = z.string().uuid();
const money = z.number().min(0).max(100_000_000).multipleOf(0.01);
const PayIn = z.object({
  baseSalary: money, allowances: money.default(0), dependants: z.number().int().min(0).max(20).default(0),
  nib: z.string().regex(/^[0-9]{21}$/, 'O NIB tem 21 dígitos.').optional(), version: z.number().int().optional(),
}).strict();
const RunIn = z.object({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, 'Período no formato AAAA-MM.') }).strict();
const ItemPatch = z.object({
  overtimeHours: z.number().min(0).max(200).multipleOf(0.25).optional(), absenceDays: z.number().min(0).max(31).multipleOf(0.5).optional(),
  bonus: money.optional(), otherDeductions: money.optional(),
}).strict();
const ReturnIn = z.object({ note: z.string().trim().min(10, 'Explique o que tem de ser corrigido (mín. 10 caracteres).').max(1000) }).strict();

const N = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const itemView = (i: Record<string, any>) => ({
  id: i.id, employeeId: i.employee_id, employeeNo: i.employee_no, fullName: i.full_name,
  baseSalary: N(i.base_salary), allowances: N(i.allowances), dependants: i.dependants,
  overtimeHours: N(i.overtime_hours), absenceDays: N(i.absence_days), bonus: N(i.bonus), otherDeductions: N(i.other_deductions),
  overtimePay: N(i.overtime_pay), absenceDeduction: N(i.absence_deduction), gross: N(i.gross),
  inssEmployee: N(i.inss_employee), inssEmployer: N(i.inss_employer), irps: N(i.irps), net: N(i.net),
});
const runView = (r: Record<string, any>) => ({
  id: r.id, period: r.period, status: r.status, returnNote: r.return_note, version: r.version,
  submittedBy: r.submitted_by, approvedBy: r.approved_by, calculatedAt: r.calculated_at, submittedAt: r.submitted_at, approvedAt: r.approved_at, paidAt: r.paid_at,
});
const sum = (items: ReturnType<typeof itemView>[], k: 'gross' | 'inssEmployee' | 'inssEmployer' | 'irps' | 'net') =>
  Math.round(items.reduce((a, i) => a + (i[k] ?? 0) * 100, 0)) / 100;

export function payrollRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o; const fc = new FieldCipher(o.fieldKey);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const ITEMS = `select i.*, e.employee_no, e.full_name from payroll_item i join employee e on e.id = i.employee_id where i.run_id = $1 order by e.employee_no`;

  async function runOr404(tx: Tx, req: FastifyRequest, p: Principal, forUpdate = false) {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const r = (await tx.query(`select * from payroll_run where id = $1${forUpdate ? ' for update' : ''}`, [id.data])).rows[0];
    if (!r) {
      const t = await withoutTenant(db, async (x) => (await x.query('select payroll_run_tenant_of($1) t', [id.data])).rows[0].t);
      if (t) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'payroll_run', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    return r;
  }
  function move(r: Record<string, any>, to: string) {
    if (!TRANSITIONS[r.status]?.includes(to)) throw conflict('invalid_state', `Não é possível passar de ${r.status} para ${to}.`);
  }
  async function full(tx: Tx, r: Record<string, any>) {
    const items = (await tx.query(ITEMS, [r.id])).rows.map(itemView);
    return { ...runView(r), items, totals: { headcount: items.length, gross: sum(items, 'gross'), inssEmployee: sum(items, 'inssEmployee'), inssEmployer: sum(items, 'inssEmployer'), irps: sum(items, 'irps'), net: sum(items, 'net') } };
  }

  // ---------- ficha salarial ----------
  secured(app, db, 'GET', '/v1/employees/:id/pay', { auth: 'session', permission: 'payroll.manage' }, async ({ req, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const r = (await tx.query('select * from employee_pay where employee_id = $1', [id.data])).rows[0];
    if (!r) throw notFound();
    return { employeeId: r.employee_id, baseSalary: N(r.base_salary), allowances: N(r.allowances), dependants: r.dependants, nibHint: r.nib_hint, version: r.version };
  });

  secured(app, db, 'PUT', '/v1/employees/:id/pay', { auth: 'session', permission: 'payroll.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const b = PayIn.parse(req.body);
    if (!(await tx.query('select 1 from employee where id = $1', [id.data])).rowCount) throw notFound();
    const cur = (await tx.query('select version, base_salary from employee_pay where employee_id = $1 for update', [id.data])).rows[0];
    if (cur && b.version !== cur.version) throw conflict('version_conflict', 'A ficha foi alterada por outra pessoa. Recarregue.');
    const nibEnc = b.nib ? fc.encrypt(b.nib, p.tenantId, 'nib') : null;
    const r = (await tx.query(
      `insert into employee_pay (employee_id, tenant_id, base_salary, allowances, dependants, nib_enc, nib_hint, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (employee_id) do update set base_salary = excluded.base_salary, allowances = excluded.allowances, dependants = excluded.dependants,
         nib_enc = coalesce(excluded.nib_enc, employee_pay.nib_enc), nib_hint = coalesce(excluded.nib_hint, employee_pay.nib_hint),
         updated_by = excluded.updated_by, updated_at = now(), version = employee_pay.version + 1
       returning version`,
      [id.data, p.tenantId, b.baseSalary, b.allowances, b.dependants, nibEnc, b.nib?.slice(-4) ?? null, p.userId])).rows[0];
    // nunca registar o NIB nem o salário em claro na auditoria: só o que mudou
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: cur ? 'payroll.pay_updated' : 'payroll.pay_created', resourceType: 'employee', resourceId: id.data,
      diff: { fields: ['baseSalary', 'allowances', 'dependants', ...(b.nib ? ['nib'] : [])], salaryChanged: !cur || Number(cur.base_salary) !== b.baseSalary }, ...ctx(req) });
    return { employeeId: id.data, version: r.version };
  });

  secured(app, db, 'GET', '/v1/payroll/employees', { auth: 'session', permission: 'payroll.manage' }, async ({ tx }) => ({
    items: (await tx.query(`select e.id, e.employee_no, e.full_name, e.status, ep.base_salary, ep.allowances, ep.dependants, ep.nib_hint, ep.version
                              from employee e left join employee_pay ep on ep.employee_id = e.id
                             where e.status not in ('TERMINATED','ARCHIVED') order by e.employee_no`)).rows
      .map((r) => ({ id: r.id, employeeNo: r.employee_no, fullName: r.full_name, status: r.status, baseSalary: N(r.base_salary), allowances: N(r.allowances), dependants: r.dependants, nibHint: r.nib_hint, version: r.version })),
  }));

  // ---------- processamentos ----------
  secured(app, db, 'GET', '/v1/payroll-runs', { auth: 'session', permission: 'payroll.manage' }, async ({ tx }) => ({
    items: (await tx.query(`select r.*, (select coalesce(sum(net),0) from payroll_item i where i.run_id = r.id) net, (select count(*)::int from payroll_item i where i.run_id = r.id) headcount
                              from payroll_run r order by period desc`)).rows.map((r) => ({ ...runView(r), net: N(r.net), headcount: r.headcount })),
  }));

  secured(app, db, 'POST', '/v1/payroll-runs', { auth: 'session', permission: 'payroll.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = RunIn.parse(req.body);
    let r;
    try {
      r = (await tx.query(`insert into payroll_run (tenant_id, period, rules, created_by) values ($1,$2,$3,$4) returning *`, [p.tenantId, b.period, JSON.stringify(DEFAULT_RULES), p.userId])).rows[0];
    } catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('period_exists', 'Já existe um processamento para este mês.'); throw e; }
    const end = `${b.period}-01`;
    await tx.query(
      `insert into payroll_item (tenant_id, run_id, employee_id, base_salary, allowances, dependants)
       select $1, $2, e.id, ep.base_salary, ep.allowances, ep.dependants from employee e join employee_pay ep on ep.employee_id = e.id
        where e.status not in ('DRAFT','TERMINATED','ARCHIVED') and e.hire_date < ($3::date + interval '1 month')`, [p.tenantId, r.id, end]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.run_created', resourceType: 'payroll_run', resourceId: r.id, diff: { period: b.period }, ...ctx(req) });
    reply.code(201); return full(tx, r);
  });

  secured(app, db, 'GET', '/v1/payroll-runs/:id', { auth: 'session', permission: 'payroll.manage' }, async ({ req, p, tx }) => full(tx, await runOr404(tx, req, p)));

  secured(app, db, 'PATCH', '/v1/payroll-runs/:id/items/:itemId', { auth: 'session', permission: 'payroll.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p, true);
    if (!['DRAFT', 'CALCULATED'].includes(r.status)) throw conflict('locked', 'Este processamento já foi submetido; peça a devolução para corrigir.');
    const itemId = uuid.safeParse((req.params as { itemId: string }).itemId); if (!itemId.success) throw notFound();
    const b = ItemPatch.parse(req.body);
    const u = await tx.query(
      `update payroll_item set overtime_hours = coalesce($3, overtime_hours), absence_days = coalesce($4, absence_days), bonus = coalesce($5, bonus), other_deductions = coalesce($6, other_deductions),
         overtime_pay = null, absence_deduction = null, gross = null, inss_employee = null, inss_employer = null, irps = null, net = null
       where id = $1 and run_id = $2`, [itemId.data, r.id, b.overtimeHours ?? null, b.absenceDays ?? null, b.bonus ?? null, b.otherDeductions ?? null]);
    if (!u.rowCount) throw notFound();
    // qualquer alteração invalida o cálculo anterior
    const nr = (await tx.query(`update payroll_run set status = 'DRAFT', version = version + 1 where id = $1 returning *`, [r.id])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.item_updated', resourceType: 'payroll_run', resourceId: r.id, diff: { itemId: itemId.data, ...b }, ...ctx(req) });
    return full(tx, nr);
  });

  secured(app, db, 'POST', '/v1/payroll-runs/:id/calculate', { auth: 'session', permission: 'payroll.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p, true);
    if (r.status !== 'DRAFT') move(r, 'CALCULATED');
    const rules = r.rules as Rules;
    for (const i of (await tx.query('select * from payroll_item where run_id = $1', [r.id])).rows) {
      const c = computePay({ baseSalary: Number(i.base_salary), allowances: Number(i.allowances), dependants: i.dependants, overtimeHours: Number(i.overtime_hours), absenceDays: Number(i.absence_days), bonus: Number(i.bonus), otherDeductions: Number(i.other_deductions) }, rules);
      await tx.query(`update payroll_item set overtime_pay=$2, absence_deduction=$3, gross=$4, inss_employee=$5, inss_employer=$6, irps=$7, net=$8 where id = $1`,
        [i.id, c.overtimePay, c.absenceDeduction, c.gross, c.inssEmployee, c.inssEmployer, c.irps, c.net]);
    }
    const nr = (await tx.query(`update payroll_run set status = 'CALCULATED', calculated_at = now(), version = version + 1 where id = $1 returning *`, [r.id])).rows[0];
    const out = await full(tx, nr);
    if (out.items.some((i) => (i.net ?? 0) < 0)) throw new HttpError(422, 'negative_net', 'Há colaboradores com líquido negativo: reveja os descontos.');
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.calculated', resourceType: 'payroll_run', resourceId: r.id, diff: out.totals, ...ctx(req) });
    return out;
  });

  secured(app, db, 'POST', '/v1/payroll-runs/:id/submit', { auth: 'session', permission: 'payroll.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p, true); move(r, 'SUBMITTED');
    const nr = (await tx.query(`update payroll_run set status = 'SUBMITTED', submitted_by = $2, submitted_at = now(), return_note = null, version = version + 1 where id = $1 returning *`, [r.id, p.userId])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.submitted', resourceType: 'payroll_run', resourceId: r.id, ...ctx(req) });
    return full(tx, nr);
  });

  secured(app, db, 'POST', '/v1/payroll-runs/:id/return', { auth: 'session', permission: 'payroll.approve', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p, true);
    const b = ReturnIn.parse(req.body);
    if (r.status !== 'SUBMITTED') throw conflict('invalid_state', 'Só se devolve um processamento submetido.');
    const nr = (await tx.query(`update payroll_run set status = 'CALCULATED', return_note = $2, submitted_by = null, submitted_at = null, version = version + 1 where id = $1 returning *`, [r.id, b.note])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.returned', resourceType: 'payroll_run', resourceId: r.id, diff: { note: b.note }, ...ctx(req) });
    return full(tx, nr);
  });

  secured(app, db, 'POST', '/v1/payroll-runs/:id/approve', { auth: 'session', permission: 'payroll.approve', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p, true); move(r, 'APPROVED');
    if (r.submitted_by === p.userId) throw forbidden('segregation_of_duties', 'Separação de funções: quem submeteu o processamento não o pode aprovar.');
    const nr = (await tx.query(`update payroll_run set status = 'APPROVED', approved_by = $2, approved_at = now(), version = version + 1 where id = $1 returning *`, [r.id, p.userId])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.approved', resourceType: 'payroll_run', resourceId: r.id, ...ctx(req) });
    return full(tx, nr);
  });

  secured(app, db, 'POST', '/v1/payroll-runs/:id/pay', { auth: 'session', permission: 'payroll.approve', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p, true); move(r, 'PAID');
    const nr = (await tx.query(`update payroll_run set status = 'PAID', paid_by = $2, paid_at = now(), version = version + 1 where id = $1 returning *`, [r.id, p.userId])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.paid', resourceType: 'payroll_run', resourceId: r.id, ...ctx(req) });
    return full(tx, nr);
  });

  // ---------- exportações ----------
  secured(app, db, 'GET', '/v1/payroll-runs/:id/bank.csv', { auth: 'session', permission: 'payroll.approve', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const r = await runOr404(tx, req, p);
    if (!['APPROVED', 'PAID'].includes(r.status)) throw conflict('not_approved', 'O ficheiro do banco só existe depois da aprovação.');
    const rows = (await tx.query(`select e.employee_no, e.full_name, i.net, ep.nib_enc from payroll_item i join employee e on e.id = i.employee_id left join employee_pay ep on ep.employee_id = i.employee_id where i.run_id = $1 order by e.employee_no`, [r.id])).rows;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'payroll.bank_file_exported', resourceType: 'payroll_run', resourceId: r.id, diff: { rows: rows.length }, ...ctx(req) });
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="banco-${r.period}.csv"`).header('cache-control', 'no-store');
    return bankCsv(rows.map((x) => ({ employeeNo: x.employee_no, name: x.full_name, nib: x.nib_enc ? fc.decrypt(x.nib_enc, p.tenantId, 'nib') : null, net: Number(x.net) })));
  });

  secured(app, db, 'GET', '/v1/payroll-runs/:id/declarations', { auth: 'session', permission: 'payroll.manage' }, async ({ req, p, tx }) => {
    const r = await runOr404(tx, req, p);
    if (!['APPROVED', 'PAID'].includes(r.status)) throw conflict('not_approved', 'As declarações só se geram depois da aprovação.');
    const f = await full(tx, r);
    const [y, m] = (r.period as string).split('-').map(Number) as [number, number];
    const due = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 10)).toISOString().slice(0, 10);
    return {
      period: r.period, dueDate: due, note: 'Valores a validar com contabilista antes da entrega.',
      inss: { workers: f.items.length, base: f.totals.gross, employee: f.totals.inssEmployee, employer: f.totals.inssEmployer, total: Math.round((f.totals.inssEmployee + f.totals.inssEmployer) * 100) / 100,
        lines: f.items.map((i) => ({ employeeNo: i.employeeNo, fullName: i.fullName, base: i.gross, employee: i.inssEmployee, employer: i.inssEmployer })) },
      irps: { withheld: f.totals.irps, lines: f.items.map((i) => ({ employeeNo: i.employeeNo, fullName: i.fullName, gross: i.gross, dependants: i.dependants, irps: i.irps })) },
    };
  });

  // ---------- portal do colaborador ----------
  secured(app, db, 'GET', '/v1/me/payslips', { auth: 'session' }, async ({ p, tx }) => {
    const me = await selfEmployeeId(tx, p.userId); if (!me) return { items: [] };
    const rows = (await tx.query(`select i.id, r.period, i.gross, i.net from payroll_item i join payroll_run r on r.id = i.run_id where i.employee_id = $1 and r.status in ('APPROVED','PAID') order by r.period desc`, [me])).rows;
    return { items: rows.map((x) => ({ id: x.id, period: x.period, gross: N(x.gross), net: N(x.net) })) };
  });

  secured(app, db, 'GET', '/v1/me/payslips/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const me = await selfEmployeeId(tx, p.userId); if (!me) throw notFound();
    const x = (await tx.query(`select i.*, e.employee_no, e.full_name, r.period, r.status from payroll_item i join payroll_run r on r.id = i.run_id join employee e on e.id = i.employee_id
                                where i.id = $1 and i.employee_id = $2 and r.status in ('APPROVED','PAID')`, [id.data, me])).rows[0];
    if (!x) throw notFound();
    return { period: x.period, status: x.status, ...itemView(x) };
  });
}
