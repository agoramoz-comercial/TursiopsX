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

/** Inventário de rotas por app (usado pelos testes de segurança para percorrer todas as rotas). */
export interface RouteInfo { method: string; url: string; policy: RoutePolicy }
const INVENTORY = new WeakMap<FastifyInstance, RouteInfo[]>();
export const routeInventory = (app: FastifyInstance) => INVENTORY.get(app) ?? [];

export function enforcePolicyRegistration(app: FastifyInstance) {
  const list: RouteInfo[] = []; INVENTORY.set(app, list);
  app.addHook('onRoute', (r: RouteOptions) => {
    const pol = (r.config as { policy?: RoutePolicy } | undefined)?.policy;
    if (!pol && r.method !== 'HEAD') throw new Error(`Route ${String(r.method)} ${r.url} has no policy (default deny)`);
    if (pol) for (const m of ([] as string[]).concat(r.method as string)) if (m !== 'HEAD') list.push({ method: m, url: r.url, policy: pol });
  });
}

/** Regista rota autenticada: resolve sessão, abre transacção com RLS, carrega permissões, verifica MFA/permissão. */
export function secured(app: FastifyInstance, db: Db, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, policy: Extract<RoutePolicy, { auth: 'session' }>, handler: Handler, opts: { bodyLimit?: number } = {}) {
  app.route({
    method, url, config: { policy }, ...opts,
    handler: async (req, reply) => {
      const s = await resolveSession(db, req.cookies[COOKIE]);
      if (!s) throw unauthorized();
      // Dentro da transacção, `send` só captura a resposta: ela é enviada depois do COMMIT,
      // para que o cliente nunca veja 2xx de dados que ainda podem ser revertidos ou estar invisíveis.
      let captured: { payload: unknown } | null = null;
      const deferred: FastifyReply = new Proxy(reply, {
        get(target, prop) {
          if (prop === 'then') return undefined; // Reply é thenable: esconder, senão `await` espera pelo fim da resposta (deadlock)
          if (prop === 'send') return (payload?: unknown) => { captured = { payload }; return deferred; };
          const v = Reflect.get(target, prop, target);
          if (typeof v !== 'function') return v;
          return (...args: unknown[]) => { const r = v.apply(target, args); return r === target ? deferred : r; };
        },
      });
      const result = await withTenant(db, s.tenantId, async (tx) => {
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
        return handler({ req, reply: deferred, p, tx });
      });
      if (captured) return reply.send((captured as { payload: unknown }).payload);
      return result === deferred ? reply : result;
    },
  });
}

export const SEC = SECURITY;
