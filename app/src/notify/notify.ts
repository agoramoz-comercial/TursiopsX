import type { Tx } from '../db.js';

export interface Note { kind: string; title: string; body: string; link?: string }

/**
 * Cria notificações in-app e agenda email (outbox) segundo as preferências.
 * Nunca colocar dados sensíveis (categoria clínica, NUIT, motivos confidenciais) em title/body.
 */
export async function notify(tx: Tx, tenantId: string, userIds: string[], n: Note) {
  for (const u of [...new Set(userIds)]) {
    const pref = (await tx.query('select in_app, email from notification_preference where user_id = $1 and kind = $2', [u, n.kind])).rows[0];
    const inApp = pref?.in_app ?? true, email = pref?.email ?? true;
    if (!inApp && !email) continue;
    await tx.query(
      `insert into notification (tenant_id, user_id, kind, title, body, link, email_status, read_at)
       values ($1,$2,$3,$4,$5,$6,$7, case when $8 then null else now() end)`,
      [tenantId, u, n.kind, n.title.slice(0, 160), n.body.slice(0, 500), n.link ?? null, email ? 'PENDING' : 'SKIPPED', inApp]);
  }
}

export const KINDS = ['leave.submitted', 'leave.decided', 'leave.cancellation', 'absence.reported', 'absence.decided', 'delegation.assigned', 'contract.expiring', 'contract.expired', 'document.expiring', 'tenant.activated', 'report.ready'] as const;
