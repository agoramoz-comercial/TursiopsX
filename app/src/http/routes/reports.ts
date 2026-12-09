import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { withTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { selfEmployeeId, teamOf } from '../../people/service.js';
import { LinkSigner } from '../../files/links.js';
import { buildReport, REPORT_TYPES, type ReportType } from '../../reports/build.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ExportIn = z.object({ type: z.enum(REPORT_TYPES), from: isoDate.optional(), to: isoDate.optional() }).strict()
  .refine((b) => !b.from || !b.to || b.from <= b.to, { message: 'Período inválido.', path: ['to'] });

/** Escopo do relatório: organização (null) ou equipa (ids congelados). */
async function reportScope(tx: Tx, p: Principal): Promise<{ scope: 'tenant' | 'team'; ids: string[] | null }> {
  const s = p.grants.get('report.export');
  if (s === 'tenant') return { scope: 'tenant', ids: null };
  if (s !== 'team') throw forbidden();
  const self = await selfEmployeeId(tx, p.userId);
  return { scope: 'team', ids: self ? await teamOf(tx, self) : [] };
}

const view = (r: Record<string, any>) => ({
  id: r.id, type: r.type, params: { from: r.params?.from ?? null, to: r.params?.to ?? null }, scope: r.scope, status: r.status,
  rowCount: r.row_count, sha256: r.sha256, createdAt: r.created_at, finishedAt: r.finished_at, expiresAt: r.expires_at,
});

export function reportRoutes(app: FastifyInstance, { db, store, fieldKey }: AppOptions) {
  const links = new LinkSigner(fieldKey);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });

  async function loadOr404(tx: Tx, req: FastifyRequest, p: Principal) {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const r = (await tx.query('select * from report_export where id = $1', [id.data])).rows[0];
    if (!r) {
      if ((await tx.query('select report_tenant_of($1) t', [id.data])).rows[0].t)
        await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'report_export', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    if (r.requested_by !== p.userId) throw notFound();   // cada exportação só é visível a quem a pediu
    return r;
  }

  /** Resumo síncrono (contagens) para os ecrãs de relatórios. */
  secured(app, db, 'GET', '/v1/reports/:type/summary', { auth: 'session', permission: 'report.export' }, async ({ req, p, tx }) => {
    const type = z.enum(REPORT_TYPES).safeParse((req.params as { type: string }).type); if (!type.success) throw notFound();
    const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const sc = await reportScope(tx, p);
    const r = await buildReport(tx, type.data, sc.ids, { ...q, ...visibility(p) });
    const statusCol = r.header.indexOf('Estado');
    const byStatus: Record<string, number> = {};
    for (const row of r.rows) { const k = String(row[statusCol]); byStatus[k] = (byStatus[k] ?? 0) + 1; }
    return { type: type.data, scope: sc.scope, total: r.rows.length, byStatus,
      emptyState: r.rows.length ? null : 'Ainda não há dados para este relatório no período escolhido.' };
  });

  secured(app, db, 'GET', '/v1/reports/exports', { auth: 'session', permission: 'report.export' }, async ({ p, tx }) => ({
    items: (await tx.query('select * from report_export where requested_by = $1 order by created_at desc limit 100', [p.userId])).rows.map(view),
  }));

  secured(app, db, 'POST', '/v1/reports/exports', { auth: 'session', permission: 'report.export', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 100) throw new HttpError(400, 'idempotency_key_required', 'Cabeçalho Idempotency-Key obrigatório.');
    const prev = (await tx.query('select * from report_export where requested_by = $1 and idempotency_key = $2', [p.userId, key])).rows[0];
    if (prev) return reply.code(200).send({ ...view(prev), replayed: true });
    const b = ExportIn.parse(req.body);
    const sc = await reportScope(tx, p);
    const params = { from: b.from, to: b.to, ...visibility(p) };
    const r = (await tx.query(
      `insert into report_export (tenant_id, type, params, scope, scope_employee_ids, requested_by, idempotency_key) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [p.tenantId, b.type, JSON.stringify(params), sc.scope, sc.ids, p.userId, key])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'report.requested', resourceType: 'report_export', resourceId: r.id, diff: { type: b.type, from: b.from ?? null, to: b.to ?? null, scope: sc.scope }, ...ctx(req) });
    return reply.code(202).send(view(r));
  });

  secured(app, db, 'GET', '/v1/reports/exports/:id', { auth: 'session', permission: 'report.export' }, async ({ req, p, tx }) => {
    const r = await loadOr404(tx, req, p);
    if (r.status === 'READY' && new Date(r.expires_at).getTime() <= Date.now()) r.status = 'EXPIRED';
    return view(r);
  });

  secured(app, db, 'POST', '/v1/reports/exports/:id/link', { auth: 'session', permission: 'report.export', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await loadOr404(tx, req, p);
    if (r.status !== 'READY' || new Date(r.expires_at).getTime() <= Date.now()) throw new HttpError(409, 'not_ready', 'A exportação não está disponível.');
    const token = links.sign({ d: r.id, t: p.tenantId, u: p.userId, disp: 'attachment' });
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'report.link_issued', resourceType: 'report_export', resourceId: r.id, ...ctx(req) });
    return { url: `/v1/report-files/${token}`, expiresInSeconds: links.ttlMs / 1000 };
  });

  // público: o token assinado é a autorização (5 min, ligado a utilizador e tenant)
  app.get('/v1/report-files/:token', { config: { policy: { auth: 'public' } } }, async (req, reply) => {
    const c = links.verify((req.params as { token: string }).token);
    if (!c) throw notFound();
    const r = await withTenant(db, c.t, async (tx) => {
      if (!(await tx.query("select 1 from app_user where id = $1 and status = 'ACTIVE'", [c.u])).rowCount) return null;
      const x = (await tx.query("select id, type, storage_key, created_at from report_export where id = $1 and requested_by = $2 and status = 'READY' and expires_at > now()", [c.d, c.u])).rows[0];
      if (x) await audit(tx, { tenantId: c.t, actorId: c.u, action: 'report.downloaded', resourceType: 'report_export', resourceId: x.id, ip: req.ip, requestId: req.id });
      return x;
    });
    if (!r) throw notFound();
    const data = await store.get('private', r.storage_key); if (!data) throw notFound();
    const name = `tursiopsx-${r.type}-${new Date(r.created_at).toISOString().slice(0, 10)}.csv`;
    reply.header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${name}"`)
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cross-origin-resource-policy', 'same-origin')
      .header('cache-control', 'private, no-store');
    // Ficheiro guardado (não HTML gerado): CSP com sandbox, content-type fixo, CORP same-origin.
    return reply.send(data); // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
  });
}

/** O que o requerente pode ver nas ausências (congelado no pedido). */
function visibility(p: Principal) {
  return { showConfidential: p.grants.get('absence.read_confidential') === 'tenant', showRestricted: p.grants.get('absence.read_restricted') === 'tenant' };
}
export type { ReportType };
