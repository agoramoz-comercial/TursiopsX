import type { Db, Tx } from '../db.js';
import { withoutTenant, withTenant } from '../db.js';
import { audit } from '../audit/audit.js';
import { notify } from '../notify/notify.js';
import type { ObjectStore } from '../files/store.js';
import { eraseExpiredCandidates } from '../recruiting/service.js';

/** Destinatários: utilizadores com permissão (escopo organização) activos. */
async function usersWith(tx: Tx, perm: string): Promise<string[]> {
  return (await tx.query(`select distinct ur.user_id u from user_role ur join role_permission rp on rp.role_id = ur.role_id join app_user au on au.id = ur.user_id
                           where rp.permission_code = $1 and rp.scope = 'tenant' and au.status = 'ACTIVE'`, [perm])).rows.map((r) => r.u);
}

/**
 * Job diário (E3-4): alertas por limiar (90/60/30/7 configuráveis), uma única vez por limiar (idempotente),
 * e passagem a EXPIRED de contratos com fim ultrapassado.
 */
export async function runExpiryAlerts(db: Db, today: string) {
  const tenants = await withoutTenant(db, async (tx) => (await tx.query('select * from tenant_ids_for_jobs() id')).rows.map((r) => r.id as string));
  const out = { alerts: 0, expired: 0 };
  for (const t of tenants) {
    await withTenant(db, t, async (tx) => {
      const days: number[] = (await tx.query('select contract_alert_days d from tenant_setting')).rows[0]?.d ?? [90, 60, 30, 7];
      const contracts = (await tx.query(`select k.id, k.end_date::text e, e.full_name, (k.end_date - $1::date) left_days, mgr.user_id mgr_user
                                          from contract k join employee e on e.id = k.employee_id
                                          left join employment_record er on er.employee_id = e.id and er.effective_to is null
                                          left join employee mgr on mgr.id = er.manager_employee_id
                                         where k.status = 'ACTIVE' and k.end_date is not null`, [today])).rows;
      const hr = await usersWith(tx, 'contract.manage');
      for (const k of contracts) {
        if (k.left_days < 0) {
          await tx.query("update contract set status = 'EXPIRED', version = version + 1 where id = $1", [k.id]);
          await audit(tx, { tenantId: t, actorId: null, actorType: 'system', action: 'contract.expired', resourceType: 'contract', resourceId: k.id });
          await notify(tx, t, hr, { kind: 'contract.expired', title: 'Contrato expirado', body: `O contrato de ${k.full_name} terminou a ${k.e}.`, link: `/contracts/${k.id}` });
          out.expired++; continue;
        }
        const hit = days.filter((d) => k.left_days <= d).sort((a, b) => a - b)[0];  // limiar mais apertado atingido
        if (hit === undefined) continue;
        const ins = await tx.query("insert into expiry_alert_sent (tenant_id, subject_type, subject_id, threshold) values ($1,'contract',$2,$3) on conflict do nothing", [t, k.id, hit]);
        if (!ins.rowCount) continue;
        await notify(tx, t, [...hr, ...(k.mgr_user ? [k.mgr_user] : [])], { kind: 'contract.expiring', title: `Contrato termina em ${k.left_days} dia(s)`, body: `O contrato de ${k.full_name} termina a ${k.e}.`, link: `/contracts/${k.id}` });
        out.alerts++;
      }
      const docs = (await tx.query(`select d.id, d.expires_on::text e, d.file_name, c.name cat, c.expiry_alert_days, (d.expires_on - $1::date) left_days, d.employee_id
                                      from document d join document_category c on c.id = d.category_id where d.status = 'AVAILABLE' and d.expires_on is not null`, [today])).rows;
      const dm = await usersWith(tx, 'document.manage');
      for (const d of docs) {
        const hit = (d.expiry_alert_days as number[]).filter((x) => d.left_days <= x).sort((a, b) => a - b)[0];
        if (hit === undefined) continue;
        const ins = await tx.query("insert into expiry_alert_sent (tenant_id, subject_type, subject_id, threshold) values ($1,'document',$2,$3) on conflict do nothing", [t, d.id, hit]);
        if (!ins.rowCount) continue;
        await notify(tx, t, dm, { kind: 'document.expiring', title: d.left_days < 0 ? 'Documento expirado' : `Documento expira em ${d.left_days} dia(s)`, body: `${d.cat}: expira a ${d.e}.`, link: `/documents/${d.id}` });
        out.alerts++;
      }
    });
  }
  return out;
}

/** Retenção de candidatos (E6): apaga os que passaram o prazo e não têm processo em curso. Auditoria sem dados pessoais. */
export async function eraseCandidatesJob(db: Db) {
  const tenants = await withoutTenant(db, async (tx) => (await tx.query('select * from tenant_ids_with_expired_candidates() id')).rows.map((r) => r.id as string));
  const out = { candidates: 0, documents: 0 };
  for (const t of tenants) await withTenant(db, t, async (tx) => {
    const r = await eraseExpiredCandidates(tx);
    if (r.candidates) await audit(tx, { tenantId: t, actorId: null, actorType: 'system', action: 'candidate.erased_retention', resourceType: 'candidate', resourceId: null, diff: r });
    out.candidates += r.candidates; out.documents += r.documents;
  });
  return out;
}

/** Remove ficheiros sem registo (falha a meio de uma transacção) e restos de quarentena. */
export async function cleanupOrphanFiles(db: Db, store: ObjectStore, now = Date.now()) {
  let removed = 0;
  for (const f of await store.list('quarantine')) if (now - f.modifiedAt.getTime() > 60 * 60_000) { await store.remove('quarantine', f.key); removed++; }
  for (const f of await store.list('private')) {
    if (now - f.modifiedAt.getTime() < 24 * 60 * 60_000) continue;
    const used = await withoutTenant(db, async (tx) => (await tx.query('select storage_key_in_use($1) u', [f.key])).rows[0].u);
    if (!used) { await store.remove('private', f.key); removed++; }
  }
  return { removed };
}

export function startDailyJobs(db: Db, everyMs = 60 * 60_000, store?: ObjectStore) {
  let last = '';
  const tick = async () => {
    const d = new Date().toISOString().slice(0, 10);
    if (d === last) return;
    try { await runExpiryAlerts(db, d); await eraseCandidatesJob(db); if (store) await cleanupOrphanFiles(db, store); last = d; } catch { /* nova tentativa na próxima hora */ }
  };
  void tick();
  const t = setInterval(tick, everyMs);
  return () => clearInterval(t);
}
