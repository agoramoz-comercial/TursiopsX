import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { buildApp } from './http/app.js';
import { logSender, startWorker } from './notify/worker.js';
import { LocalStore } from './files/store.js';
import { clamd, contentPolicy } from './files/scan.js';
import { startDailyJobs } from './jobs/expiry.js';
import { startReportWorker } from './reports/build.js';
import { processInvitations } from './http/routes/invitations.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL, cfg.DB_POOL_MAX);
const app = await buildApp({ db, cookieSecure: cfg.COOKIE_SECURE, fieldKey: cfg.FIELD_KEY,
  store: new LocalStore(cfg.STORAGE_DIR),
  scanners: cfg.CLAMAV_HOST ? [contentPolicy, clamd(cfg.CLAMAV_HOST, cfg.CLAMAV_PORT)] : [contentPolicy], logger: true });
await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
// sender real (fornecedor de email transaccional) a ligar quando escolhido
const sender = logSender((s) => app.log.info(s));
const stopWorker = startWorker(db, sender);
const stopReports = startReportWorker(db, new LocalStore(cfg.STORAGE_DIR));
const inv = setInterval(() => { processInvitations(db, cfg.FIELD_KEY, sender, cfg.PUBLIC_URL).catch(() => {}); }, 10_000);
const stopJobs = startDailyJobs(db, undefined, new LocalStore(cfg.STORAGE_DIR));
const stop = async () => { stopWorker(); stopJobs(); stopReports(); clearInterval(inv); await app.close(); await db.end(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
