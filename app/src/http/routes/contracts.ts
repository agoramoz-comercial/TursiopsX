import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit } from '../../audit/audit.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { CONTRACT_TYPES, selfEmployeeId, today } from '../../people/service.js';
import { diffDays } from '../../time/workdays.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s), 'Data inválida');
const Terms = z.object({ contractType: z.enum(CONTRACT_TYPES), startDate: isoDate, endDate: isoDate.nullable().optional(), documentId: uuid.optional(), published: z.boolean().default(false) })
  .refine((t) => !t.endDate || t.endDate >= t.startDate, { message: 'O fim deve ser posterior ao início.', path: ['endDate'] })
  .refine((t) => t.contractType === 'Prazo indeterminado' ? !t.endDate : (['Prazo certo', 'Estágio'].includes(t.contractType) ? !!t.endDate : true), { message: 'Data de fim incompatível com o tipo de contrato.', path: ['endDate'] });

export function contractRoutes(app: FastifyInstance, { db }: AppOptions) {
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const stale = () => conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
  const isManager = (p: Principal) => p.grants.get('contract.manage') === 'tenant';

  const view = async (tx: Tx, k: Record<string, any>, alertDays?: number[]) => {
    const days = k.end ? diffDays(today(), k.end) : null;
    const max = Math.max(...(alertDays ?? [90]));
    return {
      id: k.id, employeeId: k.employee_id, employeeName: k.employee_name, contractType: k.contract_type, startDate: k.start, endDate: k.end,
      status: k.status, versionNo: k.version_no, priorVersionId: k.prior_version_id, changeReason: k.change_reason, documentId: k.document_id,
      published: k.published, terminatedOn: k.terminated_on, version: k.version,
      daysToEnd: days, expiring: k.status === 'ACTIVE' && days !== null && days <= max,
    };
  };
  const SEL = `select k.*, k.start_date::text start, k.end_date::text "end", k.terminated_on::text terminated_on, e.full_name employee_name from contract k join employee e on e.id = k.employee_id`;

  async function loadOr404(tx: Tx, p: Principal, raw: string, lock = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const k = (await tx.query(SEL + ' where k.id = $1' + (lock ? ' for update of k' : ''), [id.data])).rows[0];
    if (!k) throw notFound();
    if (!isManager(p)) { const self = await selfEmployeeId(tx, p.userId); if (k.employee_id !== self || !k.published || k.status === 'DRAFT') throw notFound(); }
    return k;
  }
  async function checkDoc(tx: Tx, docId: string | undefined, employeeId: string) {
    if (!docId) return;
    const d = (await tx.query("select employee_id, status from document where id = $1", [docId])).rows[0];
    if (!d || d.status !== 'AVAILABLE' || d.employee_id !== employeeId) throw new HttpError(400, 'invalid_document', 'Documento inválido para este colaborador.');
  }
  const alertDays = async (tx: Tx) => (await tx.query('select contract_alert_days d from tenant_setting')).rows[0]?.d ?? [90, 60, 30, 7];

  secured(app, db, 'GET', '/v1/contracts', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ employeeId: uuid.optional(), status: z.string().max(20).optional(), expiringWithinDays: z.coerce.number().int().min(0).max(365).optional() }).parse(req.query);
    const self = await selfEmployeeId(tx, p.userId);
    if (!isManager(p) && !self) return { items: [] };
    const { rows } = await tx.query(SEL + ` where ($1::uuid is null or k.employee_id = $1) and ($2::text is null or k.status = $2)
        and ($3::int is null or (k.status = 'ACTIVE' and k.end_date is not null and k.end_date <= current_date + $3))
        and ($4::uuid is null or (k.employee_id = $4 and k.published and k.status <> 'DRAFT'))
      order by k.end_date nulls last, e.full_name limit 500`, [q.employeeId ?? null, q.status ?? null, q.expiringWithinDays ?? null, isManager(p) ? null : self]);
    const ad = await alertDays(tx);
    return { items: await Promise.all(rows.map((k) => view(tx, k, ad))) };
  });

  secured(app, db, 'GET', '/v1/contracts/:id', { auth: 'session' }, async ({ req, p, tx }) => view(tx, await loadOr404(tx, p, (req.params as { id: string }).id), await alertDays(tx)));

  secured(app, db, 'GET', '/v1/contracts/:id/history', { auth: 'session' }, async ({ req, p, tx }) => {
    const k = await loadOr404(tx, p, (req.params as { id: string }).id);
    const { rows } = await tx.query(
      `with recursive back as (select * from contract where id = $1 union all select c.* from contract c join back b on c.id = b.prior_version_id),
                      fwd as (select * from contract where id = $1 union all select c.* from contract c join fwd f on c.prior_version_id = f.id)
       select id, version_no "versionNo", contract_type "contractType", start_date::text "startDate", end_date::text "endDate", status, change_reason "changeReason", created_at "createdAt"
         from (select * from back union select * from fwd) x order by version_no`, [k.id]);
    return { items: rows };
  });

  secured(app, db, 'POST', '/v1/contracts', { auth: 'session', permission: 'contract.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = Terms.and(z.object({ employeeId: uuid })).parse(req.body);
    if (!(await tx.query('select 1 from employee where id = $1', [b.employeeId])).rowCount) throw new HttpError(400, 'invalid_employee', 'Colaborador inválido.');
    await checkDoc(tx, b.documentId, b.employeeId);
    const id = (await tx.query(`insert into contract (tenant_id, employee_id, contract_type, start_date, end_date, status, document_id, published, created_by)
                                values ($1,$2,$3,$4,$5,'DRAFT',$6,$7,$8) returning id`, [p.tenantId, b.employeeId, b.contractType, b.startDate, b.endDate ?? null, b.documentId ?? null, b.published, p.userId])).rows[0].id;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'contract.drafted', resourceType: 'contract', resourceId: id, diff: b, ...ctx(req) });
    return reply.code(201).send({ id, status: 'DRAFT' });
  });

  secured(app, db, 'PATCH', '/v1/contracts/:id', { auth: 'session', permission: 'contract.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const k = await loadOr404(tx, p, (req.params as { id: string }).id, true);
    const b = Terms.and(z.object({ version: z.number().int() })).parse(req.body);
    if (k.version !== b.version) throw stale();
    if (k.status !== 'DRAFT') throw conflict('immutable', 'Contratos activos não são editados. Crie uma nova versão com motivo.');
    await checkDoc(tx, b.documentId, k.employee_id);
    await tx.query('update contract set contract_type = $2, start_date = $3, end_date = $4, document_id = $5, published = $6, version = version + 1 where id = $1', [k.id, b.contractType, b.startDate, b.endDate ?? null, b.documentId ?? null, b.published]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'contract.draft_updated', resourceType: 'contract', resourceId: k.id, diff: b, ...ctx(req) });
    return { id: k.id, version: k.version + 1 };
  });

  secured(app, db, 'POST', '/v1/contracts/:id/activate', { auth: 'session', permission: 'contract.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const k = await loadOr404(tx, p, (req.params as { id: string }).id, true);
    const { version } = z.object({ version: z.number().int() }).parse(req.body);
    if (k.version !== version) throw stale();
    if (!['DRAFT', 'PENDING_REVIEW'].includes(k.status)) throw conflict('invalid_transition', 'Só rascunhos podem ser activados.');
    try { await tx.query("update contract set status = 'ACTIVE', version = version + 1 where id = $1", [k.id]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('already_active', 'O colaborador já tem um contrato activo. Crie uma nova versão desse contrato.'); throw e; }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'contract.activated', resourceType: 'contract', resourceId: k.id, ...ctx(req) });
    return { id: k.id, status: 'ACTIVE', version: k.version + 1 };
  });

  // nova versão: a anterior fica SUPERSEDED e ligada; motivo obrigatório (E3-3)
  secured(app, db, 'POST', '/v1/contracts/:id/versions', { auth: 'session', permission: 'contract.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const k = await loadOr404(tx, p, (req.params as { id: string }).id, true);
    const b = Terms.and(z.object({ reason: z.string().trim().min(3).max(300), version: z.number().int() })).parse(req.body);
    if (k.version !== b.version) throw stale();
    if (k.status !== 'ACTIVE') throw conflict('invalid_transition', 'Só é possível criar nova versão de um contrato activo.');
    await checkDoc(tx, b.documentId, k.employee_id);
    await tx.query("update contract set status = 'SUPERSEDED', version = version + 1 where id = $1", [k.id]);
    const id = (await tx.query(`insert into contract (tenant_id, employee_id, contract_type, start_date, end_date, status, version_no, prior_version_id, change_reason, document_id, published, created_by)
                                values ($1,$2,$3,$4,$5,'ACTIVE',$6,$7,$8,$9,$10,$11) returning id`,
      [p.tenantId, k.employee_id, b.contractType, b.startDate, b.endDate ?? null, k.version_no + 1, k.id, b.reason, b.documentId ?? k.document_id, b.published, p.userId])).rows[0].id;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'contract.versioned', resourceType: 'contract', resourceId: id,
      diff: { priorVersionId: k.id, versionNo: k.version_no + 1, reason: b.reason, before: { contractType: k.contract_type, startDate: k.start, endDate: k.end }, after: { contractType: b.contractType, startDate: b.startDate, endDate: b.endDate ?? null } }, ...ctx(req) });
    return reply.code(201).send({ id, versionNo: k.version_no + 1, priorVersionId: k.id });
  });

  secured(app, db, 'POST', '/v1/contracts/:id/terminate', { auth: 'session', permission: 'contract.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const k = await loadOr404(tx, p, (req.params as { id: string }).id, true);
    const b = z.object({ reason: z.string().trim().min(3).max(300), date: isoDate, version: z.number().int() }).parse(req.body);
    if (k.version !== b.version) throw stale();
    if (k.status !== 'ACTIVE') throw conflict('invalid_transition', 'Só contratos activos podem ser terminados.');
    if (b.date < k.start) throw new HttpError(400, 'invalid_date', 'A data de cessação é anterior ao início do contrato.');
    await tx.query("update contract set status = 'TERMINATED', terminated_on = $2, change_reason = coalesce(change_reason, '') || $3, version = version + 1 where id = $1", [k.id, b.date, (k.change_reason ? ' | ' : '') + 'Cessação: ' + b.reason]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'contract.terminated', resourceType: 'contract', resourceId: k.id, diff: { date: b.date, reason: b.reason }, ...ctx(req) });
    return { id: k.id, status: 'TERMINATED' };
  });

  // alertas configuráveis (E3-4)
  secured(app, db, 'GET', '/v1/settings/alerts', { auth: 'session', permission: 'tenant.read' }, async ({ tx }) => ({ contractAlertDays: await alertDays(tx) }));
  secured(app, db, 'PUT', '/v1/settings/alerts', { auth: 'session', permission: 'contract.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const b = z.object({ contractAlertDays: z.array(z.number().int().min(1).max(365)).min(1).max(6) }).parse(req.body);
    const days = [...new Set(b.contractAlertDays)].sort((a, c) => c - a);
    await tx.query(`insert into tenant_setting (tenant_id, contract_alert_days) values ($1,$2) on conflict (tenant_id) do update set contract_alert_days = excluded.contract_alert_days, updated_at = now()`, [p.tenantId, days]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'settings.alerts_changed', resourceType: 'tenant_setting', diff: { contractAlertDays: days }, ...ctx(req) });
    return { contractAlertDays: days };
  });
  void forbidden;
}
