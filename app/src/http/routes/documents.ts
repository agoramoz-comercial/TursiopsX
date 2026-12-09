import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { withTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { selfEmployeeId, teamOf } from '../../people/service.js';
import { ingest, MAX_BYTES } from '../../files/pipeline.js';
import { LinkSigner } from '../../files/links.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Class = z.enum(['internal', 'confidential', 'highly_restricted']);
const CatIn = z.object({
  name: z.string().trim().min(2).max(80), classification: Class, required: z.boolean().default(false),
  expiryAlertDays: z.array(z.number().int().min(1).max(365)).min(1).max(6).default([90, 60, 30, 7]),
  employeeCanView: z.boolean().default(true), employeeCanUpload: z.boolean().default(false), managerCanView: z.boolean().default(false),
}).refine((c) => c.classification === 'internal' || !c.managerCanView, { message: 'Só categorias internas podem ser visíveis ao gestor.', path: ['managerCanView'] });

type Rel = 'self' | 'team' | 'other';

export function documentRoutes(app: FastifyInstance, o: AppOptions) {
  const { db, store, scanners } = o; const links = new LinkSigner(o.fieldKey);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });

  async function rel(tx: Tx, p: Principal, employeeId: string | null): Promise<Rel> {
    const self = await selfEmployeeId(tx, p.userId);
    if (employeeId && self === employeeId) return 'self';
    if (employeeId && self && (await teamOf(tx, self)).includes(employeeId)) return 'team';
    return 'other';
  }
  /** Ver um documento: classificação > função (docs/essential/05-PERMISSIONS.md). */
  function canView(p: Principal, r: Rel, d: Record<string, any>) {
    if (r === 'self') return d.employee_can_view && (d.published || d.uploaded_by === p.userId);
    if (d.classification === 'highly_restricted') return p.grants.has('document.read_restricted');
    if (p.grants.get('document.manage') === 'tenant') return true;
    return r === 'team' && d.classification === 'internal' && d.manager_can_view;
  }
  async function loadDoc(tx: Tx, req: FastifyRequest, p: Principal, raw: string) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const d = (await tx.query(`select d.*, d.expires_on::text exp, c.name category, c.classification, c.employee_can_view, c.manager_can_view, c.employee_can_upload
                                 from document d join document_category c on c.id = d.category_id where d.id = $1 and c.system_key is null`, [id.data])).rows[0];
    if (!d) {
      const t = (await tx.query('select document_tenant_of($1) t', [id.data])).rows[0].t;
      if (t) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'document', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    // sem permissão de ver = não existe (não confirmar existência de documentos restritos)
    if (!canView(p, await rel(tx, p, d.employee_id), d)) throw notFound();
    return d;
  }
  const view = (d: Record<string, any>) => ({
    id: d.id, employeeId: d.employee_id, categoryId: d.category_id, category: d.category, classification: d.classification,
    fileName: d.file_name, mime: d.mime, sizeBytes: d.size_bytes, sha256: d.sha256, status: d.status, rejectReason: d.reject_reason,
    expiresOn: d.exp, published: d.published, replacesId: d.replaces_id, version: d.version, createdAt: d.created_at,
  });

  // ---------- categorias (E3-2) ----------
  secured(app, db, 'GET', '/v1/document-categories', { auth: 'session', permission: 'tenant.read' }, async ({ tx }) => ({
    items: (await tx.query(`select id, name, classification, required, expiry_alert_days "expiryAlertDays", employee_can_view "employeeCanView",
                                   employee_can_upload "employeeCanUpload", manager_can_view "managerCanView", version from document_category where system_key is null order by name`)).rows,
  }));
  secured(app, db, 'POST', '/v1/document-categories', { auth: 'session', permission: 'document.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = CatIn.parse(req.body);
    try {
      const id = (await tx.query(`insert into document_category (tenant_id, name, classification, required, expiry_alert_days, employee_can_view, employee_can_upload, manager_can_view)
                                  values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [p.tenantId, b.name, b.classification, b.required, b.expiryAlertDays, b.employeeCanView, b.employeeCanUpload, b.managerCanView])).rows[0].id;
      await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'document_category.created', resourceType: 'document_category', resourceId: id, diff: b, ...ctx(req) });
      return reply.code(201).send({ id });
    } catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('duplicate', 'Já existe uma categoria com este nome.'); throw e; }
  });

  // ---------- upload (E3-1) ----------
  const UploadQ = z.object({ categoryId: uuid, employeeId: uuid.optional(), fileName: z.string().min(1).max(255), expiresOn: isoDate.optional(), published: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') });

  async function upload(req: FastifyRequest, p: Principal, tx: Tx, replaces?: Record<string, any>) {
    if (req.headers['content-type'] !== 'application/octet-stream' || !Buffer.isBuffer(req.body)) throw new HttpError(415, 'unsupported_media_type', 'Envie o ficheiro como application/octet-stream.');
    const data = req.body as Buffer;
    if (data.length === 0) throw new HttpError(400, 'empty_file', 'Ficheiro vazio.');
    if (data.length > MAX_BYTES) throw new HttpError(413, 'too_large', 'Ficheiro acima de 10 MB.');
    const q = UploadQ.parse({ ...(req.query as object), ...(replaces ? { categoryId: replaces.category_id, employeeId: replaces.employee_id ?? undefined } : {}) });
    const cat = (await tx.query('select * from document_category where id = $1', [q.categoryId])).rows[0];
    if (!cat) throw new HttpError(400, 'invalid_category', 'Categoria inválida.');
    const self = await selfEmployeeId(tx, p.userId);
    const employeeId = q.employeeId ?? null;
    const manager = p.grants.get('document.manage') === 'tenant';
    if (!manager) {
      if (!(employeeId && employeeId === self && cat.employee_can_upload)) throw forbidden();
      if (replaces && replaces.uploaded_by !== p.userId) throw forbidden();
    }
    if (cat.classification === 'highly_restricted' && !manager && employeeId !== self) throw forbidden();
    if (employeeId && !(await tx.query('select 1 from employee where id = $1', [employeeId])).rowCount) throw new HttpError(400, 'invalid_employee', 'Colaborador inválido.');
    const r = await ingest(tx, store, scanners, { tenantId: p.tenantId, employeeId, categoryId: cat.id, fileName: q.fileName, data, expiresOn: q.expiresOn ?? null,
      published: manager ? q.published : true, uploadedBy: p.userId, replacesId: replaces?.id ?? null });
    if (r.status === 'AVAILABLE' && replaces) await tx.query("update document set status = 'REPLACED', version = version + 1 where id = $1", [replaces.id]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: r.status === 'AVAILABLE' ? (replaces ? 'document.replaced' : 'document.uploaded') : 'document.rejected',
      resourceType: 'document', resourceId: r.id, diff: { categoryId: cat.id, classification: cat.classification, employeeId, size: data.length, ...(r.status === 'AVAILABLE' ? { sha256: r.sha256 } : { reason: r.reason }), replaces: replaces?.id ?? null }, ...ctx(req) });
    return r;
  }

  secured(app, db, 'POST', '/v1/documents', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const r = await upload(req, p, tx);
    return reply.code(r.status === 'AVAILABLE' ? 201 : 422).send(r.status === 'AVAILABLE' ? r : { id: r.id, status: r.status, error: 'file_rejected', message: r.reason });
  }, { bodyLimit: MAX_BYTES });

  secured(app, db, 'POST', '/v1/documents/:id/replace', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const d = await loadDoc(tx, req, p, (req.params as { id: string }).id);
    if (d.status !== 'AVAILABLE') throw conflict('not_available', 'Só é possível substituir documentos disponíveis.');
    const r = await upload(req, p, tx, d);
    return reply.code(r.status === 'AVAILABLE' ? 201 : 422).send(r.status === 'AVAILABLE' ? r : { id: r.id, status: r.status, error: 'file_rejected', message: r.reason });
  }, { bodyLimit: MAX_BYTES });

  secured(app, db, 'GET', '/v1/documents', { auth: 'session' }, async ({ req, p, tx }) => {
    const q = z.object({ employeeId: uuid.optional(), expiringWithinDays: z.coerce.number().int().min(0).max(365).optional(), status: z.string().max(20).default('AVAILABLE') }).parse(req.query);
    const { rows } = await tx.query(
      `select d.*, d.expires_on::text exp, c.name category, c.classification, c.employee_can_view, c.manager_can_view
         from document d join document_category c on c.id = d.category_id
        where c.system_key is null and d.status = $1 and ($2::uuid is null or d.employee_id = $2)
          and ($3::int is null or (d.expires_on is not null and d.expires_on <= current_date + $3))
        order by d.created_at desc limit 500`, [q.status, q.employeeId ?? null, q.expiringWithinDays ?? null]);
    const out = [];
    for (const d of rows) if (canView(p, await rel(tx, p, d.employee_id), d)) out.push(view(d));
    return { items: out };
  });

  secured(app, db, 'GET', '/v1/documents/:id', { auth: 'session' }, async ({ req, p, tx }) => view(await loadDoc(tx, req, p, (req.params as { id: string }).id)));

  // ---------- URL assinada temporária (E3-5) ----------
  secured(app, db, 'POST', '/v1/documents/:id/link', { auth: 'session' }, async ({ req, p, tx }) => {
    const d = await loadDoc(tx, req, p, (req.params as { id: string }).id);
    if (d.status !== 'AVAILABLE') throw conflict('not_available', 'O documento não está disponível.');
    const { disposition } = z.object({ disposition: z.enum(['attachment', 'inline']).default('attachment') }).parse(req.body ?? {});
    const disp = disposition === 'inline' && d.mime !== ALLOWED_DOCX ? 'inline' : 'attachment';
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'document.link_issued', resourceType: 'document', resourceId: d.id, diff: { disposition: disp, classification: d.classification }, ...ctx(req) });
    return { url: `/v1/files/${links.sign({ d: d.id, t: p.tenantId, u: p.userId, disp })}`, expiresInSeconds: links.ttlMs / 1000 };
  });

  // Rota pública: o token assinado é a credencial. Em produção, servida de um domínio isolado (sem cookies da app).
  app.get('/v1/files/:token', { config: { policy: { auth: 'public' } } }, async (req, reply) => {
    const c = links.verify((req.params as { token: string }).token);
    if (!c) throw notFound();
    const d = await withTenant(db, c.t, async (tx) => {
      const u = (await tx.query("select 1 from app_user where id = $1 and status = 'ACTIVE'", [c.u])).rowCount;
      if (!u) return null;
      return (await tx.query("select storage_key, mime, file_name, status from document where id = $1", [c.d])).rows[0];
    });
    if (!d || d.status !== 'AVAILABLE') throw notFound();
    const data = await store.get('private', d.storage_key); if (!data) throw notFound();
    const fname = d.file_name.replace(/[^\w.\- ()]/g, '_');
    reply.header('content-type', d.mime)
      .header('content-disposition', `${c.disp}; filename="${fname}"; filename*=UTF-8''${encodeURIComponent(d.file_name)}`)
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
      .header('cross-origin-resource-policy', 'same-origin')
      .header('cache-control', 'private, no-store');
    // Ficheiro guardado (não HTML gerado): CSP com sandbox, content-type fixo, CORP same-origin.
    return reply.send(data); // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
  });
}

const ALLOWED_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
