import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Db, Tx } from '../../db.js';
import { ROLE_KEYS } from '../../authz/catalog.js';
import { authorize, requireRecentAuth, type Principal } from '../../authz/policy.js';
import { hashPassword, passwordProblem } from '../../auth/password.js';
import { revokeUserSessions } from '../../auth/session.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { activeAdminCount, roleIdsByKey } from '../../tenancy/provision.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured, SEC } from '../policy.js';

const Id = z.object({ id: z.string().uuid() });
const RoleKeys = z.array(z.enum(ROLE_KEYS as [string, ...string[]])).min(1).max(5);
const CreateUser = z.object({ email: z.string().trim().toLowerCase().email().max(254), fullName: z.string().trim().min(2).max(200), roleKeys: RoleKeys, initialPassword: z.string().min(1).max(128) });

const pub = (r: { id: string; email: string; full_name: string; status: string; mfa_enabled: boolean; roles?: string[] }) =>
  ({ id: r.id, email: r.email, fullName: r.full_name, status: r.status, mfaEnabled: r.mfa_enabled, roles: r.roles ?? [] });

/** Procura no tenant corrente; se não existir, regista tentativa cross-tenant e devolve 404 genérico. */
async function loadUserOr404(db: Db, tx: Tx, req: FastifyRequest, p: Principal, raw: unknown) {
  const parsed = Id.safeParse(raw); if (!parsed.success) throw notFound();
  const id = parsed.data.id;
  const r = (await tx.query(
    `select u.id, u.email, u.full_name, u.status, u.mfa_enabled, coalesce(array_agg(r.key) filter (where r.key is not null), '{}') roles
       from app_user u left join user_role ur on ur.user_id = u.id left join role r on r.id = ur.role_id
      where u.id = $1 group by u.id`, [id])).rows[0];
  if (!r) {
    const other = (await tx.query('select user_tenant_of($1) t', [id])).rows[0].t;
    if (other) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'app_user', id }, { tenantId: p.tenantId, userId: p.userId, ip: req.ip, requestId: req.id });
    throw notFound();
  }
  return r;
}

export function userRoutes(app: FastifyInstance, { db }: AppOptions) {
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });

  secured(app, db, 'GET', '/v1/users', { auth: 'session', permission: 'users.read' }, async ({ tx }) => {
    const { rows } = await tx.query(
      `select u.id, u.email, u.full_name, u.status, u.mfa_enabled, coalesce(array_agg(r.key) filter (where r.key is not null), '{}') roles
         from app_user u left join user_role ur on ur.user_id = u.id left join role r on r.id = ur.role_id
        group by u.id order by u.full_name limit 500`);
    return { items: rows.map(pub) };
  });

  // qualquer utilizador autenticado vê-se a si próprio; os restantes exigem users.read
  secured(app, db, 'GET', '/v1/users/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const u = await loadUserOr404(db, tx, req, p, req.params);
    if (u.id !== p.userId) authorize(p, 'users.read');
    return pub(u);
  });

  secured(app, db, 'POST', '/v1/users', { auth: 'session', permission: 'users.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = CreateUser.parse(req.body);
    const prob = passwordProblem(b.initialPassword, { email: b.email }); if (prob) throw new HttpError(400, 'weak_password', prob);
    if ((await tx.query('select email_taken($1) t', [b.email])).rows[0].t) throw conflict('email_taken', 'Este email não pode ser usado.');
    const ids = await roleIdsByKey(tx, b.roleKeys);
    const id = (await tx.query('insert into app_user (tenant_id, email, full_name, password_hash) values ($1,$2,$3,$4) returning id', [p.tenantId, b.email, b.fullName, await hashPassword(b.initialPassword)])).rows[0].id;
    for (const k of b.roleKeys) await tx.query('insert into user_role (tenant_id, user_id, role_id) values ($1,$2,$3)', [p.tenantId, id, ids.get(k)]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'user.created', resourceType: 'app_user', resourceId: id, diff: { roles: b.roleKeys }, ...ctx(req) });
    return reply.code(201).send({ id });
  });

  secured(app, db, 'PUT', '/v1/users/:id/roles', { auth: 'session', permission: 'roles.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    requireRecentAuth(p, SEC.reauthWindowMs);
    const u = await loadUserOr404(db, tx, req, p, req.params);
    const keys = [...new Set(RoleKeys.parse((req.body as { roleKeys?: unknown })?.roleKeys))];
    const losesAdmin = u.roles.includes('admin') && !keys.includes('admin');
    if (losesAdmin && (await activeAdminCount(tx, u.id)) === 0) throw conflict('last_admin', 'Não é possível remover o último Administrador.');
    const ids = await roleIdsByKey(tx, keys);
    await tx.query('delete from user_role where user_id = $1', [u.id]);
    for (const k of keys) await tx.query('insert into user_role (tenant_id, user_id, role_id) values ($1,$2,$3)', [p.tenantId, u.id, ids.get(k)]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'role.changed', resourceType: 'app_user', resourceId: u.id, diff: { before: [...u.roles].sort(), after: keys.sort() }, ...ctx(req) });
    return { id: u.id, roles: keys };
  });

  secured(app, db, 'POST', '/v1/users/:id/disable', { auth: 'session', permission: 'users.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    requireRecentAuth(p, SEC.reauthWindowMs);
    const u = await loadUserOr404(db, tx, req, p, req.params);
    if (u.id === p.userId) throw forbidden('self_disable', 'Não pode desactivar a sua própria conta.');
    if (u.roles.includes('admin') && (await activeAdminCount(tx, u.id)) === 0) throw conflict('last_admin', 'Não é possível desactivar o último Administrador.');
    await tx.query("update app_user set status = 'DISABLED', version = version + 1 where id = $1", [u.id]);
    await revokeUserSessions(tx, u.id);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'user.disabled', resourceType: 'app_user', resourceId: u.id, ...ctx(req) });
    return { id: u.id, status: 'DISABLED' };
  });
}
