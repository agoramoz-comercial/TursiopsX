import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { buildApp } from './http/app.js';
import { logSender, startWorker } from './notify/worker.js';
import { LocalStore } from './files/store.js';
import { clamd, contentPolicy } from './files/scan.js';
import { startDailyJobs } from './jobs/expiry.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
const app = await buildApp({ db, cookieSecure: cfg.COOKIE_SECURE, fieldKey: cfg.FIELD_KEY,
  store: new LocalStore(cfg.STORAGE_DIR),
  scanners: cfg.CLAMAV_HOST ? [contentPolicy, clamd(cfg.CLAMAV_HOST, cfg.CLAMAV_PORT)] : [contentPolicy], logger: true });
await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
// sender real (fornecedor de email transaccional) a ligar quando escolhido
const stopWorker = startWorker(db, logSender((s) => app.log.info(s)));
const stopJobs = startDailyJobs(db);
const stop = async () => { stopWorker(); stopJobs(); await app.close(); await db.end(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
