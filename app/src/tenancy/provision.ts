import type { Tx } from '../db.js';
import { SYSTEM_ROLES, ROLE_KEYS, type RoleKey } from '../authz/catalog.js';

/** Cria os perfis de sistema dentro do tenant corrente (RLS activa). */
export async function seedRoles(tx: Tx, tenantId: string): Promise<Record<RoleKey, string>> {
  const ids = {} as Record<RoleKey, string>;
  for (const key of ROLE_KEYS) {
    const def = SYSTEM_ROLES[key];
    const id = (await tx.query<{ id: string }>(
      'insert into role (tenant_id, key, name, is_system) values ($1,$2,$3,true) returning id', [tenantId, key, def.name])).rows[0]!.id;
    ids[key] = id;
    for (const [perm, scope] of Object.entries(def.grants))
      await tx.query('insert into role_permission (tenant_id, role_id, permission_code, scope) values ($1,$2,$3,$4)', [tenantId, id, perm, scope]);
  }
  return ids;
}

export async function roleIdsByKey(tx: Tx, keys: string[]): Promise<Map<string, string>> {
  const { rows } = await tx.query<{ id: string; key: string }>('select id, key from role where key = any($1)', [keys]);
  return new Map(rows.map((r) => [r.key, r.id]));
}

/** Conta administradores activos (excluindo opcionalmente um utilizador). */
export async function activeAdminCount(tx: Tx, excludeUserId?: string): Promise<number> {
  const { rows } = await tx.query<{ n: string }>(
    `select count(distinct u.id) n from app_user u join user_role ur on ur.user_id = u.id join role r on r.id = ur.role_id
      where r.key = 'admin' and u.status = 'ACTIVE' and ($1::uuid is null or u.id <> $1)`, [excludeUserId ?? null]);
  return Number(rows[0]!.n);
}
