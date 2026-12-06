import { createHash } from 'node:crypto';
import type { Tx } from '../db.js';

export interface AuditInput {
  tenantId: string; actorId: string | null; actorType?: 'user' | 'system' | 'support';
  action: string; resourceType: string; resourceId?: string | null;
  diff?: unknown; ip?: string | null; requestId?: string | null;
}

/** Serialização canónica (chaves ordenadas) para o hash ser estável. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
}

const digest = (prev: Buffer | null, body: string) =>
  createHash('sha256').update(prev ?? Buffer.alloc(0)).update(body).digest();

function body(e: { seq: number | string; tenantId: string; actorId: string | null; actorType: string; action: string; resourceType: string; resourceId: string | null; diff: unknown; occurredAt: string }) {
  return canonical({ ...e, seq: String(e.seq) });
}

/** Acrescenta um evento na MESMA transacção da acção auditada; serializa por tenant. */
export async function audit(tx: Tx, e: AuditInput): Promise<void> {
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 42))', [e.tenantId]);
  const last = (await tx.query<{ seq: string; hash: Buffer }>(
    'select seq, hash from audit_event where tenant_id = $1 order by seq desc limit 1', [e.tenantId])).rows[0];
  const seq = last ? Number(last.seq) + 1 : 1;
  const occurredAt = new Date().toISOString();
  const actorType = e.actorType ?? (e.actorId ? 'user' : 'system');
  const b = body({ seq, tenantId: e.tenantId, actorId: e.actorId, actorType, action: e.action, resourceType: e.resourceType, resourceId: e.resourceId ?? null, diff: e.diff ?? null, occurredAt });
  const prev = last?.hash ?? null;
  await tx.query(
    `insert into audit_event (tenant_id, seq, occurred_at, actor_id, actor_type, action, resource_type, resource_id, diff, ip, request_id, prev_hash, hash)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [e.tenantId, seq, occurredAt, e.actorId, actorType, e.action, e.resourceType, e.resourceId ?? null,
     e.diff == null ? null : JSON.stringify(e.diff), e.ip ?? null, e.requestId ?? null, prev, digest(prev, b)]);
}

/** Recalcula a cadeia; devolve o primeiro seq adulterado ou null. */
export async function verifyChain(tx: Tx, tenantId: string): Promise<{ ok: boolean; brokenAt: number | null; count: number }> {
  const { rows } = await tx.query(
    `select seq, occurred_at, actor_id, actor_type, action, resource_type, resource_id, diff, prev_hash, hash
       from audit_event where tenant_id = $1 order by seq`, [tenantId]);
  let prev: Buffer | null = null;
  for (const r of rows) {
    const b = body({ seq: r.seq, tenantId, actorId: r.actor_id, actorType: r.actor_type, action: r.action, resourceType: r.resource_type, resourceId: r.resource_id, diff: r.diff, occurredAt: new Date(r.occurred_at).toISOString() });
    const okPrev = (prev === null && r.prev_hash === null) || (prev !== null && r.prev_hash?.equals(prev));
    if (!okPrev || !digest(prev, b).equals(r.hash)) return { ok: false, brokenAt: Number(r.seq), count: rows.length };
    prev = r.hash;
  }
  return { ok: true, brokenAt: null, count: rows.length };
}

/** Aceita Tx ou Pool. Use o Pool quando a seguir há erro: o evento tem de sobreviver ao rollback. */
export async function securityEvent(tx: Pick<Tx, 'query'>, kind: string, detail: Record<string, unknown>, ctx: { tenantId?: string | null; userId?: string | null; ip?: string | null; requestId?: string | null } = {}) {
  await tx.query('insert into security_event (kind, actor_tenant_id, actor_user_id, detail, ip, request_id) values ($1,$2,$3,$4,$5,$6)',
    [kind, ctx.tenantId ?? null, ctx.userId ?? null, JSON.stringify(detail), ctx.ip ?? null, ctx.requestId ?? null]);
}
