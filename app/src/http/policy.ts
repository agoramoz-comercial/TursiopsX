import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import type { Db, Tx } from '../db.js';
import { withTenant } from '../db.js';
import { resolveSession, COOKIE } from '../auth/session.js';
import { loadGrants, type Principal } from '../authz/policy.js';
import type { Permission } from '../authz/catalog.js';
import { forbidden, unauthorized, HttpError } from '../errors.js';
import { SECURITY } from '../config.js';

/** Cada rota TEM de declarar a sua política; o arranque falha se faltar (default deny). */
export type RoutePolicy =
  | { auth: 'public' }
  | { auth: 'session'; permission?: Permission; mfa?: 'if-enabled' | 'required'; allowMfaPending?: true };

declare module 'fastify' {
  interface FastifyContextConfig { policy?: RoutePolicy }
  interface FastifyRequest { principal?: Principal }
}

export interface Ctx { req: FastifyRequest; reply: FastifyReply; p: Principal; tx: Tx }
type Handler = (c: Ctx) => Promise<unknown>;

export function enforcePolicyRegistration(app: FastifyInstance) {
  app.addHook('onRoute', (r: RouteOptions) => {
    const pol = (r.config as { policy?: RoutePolicy } | undefined)?.policy;
    if (!pol && r.method !== 'HEAD') throw new Error(`Route ${String(r.method)} ${r.url} has no policy (default deny)`);
  });
}

/** Regista rota autenticada: resolve sessão, abre transacção com RLS, carrega permissões, verifica MFA/permissão. */
export function secured(app: FastifyInstance, db: Db, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, policy: Extract<RoutePolicy, { auth: 'session' }>, handler: Handler) {
  app.route({
    method, url, config: { policy },
    handler: async (req, reply) => {
      const s = await resolveSession(db, req.cookies[COOKIE]);
      if (!s) throw unauthorized();
      return withTenant(db, s.tenantId, async (tx) => {
        const u = (await tx.query('select status, mfa_enabled from app_user where id = $1', [s.userId])).rows[0];
        if (!u || u.status !== 'ACTIVE') throw unauthorized();
        await tx.query('update session set last_seen_at = now() where id = $1', [s.sessionId]);
        const { roles, grants } = await loadGrants(tx, s.userId);
        const p: Principal = { userId: s.userId, tenantId: s.tenantId, sessionId: s.sessionId, mfaEnabled: u.mfa_enabled, mfaVerified: s.mfaVerified, authenticatedAt: s.authenticatedAt, roles, grants };
        const mfa = policy.mfa ?? 'if-enabled';
        if (p.mfaEnabled && !p.mfaVerified && !policy.allowMfaPending) throw new HttpError(401, 'mfa_required', 'Introduza o código de verificação.');
        if (mfa === 'required' && !p.mfaEnabled) throw forbidden('mfa_enrollment_required', 'Active a autenticação de dois factores para esta acção.');
        if (policy.permission && !grants.has(policy.permission)) throw forbidden();
        req.principal = p;
        return handler({ req, reply, p, tx });
      });
    },
  });
}

export const SEC = SECURITY;
