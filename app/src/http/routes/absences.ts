import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit } from '../../audit/audit.js';
import { FieldCipher } from '../../crypto/field.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { selfEmployeeId, teamOf, visibleEmployeeIds } from '../../people/service.js';
import { approverUserIds } from '../../time/leave.js';
import { diffDays } from '../../time/workdays.js';
import { notify } from '../../notify/notify.js';
import { KINDS } from '../../notify/notify.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s), 'Data inválida');
const Conf = z.enum(['internal', 'confidential', 'highly_restricted']);
const CatIn = z.object({ name: z.string().trim().min(2).max(80), requiresProof: z.boolean(), confidentiality: Conf, managerSeesProof: z.boolean().default(false), managerCanDecide: z.boolean().default(false), active: z.boolean().default(true) })
  .refine((c) => c.confidentiality === 'internal' || !c.managerSeesProof, { message: 'Categorias confidenciais nunca mostram o justificativo ao gestor.', path: ['managerSeesProof'] });

type Rel = 'self' | 'hr' | 'team' | 'none';

export function absenceRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o; const fc = new FieldCipher(o.fieldKey);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });

  async function relation(tx: Tx, p: Principal, employeeId: string): Promise<Rel> {
    const self = await selfEmployeeId(tx, p.userId);
    if (self === employeeId) return 'self';
    if (p.grants.get('absence.manage') === 'tenant' || p.grants.get('employee.read') === 'tenant') return 'hr';
    if (self && (await teamOf(tx, self)).includes(employeeId)) return 'team';
    return 'none';
  }
  /** Regra de visibilidade do justificativo (docs/essential/05-PERMISSIONS.md). */
  function canSeeProof(p: Principal, rel: Rel, cat: Record<string, any>) {
    if (rel === 'self') return true;
    if (cat.confidentiality === 'highly_restricted') return p.grants.has('absence.read_restricted');
    if (cat.confidentiality === 'confidential') return p.grants.has('absence.read_confidential') || p.grants.has('absence.read_restricted');
    if (rel === 'team') return cat.manager_sees_proof;
    return rel === 'hr';
  }
  /** Gestor só vê o nome real de categorias internas; as restantes aparecem como "Ausência". */
  const catLabel = (p: Principal, rel: Rel, cat: Record<string, any>) =>
    rel === 'self' || cat.confidentiality === 'internal' || canSeeProof(p, rel, cat) ? cat.name : 'Ausência';

  async function load(tx: Tx, raw: string) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const a = (await tx.query(`select a.*, a.start_date::text s, a.end_date::text e, c.name, c.confidentiality, c.manager_sees_proof, c.manager_can_decide, c.requires_proof, emp.full_name employee_name
                                 from absence a join absence_category c on c.id = a.category_id join employee emp on emp.id = a.employee_id where a.id = $1 for update of a`, [id.data])).rows[0];
    if (!a) throw notFound(); return a;
  }
  function view(p: Principal, rel: Rel, a: Record<string, any>, revealProof = false) {
    const see = canSeeProof(p, rel, a);
    return {
      id: a.id, employeeId: a.employee_id, employeeName: a.employee_name, category: catLabel(p, rel, a), categoryId: see || a.confidentiality === 'internal' ? a.category_id : undefined,
      startDate: a.s, endDate: a.e, status: a.status, version: a.version,
      note: see ? a.note : undefined, decisionReason: rel === 'self' || see ? a.decision_reason : undefined,
      proof: !a.proof_enc ? null : see ? (revealProof ? fc.decrypt(a.proof_enc, a.tenant_id, 'absence_proof') : 'available') : 'restricted',
    };
  }

  // ---------- categorias ----------
  secured(app, db, 'GET', '/v1/absence-categories', { auth: 'session', permission: 'tenant.read' }, async ({ tx }) => ({
    items: (await tx.query(`select id, name, requires_proof "requiresProof", confidentiality, manager_sees_proof "managerSeesProof", manager_can_decide "managerCanDecide", active, version from absence_category order by name`)).rows,
  }));
  secured(app, db, 'POST', '/v1/absence-categories', { auth: 'session', permission: 'leave.configure', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = CatIn.parse(req.body);
    try {
      const id = (await tx.query(`insert into absence_category (tenant_id, name, requires_proof, confidentiality, manager_sees_proof, manager_can_decide, active) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [p.tenantId, b.name, b.requiresProof, b.confidentiality, b.managerSeesProof, b.managerCanDecide, b.active])).rows[0].id;
      await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'absence_category.created', resourceType: 'absence_category', resourceId: id, diff: b, ...ctx(req) });
      return reply.code(201).send({ id });
    } catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('duplicate', 'Já existe uma categoria com este nome.'); throw e; }
  });

  // ---------- ausências ----------
  secured(app, db, 'POST', '/v1/absences', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const b = z.object({ employeeId: uuid.optional(), categoryId: uuid, startDate: isoDate, endDate: isoDate, note: z.string().trim().max(300).optional(), proof: z.string().trim().min(3).max(2000).optional() }).parse(req.body);
    const self = await selfEmployeeId(tx, p.userId);
    const emp = b.employeeId ?? self; if (!emp) throw conflict('no_employee', 'A sua conta não está ligada a um colaborador.');
    const rel = await relation(tx, p, emp);
    if (rel !== 'self') {
      const scope = p.grants.get('absence.manage');
      if (!(scope === 'tenant' || (scope === 'team' && rel === 'team'))) throw forbidden();
    }
    if (b.endDate < b.startDate || diffDays(b.startDate, b.endDate) > 365) throw new HttpError(400, 'invalid_period', 'Período inválido.');
    const cat = (await tx.query('select * from absence_category where id = $1 and active', [b.categoryId])).rows[0];
    if (!cat) throw new HttpError(400, 'invalid_category', 'Categoria inválida.');
    const status = cat.requires_proof && !b.proof ? 'JUSTIFICATION_REQUIRED' : 'UNDER_REVIEW';
    const id = (await tx.query(`insert into absence (tenant_id, employee_id, category_id, start_date, end_date, status, note, proof_enc, reported_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [p.tenantId, emp, cat.id, b.startDate, b.endDate, status, b.note ?? null, b.proof ? fc.encrypt(b.proof, p.tenantId, 'absence_proof') : null, p.userId])).rows[0].id;
    // auditoria sem categoria clínica em claro: regista apenas id e classificação
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'absence.reported', resourceType: 'absence', resourceId: id, diff: { employeeId: emp, categoryId: cat.id, confidentiality: cat.confidentiality, status, hasProof: !!b.proof }, ...ctx(req) });
    if (rel === 'self') await notify(tx, p.tenantId, await approverUserIds(tx, emp), { kind: 'absence.reported', title: 'Ausência comunicada', body: `Ausência de ${b.startDate} a ${b.endDate}.`, link: `/time/absences/${id}` });
    return reply.code(201).send({ id, status });
  });

  secured(app, db, 'GET', '/v1/absences', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ status: z.string().max(30).optional(), from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const self = await selfEmployeeId(tx, p.userId);
    const ids = p.grants.has('employee.read') ? await visibleEmployeeIds(tx, p) : self ? [self] : [];
    const { rows } = await tx.query(
      `select a.*, a.start_date::text s, a.end_date::text e, c.name, c.confidentiality, c.manager_sees_proof, c.manager_can_decide, emp.full_name employee_name
         from absence a join absence_category c on c.id = a.category_id join employee emp on emp.id = a.employee_id
        where ($1::uuid[] is null or a.employee_id = any($1)) and ($2::text is null or a.status = $2)
          and ($3::date is null or a.end_date >= $3) and ($4::date is null or a.start_date <= $4) order by a.start_date desc limit 500`,
      [ids, q.status ?? null, q.from ?? null, q.to ?? null]);
    const out = [];
    for (const a of rows) out.push(view(p, await relation(tx, p, a.employee_id), a));
    return { items: out };
  });

  secured(app, db, 'GET', '/v1/absences/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const a = await load(tx, (req.params as { id: string }).id);
    const rel = await relation(tx, p, a.employee_id); if (rel === 'none') throw forbidden();
    const reveal = z.object({ reveal: z.literal('proof').optional() }).parse(req.query).reveal === 'proof';
    if (reveal && !canSeeProof(p, rel, a)) throw forbidden('proof_restricted', 'O justificativo é restrito. Pode ver apenas o estado.');
    if (reveal && rel !== 'self') await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'absence.proof_viewed', resourceType: 'absence', resourceId: a.id, diff: { confidentiality: a.confidentiality }, ...ctx(req) });
    return view(p, rel, a, reveal);
  });

  secured(app, db, 'POST', '/v1/absences/:id/proof', { auth: 'session' }, async ({ req, p, tx }) => {
    const a = await load(tx, (req.params as { id: string }).id);
    if ((await relation(tx, p, a.employee_id)) !== 'self') throw notFound();
    const b = z.object({ proof: z.string().trim().min(3).max(2000), version: z.number().int() }).parse(req.body);
    if (a.version !== b.version || !['JUSTIFICATION_REQUIRED', 'RETURNED', 'UNDER_REVIEW'].includes(a.status)) throw conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
    await tx.query("update absence set proof_enc = $2, status = 'UNDER_REVIEW', version = version + 1 where id = $1", [a.id, fc.encrypt(b.proof, p.tenantId, 'absence_proof')]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'absence.proof_submitted', resourceType: 'absence', resourceId: a.id, ...ctx(req) });
    return { id: a.id, status: 'UNDER_REVIEW', version: a.version + 1 };
  });

  secured(app, db, 'POST', '/v1/absences/:id/decision', { auth: 'session' }, async ({ req, p, tx }) => {
    const a = await load(tx, (req.params as { id: string }).id);
    const b = z.object({ decision: z.enum(['justify', 'unjustify', 'return']), reason: z.string().trim().max(300).optional(), version: z.number().int() }).parse(req.body);
    const rel = await relation(tx, p, a.employee_id);
    if (rel === 'self') throw conflict('self_approval', 'Não pode decidir a sua própria ausência.');
    const scope = p.grants.get('absence.manage');
    const allowed = scope === 'tenant' || (scope === 'team' && rel === 'team' && a.manager_can_decide && a.confidentiality === 'internal');
    if (!allowed) throw forbidden();
    if (a.version !== b.version || a.status !== 'UNDER_REVIEW') throw conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
    if (b.decision !== 'justify' && (!b.reason || b.reason.length < 3)) throw new HttpError(400, 'reason_required', 'O motivo é obrigatório.');
    const status = { justify: 'JUSTIFIED', unjustify: 'UNJUSTIFIED', return: 'RETURNED' }[b.decision];
    await tx.query('update absence set status = $2, decided_by = $3, decision_reason = $4, version = version + 1 where id = $1', [a.id, status, p.userId, b.reason ?? null]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'absence.' + status.toLowerCase(), resourceType: 'absence', resourceId: a.id, ...ctx(req) });
    const u = (await tx.query('select user_id u from employee where id = $1', [a.employee_id])).rows[0]?.u;
    if (u) await notify(tx, p.tenantId, [u], { kind: 'absence.decided', title: 'Ausência analisada', body: `A sua ausência de ${a.s} foi analisada. Estado: ${status === 'JUSTIFIED' ? 'justificada' : status === 'UNJUSTIFIED' ? 'injustificada' : 'devolvida para completar'}.`, link: `/time/absences/${a.id}` });
    return { id: a.id, status, version: a.version + 1 };
  });

  // ---------- calendário da equipa (E2-6) ----------
  secured(app, db, 'GET', '/v1/calendar', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ from: isoDate, to: isoDate }).parse(req.query);
    if (q.to < q.from || diffDays(q.from, q.to) > 62) throw new HttpError(400, 'invalid_range', 'Intervalo inválido (máximo 62 dias).');
    const self = await selfEmployeeId(tx, p.userId);
    // colaborador vê a própria equipa (mesmo gestor) apenas como "ausente", sem motivo
    let ids = p.grants.has('employee.read') ? await visibleEmployeeIds(tx, p) : self ? [self] : [];
    if (ids && self && p.grants.get('employee.read') === 'own') {
      const peers = (await tx.query(`select er2.employee_id id from employment_record er1 join employment_record er2 on er2.manager_employee_id = er1.manager_employee_id and er2.effective_to is null
                                      where er1.employee_id = $1 and er1.effective_to is null and er1.manager_employee_id is not null`, [self])).rows.map((r) => r.id);
      ids = [...new Set([...ids, ...peers])];
    }
    const leave = (await tx.query(`select lr.employee_id, emp.full_name, lr.start_date::text s, lr.end_date::text e, lr.status from leave_request lr join employee emp on emp.id = lr.employee_id
                                    where lr.status in ('APPROVED','PENDING_APPROVAL','CANCELLATION_REQUESTED') and lr.end_date >= $1 and lr.start_date <= $2 and ($3::uuid[] is null or lr.employee_id = any($3))`, [q.from, q.to, ids])).rows;
    const abs = (await tx.query(`select a.employee_id, emp.full_name, a.start_date::text s, a.end_date::text e, c.name, c.confidentiality, c.manager_sees_proof
                                  from absence a join absence_category c on c.id = a.category_id join employee emp on emp.id = a.employee_id
                                 where a.status not in ('UNJUSTIFIED') and a.end_date >= $1 and a.start_date <= $2 and ($3::uuid[] is null or a.employee_id = any($3))`, [q.from, q.to, ids])).rows;
    const events = [];
    for (const l of leave) events.push({ type: 'leave', employeeId: l.employee_id, name: l.full_name, start: l.s, end: l.e, status: l.status });
    for (const a of abs) {
      const rel = await relation(tx, p, a.employee_id);
      events.push({ type: 'absence', employeeId: a.employee_id, name: a.full_name, start: a.s, end: a.e, label: rel === 'none' ? 'Ausente' : catLabel(p, rel, a) });
    }
    const holidays = (await tx.query('select day::text, name from holiday where day between $1 and $2 order by day', [q.from, q.to])).rows;
    return { from: q.from, to: q.to, events, holidays };
  });

  // ---------- notificações (E2-7) ----------
  secured(app, db, 'GET', '/v1/notifications', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ unread: z.coerce.boolean().optional() }).parse(req.query);
    return { items: (await tx.query(`select id, kind, title, body, link, read_at "readAt", created_at "createdAt" from notification
                                      where user_id = $1 and ($2::boolean is not true or read_at is null) order by created_at desc limit 100`, [p.userId, q.unread ?? null])).rows };
  });
  secured(app, db, 'POST', '/v1/notifications/:id/read', { auth: 'session' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    if (!(await tx.query('update notification set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2', [id.data, p.userId])).rowCount) throw notFound();
    return { ok: true };
  });
  secured(app, db, 'GET', '/v1/notification-preferences', { auth: 'session' }, async ({ p, tx }) => {
    const rows = (await tx.query('select kind, in_app, email from notification_preference where user_id = $1', [p.userId])).rows;
    return { items: KINDS.map((k) => { const r = rows.find((x) => x.kind === k); return { kind: k, inApp: r?.in_app ?? true, email: r?.email ?? true }; }) };
  });
  secured(app, db, 'PUT', '/v1/notification-preferences', { auth: 'session' }, async ({ req, p, tx }) => {
    const b = z.object({ items: z.array(z.object({ kind: z.enum(KINDS), inApp: z.boolean(), email: z.boolean() })).max(20) }).parse(req.body);
    for (const i of b.items)
      await tx.query(`insert into notification_preference (tenant_id, user_id, kind, in_app, email) values ($1,$2,$3,$4,$5)
                      on conflict (user_id, kind) do update set in_app = excluded.in_app, email = excluded.email`, [p.tenantId, p.userId, i.kind, i.inApp, i.email]);
    return { ok: true };
  });
}
