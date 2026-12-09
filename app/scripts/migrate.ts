/** Aplica db/migrations/*.sql por ordem, uma vez cada, numa transacção. Usa MIGRATE_DATABASE_URL (role dona). */
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import pg from 'pg';

export async function migrate(url: string, dir = join(import.meta.dirname, '..', 'db', 'migrations')) {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try {
    await c.query('create table if not exists schema_migration (name text primary key, sha256 text not null, applied_at timestamptz not null default now())');
    const done = new Map((await c.query('select name, sha256 from schema_migration')).rows.map((r) => [r.name, r.sha256]));
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      const sql = readFileSync(join(dir, f), 'utf8'), sha = createHash('sha256').update(sql).digest('hex');
      if (done.has(f)) { if (done.get(f) !== sha) throw new Error(`Migration ${f} was modified after being applied`); continue; }
      await c.query('begin'); await c.query(sql); await c.query('insert into schema_migration (name, sha256) values ($1,$2)', [f, sha]); await c.query('commit');
      console.log('applied', f);
    }
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { await c.end(); }
}

if (process.argv[1]?.endsWith('migrate.ts')) {
  const url = process.env.MIGRATE_DATABASE_URL; if (!url) throw new Error('MIGRATE_DATABASE_URL required');
  await migrate(url);
}
