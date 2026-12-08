import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { secured } from '../policy.js';
import { selfEmployeeId, teamOf, today } from '../../people/service.js';
import { available } from '../../time/leave.js';
import { DISCLAIMER, HELP } from '../../help/catalog.js';
import { notFound } from '../../errors.js';

const empty = (n: number, msg: string) => (n ? null : msg);
const num = async (tx: Tx, sql: string, args: unknown[] = []) => Number((await tx.query(sql, args)).rows[0].c);

/** Indicadores sobre um conjunto de colaboradores (null = organização). Sem dados confidenciais. */
async function teamBlocks(tx: Tx, ids: string[] | null) {
  const d = today(), S = '($1::uuid[] is null or e.id = any($1::uuid[]))';
  const headcount = (await tx.query(`select e.status, count(*)::int c from employee e where ${S} group by e.status order by e.status`, [ids])).rows;
  const total = headcount.filter((h) => h.status !== 'TERMINATED' && h.status !== 'ARCHIVED').reduce((a, h) => a + h.c, 0);
  const absentToday = await num(tx,
    `select count(distinct e.id) c from employee e where ${S} and (
       exists (select 1 from absence a where a.employee_id = e.id and $2::date between a.start_date and a.end_date and a.status not in ('UNJUSTIFIED','CLOSED'))
       or exists (select 1 from leave_request l where l.employee_id = e.id and l.status = 'APPROVED' and $2::date between l.start_date and l.end_date))`, [ids, d]);
  const absentWeek = await num(tx,
    `select count(distinct e.id) c from employee e where ${S} and (
       exists (select 1 from absence a where a.employee_id = e.id and a.start_date <= $2::date + 6 and a.end_date >= $2::date)
       or exists (select 1 from leave_request l where l.employee_id = e.id and l.status = 'APPROVED' and l.start_date <= $2::date + 6 and l.end_date >= $2::date))`, [ids, d]);
  const contractsExpiring = await num(tx, `select count(*)::int c from contract k join employee e on e.id = k.employee_id where ${S} and k.status = 'ACTIVE' and k.end_date between $2::date and $2::date + 90`, [ids, d]);
  const contractsExpired = await num(tx, `select count(*)::int c from contract k join employee e on e.id = k.employee_id where ${S} and k.status = 'EXPIRED'`, [ids]);
  return {
    headcount: { total, byStatus: headcount, emptyState: empty(total, 'Ainda não há colaboradores. Adicione manualmente ou importe um ficheiro CSV.') },
    absences: { today: absentToday, next7Days: absentWeek, emptyState: empty(absentWeek, 'Ninguém ausente nos próximos 7 dias.') },
    contracts: { expiringIn90Days: contractsExpiring, expired: contractsExpired, emptyState: empty(contractsExpiring + contractsExpired, 'Nenhum contrato a expirar nos próximos 90 dias.') },
  };
}

export function dashboardRoutes(app: FastifyInstance, { db }: AppOptions) {
  secured(app, db, 'GET', '/v1/dashboard', { auth: 'session', permission: 'tenant.read' }, async ({ p, tx }) => {
    const t = (await tx.query('select status from tenant')).rows[0].status as string;
    const g = (k: string) => p.grants.get(k as never);
    const self = await selfEmployeeId(tx, p.userId);
    const out: Record<string, unknown> = { tenantStatus: t, disclaimer: DISCLAIMER };
    const variant = g('employee.read') === 'tenant' ? 'organization' : g('employee.read') === 'team' && self ? 'team' : 'self';
    out.variant = variant;

    if (t !== 'ACTIVE') {
      out.notice = HELP.dashboard!.emptyState;
      if (g('tenant.configure')) {
        const pending = (await tx.query("select count(*)::int c from onboarding_step where status <> 'PENDING'")).rows[0].c;
        out.onboarding = { status: t, stepsCompleted: pending, totalSteps: 8, link: '/onboarding' };
      }
    }

    if (variant === 'organization') {
      Object.assign(out, await teamBlocks(tx, null));
      if (g('leave.approve') === 'tenant') {
        const pend = await num(tx, "select count(*)::int c from leave_request where status = 'PENDING_APPROVAL'");
        const canc = await num(tx, "select count(*)::int c from leave_request where status = 'CANCELLATION_REQUESTED'");
        out.approvals = { leavePending: pend, cancellationsPending: canc, emptyState: empty(pend + canc, HELP.approvals!.emptyState!) };
      }
      if (g('document.manage') === 'tenant') {
        const n = await num(tx, "select count(*)::int c from document where status = 'AVAILABLE' and expires_on between current_date and current_date + 60");
        out.documents = { expiringIn60Days: n, emptyState: empty(n, 'Nenhum documento a expirar nos próximos 60 dias.') };
      }
      if (g('employee.manage') === 'tenant') {
        // completude mínima: email, telefone, unidade, função (dados sensíveis só contados, nunca lidos)
        const n = await num(tx, `select count(*)::int c from employee e left join employment_record er on er.employee_id = e.id and er.effective_to is null
                                  where e.status not in ('TERMINATED','ARCHIVED') and (e.work_email is null or e.phone is null or er.org_unit_id is null)`);
        out.profiles = { incomplete: n, emptyState: empty(n, 'Todas as fichas têm os dados essenciais.') };
      }
      if (g('users.manage') === 'tenant') {
        const n = await num(tx, "select count(*)::int c from invitation where status = 'SENT' and expires_at > now()");
        out.invitations = { pending: n, emptyState: empty(n, HELP.invitations!.emptyState!) };
      }
    } else if (variant === 'team') {
      const team = await teamOf(tx, self!);
      Object.assign(out, await teamBlocks(tx, team));
      const n = await num(tx, "select count(*)::int c from leave_request where status in ('PENDING_APPROVAL','CANCELLATION_REQUESTED') and approver_employee_id = $1", [self]);
      out.approvals = { waitingForYou: n, emptyState: empty(n, HELP.approvals!.emptyState!) };
    }

    if (self) {
      const cycle = +today().slice(0, 4);
      const b = (await tx.query('select allocated::float, used::float, reserved::float, adjusted::float from leave_balance where employee_id = $1 and cycle = $2', [self, cycle])).rows[0];
      const upcoming = (await tx.query(`select id, start_date::text "startDate", end_date::text "endDate", working_days::float "days", status from leave_request
                                        where employee_id = $1 and end_date >= current_date and status in ('PENDING_APPROVAL','APPROVED','RETURNED_FOR_CHANGES') order by start_date limit 5`, [self])).rows;
      const k = (await tx.query("select contract_type \"type\", end_date::text \"endDate\" from contract where employee_id = $1 and status = 'ACTIVE' and published", [self])).rows[0];
      out.me = {
        leaveBalance: b ? { cycle, ...b, available: available(b) } : null,
        upcomingLeave: upcoming, upcomingEmptyState: empty(upcoming.length, 'Não tem férias marcadas.'),
        contract: k ?? null,
      };
    }
    out.unreadNotifications = await num(tx, 'select count(*)::int c from notification where user_id = $1 and read_at is null', [p.userId]);
    return out;
  });

  secured(app, db, 'GET', '/v1/help', { auth: 'session' }, async ({ req }) => {
    const { screen } = z.object({ screen: z.string().max(40).optional() }).parse(req.query);
    if (!screen) return { screens: Object.keys(HELP), disclaimer: DISCLAIMER };
    const h = HELP[screen]; if (!h) throw notFound();
    return { screen, ...h, disclaimer: DISCLAIMER };
  });
}
