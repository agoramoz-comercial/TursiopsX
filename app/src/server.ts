import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { buildApp } from './http/app.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
const app = await buildApp({ db, cookieSecure: cfg.COOKIE_SECURE, fieldKey: cfg.FIELD_KEY, logger: true });
await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
const stop = async () => { await app.close(); await db.end(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
