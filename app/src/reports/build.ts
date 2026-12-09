import { createHash, randomUUID } from 'node:crypto';
import type { Db, Tx } from '../db.js';
import { withoutTenant, withTenant } from '../db.js';
import type { ObjectStore } from '../files/store.js';
import { audit } from '../audit/audit.js';
import { notify } from '../notify/notify.js';

export const REPORT_TYPES = ['employees', 'leave', 'absences', 'contracts'] as const;
export type ReportType = typeof REPORT_TYPES[number];
export const EXPORT_TTL_HOURS = 24;
export const MAX_ROWS = 50_000;

/** Parâmetros congelados no pedido (escopo e visibilidade do requerente nesse momento). */
export interface ReportParams { from?: string; to?: string; showConfidential?: boolean; showRestricted?: boolean }

/** Neutraliza injecção de fórmulas (CSV/Excel) e escapa aspas. */
export function cell(v: unknown): string {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"';
}
export function toCsv(header: string[], rows: unknown[][]): Buffer {
  const lines = [header.map(cell).join(';'), ...rows.map((r) => r.map(cell).join(';'))];
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}

const EMP_SCOPE = (col: string) => `($1::uuid[] is null or ${col} = any($1::uuid[]))`;

/**
 * Colunas em whitelist. Nunca saem: NUIT, BI, NIB, salário, justificativos, notas clínicas.
 * Ausências não internas aparecem como "Ausência" salvo se o requerente as podia ver.
 */
export async function buildReport(tx: Tx, type: ReportType, scopeIds: string[] | null, p: ReportParams): Promise<{ header: string[]; rows: unknown[][] }> {
  const from = p.from ?? '1900-01-01', to = p.to ?? '2999-12-31';
  switch (type) {
    case 'employees': {
      const r = await tx.query(
        `select e.employee_no, e.full_name, e.status, e.hire_date::text, er.job_title, ou.name unit, er.contract_type, m.full_name manager, e.work_email
           from employee e left join employment_record er on er.employee_id = e.id and er.effective_to is null
           left join org_unit ou on ou.id = er.org_unit_id left join employee m on m.id = er.manager_employee_id
          where ${EMP_SCOPE('e.id')} order by e.employee_no limit ${MAX_ROWS}`, [scopeIds]);
      return { header: ['N.º', 'Nome', 'Estado', 'Admissão', 'Função', 'Unidade', 'Tipo de contrato', 'Responsável', 'Email profissional'], rows: r.rows.map(Object.values) };
    }
    case 'leave': {
      const r = await tx.query(
        `select e.employee_no, e.full_name, lr.cycle, lr.start_date::text, lr.end_date::text, lr.working_days, lr.status
           from leave_request lr join employee e on e.id = lr.employee_id
          where ${EMP_SCOPE('e.id')} and lr.start_date <= $3 and lr.end_date >= $2 order by lr.start_date, e.employee_no limit ${MAX_ROWS}`, [scopeIds, from, to]);
      return { header: ['N.º', 'Nome', 'Ciclo', 'Início', 'Fim', 'Dias úteis', 'Estado'], rows: r.rows.map(Object.values) };
    }
    case 'absences': {
      const r = await tx.query(
        `select e.employee_no, e.full_name, c.name, c.confidentiality, a.start_date::text, a.end_date::text, a.status
           from absence a join employee e on e.id = a.employee_id join absence_category c on c.id = a.category_id
          where ${EMP_SCOPE('e.id')} and a.start_date <= $3 and a.end_date >= $2 order by a.start_date, e.employee_no limit ${MAX_ROWS}`, [scopeIds, from, to]);
      const label = (name: string, conf: string) =>
        conf === 'internal' || (conf === 'confidential' && p.showConfidential) || (conf === 'highly_restricted' && p.showRestricted) ? name : 'Ausência';
      return { header: ['N.º', 'Nome', 'Categoria', 'Início', 'Fim', 'Estado'],
        rows: r.rows.map((x) => [x.employee_no, x.full_name, label(x.name, x.confidentiality), x.start_date, x.end_date, x.status]) };
    }
    case 'contracts': {
      const r = await tx.query(
        `select e.employee_no, e.full_name, k.contract_type, k.version_no, k.start_date::text, k.end_date::text, k.status,
                case when k.end_date is null then null else (k.end_date - current_date) end days_to_end
           from contract k join employee e on e.id = k.employee_id
          where ${EMP_SCOPE('e.id')} and k.status <> 'DRAFT' order by e.employee_no, k.version_no limit ${MAX_ROWS}`, [scopeIds]);
      return { header: ['N.º', 'Nome', 'Tipo', 'Versão', 'Início', 'Fim', 'Estado', 'Dias até ao fim'], rows: r.rows.map(Object.values) };
    }
  }
}

