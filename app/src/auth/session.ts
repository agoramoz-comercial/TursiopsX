import { createHash, randomBytes } from 'node:crypto';
import type { Db, Tx } from '../db.js';
import { withoutTenant } from '../db.js';
import { SECURITY } from '../config.js';

export const COOKIE = 'tx_session';
export const hashToken = (t: string) => createHash('sha256').update(t).digest();

export async function createSession(tx: Tx, a: { tenantId: string; userId: string; mfaVerified: boolean; ip?: string; ua?: string }) {
  const token = randomBytes(32).toString('base64url');
  await tx.query(
    `insert into session (tenant_id, user_id, token_hash, mfa_verified, expires_at, ip, user_agent)
     values ($1,$2,$3,$4, now() + make_interval(secs => $5), $6, $7)`,
    [a.tenantId, a.userId, hashToken(token), a.mfaVerified, SECURITY.sessionAbsoluteMs / 1000, a.ip ?? null, a.ua?.slice(0, 300) ?? null],
  );
  return token;
}

export interface SessionInfo { sessionId: string; tenantId: string; userId: string; mfaVerified: boolean; authenticatedAt: Date }

/** Resolve e valida uma sessão (expiração absoluta e por inactividade, revogação). */
export async function resolveSession(db: Db, token: string | undefined): Promise<SessionInfo | null> {
  if (!token || token.length > 100) return null;
  const row = await withoutTenant(db, async (tx) => (await tx.query('select * from find_session($1)', [hashToken(token)])).rows[0]);
  if (!row || row.revoked_at) return null;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() <= now) return null;
  if (now - new Date(row.last_seen_at).getTime() > (row.privileged ? SECURITY.adminIdleMs : SECURITY.sessionIdleMs)) return null;
  return { sessionId: row.session_id, tenantId: row.tenant_id, userId: row.user_id, mfaVerified: row.mfa_verified, authenticatedAt: new Date(row.authenticated_at) };
}

export const revokeUserSessions = (tx: Tx, userId: string) =>
  tx.query('update session set revoked_at = now() where user_id = $1 and revoked_at is null', [userId]);
