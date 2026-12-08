import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { freshDb, dropDb, STORE_DIR } from './setup.js';
import { buildApp } from '../src/http/app.js';
import { LocalStore } from '../src/files/store.js';
import { contentPolicy } from '../src/files/scan.js';
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance, dbName: string, end: () => Promise<void>;
beforeAll(async () => {
  const f = await freshDb(); dbName = f.dbName; end = () => f.db.end();
  app = await buildApp({ db: f.db, cookieSecure: false, fieldKey: Buffer.alloc(32, 1).toString('base64'), store: new LocalStore(STORE_DIR), scanners: [contentPolicy] });
});
afterAll(async () => { await app.close(); await end(); await dropDb(dbName); });

describe('interface web (ficheiros estáticos)', () => {
  it('serve a página com CSP estrita, sem inline', async () => {
    const r = await app.inject({ method: 'GET', url: '/app/' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    const csp = String(r.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'"); expect(csp).not.toContain('unsafe-inline'); expect(csp).toContain("frame-ancestors 'none'");
    expect(r.body).not.toMatch(/<script>(?!\s*<\/script>)|style="/);
  });
  it('serve JS e CSS com tipo correcto e ETag', async () => {
    const r = await app.inject({ method: 'GET', url: '/app/js/app.js' });
    expect(r.statusCode).toBe(200); expect(r.headers['content-type']).toContain('text/javascript');
    const again = await app.inject({ method: 'GET', url: '/app/js/app.js', headers: { 'if-none-match': String(r.headers.etag) } });
    expect(again.statusCode).toBe(304);
  });
  it('não sai da pasta web (path traversal) e devolve 404 a ficheiros inexistentes', async () => {
    for (const u of ['/app/../package.json', '/app/..%2f..%2fpackage.json', '/app/%2e%2e/src/config.ts', '/app/js/nao-existe.js'])
      expect((await app.inject({ method: 'GET', url: u })).body).not.toContain('tursiopsx-essential');
    expect((await app.inject({ method: 'GET', url: '/app/js/nao-existe.js' })).statusCode).toBe(404);
  });
  it('página pública de carreiras serve HTML sem sessão e com a mesma CSP', async () => {
    const r = await app.inject({ method: 'GET', url: '/carreiras/empresa/vaga?src=linkedin' });
    expect(r.statusCode).toBe(200); expect(r.body).toContain('/app/js/careers.js'); expect(r.body).not.toMatch(/style="/);
    expect(String(r.headers['content-security-policy'])).toContain("script-src 'self'");
  });
  it('link de convite serve a página sem o token chegar ao servidor', async () => {
    const r = await app.inject({ method: 'GET', url: '/aceitar-convite' });
    expect(r.statusCode).toBe(200); expect(r.headers['cache-control']).toBe('no-store');
  });
});
