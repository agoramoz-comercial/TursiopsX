import type { Tx } from '../db.js';
import type { Principal } from '../authz/policy.js';
import { forbidden, notFound } from '../errors.js';

export const CONTRACT_TYPES = ['Prazo certo', 'Prazo incerto', 'Prazo indeterminado', 'Estágio', 'Prestação de serviços'] as const;
export const today = () => new Date().toISOString().slice(0, 10);

/** Colaborador ligado ao utilizador autenticado (ou null). */
export async function selfEmployeeId(tx: Tx, userId: string): Promise<string | null> {
  return (await tx.query<{ id: string }>('select id from employee where user_id = $1', [userId])).rows[0]?.id ?? null;
}

/** Subordinados directos e indirectos, pelos registos actuais. */
export async function teamOf(tx: Tx, managerEmployeeId: string): Promise<string[]> {
  const { rows } = await tx.query<{ employee_id: string }>(
    `with recursive t as (
       select employee_id from employment_record where manager_employee_id = $1 and effective_to is null
       union
       select er.employee_id from employment_record er join t on er.manager_employee_id = t.employee_id where er.effective_to is null
     ) select employee_id from t`, [managerEmployeeId]);
  return rows.map((r) => r.employee_id);
}

/** IDs visíveis para o principal segundo o escopo de employee.read; null = todos (tenant). */
export async function visibleEmployeeIds(tx: Tx, p: Principal): Promise<string[] | null> {
  const scope = p.grants.get('employee.read');
  if (scope === 'tenant') return null;
  const self = await selfEmployeeId(tx, p.userId);
  if (!scope || !self) { if (!scope) throw forbidden(); return []; }
  return scope === 'team' ? [self, ...(await teamOf(tx, self))] : [self];
}

export async function assertCanRead(tx: Tx, p: Principal, employeeId: string) {
  const vis = await visibleEmployeeIds(tx, p);
  if (vis && !vis.includes(employeeId)) throw forbidden();
}

/** O gestor proposto não pode estar abaixo do colaborador (ciclo de chefias). */
export async function managerCreatesCycle(tx: Tx, employeeId: string, managerId: string | null): Promise<boolean> {
  if (!managerId) return false;
  if (managerId === employeeId) return true;
  return (await teamOf(tx, employeeId)).includes(managerId);
}

export async function currentRecord(tx: Tx, employeeId: string) {
  return (await tx.query(
    `select er.*, ou.name org_unit_name, m.full_name manager_name
       from employment_record er left join org_unit ou on ou.id = er.org_unit_id left join employee m on m.id = er.manager_employee_id
      where er.employee_id = $1 and er.effective_from <= current_date and (er.effective_to is null or er.effective_to > current_date)
      order by er.effective_from desc limit 1`, [employeeId])).rows[0]
    ?? (await tx.query(
    `select er.*, ou.name org_unit_name, m.full_name manager_name
       from employment_record er left join org_unit ou on ou.id = er.org_unit_id left join employee m on m.id = er.manager_employee_id
      where er.employee_id = $1 order by er.effective_from asc limit 1`, [employeeId])).rows[0];
}

export function mask(hint: string | null | undefined) { return hint ? '•••••' + hint : null; }

export function completeness(e: Record<string, unknown>, rec: Record<string, unknown> | undefined, sens: Record<string, unknown> | undefined) {
  const checks: [string, boolean][] = [
    ['full_name', !!e.full_name], ['work_email', !!e.work_email], ['phone', !!e.phone], ['hire_date', !!e.hire_date],
    ['org_unit', !!rec?.org_unit_id], ['job_title', !!rec?.job_title], ['nuit', !!sens?.nuit_enc], ['emergency_contact', !!sens?.emergency_contact_enc],
  ];
  return { percent: Math.round((checks.filter((c) => c[1]).length / checks.length) * 100), missing: checks.filter((c) => !c[1]).map((c) => c[0]) };
}

/** Transições permitidas (docs/essential/04-STATE-MACHINES.md#colaborador). */
export const TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['ACTIVE', 'INVITED'],
  INVITED: ['ONBOARDING', 'ACTIVE'],
  ONBOARDING: ['ACTIVE'],
  ACTIVE: ['SUSPENDED', 'TERMINATION_PENDING', 'TERMINATED'],
  SUSPENDED: ['ACTIVE', 'TERMINATED'],
  TERMINATION_PENDING: ['TERMINATED', 'ACTIVE'],
  TERMINATED: ['ARCHIVED'],
};

export async function loadEmployeeOr404(tx: Tx, id: string) {
  const e = (await tx.query('select * from employee where id = $1', [id])).rows[0];
  if (!e) throw notFound();
  return e;
}
