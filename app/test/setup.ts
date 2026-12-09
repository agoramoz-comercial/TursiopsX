import pg from 'pg';
import { migrate } from '../scripts/migrate.js';
import { createPool, type Db } from '../src/db.js';
import { buildApp } from '../src/http/app.js';
import { totp, stepAt } from '../src/auth/totp.js';
import type { FastifyInstance } from 'fastify';
import { LocalStore } from '../src/files/store.js';
import { contentPolicy } from '../src/files/scan.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** TEST_ADMIN_URL: superutilizador de uma instância descartável. Cria BD nova e roles por execução. */
const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5433/postgres';
const PW = 'test-only-not-secret';
export const STORE_DIR = mkdtempSync(join(tmpdir(), 'tx-store-'));

export async function freshDb(): Promise<{ db: Db; adminUrl: string; dbName: string }> {
  const dbName = 'tx_test_' + Math.random().toString(36).slice(2, 8);
  const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  for (const r of ['tx_owner', 'tx_app']) {
    const exists = (await a.query('select 1 from pg_roles where rolname = $1', [r])).rowCount;
    if (!exists) await a.query(`create role ${r} login password '${PW}' nosuperuser nobypassrls`);
  }
  await a.query(`create database ${dbName} owner tx_owner`);
  await a.end();
  const u = new URL(ADMIN);
  const url = (user: string) => { const x = new URL(u); x.username = user; x.password = PW; x.pathname = '/' + dbName; return x.toString(); };
  // citext requer superutilizador em algumas instalações: cria-a antes como admin
  const s = new pg.Client({ connectionString: (() => { const x = new URL(u); x.pathname = '/' + dbName; return x.toString(); })() });
  await s.connect(); await s.query('create extension if not exists citext'); await s.query('create extension if not exists btree_gist'); await s.end();
  await migrate(url('tx_owner'));
  return { db: createPool(url('tx_app')), adminUrl: (() => { const x = new URL(u); x.pathname = '/' + dbName; return x.toString(); })(), dbName };
}

export async function dropDb(dbName: string) {
  const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`drop database if exists ${dbName} with (force)`); await a.end();
}

export class Client {
  cookie = '';
  constructor(public app: FastifyInstance) {}
  async req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, opts: { csrf?: boolean; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...opts.headers };
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.csrf !== false && method !== 'GET') headers['x-tx-request'] = '1';
    if (Buffer.isBuffer(body)) headers['content-type'] = 'application/octet-stream';
    const r = await this.app.inject({ method, url, payload: body as object, headers });
    const sc = r.headers['set-cookie'];
    for (const c of ([] as string[]).concat(sc ?? [])) {
      const [kv] = c.split(';'); if (kv?.startsWith('tx_session=')) this.cookie = kv.endsWith('=') ? '' : kv;
    }
    let parsed: any = null; try { parsed = r.body ? JSON.parse(r.body) : null; } catch { parsed = r.rawPayload; }
    return { status: r.statusCode, body: parsed, headers: r.headers, raw: r.rawPayload };
  }
}

export const PASS = 'Correct-Horse-Battery-9';
export const code = (secret: string, offset = 0) => totp(secret, stepAt() + offset);

export async function makeApp(db: Db, limits = { loginPerIpPerMin: 10_000 }) { return buildApp({ db, cookieSecure: false, limits, store: new LocalStore(STORE_DIR), scanners: [contentPolicy], fieldKey: Buffer.alloc(32, 7).toString('base64'), logger: !!process.env.TEST_LOG }); }

/** Cria organização + admin com MFA activo e sessão verificada. */
export async function adminWithMfa(app: FastifyInstance, org: string, email: string) {
  const c = new Client(app);
  await c.req('POST', '/v1/signup', { organization: org, fullName: 'Admin ' + org, email, password: PASS });
  await c.req('POST', '/v1/auth/login', { email, password: PASS });
  const s = (await c.req('POST', '/v1/auth/mfa/setup')).body.secret as string;
  const en = await c.req('POST', '/v1/auth/mfa/enable', { code: code(s) });
  if (en.status !== 200) throw new Error('mfa enable failed ' + JSON.stringify(en.body));
  const me = (await c.req('GET', '/v1/me')).body;
  return { c, secret: s, userId: me.user.id as string, tenantId: me.tenant.id as string };
}

/** Login de um utilizador já criado + activação de MFA (necessária para acções privilegiadas). */
export async function loginWithMfa(app: FastifyInstance, email: string) {
  const c = new Client(app);
  const l = await c.req('POST', '/v1/auth/login', { email, password: PASS });
  if (l.status !== 200) throw new Error(`login ${email} failed: ${l.status} ${JSON.stringify(l.body)}`);
  const st = await c.req('POST', '/v1/auth/mfa/setup');
  if (st.status !== 200) throw new Error(`mfa setup ${email} failed: ${st.status} ${JSON.stringify(st.body)}`);
  const en = await c.req('POST', '/v1/auth/mfa/enable', { code: code(st.body.secret) });
  if (en.status !== 200) throw new Error(`mfa enable ${email} failed: ${en.status} ${JSON.stringify(en.body)}`);
  return c;
}
export async function login(app: FastifyInstance, email: string) {
  const c = new Client(app); await c.req('POST', '/v1/auth/login', { email, password: PASS }); return c;
}
