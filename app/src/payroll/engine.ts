/**
 * Motor de payroll (funções puras). Port de assets/js/payroll-engine.js.
 * INSS: 3% trabalhador, 4% entidade empregadora. IRPS: tabela de retenção do trabalho dependente
 * (CIRPS art. 65-A), base = remuneração bruta. Valores a validar com contabilista antes de produção.
 */
export type IrpsRow = { from: number; fixed: (number | null)[]; rate: number };
export type Rules = { inssEmployee: number; inssEmployer: number; overtimeDivisor: number; overtimeFactor: number; absenceDivisor: number; irps: IrpsRow[] };

export const DEFAULT_RULES: Rules = {
  inssEmployee: 0.03, inssEmployer: 0.04, overtimeDivisor: 195, overtimeFactor: 1.5, absenceDivisor: 30,
  irps: [
    { from: 20250, fixed: [0, null, null, null, null], rate: 0.10 },
    { from: 20750, fixed: [50, 0, null, null, null], rate: 0.10 },
    { from: 21000, fixed: [75, 25, 0, null, null], rate: 0.10 },
    { from: 21250, fixed: [100, 50, 25, 0, null], rate: 0.10 },
    { from: 21750, fixed: [150, 100, 75, 50, 0], rate: 0.10 },
    { from: 22250, fixed: [200, 150, 125, 100, 50], rate: 0.15 },
    { from: 32750, fixed: [1775, 1725, 1700, 1675, 1625], rate: 0.20 },
    { from: 60750, fixed: [7375, 7325, 7300, 7275, 7225], rate: 0.25 },
    { from: 144750, fixed: [28375, 28325, 28300, 28275, 28225], rate: 0.32 },
  ],
};

/** Arredonda a 2 casas (meio-para-cima) via centavos inteiros. */
export const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;

export function irps(gross: number, dependants: number, table: IrpsRow[] = DEFAULT_RULES.irps): number {
  const d = Math.min(Math.max(0, Math.trunc(dependants)), 4);
  let row: IrpsRow | undefined;
  for (const r of table) if (gross >= r.from) row = r;
  const fixed = row?.fixed[d];
  if (!row || fixed === null || fixed === undefined) return 0;
  return r2(fixed + (gross - row.from) * row.rate);
}

export type PayInput = { baseSalary: number; allowances: number; dependants: number; overtimeHours: number; absenceDays: number; bonus: number; otherDeductions: number };
export type PayResult = { overtimePay: number; absenceDeduction: number; gross: number; inssEmployee: number; inssEmployer: number; irps: number; net: number };

export function computePay(i: PayInput, rules: Rules = DEFAULT_RULES): PayResult {
  const overtimePay = r2((i.baseSalary / rules.overtimeDivisor) * rules.overtimeFactor * i.overtimeHours);
  const absenceDeduction = r2(Math.min(i.baseSalary, (i.baseSalary / rules.absenceDivisor) * i.absenceDays));
  const gross = r2(i.baseSalary + i.allowances + i.bonus + overtimePay - absenceDeduction);
  const inssEmployee = r2(gross * rules.inssEmployee);
  const inssEmployer = r2(gross * rules.inssEmployer);
  const tax = irps(gross, i.dependants, rules.irps);
  const net = r2(gross - inssEmployee - tax - i.otherDeductions);
  return { overtimePay, absenceDeduction, gross, inssEmployee, inssEmployer, irps: tax, net };
}

/** Transições permitidas do processamento. */
export const TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['CALCULATED'], CALCULATED: ['CALCULATED', 'SUBMITTED'], SUBMITTED: ['APPROVED', 'CALCULATED'], APPROVED: ['PAID'], PAID: [],
};

/** Ficheiro de pagamento ao banco (CSV; NIB já decifrado pelo chamador). Escapa campos para evitar injecção de fórmulas. */
export function bankCsv(rows: { employeeNo: string; name: string; nib: string | null; net: number }[]): string {
  const cell = (v: string) => { const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return `"${s.replace(/"/g, '""')}"`; };
  return ['n_colaborador;nome;nib;valor_liquido', ...rows.map((r) => [cell(r.employeeNo), cell(r.name), cell(r.nib ?? ''), r.net.toFixed(2)].join(';'))].join('\n') + '\n';
}
