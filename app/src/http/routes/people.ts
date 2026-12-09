import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Db, Tx } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { authorize } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { revokeUserSessions } from '../../auth/session.js';
import { FieldCipher } from '../../crypto/field.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { parseCsv } from '../../people/csv.js';
import { assertHandoverClosed, cancelOpenHandover, openHandover } from '../../knowledge/service.js';
import {
  CONTRACT_TYPES, TRANSITIONS, assertCanRead, completeness, currentRecord, loadEmployeeOr404,
  managerCreatesCycle, mask, selfEmployeeId, today, visibleEmployeeIds,
} from '../../people/service.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s), 'Data inválida');
const phone = z.string().trim().regex(/^\+?[0-9 ]{9,16}$/, 'Telefone inválido');
const email = z.string().trim().toLowerCase().email().max(254);
const nuit = z.string().regex(/^\d{9}$/, 'O NUIT deve ter 9 dígitos');

const UnitIn = z.object({ name: z.string().trim().min(1).max(120), code: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/).optional(), parentId: uuid.nullable().optional() });
const UnitPatch = UnitIn.partial().extend({ version: z.number().int() });
const EmpIn = z.object({
  employeeNo: z.string().trim().min(1).max(30), fullName: z.string().trim().min(2).max(200),
  workEmail: email.optional(), phone: phone.optional(), hireDate: isoDate,
  orgUnitId: uuid.optional(), jobTitle: z.string().trim().min(1).max(120), managerEmployeeId: uuid.optional(),
  contractType: z.enum(CONTRACT_TYPES), userId: uuid.optional(),
  nuit: nuit.optional(), idDocument: z.string().trim().min(4).max(40).optional(),
});
const EmpPatch = z.object({ version: z.number().int(), fullName: z.string().trim().min(2).max(200).optional(), workEmail: email.nullable().optional(), phone: phone.nullable().optional(), nuit: nuit.optional(), idDocument: z.string().trim().min(4).max(40).optional() });
const SelfPatch = z.object({ phone: phone.nullable().optional(), emergencyContact: z.object({ name: z.string().trim().min(2).max(120), phone, relation: z.string().trim().max(40).optional() }).optional() }).strict();
const AssignIn = z.object({ effectiveFrom: isoDate, orgUnitId: uuid.nullable().optional(), jobTitle: z.string().trim().min(1).max(120).optional(), managerEmployeeId: uuid.nullable().optional(), contractType: z.enum(CONTRACT_TYPES).optional(), reason: z.string().trim().min(2).max(300) });
const StatusIn = z.object({ to: z.enum(['ACTIVE', 'INVITED', 'ONBOARDING', 'SUSPENDED', 'TERMINATION_PENDING', 'TERMINATED', 'ARCHIVED']), reason: z.string().trim().min(2).max(300), effectiveDate: isoDate.optional(), version: z.number().int() });
const ImportIn = z.object({ fileName: z.string().max(200).optional(), csv: z.string().min(1).max(2_000_000) });

const IMPORT_HEADERS = ['numero', 'nome_completo', 'email', 'departamento', 'funcao', 'data_admissao', 'tipo_contrato'] as const;