/** Worker: processa exportações em fila (uma organização de cada vez, com RLS). */
export async function processReports(db: Db, store: ObjectStore, limit = 10) {
  const tenants = await withoutTenant(db, async (tx) => (await tx.query('select * from tenant_ids_for_jobs() id')).rows.map((r) => r.id as string));
  const out = { ready: 0, failed: 0, expired: 0 };
  for (const t of tenants) {
    // expiração (ficheiros com mais de 24 h)
    const old = await withTenant(db, t, async (tx) => (await tx.query(
      "update report_export set status = 'EXPIRED' where status = 'READY' and expires_at <= now() returning storage_key")).rows);
    for (const o of old) { await store.remove('private', o.storage_key); out.expired++; }

    const jobs = await withTenant(db, t, async (tx) => (await tx.query(
      `update report_export set status = 'RUNNING', attempts = attempts + 1
        where id in (select id from report_export where status = 'QUEUED' or (status = 'RUNNING' and attempts < 3 and created_at < now() - interval '10 minutes')
                     order by created_at for update skip locked limit $1) returning *`, [limit])).rows);
    for (const j of jobs) {
      const key = randomUUID();
      try {
        const data = await withTenant(db, t, async (tx) => {
          const r = await buildReport(tx, j.type, j.scope === 'team' ? (j.scope_employee_ids ?? []) : null, j.params ?? {});
          return { csv: toCsv(r.header, r.rows), n: r.rows.length };
        });
        await store.put('private', key, data.csv);
        await withTenant(db, t, async (tx) => {
          await tx.query(`update report_export set status = 'READY', storage_key = $2, row_count = $3, sha256 = $4, finished_at = now(),
                          expires_at = now() + make_interval(hours => $5) where id = $1`,
            [j.id, key, data.n, createHash('sha256').update(data.csv).digest('hex'), EXPORT_TTL_HOURS]);
          await audit(tx, { tenantId: t, actorId: null, actorType: 'system', action: 'report.generated', resourceType: 'report_export', resourceId: j.id, diff: { type: j.type, rows: data.n } });
          await notify(tx, t, [j.requested_by], { kind: 'report.ready', title: 'Relatório pronto', body: 'A exportação pedida está pronta para descarregar durante 24 horas.', link: `/reports/exports/${j.id}` });
        });
        out.ready++;
      } catch (e) {
        await store.remove('private', key).catch(() => {});
        await withTenant(db, t, (tx) => tx.query("update report_export set status = 'FAILED', error = $2, finished_at = now() where id = $1", [j.id, String((e as Error).message).slice(0, 200)]));
        out.failed++;
      }
    }
  }
  return out;
}

export function startReportWorker(db: Db, store: ObjectStore, everyMs = 5000) {
  let running = false;
  const t = setInterval(async () => {
    if (running) return; running = true;
    try { await processReports(db, store); } catch { /* próxima volta */ } finally { running = false; }
  }, everyMs);
  return () => clearInterval(t);
}
