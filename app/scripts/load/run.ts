/**
 * E5-2 Gerador de carga sem dependências (fetch + concorrência fixa) contra um servidor real.
 * Mistura de pedidos por função; mede p50/p95/p99, erros e débito; amostra isolamento entre organizações.
 *
 *   tsx scripts/load/run.ts <baseUrl> <sessions.json> [concurrency=50] [seconds=60]
 */
import { readFileSync } from 'node:fs';

const [BASE = 'http://localhost:3000', FILE = 'var/load-sessions.json', C = '50', S = '60'] = process.argv.slice(2);
const sessions = JSON.parse(readFileSync(FILE, 'utf8')) as { tenant: number; admin: string; manager: string; employee: string }[];
const year = new Date().getUTCFullYear();

type Op = { name: string; weight: number; who: 'admin' | 'manager' | 'employee'; method: string; path: () => string; body?: () => unknown; idem?: boolean; check?: (t: number, b: any) => boolean };
const rnd = (n: number) => Math.floor(Math.random() * n);
const day = () => { let d: Date; do d = new Date(Date.UTC(year + 1, rnd(11), 1 + rnd(25))); while (d.getUTCDay() === 0 || d.getUTCDay() >= 5); return d.toISOString().slice(0, 10); };  // seg–qui: o período tem dias úteis
const plus = (iso: string, n: number) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
const OPS: Op[] = [
  { name: 'dashboard (RH/Admin)', weight: 20, who: 'admin', method: 'GET', path: () => '/v1/dashboard' },
  { name: 'lista de colaboradores', weight: 15, who: 'admin', method: 'GET', path: () => '/v1/employees',
    check: (t, b) => (b.items ?? []).every((e: { fullName: string }) => !e.fullName.startsWith('Pessoa Sintética') || e.fullName.startsWith(`Pessoa Sintética ${t}-`)) },
  { name: 'calendário (mês)', weight: 10, who: 'admin', method: 'GET', path: () => `/v1/calendar?from=${year}-06-01&to=${year}-06-30` },
  { name: 'resumo de relatório', weight: 5, who: 'admin', method: 'GET', path: () => '/v1/reports/employees/summary' },
  { name: 'auditoria (50)', weight: 5, who: 'admin', method: 'GET', path: () => '/v1/audit?limit=50' },
  { name: 'pedido de exportação', weight: 1, who: 'admin', method: 'POST', path: () => '/v1/reports/exports', body: () => ({ type: 'employees' }), idem: true },
  { name: 'dashboard (gestor)', weight: 10, who: 'manager', method: 'GET', path: () => '/v1/dashboard' },
  { name: 'pedidos da equipa', weight: 5, who: 'manager', method: 'GET', path: () => '/v1/leave/requests' },
  { name: 'dashboard (colaborador)', weight: 10, who: 'employee', method: 'GET', path: () => '/v1/dashboard' },
  { name: 'simular férias', weight: 10, who: 'employee', method: 'POST', path: () => '/v1/leave/quote', body: () => { const s = day(); return { startDate: s, endDate: plus(s, 4) }; } },
  { name: 'pedir férias', weight: 2, who: 'employee', method: 'POST', path: () => '/v1/leave/requests', body: () => { const s = day(); return { startDate: s, endDate: plus(s, 1) }; }, idem: true },
];
const total = OPS.reduce((a, o) => a + o.weight, 0);
const pick = () => { let r = rnd(total); for (const o of OPS) { if ((r -= o.weight) < 0) return o; } return OPS[0]!; };

const lat = new Map<string, number[]>(); const errs = new Map<string, number>(); const conflicts = new Map<string, number>();
let leaks = 0, checked = 0, n = 0;
const end = Date.now() + +S * 1000;

async function worker() {
  while (Date.now() < end) {
    const o = pick(), s = sessions[rnd(sessions.length)]!;
    const headers: Record<string, string> = { cookie: s[o.who] };
    if (o.method !== 'GET') { headers['x-tx-request'] = '1'; headers['content-type'] = 'application/json'; }
    if (o.idem) headers['idempotency-key'] = `load-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const t0 = performance.now();
    try {
      const r = await fetch(BASE + o.path(), { method: o.method, headers, body: o.body ? JSON.stringify(o.body()) : undefined });
      const txt = await r.text();
      const ms = performance.now() - t0; n++;
      (lat.get(o.name) ?? lat.set(o.name, []).get(o.name)!).push(ms);
      if (r.status === 409 || r.status === 422) conflicts.set(o.name, (conflicts.get(o.name) ?? 0) + 1);   // regras de negócio (sobreposição, saldo)
      else if (r.status >= 400) errs.set(o.name + ' ' + r.status, (errs.get(o.name + ' ' + r.status) ?? 0) + 1);
      else if (o.check) { checked++; if (!o.check(s.tenant, JSON.parse(txt))) leaks++; }
    } catch (e) { errs.set(o.name + ' network', (errs.get(o.name + ' network') ?? 0) + 1); }
  }
}

const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; };
const t0 = Date.now();
await Promise.all(Array.from({ length: +C }, worker));
const secs = (Date.now() - t0) / 1000;
const all = [...lat.values()].flat();
const errTotal = [...errs.values()].reduce((a, b) => a + b, 0);
console.log(`\nCarga: ${sessions.length} organizações · concorrência ${C} · ${secs.toFixed(0)} s · ${n} pedidos · ${(n / secs).toFixed(1)} pedidos/s`);
console.log(`Global: p50 ${q(all, .5).toFixed(0)} ms · p95 ${q(all, .95).toFixed(0)} ms · p99 ${q(all, .99).toFixed(0)} ms · erros ${errTotal} (${(100 * errTotal / Math.max(n, 1)).toFixed(2)}%)`);
console.log(`Isolamento: ${checked} respostas verificadas, ${leaks} com dados de outra organização\n`);
console.log('| Operação | Pedidos | p50 (ms) | p95 (ms) | p99 (ms) | Conflitos de negócio |');
console.log('|---|---:|---:|---:|---:|---:|');
for (const o of OPS) { const a = lat.get(o.name) ?? []; console.log(`| ${o.name} | ${a.length} | ${q(a, .5).toFixed(0)} | ${q(a, .95).toFixed(0)} | ${q(a, .99).toFixed(0)} | ${conflicts.get(o.name) ?? 0} |`); }
if (errs.size) { console.log('\nErros:'); for (const [k, v] of errs) console.log(`- ${k}: ${v}`); }
process.exit(leaks || errTotal / Math.max(n, 1) > 0.01 ? 1 : 0);
