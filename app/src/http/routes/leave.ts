import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit } from '../../audit/audit.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { assertCanRead, selfEmployeeId, today, visibleEmployeeIds } from '../../people/service.js';
import { LIVE, PolicyRules, approverOf, approverUserIds, assertCanDecide, assertFunds, available, currentPolicy, lockBalance, quote } from '../../time/leave.js';
import { diffDays } from '../../time/workdays.js';
import { notify } from '../../notify/notify.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s), 'Data inválida');
const Period = z.object({ startDate: isoDate, endDate: isoDate, halfDayEnd: z.boolean().default(false), note: z.string().trim().max(300).optional() });

export function leaveRoutes(app: FastifyInstance, { db }: AppOptions) {
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const stale = () => conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
  const policyOr409 = async (tx: Tx) => { const pol = await currentPolicy(tx); if (!pol) throw conflict('no_policy', 'A organização ainda não definiu uma política de férias.'); return pol; };
  const userOf = async (tx: Tx, employeeId: string) => (await tx.query('select user_id u from employee where id = $1', [employeeId])).rows[0]?.u as string | null;
  const nameOf = async (tx: Tx, employeeId: string) => (await tx.query('select full_name n from employee where id = $1', [employeeId])).rows[0]?.n as string;

  async function requestOr404(tx: Tx, raw: string) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const r = (await tx.query('select *, start_date::text s, end_date::text e from leave_request where id = $1 for update', [id.data])).rows[0];
    if (!r) throw notFound(); return r;
  }
  const view = (r: Record<string, any>) => ({
    id: r.id, employeeId: r.employee_id, employeeName: r.employee_name, startDate: r.s ?? r.start_date, endDate: r.e ?? r.end_date,
    halfDayEnd: r.half_day_end, workingDays: +r.working_days, status: r.status, note: r.note, decisionReason: r.decision_reason,
    approverEmployeeId: r.approver_employee_id, policyVersion: r.policy_version, version: r.version,
  });

  // ---------- política e feriados ----------
  secured(app, db, 'GET', '/v1/leave/policy', { auth: 'session', permission: 'tenant.read' }, async ({ tx }) => {
    const versions = (await tx.query('select version, rules, active_from::text "activeFrom", created_at "createdAt" from leave_policy order by version desc')).rows;
    return { current: await currentPolicy(tx), versions, disclaimer: 'A política é definida pela sua organização. O Tursiops X não valida conformidade legal.' };
  });

  secured(app, db, 'POST', '/v1/leave/policy', { auth: 'session', permission: 'leave.configure', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = z.object({ activeFrom: isoDate.default(today()), rules: PolicyRules }).parse(req.body);
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 7))', [p.tenantId]);
    const v = Number((await tx.query('select coalesce(max(version),0)+1 v from leave_policy')).rows[0].v);
    await tx.query('insert into leave_policy (tenant_id, version, rules, active_from, created_by) values ($1,$2,$3,$4,$5)', [p.tenantId, v, JSON.stringify(b.rules), b.activeFrom, p.userId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'policy.versioned', resourceType: 'leave_policy', resourceId: String(v), diff: b, ...ctx(req) });
    return reply.code(201).send({ version: v });
  });

  secured(app, db, 'GET', '/v1/holidays', { auth: 'session', permission: 'tenant.read' }, async ({ req, tx }) => {
    const { year } = z.object({ year: z.coerce.number().int().min(2000).max(2100).default(new Date().getUTCFullYear()) }).parse(req.query);
    return { items: (await tx.query("select day::text, name from holiday where extract(year from day) = $1 order by day", [year])).rows, note: 'Feriados configurados pela organização; confirme-os anualmente.' };
  });

  secured(app, db, 'PUT', '/v1/holidays/:day', { auth: 'session', permission: 'leave.configure', mfa: 'required' }, async ({ req, p, tx }) => {
    const day = isoDate.parse((req.params as { day: string }).day); const { name } = z.object({ name: z.string().trim().min(2).max(120) }).parse(req.body);
    await tx.query('insert into holiday (tenant_id, day, name) values ($1,$2,$3) on conflict (tenant_id, day) do update set name = excluded.name', [p.tenantId, day, name]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'holiday.set', resourceType: 'holiday', resourceId: day, diff: { name }, ...ctx(req) });
    return { day, name };
  });

  secured(app, db, 'DELETE', '/v1/holidays/:day', { auth: 'session', permission: 'leave.configure', mfa: 'required' }, async ({ req, p, tx }) => {
    const day = isoDate.parse((req.params as { day: string }).day);
    if (!(await tx.query('delete from holiday where day = $1', [day])).rowCount) throw notFound();
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'holiday.removed', resourceType: 'holiday', resourceId: day, ...ctx(req) });
    return { ok: true };
  });

  // ---------- saldos ----------
  secured(app, db, 'GET', '/v1/leave/balance', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ employeeId: uuid.optional(), cycle: z.coerce.number().int().min(2000).max(2100).default(+today().slice(0, 4)) }).parse(req.query);
    const emp = q.employeeId ?? (await selfEmployeeId(tx, p.userId)); if (!emp) throw notFound();
    if (emp !== (await selfEmployeeId(tx, p.userId))) { if (!p.grants.has('employee.read')) throw forbidden(); await assertCanRead(tx, p, emp); }
    const pol = await policyOr409(tx);
    const b = await lockBalance(tx, p.tenantId, emp, q.cycle, pol.rules);
    const adj = (await tx.query('select delta::float, reason, created_at "createdAt" from leave_balance_adjustment where employee_id = $1 and cycle = $2 order by created_at', [emp, q.cycle])).rows;
    return { employeeId: emp, cycle: q.cycle, allocated: b.allocated, adjusted: b.adjusted, used: b.used, reserved: b.reserved, available: available(b), adjustments: adj };
  });

  secured(app, db, 'POST', '/v1/leave/balance/adjustments', { auth: 'session', permission: 'leave.adjust', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = z.object({ employeeId: uuid, cycle: z.number().int().min(2000).max(2100), delta: z.number().refine((x) => x !== 0 && Math.abs(x) <= 60 && Number.isInteger(x * 2), 'Valor inválido (múltiplos de 0,5)'), reason: z.string().trim().min(3).max(300) }).parse(req.body);
    if (!(await tx.query('select 1 from employee where id = $1', [b.employeeId])).rowCount) throw notFound();
    if (b.employeeId === (await selfEmployeeId(tx, p.userId))) throw conflict('self_adjustment', 'Não pode ajustar o seu próprio saldo.');
    const pol = await policyOr409(tx);
    await lockBalance(tx, p.tenantId, b.employeeId, b.cycle, pol.rules);
    await tx.query('update leave_balance set adjusted = adjusted + $3 where employee_id = $1 and cycle = $2', [b.employeeId, b.cycle, b.delta]);
    await tx.query('insert into leave_balance_adjustment (tenant_id, employee_id, cycle, delta, reason, created_by) values ($1,$2,$3,$4,$5,$6)', [p.tenantId, b.employeeId, b.cycle, b.delta, b.reason, p.userId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'leave.balance_adjusted', resourceType: 'employee', resourceId: b.employeeId, diff: b, ...ctx(req) });
    return reply.code(201).send({ ok: true });
  });

  // ---------- pedidos ----------
  secured(app, db, 'POST', '/v1/leave/quote', { auth: 'session', permission: 'leave.request' }, async ({ req, p, tx }) => {
    const b = Period.parse(req.body); const emp = await selfEmployeeId(tx, p.userId); if (!emp) throw conflict('no_employee', 'A sua conta não está ligada a um colaborador.');
    const pol = await policyOr409(tx); const days = await quote(tx, pol.rules, b.startDate, b.endDate, b.halfDayEnd);
    const bal = await lockBalance(tx, p.tenantId, emp, +b.startDate.slice(0, 4), pol.rules);
    return { workingDays: days, available: available(bal), availableAfter: available(bal) - days, approverEmployeeId: await approverOf(tx, emp) };
  });

  secured(app, db, 'POST', '/v1/leave/requests', { auth: 'session', permission: 'leave.request' }, async ({ req, reply, p, tx }) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 100) throw new HttpError(400, 'idempotency_key_required', 'Cabeçalho Idempotency-Key obrigatório.');
    const prev = (await tx.query('select *, start_date::text s, end_date::text e from leave_request where idempotency_key = $1', [key])).rows[0];
    if (prev) { if (prev.employee_id !== (await selfEmployeeId(tx, p.userId))) throw conflict('idempotency_conflict', 'Chave já usada.'); return reply.code(200).send({ ...view(prev), replayed: true }); }
    const b = Period.parse(req.body);
    const emp = await selfEmployeeId(tx, p.userId); if (!emp) throw conflict('no_employee', 'A sua conta não está ligada a um colaborador.');
    const pol = await policyOr409(tx);
    if (diffDays(today(), b.startDate) < pol.rules.minNoticeDays) throw new HttpError(400, 'notice', `A política exige pelo menos ${pol.rules.minNoticeDays} dias de antecedência.`);
    const days = await quote(tx, pol.rules, b.startDate, b.endDate, b.halfDayEnd);
    const cycle = +b.startDate.slice(0, 4);
    const bal = await lockBalance(tx, p.tenantId, emp, cycle, pol.rules);
    assertFunds(bal, days, pol.rules);
    let r;
    try {
      r = (await tx.query(
        `insert into leave_request (tenant_id, employee_id, cycle, start_date, end_date, half_day_end, working_days, status, note, approver_employee_id, policy_version, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7,'PENDING_APPROVAL',$8,$9,$10,$11) returning *, start_date::text s, end_date::text e`,
        [p.tenantId, emp, cycle, b.startDate, b.endDate, b.halfDayEnd, days, b.note ?? null, await approverOf(tx, emp), pol.version, key])).rows[0];
    } catch (e) { if ((e as { code?: string }).code === '23P01') throw conflict('overlap', 'Já existe um pedido neste período.'); throw e; }
    await tx.query('update leave_balance set reserved = reserved + $3 where employee_id = $1 and cycle = $2', [emp, cycle, days]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'leave.submitted', resourceType: 'leave_request', resourceId: r.id, diff: { startDate: b.startDate, endDate: b.endDate, days, policyVersion: pol.version }, ...ctx(req) });
    await notify(tx, p.tenantId, await approverUserIds(tx, emp), { kind: 'leave.submitted', title: 'Novo pedido de férias', body: `${await nameOf(tx, emp)} pediu ${days} dia(s) úteis (${b.startDate} a ${b.endDate}).`, link: `/time/leave/${r.id}` });
    return reply.code(201).send(view(r));
  });

  secured(app, db, 'GET', '/v1/leave/requests', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ scope: z.enum(['mine', 'team']).default('mine'), status: z.string().max(30).optional() }).parse(req.query);
    const self = await selfEmployeeId(tx, p.userId);
    let ids: string[] | null;
    if (q.scope === 'mine') ids = self ? [self] : [];
    else {
      if (!p.grants.has('leave.approve') && !p.grants.has('employee.read')) throw forbidden();
      ids = await visibleEmployeeIds(tx, p).catch(() => [] as string[]);
      if (ids && self) {
        const del = (await tx.query(`select er.employee_id from approval_delegation ad join employment_record er on er.manager_employee_id = ad.delegator_employee_id and er.effective_to is null
                                      where ad.delegate_employee_id = $1 and ad.revoked_at is null and current_date between ad.starts_on and ad.ends_on`, [self])).rows.map((r) => r.employee_id);
        ids = [...new Set([...ids, ...del])].filter((x) => x !== self);
      }
    }
    const { rows } = await tx.query(
      `select lr.*, lr.start_date::text s, lr.end_date::text e, emp.full_name employee_name from leave_request lr join employee emp on emp.id = lr.employee_id
        where ($1::uuid[] is null or lr.employee_id = any($1)) and ($2::text is null or lr.status = $2) order by lr.start_date desc limit 500`, [ids, q.status ?? null]);
    return { items: rows.map(view) };
  });

  secured(app, db, 'GET', '/v1/leave/requests/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const r = await requestOr404(tx, (req.params as { id: string }).id);
    if (r.employee_id !== (await selfEmployeeId(tx, p.userId))) await assertCanDecide(tx, p, r.employee_id).catch(async () => { await assertCanRead(tx, p, r.employee_id); });
    return view(r);
  });

  secured(app, db, 'POST', '/v1/leave/requests/:id/decision', { auth: 'session' }, async ({ req, p, tx }) => {
    const r = await requestOr404(tx, (req.params as { id: string }).id);
    const b = z.object({ decision: z.enum(['approve', 'reject', 'return']), reason: z.string().trim().max(300).optional(), version: z.number().int() }).parse(req.body);
    await assertCanDecide(tx, p, r.employee_id);
    if (r.version !== b.version || r.status !== 'PENDING_APPROVAL') throw stale();
    if (b.decision !== 'approve' && (!b.reason || b.reason.length < 3)) throw new HttpError(400, 'reason_required', 'O motivo é obrigatório.');
    const days = +r.working_days;
    const status = { approve: 'APPROVED', reject: 'REJECTED', return: 'RETURNED_FOR_CHANGES' }[b.decision];
    if (b.decision === 'approve') await tx.query('update leave_balance set reserved = reserved - $3, used = used + $3 where employee_id = $1 and cycle = $2', [r.employee_id, r.cycle, days]);
    if (b.decision === 'reject') await tx.query('update leave_balance set reserved = reserved - $3 where employee_id = $1 and cycle = $2', [r.employee_id, r.cycle, days]);
    await tx.query('update leave_request set status = $2, decided_by = $3, decision_reason = $4, decided_at = now(), version = version + 1 where id = $1', [r.id, status, p.userId, b.reason ?? null]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'leave.' + status.toLowerCase(), resourceType: 'leave_request', resourceId: r.id, diff: { days, reason: b.reason ?? null }, ...ctx(req) });
    const u = await userOf(tx, r.employee_id);
    if (u) await notify(tx, p.tenantId, [u], { kind: 'leave.decided', title: { approve: 'Férias aprovadas', reject: 'Férias rejeitadas', return: 'Pedido de férias devolvido' }[b.decision]!, body: `Pedido de ${r.s} a ${r.e}.` + (b.reason ? ` Motivo: ${b.reason}` : ''), link: `/time/leave/${r.id}` });
    return { id: r.id, status, version: r.version + 1 };
  });

  secured(app, db, 'PUT', '/v1/leave/requests/:id', { auth: 'session', permission: 'leave.request' }, async ({ req, p, tx }) => {
    const r = await requestOr404(tx, (req.params as { id: string }).id);
    if (r.employee_id !== (await selfEmployeeId(tx, p.userId))) throw notFound();
    const b = Period.extend({ version: z.number().int() }).parse(req.body);
    if (r.version !== b.version || r.status !== 'RETURNED_FOR_CHANGES') throw stale();
    if (b.startDate.slice(0, 4) !== String(r.cycle)) throw new HttpError(400, 'cycle_change', 'Não é possível mudar o pedido para outro ano; cancele e crie um novo.');
    const pol = await policyOr409(tx);
    if (diffDays(today(), b.startDate) < pol.rules.minNoticeDays) throw new HttpError(400, 'notice', `A política exige pelo menos ${pol.rules.minNoticeDays} dias de antecedência.`);
    const days = await quote(tx, pol.rules, b.startDate, b.endDate, b.halfDayEnd);
    const bal = await lockBalance(tx, p.tenantId, r.employee_id, r.cycle, pol.rules);
    assertFunds(bal, days, pol.rules, +r.working_days);
    try {
      await tx.query(`update leave_request set start_date = $2, end_date = $3, half_day_end = $4, working_days = $5, note = $6, status = 'PENDING_APPROVAL',
                      decision_reason = null, decided_by = null, decided_at = null, policy_version = $7, version = version + 1 where id = $1`,
        [r.id, b.startDate, b.endDate, b.halfDayEnd, days, b.note ?? r.note, pol.version]);
    } catch (e) { if ((e as { code?: string }).code === '23P01') throw conflict('overlap', 'Já existe um pedido neste período.'); throw e; }
    await tx.query('update leave_balance set reserved = reserved - $3 + $4 where employee_id = $1 and cycle = $2', [r.employee_id, r.cycle, +r.working_days, days]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'leave.resubmitted', resourceType: 'leave_request', resourceId: r.id, diff: { startDate: b.startDate, endDate: b.endDate, days }, ...ctx(req) });
    await notify(tx, p.tenantId, await approverUserIds(tx, r.employee_id), { kind: 'leave.submitted', title: 'Pedido de férias reenviado', body: `Pedido alterado: ${days} dia(s) úteis.`, link: `/time/leave/${r.id}` });
    return { id: r.id, status: 'PENDING_APPROVAL', version: r.version + 1 };
  });

  secured(app, db, 'POST', '/v1/leave/requests/:id/cancel', { auth: 'session', permission: 'leave.request' }, async ({ req, p, tx }) => {
    const r = await requestOr404(tx, (req.params as { id: string }).id);
    if (r.employee_id !== (await selfEmployeeId(tx, p.userId))) throw notFound();
    const { version } = z.object({ version: z.number().int() }).parse(req.body);
    if (r.version !== version) throw stale();
    const days = +r.working_days;
    let status: string;
    if (r.status === 'PENDING_APPROVAL' || r.status === 'RETURNED_FOR_CHANGES') {
      status = 'CANCELLED';
      await tx.query('update leave_balance set reserved = reserved - $3 where employee_id = $1 and cycle = $2', [r.employee_id, r.cycle, days]);
    } else if (r.status === 'APPROVED') {
      if (r.s <= today()) throw conflict('already_started', 'As férias já começaram; contacte o RH.');
      status = 'CANCELLATION_REQUESTED';
      await notify(tx, p.tenantId, await approverUserIds(tx, r.employee_id), { kind: 'leave.cancellation', title: 'Pedido de cancelamento de férias', body: `Cancelamento de férias aprovadas (${r.s} a ${r.e}).`, link: `/time/leave/${r.id}` });
    } else throw conflict('invalid_transition', 'Este pedido já não pode ser cancelado.');
    await tx.query('update leave_request set status = $2, version = version + 1 where id = $1', [r.id, status]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: status === 'CANCELLED' ? 'leave.cancelled' : 'leave.cancellation_requested', resourceType: 'leave_request', resourceId: r.id, ...ctx(req) });
    return { id: r.id, status, version: r.version + 1 };
  });

  secured(app, db, 'POST', '/v1/leave/requests/:id/cancellation-decision', { auth: 'session' }, async ({ req, p, tx }) => {
    const r = await requestOr404(tx, (req.params as { id: string }).id);
    const b = z.object({ approve: z.boolean(), reason: z.string().trim().max(300).optional(), version: z.number().int() }).parse(req.body);
    await assertCanDecide(tx, p, r.employee_id);
    if (r.version !== b.version || r.status !== 'CANCELLATION_REQUESTED') throw stale();
    if (!b.approve && (!b.reason || b.reason.length < 3)) throw new HttpError(400, 'reason_required', 'O motivo é obrigatório.');
    const status = b.approve ? 'CANCELLED' : 'APPROVED';
    if (b.approve) await tx.query('update leave_balance set used = used - $3 where employee_id = $1 and cycle = $2', [r.employee_id, r.cycle, +r.working_days]);
    await tx.query('update leave_request set status = $2, version = version + 1 where id = $1', [r.id, status]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: b.approve ? 'leave.cancellation_approved' : 'leave.cancellation_refused', resourceType: 'leave_request', resourceId: r.id, diff: { reason: b.reason ?? null }, ...ctx(req) });
    const u = await userOf(tx, r.employee_id);
    if (u) await notify(tx, p.tenantId, [u], { kind: 'leave.decided', title: b.approve ? 'Cancelamento aceite — dias devolvidos' : 'Cancelamento recusado', body: `Férias de ${r.s} a ${r.e}.`, link: `/time/leave/${r.id}` });
    return { id: r.id, status };
  });

  // ---------- delegação (E2-4) ----------
  secured(app, db, 'POST', '/v1/leave/delegations', { auth: 'session', permission: 'leave.approve' }, async ({ req, reply, p, tx }) => {
    const b = z.object({ delegateEmployeeId: uuid, startsOn: isoDate, endsOn: isoDate }).parse(req.body);
    const self = await selfEmployeeId(tx, p.userId); if (!self) throw conflict('no_employee', 'A sua conta não está ligada a um colaborador.');
    if (b.delegateEmployeeId === self) throw new HttpError(400, 'self_delegation', 'Não pode delegar em si próprio.');
    if (b.endsOn < b.startsOn || diffDays(b.startsOn, b.endsOn) > 90) throw new HttpError(400, 'invalid_period', 'Período inválido (máximo 90 dias).');
    const del = (await tx.query("select e.user_id from employee e where e.id = $1 and e.status = 'ACTIVE'", [b.delegateEmployeeId])).rows[0];
    if (!del) throw new HttpError(400, 'invalid_delegate', 'Delegado inválido.');
    const id = (await tx.query('insert into approval_delegation (tenant_id, delegator_employee_id, delegate_employee_id, starts_on, ends_on, created_by) values ($1,$2,$3,$4,$5,$6) returning id',
      [p.tenantId, self, b.delegateEmployeeId, b.startsOn, b.endsOn, p.userId])).rows[0].id;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'delegation.created', resourceType: 'approval_delegation', resourceId: id, diff: b, ...ctx(req) });
    if (del.user_id) await notify(tx, p.tenantId, [del.user_id], { kind: 'delegation.assigned', title: 'Recebeu uma delegação de aprovação', body: `De ${b.startsOn} a ${b.endsOn}.` });
    return reply.code(201).send({ id });
  });

  secured(app, db, 'GET', '/v1/leave/delegations', { auth: 'session' }, async ({ p, tx }) => {
    const self = await selfEmployeeId(tx, p.userId);
    const { rows } = await tx.query(
      `select ad.id, ad.starts_on::text "startsOn", ad.ends_on::text "endsOn", ad.revoked_at "revokedAt", a.full_name delegator, b.full_name delegate
         from approval_delegation ad join employee a on a.id = ad.delegator_employee_id join employee b on b.id = ad.delegate_employee_id
        where ad.delegator_employee_id = $1 or ad.delegate_employee_id = $1 order by ad.starts_on desc`, [self]);
    return { items: rows };
  });

  secured(app, db, 'POST', '/v1/leave/delegations/:id/revoke', { auth: 'session' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const self = await selfEmployeeId(tx, p.userId);
    const d = (await tx.query('select * from approval_delegation where id = $1', [id.data])).rows[0];
    if (!d || (d.delegator_employee_id !== self && p.grants.get('leave.approve') !== 'tenant')) throw notFound();
    await tx.query('update approval_delegation set revoked_at = now() where id = $1 and revoked_at is null', [d.id]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'delegation.revoked', resourceType: 'approval_delegation', resourceId: d.id, ...ctx(req) });
    return { ok: true };
  });

  void LIVE; void ({} as Principal);
}
