import type { Db } from '../db.js';
import { withoutTenant } from '../db.js';

export interface EmailSender { send(m: { to: string; subject: string; text: string }): Promise<void> }

/** Sender por defeito: não envia nada; regista apenas metadados (sem conteúdo nem destinatário completo). */
export const logSender = (log: (s: string) => void = () => {}): EmailSender => ({
  async send(m) { log(`email queued to ***@${m.to.split('@')[1] ?? '?'}: ${m.subject.length} chars`); },
});

export const MAX_ATTEMPTS = 5;

/** Processa um lote do outbox. Retries exponenciais (30s·2^n); após MAX_ATTEMPTS fica DEAD (DLQ). */
export async function processOutbox(db: Db, sender: EmailSender, limit = 20) {
  const batch = await withoutTenant(db, async (tx) => (await tx.query('select * from claim_email_notifications($1)', [limit])).rows);
  const out = { sent: 0, retry: 0, dead: 0 };
  for (const m of batch) {
    let ok = true, err: string | null = null;
    try { await sender.send({ to: m.email, subject: m.title, text: m.body + (m.link ? `\n\n${m.link}` : '') }); }
    catch (e) { ok = false; err = (e as Error).message ?? 'send failed'; }
    const st = await withoutTenant(db, async (tx) => (await tx.query('select finish_email_notification($1,$2,$3,$4) s', [m.id, ok, err, MAX_ATTEMPTS])).rows[0].s);
    if (st === 'SENT') out.sent++; else if (st === 'DEAD') out.dead++; else out.retry++;
  }
  return out;
}

export function startWorker(db: Db, sender: EmailSender, everyMs = 5000) {
  let running = false;
  const t = setInterval(async () => {
    if (running) return; running = true;
    try { await withoutTenant(db, (tx) => tx.query('select requeue_stuck_notifications(300)')); await processOutbox(db, sender); }
    catch { /* registado pelo logger da app; próxima volta tenta de novo */ }
    finally { running = false; }
  }, everyMs);
  return () => clearInterval(t);
}
