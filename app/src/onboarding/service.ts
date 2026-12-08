import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../db.js';
import { HttpError } from '../errors.js';
import { activeAdminCount } from '../tenancy/provision.js';
import { currentPolicy, PolicyRules } from '../time/leave.js';
import { today } from '../people/service.js';
import { canonical } from '../audit/audit.js';

/** Passos do assistente (docs/essential/01-PRD-ONBOARDING.md §E). O passo 9 é a activação. */
export const STEPS = [
  { n: 1, key: 'company', title: 'Empresa', required: true },
  { n: 2, key: 'structure', title: 'Estrutura', required: true },
  { n: 3, key: 'roles', title: 'Funções e permissões', required: false },
  { n: 4, key: 'leave', title: 'Férias', required: true },
  { n: 5, key: 'absences', title: 'Ausências', required: false },
  { n: 6, key: 'people', title: 'Colaboradores', required: false },
  { n: 7, key: 'documents', title: 'Contratos e documentos', required: false },
  { n: 8, key: 'invitations', title: 'Convites', required: false },
] as const;
export const SKIPPABLE = new Set([3, 5, 6, 7, 8]);
export const LEAVE_DISCLAIMER = 'A política é definida pela sua organização. O Tursiops X não valida conformidade legal.';

const opt = (s: z.ZodString) => s.optional().nullable();
export const Company = z.object({
  legalName: z.string().trim().min(2).max(200),
  tradeName: opt(z.string().trim().max(200)),
  nuit: opt(z.string().trim().regex(/^\d{5,15}$/, 'NUIT só com dígitos.')),
  sector: z.string().trim().min(2).max(120),
  employeeBand: z.enum(['1-4', '5-10', '11-25', '26-50', '51+']),
  province: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(120),
  address: opt(z.string().trim().max(300)),
  email: opt(z.string().trim().email().max(254)),
  phone: opt(z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Telefone no formato internacional, ex.: +258841234567.')),
  timezone: z.string().default('Africa/Maputo'),
}).strict();
const Structure = z.object({ model: z.enum(['simple', 'departments', 'branches']) }).strict();
const Leave = z.object({ rules: PolicyRules.optional(), activeFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict();
const Ack = z.object({ confirm: z.literal(true) }).strict();

export interface StepResult { data: Record<string, unknown>; warnings: string[]; policyVersion?: number }

/** Valida e aplica um passo. Lança 422 `step_incomplete` quando o estado da organização ainda não satisfaz o passo. */
export async function applyStep(tx: Tx, tenantId: string, userId: string, n: number, body: unknown): Promise<StepResult> {
  const incomplete = (msg: string) => new HttpError(422, 'step_incomplete', msg);
  switch (n) {
    case 1: {
      const b = Company.parse(body);
      const rule = (await tx.query('select nuit_rule from tenant')).rows[0].nuit_rule as string;
      if (b.nuit && !new RegExp(rule).test(b.nuit)) throw new HttpError(400, 'invalid_nuit', 'O NUIT não cumpre a regra configurada (por defeito, 9 dígitos).');
      if (b.timezone !== 'Africa/Maputo' && !Intl.supportedValuesOf('timeZone').includes(b.timezone)) throw new HttpError(400, 'invalid_timezone', 'Fuso horário inválido.');
      await tx.query(
        `update tenant set legal_name=$1, trade_name=$2, nuit=$3, sector=$4, employee_band=$5, province=$6, city=$7, address=$8, email=$9, phone=$10, timezone=$11,
                version = version + 1, updated_at = now()`,
        [b.legalName, b.tradeName ?? null, b.nuit ?? null, b.sector, b.employeeBand, b.province, b.city, b.address ?? null, b.email ?? null, b.phone ?? null, b.timezone]);
      const warnings: string[] = [];
      if (b.nuit && (await tx.query('select nuit_in_use_elsewhere($1,$2) x', [b.nuit, tenantId])).rows[0].x)
        warnings.push('Este NUIT pode já estar registado. A equipa Tursiops X vai rever manualmente; pode continuar.');
      const { nuit: _n, ...safe } = b;  // NUIT fica no tenant, não repetido no passo
      return { data: { ...safe, nuitProvided: !!b.nuit }, warnings };
    }
    case 2: {
      const b = Structure.parse(body);
      const units = Number((await tx.query('select count(*)::int c from org_unit')).rows[0].c);
      if (b.model !== 'simple' && units === 0) throw incomplete('Crie pelo menos uma unidade (departamento ou filial) antes de continuar.');
      return { data: { ...b, units }, warnings: [] };
    }
    case 3: {
      Ack.parse(body);
      if ((await activeAdminCount(tx)) < 1) throw incomplete('É necessário pelo menos um Administrador activo.');
      return { data: { confirmed: true }, warnings: [] };
    }
    case 4: {
      const b = Leave.parse(body);
      let policyVersion: number | undefined;
      if (b.rules) {
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 7))', [tenantId]);
        policyVersion = Number((await tx.query('select coalesce(max(version),0)+1 v from leave_policy')).rows[0].v);
        await tx.query('insert into leave_policy (tenant_id, version, rules, active_from, created_by) values ($1,$2,$3,$4,$5)',
          [tenantId, policyVersion, JSON.stringify(b.rules), b.activeFrom ?? today(), userId]);
      }
      const pol = await currentPolicy(tx);
      if (!pol) throw incomplete('Defina uma política de férias em vigor (a partir de hoje ou antes).');
      return { data: { policyVersion: pol.version }, warnings: [LEAVE_DISCLAIMER], policyVersion };
    }
    case 5: case 7: {
      Ack.parse(body);
      const t = n === 5 ? 'absence_category' : 'document_category';
      const c = Number((await tx.query(`select count(*)::int c from ${t}`)).rows[0].c);
      if (c === 0) throw incomplete('Configure pelo menos uma categoria.');
      return { data: { categories: c }, warnings: [] };
    }
    case 6: {
      Ack.parse(body);
      const c = Number((await tx.query("select count(*)::int c from employee where status <> 'TERMINATED'")).rows[0].c);
      if (c === 0) throw incomplete('Adicione colaboradores manualmente ou por importação, ou salte este passo.');
      return { data: { employees: c }, warnings: [] };
    }
    case 8: {
      Ack.parse(body);
      const c = Number((await tx.query("select count(*)::int c from invitation where status in ('SENT','ACCEPTED')")).rows[0].c);
      return { data: { invitations: c }, warnings: [] };
    }
    default: throw new HttpError(404, 'not_found', 'Passo inexistente.');
  }
}

export async function loadSteps(tx: Tx) {
  const rows = (await tx.query('select step, status, data, saved_at "savedAt", version from onboarding_step order by step')).rows;
  const by = new Map(rows.map((r) => [r.step as number, r]));
  return STEPS.map((s) => ({ ...s, status: 'PENDING', data: {}, savedAt: null, version: 0, ...by.get(s.n) }));
}

/** Checklist de activação (PRD §E passo 9 e §H.3). */
export async function checklist(tx: Tx, adminMfa: boolean) {
  const steps = await loadSteps(tx);
  const done = (n: number) => steps.find((s) => s.n === n)!.status !== 'PENDING';
  const items = [
    { key: 'company', label: 'Dados da empresa', ok: done(1) },
    { key: 'admin_mfa', label: 'Administrador com verificação em dois passos', ok: adminMfa },
    { key: 'structure', label: 'Estrutura', ok: done(2) },
    { key: 'admins', label: 'Pelo menos um Administrador activo', ok: (await activeAdminCount(tx)) >= 1 },
    { key: 'leave_policy', label: 'Política de férias em vigor', ok: done(4) && !!(await currentPolicy(tx)) },
    { key: 'categories', label: 'Categorias de ausência e documentos', ok: done(5) && done(7) },
    { key: 'people', label: 'Colaboradores', ok: done(6) },
    { key: 'invitations', label: 'Convites', ok: done(8) },
  ];
  return { steps, items, ready: items.every((i) => i.ok) };
}

/** Máquina de estados (04-STATE-MACHINES.md#onboarding), excepto ACTIVE e BLOCKED. */
export async function recomputeStatus(tx: Tx): Promise<string> {
  const t = (await tx.query('select status from tenant')).rows[0].status as string;
  if (t === 'ACTIVE' || t === 'BLOCKED') return t;
  const steps = await loadSteps(tx);
  const any = steps.some((s) => s.status !== 'PENDING');
  const required = steps.filter((s) => s.required).every((s) => s.status === 'SAVED');
  const all = steps.every((s) => s.status !== 'PENDING');
  const next = required && all ? 'READY_FOR_REVIEW' : any || t !== 'NOT_STARTED' ? 'IN_PROGRESS' : 'NOT_STARTED';
  if (next !== t) await tx.query('update tenant set status = $1, version = version + 1, updated_at = now()', [next]);
  return next;
}

/** Snapshot imutável da configuração activada. */
export async function buildSnapshot(tx: Tx) {
  const q = async (sql: string) => (await tx.query(sql)).rows;
  const data = {
    tenant: (await q(`select legal_name, trade_name, sector, employee_band, province, city, timezone, locale, nuit_rule, (nuit is not null) nuit_provided from tenant`))[0],
    orgUnits: await q('select id, name, code, parent_id from org_unit order by name'),
    roles: await q(`select r.key, r.name, coalesce(array_agg(rp.permission_code || ':' || rp.scope order by rp.permission_code) filter (where rp.permission_code is not null), '{}') grants
                      from role r left join role_permission rp on rp.role_id = r.id group by r.id order by r.key`),
    leavePolicy: await currentPolicy(tx),
    absenceCategories: await q('select name, requires_proof, confidentiality from absence_category order by name'),
    documentCategories: await q('select name, classification, required, expiry_alert_days from document_category order by name'),
    alertDays: (await q('select contract_alert_days from tenant_setting'))[0]?.contract_alert_days ?? null,
    steps: await q('select step, status, data from onboarding_step order by step'),
  };
  const sha256 = createHash('sha256').update(canonical(data)).digest('hex');
  return { data, sha256 };
}
