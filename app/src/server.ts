import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { buildApp } from './http/app.js';
import { logSender, startWorker } from './notify/worker.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
const app = await buildApp({ db, cookieSecure: cfg.COOKIE_SECURE, fieldKey: cfg.FIELD_KEY, logger: true });
await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
// sender real (fornecedor de email transaccional) a ligar quando escolhido
const stopWorker = startWorker(db, logSender((s) => app.log.info(s)));
const stop = async () => { stopWorker(); await app.close(); await db.end(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
