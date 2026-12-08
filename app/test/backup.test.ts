import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Db } from '../src/db.js';
import { adminWithMfa, dropDb, freshDb, loginWithMfa, makeApp, PASS, STORE_DIR } from './setup.js';
import { backup, restore, verify } from '../scripts/ops/backup.js';
import { cleanupOrphanFiles } from '../src/jobs/expiry.js';
import { LocalStore } from '../src/files/store.js';

let db: Db, dbName: string, adminUrl: string, app: FastifyInstance;
const OUT = mkdtempSync(join(tmpdir(), 'tx-bak-'));
const restored: string[] = [];
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const sql = async (url: string, q: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { return await c.query(q); } finally { await c.end(); } };
const serverAdmin = () => { const u = new URL(adminUrl); u.pathname = '/postgres'; return u.toString(); };

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  const A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await A.c.req('POST', '/v1/users', { email: 'rh@alfa.example', fullName: 'RH', roleKeys: ['hr'], initialPassword: PASS });
  const hr = await loginWithMfa(app, 'rh@alfa.example');
  const e = (await hr.req('POST', '/v1/employees', { employeeNo: 'B-1', fullName: 'Pessoa Um', hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', nuit: '400999888' })).body.id;
  const cat = (await hr.req('GET', '/v1/document-categories')).body.items[0].id;
  const d = await hr.req('POST', `/v1/documents?categoryId=${cat}&employeeId=${e}&fileName=a.pdf`, PDF);
  if (d.status !== 201) throw new Error(JSON.stringify(d.body));
});
afterAll(async () => {
  await app?.close(); await db?.end(); await dropDb(dbName);
  for (const r of restored) await dropDb(r);
});

describe('E5-3 backup e restauro verificados', () => {
  it('backup → restauro numa BD nova → verificação completa', async () => {
    const b = await backup(adminUrl, STORE_DIR, OUT);
    expect(b.manifest.counts.employee).toBe(1);
    expect(b.manifest.tenants).toHaveLength(2);
    expect(Object.keys(b.manifest.files).length).toBeGreaterThanOrEqual(1);
    const name = 'tx_restore_' + Math.random().toString(36).slice(2, 8); restored.push(name);
    const store2 = mkdtempSync(join(tmpdir(), 'tx-rst-'));
    const url = await restore(b.dir, serverAdmin(), name, store2);
    const v = await verify(b.dir, url, store2);
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    expect(v.ok).toBe(true);
    // dados cifrados continuam cifrados após o restauro
    const s = await sql(url, 'select nuit_enc from employee_sensitive');
    expect(s.rows[0].nuit_enc).toMatch(/^v1:/);
  });

  it('auditoria adulterada no restauro é detectada', async () => {
    const b = await backup(adminUrl, STORE_DIR, OUT);
    const name = 'tx_restore_' + Math.random().toString(36).slice(2, 8); restored.push(name);
    const store2 = mkdtempSync(join(tmpdir(), 'tx-rst-'));
    const url = await restore(b.dir, serverAdmin(), name, store2);
    await sql(url, "alter table audit_event disable trigger all; update audit_event set action = 'x' where seq = (select min(seq) from audit_event)");
    const v = await verify(b.dir, url, store2);
    expect(v.ok).toBe(false);
    expect(v.checks.find((c) => c.name === 'cadeia de auditoria')!.ok).toBe(false);
  });

  it('dump corrompido é recusado antes de restaurar', async () => {
    const b = await backup(adminUrl, STORE_DIR, OUT);
    const f = join(b.dir, b.manifest.dumpFile); const buf = readFileSync(f); buf[buf.length - 5] = (buf[buf.length - 5] ?? 0) ^ 0xff; writeFileSync(f, buf);
    await expect(restore(b.dir, serverAdmin(), 'tx_never_' + Math.random().toString(36).slice(2, 8), mkdtempSync(join(tmpdir(), 'x-')))).rejects.toThrow(/checksum/);
  });

  it('backup cifrado com age restaura só com a chave', async () => {
    const keyFile = join(OUT, 'age.key');
    execFileSync('age-keygen', ['-o', keyFile], { stdio: 'ignore' });
    const recipient = readFileSync(keyFile, 'utf8').match(/public key: (age1\w+)/)![1]!;
    process.env.BACKUP_AGE_RECIPIENT = recipient;
    try {
      const b = await backup(adminUrl, STORE_DIR, OUT);
      expect(b.manifest.encrypted).toBe(true);
      expect(existsSync(join(b.dir, 'db.dump'))).toBe(false);
      delete process.env.BACKUP_AGE_IDENTITY;
      await expect(restore(b.dir, serverAdmin(), 'tx_never_' + Math.random().toString(36).slice(2, 8), mkdtempSync(join(tmpdir(), 'x-')))).rejects.toThrow(/IDENTITY/);
      process.env.BACKUP_AGE_IDENTITY = keyFile;
      const name = 'tx_restore_' + Math.random().toString(36).slice(2, 8); restored.push(name);
      const store2 = mkdtempSync(join(tmpdir(), 'tx-rst-'));
      const v = await verify(b.dir, await restore(b.dir, serverAdmin(), name, store2), store2);
      expect(v.ok).toBe(true);
    } finally { delete process.env.BACKUP_AGE_RECIPIENT; delete process.env.BACKUP_AGE_IDENTITY; }
  });
});

describe('E5-1 limpeza de ficheiros órfãos', () => {
  it('apaga órfãos antigos e preserva ficheiros referidos e recentes', async () => {
    const store = new LocalStore(STORE_DIR);
    const orphan = randomUUID(), fresh = randomUUID(), q = randomUUID();
    await store.put('private', orphan, Buffer.from('x')); await store.put('private', fresh, Buffer.from('y')); await store.put('quarantine', q, Buffer.from('z'));
    const old = new Date(Date.now() - 48 * 3600_000);
    utimesSync(join(STORE_DIR, 'private', orphan), old, old); utimesSync(join(STORE_DIR, 'quarantine', q), old, old);
    const keep = (await store.list('private')).filter((f) => f.key !== orphan && f.key !== fresh);
    for (const f of keep) utimesSync(join(STORE_DIR, 'private', f.key), old, old);   // documentos reais antigos: não podem ser apagados
    const r = await cleanupOrphanFiles(db, store);
    expect(r.removed).toBe(2);
    expect(await store.get('private', orphan)).toBeNull();
    expect(await store.get('quarantine', q)).toBeNull();
    expect(await store.get('private', fresh)).not.toBeNull();
    for (const f of keep) expect(await store.get('private', f.key)).not.toBeNull();
  });
});