export function peopleRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o; const fc = new FieldCipher(o.fieldKey);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });

  async function employeeOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string): Promise<Record<string, any>> {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const e = (await tx.query('select * from employee where id = $1', [id.data])).rows[0];
    if (!e) {
      const other = (await tx.query('select employee_tenant_of($1) t', [id.data])).rows[0].t;
      if (other) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'employee', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    return e;
  }
  const pgCode = (e: unknown) => (e as { code?: string; message?: string });

  // ---------------- estrutura ----------------
  secured(app, db, 'GET', '/v1/org-units', { auth: 'session', permission: 'tenant.read' }, async ({ tx }) => {
    const { rows } = await tx.query(
      `select ou.id, ou.name, ou.code, ou.parent_id "parentId", ou.version,
              (select count(*)::int from employment_record er where er.org_unit_id = ou.id and er.effective_to is null) "headcount"
         from org_unit ou order by ou.name`);
    return { items: rows };
  });

  secured(app, db, 'POST', '/v1/org-units', { auth: 'session', permission: 'tenant.configure', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = UnitIn.parse(req.body);
    try {
      const id = (await tx.query('insert into org_unit (tenant_id, name, code, parent_id) values ($1,$2,$3,$4) returning id', [p.tenantId, b.name, b.code ?? null, b.parentId ?? null])).rows[0].id;
      await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'structure.unit_created', resourceType: 'org_unit', resourceId: id, diff: b, ...ctx(req) });
      return reply.code(201).send({ id });
    } catch (e) {
      if (pgCode(e).code === '23505') throw conflict('duplicate', 'Já existe uma unidade com este nome ou código.');
      if (pgCode(e).code === '23503') throw new HttpError(400, 'invalid_parent', 'Unidade superior inválida.');
      throw e;
    }
  });

  secured(app, db, 'PATCH', '/v1/org-units/:id', { auth: 'session', permission: 'tenant.configure', mfa: 'required' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const b = UnitPatch.parse(req.body);
    const cur = (await tx.query('select * from org_unit where id = $1', [id.data])).rows[0]; if (!cur) throw notFound();
    if (cur.version !== b.version) throw conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
    try {
      await tx.query('update org_unit set name = $2, code = $3, parent_id = $4, version = version + 1 where id = $1',
        [id.data, b.name ?? cur.name, b.code === undefined ? cur.code : b.code, b.parentId === undefined ? cur.parent_id : b.parentId]);
    } catch (e) {
      const c = pgCode(e);
      if (c.code === '23514') throw conflict('cycle', 'Uma unidade não pode depender de si própria nem criar um ciclo.');
      if (c.code === '23505') throw conflict('duplicate', 'Já existe uma unidade com este nome ou código.');
      throw e;
    }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'structure.unit_changed', resourceType: 'org_unit', resourceId: id.data, diff: { before: { name: cur.name, parentId: cur.parent_id }, after: b }, ...ctx(req) });
    return { id: id.data, version: cur.version + 1 };
  });

  // ---------------- colaboradores ----------------
  secured(app, db, 'GET', '/v1/employees', { auth: 'session', permission: 'employee.read' }, async ({ req, p, tx }) => {
    const q = z.object({ q: z.string().max(100).optional(), status: z.string().max(30).optional(), orgUnitId: uuid.optional() }).parse(req.query);
    const vis = await visibleEmployeeIds(tx, p);
    const { rows } = await tx.query(
      `select e.id, e.employee_no "employeeNo", e.full_name "fullName", e.work_email "workEmail", e.status, e.hire_date::text "hireDate",
              er.job_title "jobTitle", ou.name "orgUnit", er.org_unit_id "orgUnitId", m.full_name "manager", er.manager_employee_id "managerEmployeeId"
         from employee e
         left join employment_record er on er.employee_id = e.id and er.effective_to is null
         left join org_unit ou on ou.id = er.org_unit_id
         left join employee m on m.id = er.manager_employee_id
        where ($1::uuid[] is null or e.id = any($1))
          and ($2::text is null or e.full_name ilike '%' || $2 || '%' or e.employee_no ilike $2 || '%' or er.job_title ilike '%' || $2 || '%')
          and ($3::text is null or e.status = $3) and ($4::uuid is null or er.org_unit_id = $4)
        order by e.full_name limit 500`, [vis, q.q?.replace(/[%_\\]/g, '\\$&') ?? null, q.status ?? null, q.orgUnitId ?? null]);
    return { items: rows };
  });

  secured(app, db, 'POST', '/v1/employees', { auth: 'session', permission: 'employee.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = EmpIn.parse(req.body);
    const idem = req.headers['idempotency-key']; const key = typeof idem === 'string' && idem.length <= 100 ? idem : null;
    if (key) { const prev = (await tx.query('select id from employee where idempotency_key = $1', [key])).rows[0]; if (prev) return reply.code(200).send({ id: prev.id, replayed: true }); }
    if (b.managerEmployeeId && !(await tx.query('select 1 from employee where id = $1', [b.managerEmployeeId])).rowCount) throw new HttpError(400, 'invalid_manager', 'Gestor inválido.');
    if (b.orgUnitId && !(await tx.query('select 1 from org_unit where id = $1', [b.orgUnitId])).rowCount) throw new HttpError(400, 'invalid_unit', 'Unidade inválida.');
    if (b.userId && !(await tx.query('select 1 from app_user where id = $1', [b.userId])).rowCount) throw new HttpError(400, 'invalid_user', 'Utilizador inválido.');
    const status = b.hireDate <= today() ? 'ACTIVE' : 'DRAFT';
    let id: string;
    try {
      id = (await tx.query(
        `insert into employee (tenant_id, employee_no, full_name, work_email, phone, status, hire_date, user_id, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [p.tenantId, b.employeeNo, b.fullName, b.workEmail ?? null, b.phone ?? null, status, b.hireDate, b.userId ?? null, key])).rows[0].id;
    } catch (e) { if (pgCode(e).code === '23505') throw conflict('duplicate', 'Já existe um colaborador com este número, email ou utilizador.'); throw e; }
    await tx.query(
      `insert into employment_record (tenant_id, employee_id, org_unit_id, job_title, manager_employee_id, contract_type, effective_from, reason, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'Admissão',$8)`, [p.tenantId, id, b.orgUnitId ?? null, b.jobTitle, b.managerEmployeeId ?? null, b.contractType, b.hireDate, p.userId]);
    if (b.nuit || b.idDocument)
      await tx.query('insert into employee_sensitive (employee_id, tenant_id, nuit_enc, nuit_hint, id_doc_enc) values ($1,$2,$3,$4,$5)',
        [id, p.tenantId, b.nuit ? fc.encrypt(b.nuit, p.tenantId, 'nuit') : null, b.nuit?.slice(-4) ?? null, b.idDocument ? fc.encrypt(b.idDocument, p.tenantId, 'id_doc') : null]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.created', resourceType: 'employee', resourceId: id,
      diff: { employeeNo: b.employeeNo, status, jobTitle: b.jobTitle, sensitive: { nuit: !!b.nuit, idDocument: !!b.idDocument } }, ...ctx(req) });
    return reply.code(201).send({ id, status });
  });

  secured(app, db, 'GET', '/v1/employees/:id', { auth: 'session', permission: 'employee.read' }, async ({ req, p, tx }) => {
    const e = await employeeOr404(tx, req, p, (req.params as { id: string }).id);
    await assertCanRead(tx, p, e.id);
    const self = (await selfEmployeeId(tx, p.userId)) === e.id;
    const rec = await currentRecord(tx, e.id);
    const sens = (await tx.query('select * from employee_sensitive where employee_id = $1', [e.id])).rows[0];
    const canSensitive = self || p.grants.get('employee.read_sensitive') === 'tenant';
    const reveal = z.object({ reveal: z.enum(['nuit', 'idDocument', 'emergencyContact']).optional() }).parse(req.query).reveal;
    let revealed: Record<string, unknown> | undefined;
    if (reveal) {
      if (!canSensitive) throw forbidden();
      const col = { nuit: ['nuit_enc', 'nuit'], idDocument: ['id_doc_enc', 'id_doc'], emergencyContact: ['emergency_contact_enc', 'emergency_contact'] }[reveal];
      const blob = sens?.[col[0]!];
      revealed = { [reveal]: blob ? (reveal === 'emergencyContact' ? JSON.parse(fc.decrypt(blob, p.tenantId, col[1]!)) : fc.decrypt(blob, p.tenantId, col[1]!)) : null };
      if (!self) await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.sensitive_viewed', resourceType: 'employee', resourceId: e.id, diff: { field: reveal }, ...ctx(req) });
    }
    const basicOnly = !self && p.grants.get('employee.read') === 'team';
    return {
      id: e.id, employeeNo: e.employee_no, fullName: e.full_name, status: e.status, version: e.version,
      workEmail: e.work_email, phone: basicOnly ? undefined : e.phone, hireDate: e.hire_date.toISOString?.().slice(0, 10) ?? e.hire_date,
      terminationDate: e.termination_date,
      current: rec && { jobTitle: rec.job_title, orgUnitId: rec.org_unit_id, orgUnit: rec.org_unit_name, managerEmployeeId: rec.manager_employee_id, manager: rec.manager_name, contractType: basicOnly ? undefined : rec.contract_type, effectiveFrom: rec.effective_from },
      sensitive: canSensitive ? { nuit: mask(sens?.nuit_hint), hasIdDocument: !!sens?.id_doc_enc, hasEmergencyContact: !!sens?.emergency_contact_enc, ...revealed } : 'restricted',
      completeness: basicOnly ? undefined : completeness(e, rec, sens),
    };
  });

  secured(app, db, 'PATCH', '/v1/employees/:id', { auth: 'session', permission: 'employee.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const e = await employeeOr404(tx, req, p, (req.params as { id: string }).id);
    const b = EmpPatch.parse(req.body);
    if (b.version !== e.version) throw conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
    try {
      await tx.query('update employee set full_name = $2, work_email = $3, phone = $4, version = version + 1, updated_at = now() where id = $1',
        [e.id, b.fullName ?? e.full_name, b.workEmail === undefined ? e.work_email : b.workEmail, b.phone === undefined ? e.phone : b.phone]);
    } catch (x) { if (pgCode(x).code === '23505') throw conflict('duplicate', 'Email já usado por outro colaborador.'); throw x; }
    if (b.nuit || b.idDocument) {
      if (p.grants.get('employee.read_sensitive') !== 'tenant') throw forbidden('sensitive_forbidden', 'Sem permissão para alterar dados sensíveis.');
      await tx.query(
        `insert into employee_sensitive (employee_id, tenant_id, nuit_enc, nuit_hint, id_doc_enc) values ($1,$2,$3,$4,$5)
         on conflict (employee_id) do update set nuit_enc = coalesce(excluded.nuit_enc, employee_sensitive.nuit_enc), nuit_hint = coalesce(excluded.nuit_hint, employee_sensitive.nuit_hint),
           id_doc_enc = coalesce(excluded.id_doc_enc, employee_sensitive.id_doc_enc), updated_at = now()`,
        [e.id, p.tenantId, b.nuit ? fc.encrypt(b.nuit, p.tenantId, 'nuit') : null, b.nuit?.slice(-4) ?? null, b.idDocument ? fc.encrypt(b.idDocument, p.tenantId, 'id_doc') : null]);
    }
    const changed = Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'version').map(([k, v]) => [k, k === 'nuit' || k === 'idDocument' ? '***' : v]));
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.updated', resourceType: 'employee', resourceId: e.id, diff: { before: { fullName: e.full_name, workEmail: e.work_email, phone: e.phone }, changed }, ...ctx(req) });
    return { id: e.id, version: e.version + 1 };
  });

  secured(app, db, 'GET', '/v1/employees/:id/history', { auth: 'session', permission: 'employee.read' }, async ({ req, p, tx }) => {
    const e = await employeeOr404(tx, req, p, (req.params as { id: string }).id);
    await assertCanRead(tx, p, e.id);
    const { rows } = await tx.query(
      `select er.effective_from::text "effectiveFrom", er.effective_to::text "effectiveTo", er.job_title "jobTitle", ou.name "orgUnit",
              m.full_name manager, er.contract_type "contractType", er.reason
         from employment_record er left join org_unit ou on ou.id = er.org_unit_id left join employee m on m.id = er.manager_employee_id
        where er.employee_id = $1 order by er.effective_from`, [e.id]);
    return { items: rows };
  });

  secured(app, db, 'POST', '/v1/employees/:id/assignments', { auth: 'session', permission: 'employee.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const e = await employeeOr404(tx, req, p, (req.params as { id: string }).id);
    const b = AssignIn.parse(req.body);
    const last = (await tx.query('select * from employment_record where employee_id = $1 and effective_to is null for update', [e.id])).rows[0];
    if (!last) throw conflict('no_open_record', 'O colaborador não tem um registo em vigor.');
    const lastFrom = last.effective_from.toISOString?.().slice(0, 10) ?? String(last.effective_from);
    if (b.effectiveFrom <= lastFrom) throw conflict('not_after_current', 'A data de efeito tem de ser posterior ao registo em vigor (' + lastFrom + '). O histórico não pode ser reescrito.');
    const manager = b.managerEmployeeId === undefined ? last.manager_employee_id : b.managerEmployeeId;
    if (manager && !(await tx.query('select 1 from employee where id = $1', [manager])).rowCount) throw new HttpError(400, 'invalid_manager', 'Gestor inválido.');
    if (await managerCreatesCycle(tx, e.id, manager)) throw conflict('manager_cycle', 'O gestor indicado depende deste colaborador (ciclo de chefias).');
    const unit = b.orgUnitId === undefined ? last.org_unit_id : b.orgUnitId;
    if (unit && !(await tx.query('select 1 from org_unit where id = $1', [unit])).rowCount) throw new HttpError(400, 'invalid_unit', 'Unidade inválida.');
    await tx.query('update employment_record set effective_to = $2 where id = $1', [last.id, b.effectiveFrom]);
    await tx.query(
      `insert into employment_record (tenant_id, employee_id, org_unit_id, job_title, manager_employee_id, contract_type, effective_from, reason, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [p.tenantId, e.id, unit, b.jobTitle ?? last.job_title, manager, b.contractType ?? last.contract_type, b.effectiveFrom, b.reason, p.userId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.assignment_changed', resourceType: 'employee', resourceId: e.id,
      diff: { effectiveFrom: b.effectiveFrom, reason: b.reason, before: { orgUnitId: last.org_unit_id, jobTitle: last.job_title, managerEmployeeId: last.manager_employee_id, contractType: last.contract_type }, after: { orgUnitId: unit, jobTitle: b.jobTitle ?? last.job_title, managerEmployeeId: manager, contractType: b.contractType ?? last.contract_type } }, ...ctx(req) });
    return reply.code(201).send({ ok: true });
  });

  secured(app, db, 'POST', '/v1/employees/:id/status', { auth: 'session', permission: 'employee.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const e = await employeeOr404(tx, req, p, (req.params as { id: string }).id);
    const b = StatusIn.parse(req.body);
    if (b.version !== e.version) throw conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
    if (!(TRANSITIONS[e.status] ?? []).includes(b.to)) throw conflict('invalid_transition', `Transição não permitida: ${e.status} → ${b.to}.`);
    const d = b.effectiveDate ?? today();
    if (b.to === 'TERMINATION_PENDING' && d <= today()) throw new HttpError(400, 'date_must_be_future', 'Para saída futura indique uma data posterior a hoje; para saída imediata use TERMINATED.');
    const termDate = b.to === 'TERMINATION_PENDING' || b.to === 'TERMINATED' ? d : b.to === 'ACTIVE' ? null : e.termination_date;
    // E6-D: a cessação exige passagem de testemunho concluída; a cessação pendente abre-a
    if (b.to === 'TERMINATED') await assertHandoverClosed(tx, e.id);
    await tx.query('update employee set status = $2, termination_date = $3, version = version + 1, updated_at = now() where id = $1', [e.id, b.to, termDate]);
    let handoverId: string | null = null;
    if (b.to === 'TERMINATION_PENDING') {
      const h = await openHandover(tx, p.tenantId, e.id, p.userId); handoverId = h.id;
      if (h.created) await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'handover.opened', resourceType: 'handover', resourceId: h.id, diff: { employeeId: e.id }, ...ctx(req) });
    }
    if (b.to === 'ACTIVE' && e.status === 'TERMINATION_PENDING') await cancelOpenHandover(tx, e.id, p.userId);
    if (b.to === 'TERMINATED') {
      await tx.query('update employment_record set effective_to = greatest(effective_from + 1, $2::date + 1) where employee_id = $1 and effective_to is null', [e.id, d]);
      if (e.user_id) { await tx.query("update app_user set status = 'DISABLED' where id = $1", [e.user_id]); await revokeUserSessions(tx, e.user_id); }
    }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.status_changed', resourceType: 'employee', resourceId: e.id, diff: { from: e.status, to: b.to, reason: b.reason, effectiveDate: d }, ...ctx(req) });
    return { id: e.id, status: b.to, version: e.version + 1, handoverId };
  });

  // ---------------- portal do colaborador (E1-6) ----------------
  secured(app, db, 'GET', '/v1/me/employee', { auth: 'session' }, async ({ p, tx, reply }) => {
    const id = await selfEmployeeId(tx, p.userId); if (!id) throw notFound();
    return reply.redirect(`/v1/employees/${id}`, 303);
  });

  secured(app, db, 'PATCH', '/v1/me/employee', { auth: 'session' }, async ({ req, p, tx }) => {
    const id = await selfEmployeeId(tx, p.userId); if (!id) throw notFound();
    const b = SelfPatch.parse(req.body);
    if (b.phone !== undefined) await tx.query('update employee set phone = $2, version = version + 1, updated_at = now() where id = $1', [id, b.phone]);
    if (b.emergencyContact)
      await tx.query(`insert into employee_sensitive (employee_id, tenant_id, emergency_contact_enc) values ($1,$2,$3)
                      on conflict (employee_id) do update set emergency_contact_enc = excluded.emergency_contact_enc, updated_at = now()`,
        [id, p.tenantId, fc.encrypt(JSON.stringify(b.emergencyContact), p.tenantId, 'emergency_contact')]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.self_updated', resourceType: 'employee', resourceId: id, diff: { fields: Object.keys(b) }, ...ctx(req) });
    return { ok: true };
  });

  // ---------------- importação CSV (E1-4) ----------------
  secured(app, db, 'POST', '/v1/employee-imports', { auth: 'session', permission: 'employee.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = ImportIn.parse(req.body);
    const sha = createHash('sha256').update(b.csv).digest('hex');
    const rows = parseCsv(b.csv);
    const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
    const report = { valid: 0, warnings: [] as { line: number; message: string }[], errors: [] as { line: number; message: string }[], duplicates: [] as { line: number; message: string }[], alreadyImported: false };
    const valid: Record<string, string>[] = [];
    if (rows.length > 1000) report.errors.push({ line: 0, message: 'Máximo de 1000 linhas por importação.' });
    const missing = IMPORT_HEADERS.filter((h) => !header.includes(h));
    if (missing.length) report.errors.push({ line: 1, message: 'Cabeçalho inválido; faltam: ' + missing.join(', ') + '. Use o modelo.' });
    else if (rows.length <= 1000) {
      const existing = (await tx.query('select employee_no, lower(work_email) email from employee')).rows;
      const nos = new Set(existing.map((r) => r.employee_no)), ems = new Set(existing.map((r) => r.email).filter(Boolean));
      const units = new Set((await tx.query('select lower(name) n from org_unit')).rows.map((r) => r.n));
      rows.forEach((r, i) => {
        const line = i + 2, o: Record<string, string> = {};
        header.forEach((h, j) => { o[h] = (r[j] ?? '').trim(); });
        const errs: string[] = [];
        if (!o.numero || o.numero.length > 30) errs.push('número em falta ou demasiado longo');
        if (!o.nome_completo || o.nome_completo.length < 2) errs.push('nome em falta');
        if (!email.safeParse(o.email).success) errs.push('email inválido');
        if (!isoDate.safeParse(o.data_admissao).success) errs.push('data de admissão inválida (AAAA-MM-DD)');
        if (!o.funcao) errs.push('função em falta');
        if (!(CONTRACT_TYPES as readonly string[]).includes(o.tipo_contrato ?? '')) errs.push('tipo de contrato inválido');
        if (/^[=+\-@]/.test(o.nome_completo ?? '') || /^[=+\-@]/.test(o.funcao ?? '')) errs.push('conteúdo começa por caractere de fórmula');
        const em = (o.email ?? '').toLowerCase();
        if (o.numero && (nos.has(o.numero) || (em && ems.has(em)))) report.duplicates.push({ line, message: `${o.numero} / ${o.email}` });
        else if (errs.length) report.errors.push({ line, message: errs.join('; ') });
        else {
          if (o.departamento && !units.has(o.departamento.toLowerCase())) { report.warnings.push({ line, message: `a unidade "${o.departamento}" será criada` }); units.add(o.departamento.toLowerCase()); }
          valid.push(o);
        }
        if (o.numero) nos.add(o.numero); if (em) ems.add(em);
      });
    }
    report.valid = valid.length;
    report.alreadyImported = !!(await tx.query("select 1 from import_job where kind = 'employees' and file_sha256 = $1 and status = 'CONFIRMED'", [sha])).rowCount;
    const id = (await tx.query(
      `insert into import_job (tenant_id, file_sha256, file_name, status, report, rows, created_by) values ($1,$2,$3,'VALIDATED',$4,$5,$6) returning id`,
      [p.tenantId, sha, b.fileName?.slice(0, 200) ?? null, JSON.stringify(report), JSON.stringify(valid), p.userId])).rows[0].id;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'import.validated', resourceType: 'import_job', resourceId: id, diff: { valid: report.valid, errors: report.errors.length, duplicates: report.duplicates.length }, ...ctx(req) });
    const canConfirm = report.errors.length === 0 && report.valid > 0 && !report.alreadyImported;
    return reply.code(201).send({ id, report, canConfirm,
      message: report.errors.length ? `Encontrámos ${report.errors.length} linha(s) que precisam de correção. Nenhum registo inválido foi importado.` : report.alreadyImported ? 'Este ficheiro já foi importado. Não serão criados duplicados.' : undefined });
  });

  secured(app, db, 'POST', '/v1/employee-imports/:id/confirm', { auth: 'session', permission: 'employee.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const job = (await tx.query('select * from import_job where id = $1 for update', [id.data])).rows[0]; if (!job) throw notFound();
    if (job.status === 'CONFIRMED') return { id: job.id, created: 0, replayed: true };
    if (job.report.errors.length) throw conflict('import_has_errors', `Encontrámos ${job.report.errors.length} linha(s) que precisam de correção. Nenhum registo inválido foi importado.`);
    const unitIds = new Map((await tx.query('select id, lower(name) n from org_unit')).rows.map((r) => [r.n, r.id]));
    let created = 0;
    try {
      await tx.query("update import_job set status = 'CONFIRMED', confirmed_at = now() where id = $1", [job.id]);
      for (const o of job.rows as Record<string, string>[]) {
        let unit: string | null = null;
        if (o.departamento) {
          unit = unitIds.get(o.departamento.toLowerCase()) ?? null;
          if (!unit) { unit = (await tx.query('insert into org_unit (tenant_id, name) values ($1,$2) returning id', [p.tenantId, o.departamento.slice(0, 120)])).rows[0].id; unitIds.set(o.departamento.toLowerCase(), unit); }
        }
        const eid = (await tx.query(
          `insert into employee (tenant_id, employee_no, full_name, work_email, status, hire_date) values ($1,$2,$3,$4,'DRAFT',$5) returning id`,
          [p.tenantId, o.numero, o.nome_completo, o.email, o.data_admissao])).rows[0].id;
        await tx.query(
          `insert into employment_record (tenant_id, employee_id, org_unit_id, job_title, contract_type, effective_from, reason, created_by)
           values ($1,$2,$3,$4,$5,$6,'Importação CSV',$7)`, [p.tenantId, eid, unit, o.funcao, o.tipo_contrato, o.data_admissao, p.userId]);
        created++;
      }
    } catch (e) {
      // tudo ou nada: a transacção inteira é revertida
      if (pgCode(e).code === '23505') throw conflict('import_conflict', 'Os dados mudaram desde a validação (duplicados). Valide o ficheiro novamente. Nada foi importado.');
      throw e;
    }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'import.confirmed', resourceType: 'import_job', resourceId: job.id, diff: { created }, ...ctx(req) });
    return { id: job.id, created };
  });
}

export type { Db };
