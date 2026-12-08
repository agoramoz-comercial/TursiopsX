import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import { audit } from '../../audit/audit.js';
import { requireRecentAuth } from '../../authz/policy.js';
import { SEC, secured } from '../policy.js';
import { conflict, HttpError } from '../../errors.js';
import { notify } from '../../notify/notify.js';
import { applyStep, buildSnapshot, checklist, recomputeStatus, SKIPPABLE, STEPS } from '../../onboarding/service.js';

const StepN = z.coerce.number().int().min(1).max(8);

export function onboardingRoutes(app: FastifyInstance, { db }: AppOptions) {
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const stepOf = (req: FastifyRequest) => { const r = StepN.safeParse((req.params as { n: string }).n); if (!r.success) throw new HttpError(404, 'not_found', 'Passo inexistente.'); return r.data; };

  /** Versão esperada (If-Match) — obrigatória para sobrescrever um passo já guardado. */
  async function lockStep(tx: import('../../db.js').Tx, tenantId: string, n: number, ifMatch: unknown) {
    await tx.query('insert into onboarding_step (tenant_id, step) values ($1,$2) on conflict do nothing', [tenantId, n]);
    const cur = (await tx.query('select version from onboarding_step where step = $1 for update', [n])).rows[0];
    const expected = ifMatch === undefined ? 0 : Number(String(ifMatch).replace(/"/g, ''));
    if (!Number.isInteger(expected) || expected !== cur.version)
      throw conflict('stale', 'Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar.');
  }

  secured(app, db, 'GET', '/v1/onboarding', { auth: 'session', permission: 'tenant.configure' }, async ({ p, tx }) => {
    const t = (await tx.query('select status, activated_at "activatedAt" from tenant')).rows[0];
    const c = await checklist(tx, p.mfaEnabled);
    const next = c.steps.find((s) => s.status === 'PENDING')?.n ?? (t.status === 'ACTIVE' ? null : 9);
    return { status: t.status, activatedAt: t.activatedAt, nextStep: next, steps: c.steps, checklist: c.items, readyToActivate: c.ready && t.status === 'READY_FOR_REVIEW' };
  });

  secured(app, db, 'PUT', '/v1/onboarding/steps/:n', { auth: 'session', permission: 'tenant.configure', mfa: 'required' }, async ({ req, p, tx }) => {
    const n = stepOf(req);
    await lockStep(tx, p.tenantId, n, req.headers['if-match']);
    const r = await applyStep(tx, p.tenantId, p.userId, n, req.body);
    const v = (await tx.query(
      `update onboarding_step set status = 'SAVED', data = $2, saved_by = $3, saved_at = now(), version = version + 1 where step = $1 returning version`,
      [n, JSON.stringify(r.data), p.userId])).rows[0].version;
    if (r.policyVersion) await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'policy.versioned', resourceType: 'leave_policy', resourceId: String(r.policyVersion), ...ctx(req) });
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'onboarding.step_saved', resourceType: 'onboarding_step', resourceId: String(n), diff: { step: n, key: STEPS[n - 1]!.key }, ...ctx(req) });
    const status = await recomputeStatus(tx);
    return { step: n, status: 'SAVED', version: v, warnings: r.warnings, tenantStatus: status };
  });

  secured(app, db, 'POST', '/v1/onboarding/steps/:n/skip', { auth: 'session', permission: 'tenant.configure', mfa: 'required' }, async ({ req, p, tx }) => {
    const n = stepOf(req);
    if (!SKIPPABLE.has(n)) throw new HttpError(422, 'step_required', 'Este passo é obrigatório.');
    await lockStep(tx, p.tenantId, n, req.headers['if-match']);
    const v = (await tx.query(`update onboarding_step set status = 'SKIPPED_DEFAULT', data = '{}', saved_by = $2, saved_at = now(), version = version + 1 where step = $1 returning version`, [n, p.userId])).rows[0].version;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'onboarding.step_skipped', resourceType: 'onboarding_step', resourceId: String(n), ...ctx(req) });
    return { step: n, status: 'SKIPPED_DEFAULT', version: v, tenantStatus: await recomputeStatus(tx) };
  });

  secured(app, db, 'POST', '/v1/onboarding/activate', { auth: 'session', permission: 'tenant.configure' }, async ({ req, p, tx }) => {
    if (!p.mfaEnabled) throw conflict('mfa_required_for_activation', 'Active a verificação em dois passos antes de activar a organização.');
    requireRecentAuth(p, SEC.reauthWindowMs);
    await tx.query('select 1 from tenant for update');
    const status = await recomputeStatus(tx);
    if (status === 'ACTIVE') throw conflict('already_active', 'A organização já está activa.');
    const c = await checklist(tx, p.mfaEnabled);
    if (status !== 'READY_FOR_REVIEW' || !c.ready)
      throw new HttpError(422, 'checklist_incomplete', 'Conclua os passos em falta antes de activar.', { missing: c.items.filter((i) => !i.ok).map((i) => i.key) });
    await tx.query("update tenant set status = 'ACTIVATION_PENDING', version = version + 1");
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'onboarding.activation_requested', resourceType: 'tenant', resourceId: p.tenantId, ...ctx(req) });
    const snap = await buildSnapshot(tx);
    const id = (await tx.query('insert into config_snapshot (tenant_id, data, sha256, created_by) values ($1,$2,$3,$4) returning id', [p.tenantId, JSON.stringify(snap.data), snap.sha256, p.userId])).rows[0].id;
    await tx.query("update tenant set status = 'ACTIVE', activated_at = now(), version = version + 1, updated_at = now()");
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'tenant.activated', resourceType: 'tenant', resourceId: p.tenantId, diff: { snapshotId: id, sha256: snap.sha256 }, ...ctx(req) });
    await notify(tx, p.tenantId, [p.userId], { kind: 'tenant.activated', title: 'Organização activa', body: 'A configuração foi activada. As notificações estão ligadas.', link: '/' });
    return { status: 'ACTIVE', snapshotId: id, sha256: snap.sha256 };
  });

  secured(app, db, 'GET', '/v1/onboarding/snapshots', { auth: 'session', permission: 'tenant.configure' }, async ({ tx }) => ({
    items: (await tx.query('select id, sha256, created_by "createdBy", created_at "createdAt" from config_snapshot order by created_at desc')).rows,
  }));

  /** Métricas do piloto (North Star): só agregados da própria organização, sem dados pessoais. */
  secured(app, db, 'GET', '/v1/admin/pilot-metrics', { auth: 'session', permission: 'tenant.configure' }, async ({ tx }) => {
    const t = (await tx.query('select created_at, activated_at, status from tenant')).rows[0];
    const r = (await tx.query(`select
        (select count(*)::int from employee where status not in ('TERMINATED','ARCHIVED')) employees,
        (select count(*)::int from app_user where status = 'ACTIVE') "activeUsers",
        (select count(*)::int from leave_request where status in ('APPROVED','COMPLETED') and created_at <= $1::timestamptz + interval '14 days') "approvedLeaveFirst14Days",
        (select count(*)::int from leave_request where status in ('APPROVED','COMPLETED')) "approvedLeaveTotal",
        (select count(*)::int from onboarding_step where status <> 'PENDING') "stepsCompleted"`, [t.activated_at ?? t.created_at])).rows[0];
    const hoursToActive = t.activated_at ? Math.round((new Date(t.activated_at).getTime() - new Date(t.created_at).getTime()) / 36e5 * 10) / 10 : null;
    return { status: t.status, hoursToActive, ...r,
      northStar: { activeWith5Employees: t.status === 'ACTIVE' && r.employees >= 5, approvedLeaveIn14Days: r.approvedLeaveFirst14Days >= 1 },
      note: 'Métricas de piloto para medir hipóteses; não são resultados publicáveis.' };
  });
}
