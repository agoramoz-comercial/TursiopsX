import { z } from 'zod';
import type { Tx } from '../db.js';
import type { Principal } from '../authz/policy.js';
import { HttpError, conflict } from '../errors.js';
import { selfEmployeeId, teamOf, today } from '../people/service.js';
import { workingDays } from './workdays.js';

/** Regras configuráveis pela organização. O produto não valida conformidade legal. */
export const PolicyRules = z.object({
  annualDays: z.number().min(0).max(60),
  minNoticeDays: z.number().int().min(0).max(180).default(0),
  halfDayAllowed: z.boolean().default(true),
  allowNegative: z.boolean().default(false),
  maxNegativeDays: z.number().min(0).max(30).default(0),
  weekendDays: z.array(z.number().int().min(0).max(6)).max(3).default([0, 6]),
  maxConsecutiveDays: z.number().int().min(1).max(365).optional(),
}).strict();
export type Rules = z.infer<typeof PolicyRules>;

export const LIVE = ['PENDING_APPROVAL', 'APPROVED', 'RETURNED_FOR_CHANGES', 'CANCELLATION_REQUESTED'];

export async function currentPolicy(tx: Tx, at = today()): Promise<{ version: number; rules: Rules; activeFrom: string } | null> {
  const r = (await tx.query('select version, rules, active_from::text from leave_policy where active_from <= $1 order by version desc limit 1', [at])).rows[0];
  return r ? { version: r.version, rules: PolicyRules.parse(r.rules), activeFrom: r.active_from } : null;
}

export async function holidaysBetween(tx: Tx, a: string, b: string) {
  return new Set((await tx.query<{ d: string }>('select day::text d from holiday where day between $1 and $2', [a, b])).rows.map((r) => r.d));
}

export async function quote(tx: Tx, rules: Rules, start: string, end: string, halfDayEnd: boolean) {
  if (halfDayEnd && !rules.halfDayAllowed) throw new HttpError(400, 'half_day_not_allowed', 'A política da organização não permite meio dia.');
  if (end < start) throw new HttpError(400, 'invalid_period', 'A data de fim deve ser igual ou posterior à de início.');
  if (start.slice(0, 4) !== end.slice(0, 4)) throw new HttpError(400, 'crosses_cycle', 'O pedido não pode atravessar o fim do ano. Divida-o em dois pedidos.');
  const days = workingDays(start, end, { weekendDays: rules.weekendDays, holidays: await holidaysBetween(tx, start, end), halfDayEnd });
  if (days <= 0) throw new HttpError(400, 'no_working_days', 'O período escolhido não tem dias úteis.');
  if (rules.maxConsecutiveDays && days > rules.maxConsecutiveDays) throw new HttpError(400, 'too_long', `A política permite no máximo ${rules.maxConsecutiveDays} dias úteis por pedido.`);
  return days;
}

/** Obtém (criando se preciso) e bloqueia o saldo do ciclo. */
export async function lockBalance(tx: Tx, tenantId: string, employeeId: string, cycle: number, rules: Rules) {
  await tx.query('insert into leave_balance (tenant_id, employee_id, cycle, allocated) values ($1,$2,$3,$4) on conflict do nothing', [tenantId, employeeId, cycle, rules.annualDays]);
  const b = (await tx.query('select * from leave_balance where employee_id = $1 and cycle = $2 for update', [employeeId, cycle])).rows[0];
  return { ...b, allocated: +b.allocated, used: +b.used, reserved: +b.reserved, adjusted: +b.adjusted };
}
export const available = (b: { allocated: number; used: number; reserved: number; adjusted: number }) => b.allocated + b.adjusted - b.used - b.reserved;

export function assertFunds(b: Parameters<typeof available>[0], days: number, rules: Rules, already = 0) {
  const after = available(b) + already - days;
  if (after < 0 && (!rules.allowNegative || after < -rules.maxNegativeDays))
    throw conflict('insufficient_balance', `Saldo insuficiente: pede ${days} dias e tem ${available(b) + already} disponíveis.`);
}

/** Aprovador nominal: gestor actual; sem gestor → RH (null). */
export async function approverOf(tx: Tx, employeeId: string): Promise<string | null> {
  return (await tx.query('select manager_employee_id m from employment_record where employee_id = $1 and effective_to is null', [employeeId])).rows[0]?.m ?? null;
}

/** Quem decide: escopo tenant; escopo team (equipa do próprio ou do delegante activo). Nunca o próprio. */
export async function assertCanDecide(tx: Tx, p: Principal, employeeId: string) {
  const self = await selfEmployeeId(tx, p.userId);
  if (self && self === employeeId) throw conflict('self_approval', 'Não pode decidir o seu próprio pedido. O pedido segue para o nível seguinte.');
  const scope = p.grants.get('leave.approve');
  if (scope === 'tenant') return;
  if (scope === 'team' && self) {
    if ((await teamOf(tx, self)).includes(employeeId)) return;
    const delegators = (await tx.query<{ d: string }>(
      `select delegator_employee_id d from approval_delegation
        where delegate_employee_id = $1 and revoked_at is null and current_date between starts_on and ends_on`, [self])).rows;
    for (const d of delegators) if ((await teamOf(tx, d.d)).includes(employeeId)) return;
  }
  // delegado sem escopo team (ex.: colaborador designado)
  if (self) {
    const viaDelegation = (await tx.query(
      `select 1 from approval_delegation ad join employment_record er on er.manager_employee_id = ad.delegator_employee_id and er.effective_to is null
        where ad.delegate_employee_id = $1 and er.employee_id = $2 and ad.revoked_at is null and current_date between ad.starts_on and ad.ends_on`, [self, employeeId])).rowCount;
    if (viaDelegation) return;
  }
  throw new HttpError(403, 'forbidden', 'Sem permissão para decidir este pedido.');
}

/** Utilizadores a notificar para decisão: gestor (+ delegados activos) ou, sem gestor, quem tem leave.approve tenant. */
export async function approverUserIds(tx: Tx, employeeId: string): Promise<string[]> {
  const mgr = await approverOf(tx, employeeId);
  if (mgr) {
    const { rows } = await tx.query<{ u: string }>(
      `select user_id u from employee where id = $1 and user_id is not null
       union select e.user_id from approval_delegation ad join employee e on e.id = ad.delegate_employee_id
        where ad.delegator_employee_id = $1 and ad.revoked_at is null and current_date between ad.starts_on and ad.ends_on and e.user_id is not null`, [mgr]);
    if (rows.length) return rows.map((r) => r.u);
  }
  return (await tx.query<{ u: string }>(
    `select distinct ur.user_id u from user_role ur join role_permission rp on rp.role_id = ur.role_id join app_user au on au.id = ur.user_id
      where rp.permission_code = 'leave.approve' and rp.scope = 'tenant' and au.status = 'ACTIVE'
        and not exists (select 1 from employee e where e.user_id = ur.user_id and e.id = $1)`, [employeeId])).rows.map((r) => r.u);
}
