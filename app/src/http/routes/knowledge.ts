import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { withoutTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { requireRecentAuth } from '../../authz/policy.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { SEC, secured } from '../policy.js';
import { notify } from '../../notify/notify.js';
import { selfEmployeeId, teamOf } from '../../people/service.js';
import { openHandover, recordVersion } from '../../knowledge/service.js';

const uuid = z.string().uuid();
const txt = (max: number) => z.string().trim().max(max).nullable().optional();
const DocIn = z.object({
  title: z.string().trim().min(3).max(140), purpose: txt(1000),
  steps: z.array(z.object({ text: z.string().trim().min(2).max(1000) })).min(1, 'Escreva pelo menos um passo.').max(50),
  tools: txt(1000), contacts: txt(1000), frequency: txt(120), expectedResult: txt(1000),
  ownerEmployeeId: uuid.optional(), orgUnitId: uuid.nullable().optional(),
}).strict();
const DocPut = DocIn.extend({ version: z.number().int(), changeNote: z.string().trim().min(3, 'Diga o que mudou.').max(300) }).strict();
const ItemIn = z.object({ kind: z.enum(['tasks', 'documents', 'access', 'other']), title: z.string().trim().min(3).max(200) }).strict();
const CompleteIn = z.object({ newOwnerEmployeeId: uuid.optional(), note: z.string().trim().max(1000).optional() }).strict();
const WaiveIn = z.object({ reason: z.string().trim().min(10, 'Explique o motivo da excepção (mín. 10 caracteres).').max(500) }).strict();

export function knowledgeRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o;
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const hr = (p: Principal) => p.grants.get('process.manage') === 'tenant';
  /** Editor de um procedimento: o dono, a chefia do dono (directa ou indirecta) ou o RH. */
  async function canEdit(tx: Tx, p: Principal, ownerId: string) {
    if (hr(p)) return true;
    const self = await selfEmployeeId(tx, p.userId);
    return !!self && (self === ownerId || (await teamOf(tx, self)).includes(ownerId));
  }
  async function activeEmployee(tx: Tx, id: string) {
    const e = (await tx.query('select id, full_name, status from employee where id = $1', [id])).rows[0];
    if (!e || !['ACTIVE', 'ONBOARDING', 'INVITED'].includes(e.status)) throw new HttpError(400, 'invalid_owner', 'O dono tem de ser um colaborador activo.');
    return e;
  }
  async function docOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const d = (await tx.query(`select d.*, e.full_name owner_name from process_doc d join employee e on e.id = d.owner_employee_id where d.id = $1${forUpdate ? ' for update of d' : ''}`, [id.data])).rows[0];
    if (!d) {
      const t = await withoutTenant(db, async (x) => (await x.query('select process_doc_tenant_of($1) t', [id.data])).rows[0].t);
      if (t) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'process_doc', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    return d;
  }
  const view = (d: Record<string, any>) => ({
    id: d.id, title: d.title, purpose: d.purpose, steps: d.steps, tools: d.tools, contacts: d.contacts, frequency: d.frequency, expectedResult: d.expected_result,
    owner: { id: d.owner_employee_id, fullName: d.owner_name }, orgUnitId: d.org_unit_id, status: d.status, version: d.version, updatedAt: d.updated_at,
  });

  // ---------------- procedimentos "Como faço" ----------------
  secured(app, db, 'GET', '/v1/processes', { auth: 'session', permission: 'tenant.read' }, async ({ req, tx }) => {
    const q = z.object({ ownerEmployeeId: uuid.optional(), q: z.string().trim().max(80).optional(), archived: z.enum(['0', '1']).default('0') }).parse(req.query);
    const rows = (await tx.query(
      `select d.id, d.title, d.frequency, d.status, d.version, d.updated_at, d.owner_employee_id, e.full_name owner_name, e.status owner_status
         from process_doc d join employee e on e.id = d.owner_employee_id
        where d.status = $1 and ($2::uuid is null or d.owner_employee_id = $2) and ($3::text is null or d.title ilike '%' || $3 || '%' or d.purpose ilike '%' || $3 || '%')
        order by d.title limit 500`, [q.archived === '1' ? 'ARCHIVED' : 'ACTIVE', q.ownerEmployeeId ?? null, q.q ?? null])).rows;
    return { items: rows.map((r) => ({ id: r.id, title: r.title, frequency: r.frequency, status: r.status, version: r.version, updatedAt: r.updated_at,
      owner: { id: r.owner_employee_id, fullName: r.owner_name, leaving: ['TERMINATION_PENDING', 'TERMINATED'].includes(r.owner_status) } })) };
  });

  secured(app, db, 'GET', '/v1/processes/:id', { auth: 'session', permission: 'tenant.read' }, async ({ req, p, tx }) => {
    const d = await docOr404(tx, req, p, (req.params as { id: string }).id);
    const versions = (await tx.query(`select v.version, v.change_note, v.created_at, u.full_name author from process_doc_version v join app_user u on u.id = v.author_id where v.doc_id = $1 order by v.version desc`, [d.id])).rows;
    return { ...view(d), canEdit: await canEdit(tx, p, d.owner_employee_id), versions: versions.map((v) => ({ version: v.version, note: v.change_note, author: v.author, at: v.created_at })) };
  });

  secured(app, db, 'GET', '/v1/processes/:id/versions/:n', { auth: 'session', permission: 'tenant.read' }, async ({ req, p, tx }) => {
    const d = await docOr404(tx, req, p, (req.params as { id: string }).id);
    const n = z.coerce.number().int().min(1).safeParse((req.params as { n: string }).n); if (!n.success) throw notFound();
    const v = (await tx.query('select snapshot, change_note, created_at from process_doc_version where doc_id = $1 and version = $2', [d.id, n.data])).rows[0]; if (!v) throw notFound();
    return { version: n.data, note: v.change_note, at: v.created_at, ...v.snapshot };
  });

  secured(app, db, 'POST', '/v1/processes', { auth: 'session', permission: 'tenant.read' }, async ({ req, reply, p, tx }) => {
    const b = DocIn.parse(req.body);
    const self = await selfEmployeeId(tx, p.userId);
    const owner = b.ownerEmployeeId ?? self;
    if (!owner) throw new HttpError(400, 'owner_required', 'Indique o dono do procedimento.');
    await activeEmployee(tx, owner);
    if (!(await canEdit(tx, p, owner))) throw forbidden('not_owner', 'Só pode criar procedimentos seus, da sua equipa ou, no RH, de qualquer pessoa.');
    const d = (await tx.query(
      `insert into process_doc (tenant_id, title, purpose, steps, tools, contacts, frequency, expected_result, owner_employee_id, org_unit_id, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [p.tenantId, b.title, b.purpose ?? null, JSON.stringify(b.steps), b.tools ?? null, b.contacts ?? null, b.frequency ?? null, b.expectedResult ?? null, owner, b.orgUnitId ?? null, p.userId])).rows[0];
    await recordVersion(tx, p.tenantId, d.id, p.userId, 'Criação');
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'process.created', resourceType: 'process_doc', resourceId: d.id, diff: { owner, steps: b.steps.length }, ...ctx(req) });
    return reply.code(201).send({ id: d.id, version: 1 });
  });

  secured(app, db, 'PUT', '/v1/processes/:id', { auth: 'session', permission: 'tenant.read' }, async ({ req, p, tx }) => {
    const d = await docOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!(await canEdit(tx, p, d.owner_employee_id))) throw forbidden('not_owner', 'Só o dono, a chefia do dono ou o RH alteram este procedimento.');
    const b = DocPut.parse(req.body);
    if (b.version !== d.version) throw conflict('stale', 'O procedimento foi alterado por outra pessoa. Recarregue.');
    if (d.status !== 'ACTIVE') throw conflict('archived', 'Procedimento arquivado.');
    const owner = b.ownerEmployeeId ?? d.owner_employee_id;
    if (owner !== d.owner_employee_id) { await activeEmployee(tx, owner); if (!(await canEdit(tx, p, owner))) throw forbidden('not_owner', 'Não pode passar o procedimento a essa pessoa.'); }
    await tx.query(
      `update process_doc set title = $2, purpose = $3, steps = $4, tools = $5, contacts = $6, frequency = $7, expected_result = $8, owner_employee_id = $9, org_unit_id = $10,
              updated_by = $11, updated_at = now(), version = version + 1 where id = $1`,
      [d.id, b.title, b.purpose ?? null, JSON.stringify(b.steps), b.tools ?? null, b.contacts ?? null, b.frequency ?? null, b.expectedResult ?? null, owner, b.orgUnitId ?? null, p.userId]);
    await recordVersion(tx, p.tenantId, d.id, p.userId, b.changeNote);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'process.updated', resourceType: 'process_doc', resourceId: d.id, diff: { version: d.version + 1, ownerChanged: owner !== d.owner_employee_id }, ...ctx(req) });
    return { id: d.id, version: d.version + 1 };
  });

  secured(app, db, 'POST', '/v1/processes/:id/archive', { auth: 'session', permission: 'tenant.read' }, async ({ req, p, tx }) => {
    const d = await docOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!(await canEdit(tx, p, d.owner_employee_id))) throw forbidden('not_owner', 'Só o dono, a chefia do dono ou o RH arquivam este procedimento.');
    const { reason } = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
    if (d.status !== 'ACTIVE') throw conflict('archived', 'Já está arquivado.');
    await tx.query("update process_doc set status = 'ARCHIVED', updated_by = $2, updated_at = now(), version = version + 1 where id = $1", [d.id, p.userId]);
    await recordVersion(tx, p.tenantId, d.id, p.userId, 'Arquivado: ' + reason);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'process.archived', resourceType: 'process_doc', resourceId: d.id, diff: { reason }, ...ctx(req) });
    return { status: 'ARCHIVED' };
  });

  // ---------------- passagem de testemunho ----------------
  /** Quem gere a passagem: RH ou a chefia de quem sai. A pessoa que sai vê e pode acrescentar itens, mas não fecha. */
  async function handoverOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const h = (await tx.query(`select h.*, e.full_name, e.status employee_status from handover h join employee e on e.id = h.employee_id where h.id = $1${forUpdate ? ' for update of h' : ''}`, [id.data])).rows[0];
    if (!h) throw notFound();
    const self = await selfEmployeeId(tx, p.userId);
    const manager = !!self && self !== h.employee_id && (await teamOf(tx, self)).includes(h.employee_id);
    const role = { hr: hr(p), manager, leaving: !!self && self === h.employee_id };
    if (!role.hr && !role.manager && !role.leaving) throw notFound();
    return { h, role };
  }
  const canManage = (r: { hr: boolean; manager: boolean }) => r.hr || r.manager;

  secured(app, db, 'GET', '/v1/handovers', { auth: 'session' }, async ({ p, tx }) => {
    const self = await selfEmployeeId(tx, p.userId);
    const team = self ? await teamOf(tx, self) : [];
    if (!hr(p) && !team.length) return { items: [] };
    const rows = (await tx.query(
      `select h.id, h.status, h.opened_at, e.id employee_id, e.full_name, e.termination_date::text termination_date,
              count(i.*)::int total, count(i.*) filter (where i.status = 'DONE')::int done
         from handover h join employee e on e.id = h.employee_id left join handover_item i on i.handover_id = h.id
        where ($1 or h.employee_id = any($2)) group by h.id, e.id order by (h.status = 'OPEN') desc, h.opened_at desc limit 200`, [hr(p), team])).rows;
    return { items: rows.map((r) => ({ id: r.id, status: r.status, openedAt: r.opened_at, employee: { id: r.employee_id, fullName: r.full_name }, terminationDate: r.termination_date, total: r.total, done: r.done })) };
  });

  secured(app, db, 'GET', '/v1/handovers/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const { h, role } = await handoverOr404(tx, req, p, (req.params as { id: string }).id);
    const items = (await tx.query(
      `select i.*, ne.full_name new_owner, u.full_name done_by_name from handover_item i left join employee ne on ne.id = i.new_owner_employee_id left join app_user u on u.id = i.done_by
        where i.handover_id = $1 order by (i.kind = 'process') desc, i.title`, [h.id])).rows;
    return {
      id: h.id, status: h.status, employee: { id: h.employee_id, fullName: h.full_name, status: h.employee_status }, openedAt: h.opened_at, closedAt: h.closed_at, waiverReason: h.waiver_reason, version: h.version,
      viewer: role,
      items: items.map((i) => ({ id: i.id, kind: i.kind, processId: i.process_doc_id, title: i.title, status: i.status, newOwner: i.new_owner_employee_id ? { id: i.new_owner_employee_id, fullName: i.new_owner } : null, note: i.note, doneBy: i.done_by_name, doneAt: i.done_at })),
    };
  });

  secured(app, db, 'POST', '/v1/employees/:id/handover', { auth: 'session', permission: 'process.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const e = (await tx.query('select status from employee where id = $1', [id.data])).rows[0]; if (!e) throw notFound();
    if (['TERMINATED', 'ARCHIVED'].includes(e.status)) throw conflict('already_left', 'A pessoa já saiu.');
    const r = await openHandover(tx, p.tenantId, id.data, p.userId);
    if (r.created) await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'handover.opened', resourceType: 'handover', resourceId: r.id, diff: { employeeId: id.data }, ...ctx(req) });
    return reply.code(r.created ? 201 : 200).send(r);
  });

  secured(app, db, 'POST', '/v1/handovers/:id/items', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const { h } = await handoverOr404(tx, req, p, (req.params as { id: string }).id);
    if (h.status !== 'OPEN') throw conflict('handover_closed', 'A passagem já está fechada.');
    const b = ItemIn.parse(req.body);
    const r = (await tx.query('insert into handover_item (tenant_id, handover_id, kind, title) values ($1,$2,$3,$4) returning id', [p.tenantId, h.id, b.kind, b.title])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'handover.item_added', resourceType: 'handover', resourceId: h.id, diff: { kind: b.kind }, ...ctx(req) });
    return reply.code(201).send({ id: r.id });
  });

  /** Concluir um item. Num procedimento, o novo dono passa a ser responsável (nova versão no histórico). */
  secured(app, db, 'POST', '/v1/handovers/:id/items/:itemId/complete', { auth: 'session' }, async ({ req, p, tx }) => {
    const { h, role } = await handoverOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!canManage(role)) throw forbidden('not_manager', 'Só a chefia ou o RH confirmam itens da passagem.');
    if (h.status !== 'OPEN') throw conflict('handover_closed', 'A passagem já está fechada.');
    const iid = uuid.safeParse((req.params as { itemId: string }).itemId); if (!iid.success) throw notFound();
    const it = (await tx.query('select * from handover_item where id = $1 and handover_id = $2 for update', [iid.data, h.id])).rows[0]; if (!it) throw notFound();
    if (it.status === 'DONE') throw conflict('already_done', 'Item já concluído.');
    const b = CompleteIn.parse(req.body ?? {});
    let newOwner: string | null = null;
    if (it.kind === 'process') {
      if (!b.newOwnerEmployeeId) throw new HttpError(422, 'new_owner_required', 'Escolha o novo dono do procedimento.');
      if (b.newOwnerEmployeeId === h.employee_id) throw new HttpError(422, 'invalid_owner', 'O novo dono não pode ser quem sai.');
      const ne = await activeEmployee(tx, b.newOwnerEmployeeId);
      newOwner = ne.id;
      await tx.query("update process_doc set owner_employee_id = $2, updated_by = $3, updated_at = now(), version = version + 1 where id = $1", [it.process_doc_id, newOwner, p.userId]);
      await recordVersion(tx, p.tenantId, it.process_doc_id, p.userId, `Passagem de testemunho: novo dono ${ne.full_name}`);
      const u = (await tx.query('select user_id from employee where id = $1', [newOwner])).rows[0]?.user_id;
      if (u) await notify(tx, p.tenantId, [u], { kind: 'process.new_owner', title: 'É agora dono de um procedimento', body: it.title.replace(/^Procedimento: /, ''), link: `/procedimentos/${it.process_doc_id}` });
    } else if (b.newOwnerEmployeeId) newOwner = (await activeEmployee(tx, b.newOwnerEmployeeId)).id;
    await tx.query("update handover_item set status = 'DONE', new_owner_employee_id = $2, note = $3, done_by = $4, done_at = now() where id = $1", [it.id, newOwner, b.note ?? null, p.userId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'handover.item_done', resourceType: 'handover', resourceId: h.id, diff: { item: it.id, kind: it.kind, newOwner }, ...ctx(req) });
    return { status: 'DONE' };
  });

  secured(app, db, 'POST', '/v1/handovers/:id/close', { auth: 'session' }, async ({ req, p, tx }) => {
    const { h, role } = await handoverOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!canManage(role)) throw forbidden('not_manager', 'Só a chefia ou o RH concluem a passagem.');
    if (h.status !== 'OPEN') throw conflict('handover_closed', 'A passagem já está fechada.');
    const pending = (await tx.query("select count(*)::int n from handover_item where handover_id = $1 and status = 'PENDING'", [h.id])).rows[0].n;
    if (pending) throw new HttpError(422, 'items_pending', `Faltam ${pending} item(ns) por concluir.`);
    // procedimentos criados depois de abrir a passagem também têm de mudar de dono
    const owned = (await tx.query("select count(*)::int n from process_doc where owner_employee_id = $1 and status = 'ACTIVE'", [h.employee_id])).rows[0].n;
    if (owned) throw new HttpError(422, 'processes_still_owned', `A pessoa ainda é dona de ${owned} procedimento(s). Passe-os a outra pessoa antes de concluir.`);
    await tx.query("update handover set status = 'DONE', closed_by = $2, closed_at = now(), version = version + 1 where id = $1", [h.id, p.userId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'handover.closed', resourceType: 'handover', resourceId: h.id, diff: { employeeId: h.employee_id }, ...ctx(req) });
    return { status: 'DONE' };
  });

  /** Excepção do RH (ex.: saída imediata). Fica registada com motivo e quem decidiu. */
  secured(app, db, 'POST', '/v1/handovers/:id/waive', { auth: 'session', permission: 'process.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    requireRecentAuth(p, SEC.reauthWindowMs);
    const { h } = await handoverOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (h.status !== 'OPEN') throw conflict('handover_closed', 'A passagem já está fechada.');
    const { reason } = WaiveIn.parse(req.body);
    const pending = (await tx.query("select count(*)::int n from handover_item where handover_id = $1 and status = 'PENDING'", [h.id])).rows[0].n;
    await tx.query("update handover set status = 'WAIVED', waiver_reason = $2, closed_by = $3, closed_at = now(), version = version + 1 where id = $1", [h.id, reason, p.userId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'handover.waived', resourceType: 'handover', resourceId: h.id, diff: { employeeId: h.employee_id, reason, pendingItems: pending }, ...ctx(req) });
    return { status: 'WAIVED', pendingItems: pending };
  });
}
