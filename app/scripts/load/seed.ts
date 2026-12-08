/**
 * E5-2 Seed de carga: N organizações × M colaboradores, criados pela própria API (in-process via inject,
 * cada organização com um IP simulado diferente para respeitar os limites por IP).
 * Dados 100% sintéticos. Grava sessões em OUT (ficheiro local, não versionado).
 *
 *   DATABASE_URL=… FIELD_KEY=… STORAGE_DIR=… tsx scripts/load/seed.ts [tenants=50] [employees=100] [out=var/load-sessions.json]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createPool } from '../../src/db.js';
import { buildApp } from '../../src/http/app.js';
import { LocalStore } from '../../src/files/store.js';
import { contentPolicy } from '../../src/files/scan.js';
import { totp, stepAt } from '../../src/auth/totp.js';

const [T = '50', M = '100', OUT = 'var/load-sessions.json'] = process.argv.slice(2);
const PASS = 'Carga-Sintetica-2026!';
const db = createPool(process.env.DATABASE_URL!, 20);
const app = await buildApp({ db, cookieSecure: false, fieldKey: process.env.FIELD_KEY!, store: new LocalStore(process.env.STORAGE_DIR ?? 'var/storage'), scanners: [contentPolicy] });

function client(ip: string) {
  let cookie = '';
  return async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method: method as 'GET', url, payload: body as object, remoteAddress: ip,
      headers: { ...headers, ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'x-tx-request': '1' } : {}) } });
    for (const c of ([] as string[]).concat(r.headers['set-cookie'] ?? [])) { const [kv] = c.split(';'); if (kv?.startsWith('tx_session=')) cookie = kv; }
    const out = { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, cookie: () => cookie };
    if (r.statusCode >= 400) throw new Error(`${method} ${url} → ${r.statusCode} ${r.body}`);
    return out;
  };
}
async function mfaLogin(c: ReturnType<typeof client>, email: string) {
  await c('POST', '/v1/auth/login', { email, password: PASS });
  const s = (await c('POST', '/v1/auth/mfa/setup')).body.secret as string;
  await c('POST', '/v1/auth/mfa/enable', { code: totp(s, stepAt()) });
}

const t0 = Date.now();
const sessions: { tenant: number; admin: string; employee: string; manager: string }[] = [];
const year = new Date().getUTCFullYear();
for (let t = 0; t < +T; t++) {
  const ip = `10.${Math.floor(t / 250)}.${t % 250}.1`;
  const a = client(ip), dom = `carga-${t}.example`;
  await a('POST', '/v1/signup', { organization: `Organização Sintética ${t}`, fullName: `Admin Sintético ${t}`, email: `admin@${dom}`, password: PASS });
  await mfaLogin(a, `admin@${dom}`);
  await a('POST', '/v1/auth/reauth', { password: PASS });
  for (const n of ['Operações', 'Comercial', 'Administrativo']) await a('POST', '/v1/org-units', { name: n });
  await a('POST', '/v1/leave/policy', { rules: { annualDays: 22, minNoticeDays: 0 }, activeFrom: `${year}-01-01` });
  const units = ['Operações', 'Comercial', 'Administrativo'];
  const rows = ['numero,nome_completo,email,departamento,funcao,data_admissao,tipo_contrato'];
  for (let i = 0; i < +M - 2; i++) rows.push(`S-${i},Pessoa Sintética ${t}-${i},p${i}@${dom},${units[i % 3]},Técnico,2024-0${1 + (i % 9)}-15,${i % 4 ? 'Prazo certo' : 'Prazo indeterminado'}`);
  const imp = await a('POST', '/v1/employee-imports', { fileName: 'carga.csv', csv: rows.join('\n') });
  await a('POST', `/v1/employee-imports/${imp.body.id}/confirm`, {});
  // gestor e colaborador com conta (para pedidos e aprovações)
  const um = (await a('POST', '/v1/users', { email: `gestor@${dom}`, fullName: 'Gestor Sintético', roleKeys: ['manager'], initialPassword: PASS })).body.id;
  const ue = (await a('POST', '/v1/users', { email: `colab@${dom}`, fullName: 'Colaborador Sintético', roleKeys: ['employee'], initialPassword: PASS })).body.id;
  const em = (await a('POST', '/v1/employees', { employeeNo: 'G-1', fullName: 'Gestor Sintético', hireDate: '2023-01-10', jobTitle: 'Gestor', contractType: 'Prazo indeterminado', userId: um })).body.id;
  await a('POST', '/v1/employees', { employeeNo: 'C-1', fullName: 'Colaborador Sintético', hireDate: '2023-02-10', jobTitle: 'Técnico', contractType: 'Prazo certo', userId: ue, managerEmployeeId: em });
  const m = client(ip); await mfaLogin(m, `gestor@${dom}`);
  const e = client(ip); await e('POST', '/v1/auth/login', { email: `colab@${dom}`, password: PASS });
  sessions[t] = { tenant: t, admin: (await a('GET', '/v1/me')).cookie(), manager: (await m('GET', '/v1/me')).cookie(), employee: (await e('GET', '/v1/me')).cookie() };
  if ((t + 1) % 10 === 0) console.log(`${t + 1}/${T} organizações (${Math.round((Date.now() - t0) / 1000)} s)`);
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(sessions), { mode: 0o600 });
console.log(`seed: ${T} organizações × ${M} colaboradores em ${Math.round((Date.now() - t0) / 1000)} s → ${OUT}`);
await app.close(); await db.end();
