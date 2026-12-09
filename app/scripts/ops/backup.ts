/**
 * E5-3 Backup e restauro verificados.
 *
 * O backup corre com um role de leitura com BYPASSRLS (ex.: `tx_backup`) ou superutilizador:
 * com FORCE RLS, qualquer outro role exportaria tabelas vazias (pg_dump recusa com row_security=off).
 *
 *   tsx scripts/ops/backup.ts backup  <DB_URL> <STORAGE_DIR> <OUT_DIR>
 *   tsx scripts/ops/backup.ts restore <BACKUP_DIR> <ADMIN_URL> <NEW_DB_NAME> <NEW_STORAGE_DIR>
 *   tsx scripts/ops/backup.ts verify  <BACKUP_DIR> <DB_URL> <STORAGE_DIR>
 *
 * Cifra opcional: BACKUP_AGE_RECIPIENT (público) para cifrar; BACKUP_AGE_IDENTITY (ficheiro de chave) para restaurar.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, cp, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { verifyChain } from '../../src/audit/audit.js';

const run = promisify(execFile);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export interface Manifest {
  format: 1; createdAt: string; database: string; pgDump: string;
  dumpFile: string; dumpSha256: string; encrypted: boolean;
  counts: Record<string, number>; files: Record<string, string>; tenants: string[];
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

async function tableCounts(c: pg.Client) {
  const t = (await c.query("select tablename from pg_tables where schemaname = 'public' order by tablename")).rows.map((r) => r.tablename as string);
  const out: Record<string, number> = {};
  for (const name of t) out[name] = Number((await c.query(`select count(*) n from "${name}"`)).rows[0].n);
  return out;
}

async function storageHashes(dir: string) {
  const out: Record<string, string> = {};
  const p = join(dir, 'private'); if (!existsSync(p)) return out;
  for (const f of (await readdir(p)).sort()) out[f] = sha(await readFile(join(p, f)));
  return out;
}

export async function backup(dbUrl: string, storageDir: string, outDir: string): Promise<{ dir: string; manifest: Manifest }> {
  const dir = join(outDir, 'tx-backup-' + new Date().toISOString().replace(/[:.]/g, '-'));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // snapshot consistente: dump primeiro, contagens na mesma janela (sem escrita durante o teste; em produção usar --serializable-deferrable)
  let dumpFile = 'db.dump';
  await run('pg_dump', ['-Fc', '--serializable-deferrable', '-f', join(dir, dumpFile), dbUrl]);
  const { counts, tenants } = await withClient(dbUrl, async (c) => ({
    counts: await tableCounts(c), tenants: (await c.query('select id from tenant order by id')).rows.map((r) => r.id as string),
  }));
  await mkdir(join(dir, 'storage'), { recursive: true, mode: 0o700 });
  if (existsSync(join(storageDir, 'private'))) await cp(join(storageDir, 'private'), join(dir, 'storage', 'private'), { recursive: true });
  const files = await storageHashes(join(dir, 'storage'));
  let encrypted = false;
  const recipient = process.env.BACKUP_AGE_RECIPIENT;
  if (recipient) {
    await run('age', ['-r', recipient, '-o', join(dir, dumpFile + '.age'), join(dir, dumpFile)]);
    await run('rm', ['-f', join(dir, dumpFile)]); dumpFile += '.age'; encrypted = true;
  }
  const manifest: Manifest = {
    format: 1, createdAt: new Date().toISOString(), database: new URL(dbUrl).pathname.slice(1),
    pgDump: (await run('pg_dump', ['--version'])).stdout.trim(), dumpFile, dumpSha256: sha(await readFile(join(dir, dumpFile))),
    encrypted, counts, files, tenants,
  };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return { dir, manifest };
}

export async function restore(backupDir: string, adminUrl: string, newDb: string, newStorage: string) {
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(newDb)) throw new Error('invalid database name');
  const m = JSON.parse(await readFile(join(backupDir, 'manifest.json'), 'utf8')) as Manifest;
  if (sha(await readFile(join(backupDir, m.dumpFile))) !== m.dumpSha256) throw new Error('dump checksum mismatch: backup corrupted');
  let dump = join(backupDir, m.dumpFile);
  if (m.encrypted) {
    const id = process.env.BACKUP_AGE_IDENTITY; if (!id) throw new Error('BACKUP_AGE_IDENTITY required for encrypted backup');
    const plain = join(newStorage + '.tmp-dump'); await run('age', ['-d', '-i', id, '-o', plain, dump]); dump = plain;
  }
  await withClient(adminUrl, (c) => c.query(`create database ${newDb} owner tx_owner`));
  const target = new URL(adminUrl); target.pathname = '/' + newDb;
  await run('pg_restore', ['--exit-on-error', '-d', target.toString(), dump]);
  if (m.encrypted) await run('rm', ['-f', dump]);
  await mkdir(newStorage, { recursive: true, mode: 0o700 });
  if (existsSync(join(backupDir, 'storage', 'private'))) await cp(join(backupDir, 'storage', 'private'), join(newStorage, 'private'), { recursive: true });
  return target.toString();
}

export interface VerifyReport { ok: boolean; checks: { name: string; ok: boolean; detail?: string }[] }

export async function verify(backupDir: string, dbUrl: string, storageDir: string): Promise<VerifyReport> {
  const m = JSON.parse(await readFile(join(backupDir, 'manifest.json'), 'utf8')) as Manifest;
  const checks: VerifyReport['checks'] = [];
  await withClient(dbUrl, async (c) => {
    const counts = await tableCounts(c);
    const diff = Object.keys({ ...m.counts, ...counts }).filter((k) => m.counts[k] !== counts[k]);
    checks.push({ name: 'contagens por tabela', ok: diff.length === 0, detail: diff.length ? diff.map((k) => `${k}: ${m.counts[k]}→${counts[k]}`).join(', ') : `${Object.keys(counts).length} tabelas` });
    let broken = 0, events = 0;
    for (const t of m.tenants) { const v = await verifyChain(c as never, t); events += v.count; if (!v.ok) broken++; }
    checks.push({ name: 'cadeia de auditoria', ok: broken === 0, detail: `${m.tenants.length} organizações, ${events} eventos, ${broken} quebradas` });
    const noRls = (await c.query(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and exists (select 1 from information_schema.columns k where k.table_name = c.relname and k.column_name = 'tenant_id')
          and not (c.relrowsecurity and c.relforcerowsecurity)`)).rows.map((r) => r.relname);
    checks.push({ name: 'RLS forçado', ok: noRls.length === 0, detail: noRls.join(', ') || 'todas as tabelas com tenant_id' });
    const app = (await c.query("select rolbypassrls, rolsuper from pg_roles where rolname = 'tx_app'")).rows[0];
    checks.push({ name: 'role de runtime sem bypass', ok: !!app && !app.rolbypassrls && !app.rolsuper });
    const docs = (await c.query("select storage_key, sha256 from document where status = 'AVAILABLE'")).rows;
    const files = await storageHashes(storageDir);
    const bad = docs.filter((d) => files[d.storage_key] !== d.sha256);
    checks.push({ name: 'ficheiros íntegros (SHA-256)', ok: bad.length === 0, detail: `${docs.length} documentos, ${bad.length} em falta ou alterados` });
    const ms = (await c.query('select count(*)::int n from schema_migration')).rows[0].n;
    checks.push({ name: 'migrações registadas', ok: ms > 0, detail: `${ms}` });
  });
  for (const [k, h] of Object.entries(m.files)) {
    const p = join(storageDir, 'private', k);
    if (!existsSync(p) || sha(await readFile(p)) !== h || (await stat(p)).size === 0) { checks.push({ name: 'ficheiro ' + k, ok: false }); }
  }
  return { ok: checks.every((c) => c.ok), checks };
}

if (process.argv[1]?.endsWith('backup.ts')) {
  const [cmd, a, b, c, d] = process.argv.slice(2);
  if (cmd === 'backup' && a && b && c) { const r = await backup(a, b, c); console.log(r.dir); }
  else if (cmd === 'restore' && a && b && c && d) { console.log(await restore(a, b, c, d)); }
  else if (cmd === 'verify' && a && b && c) {
    const r = await verify(a, b, c);
    for (const x of r.checks) console.log(`${x.ok ? 'OK  ' : 'FAIL'} ${x.name}${x.detail ? ' — ' + x.detail : ''}`);
    process.exit(r.ok ? 0 : 1);
  } else { console.error('usage: backup|restore|verify …'); process.exit(2); }
}
