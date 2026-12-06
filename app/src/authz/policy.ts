import type { Tx } from '../db.js';
import { forbidden, HttpError } from '../errors.js';
import type { Permission, Scope } from './catalog.js';

export interface Principal {
  userId: string; tenantId: string; sessionId: string;
  mfaEnabled: boolean; mfaVerified: boolean; authenticatedAt: Date;
  roles: string[];
  grants: Map<Permission, Scope>;
}

const RANK: Record<Scope, number> = { own: 0, team: 1, tenant: 2 };

/** Carrega funções e permissões efectivas a cada pedido: alterações têm efeito imediato. */
export async function loadGrants(tx: Tx, userId: string) {
  const { rows } = await tx.query<{ key: string; permission_code: Permission | null; scope: Scope | null }>(
    `select r.key, rp.permission_code, rp.scope from user_role ur
       join role r on r.id = ur.role_id
       left join role_permission rp on rp.role_id = r.id
      where ur.user_id = $1`, [userId]);
  const grants = new Map<Permission, Scope>(); const roles = new Set<string>();
  for (const r of rows) {
    roles.add(r.key);
    if (r.permission_code && r.scope) {
      const cur = grants.get(r.permission_code);
      if (!cur || RANK[r.scope] > RANK[cur]) grants.set(r.permission_code, r.scope);
    }
  }
  return { roles: [...roles], grants };
}

export interface Target { ownerUserId?: string; teamUserIds?: string[] }

/** Default deny. Lança 403 se a permissão ou o escopo não cobrirem o alvo. */
export function authorize(p: Principal, perm: Permission, target?: Target): Scope {
  const scope = p.grants.get(perm);
  if (!scope) throw forbidden();
  if (!target || scope === 'tenant') return scope;
  if (target.ownerUserId === p.userId) return scope;
  if (scope === 'team' && target.teamUserIds?.includes(target.ownerUserId ?? '')) return scope;
  throw forbidden();
}

export function requireRecentAuth(p: Principal, windowMs: number) {
  if (Date.now() - p.authenticatedAt.getTime() > windowMs)
    throw new HttpError(401, 'reauth_required', 'Confirme a sua palavra-passe para continuar.');
}
