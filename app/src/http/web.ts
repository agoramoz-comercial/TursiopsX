import type { FastifyInstance } from 'fastify';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', ico: 'image/x-icon' };

/** CSP da interface: só scripts/estilos do próprio domínio; fonte Inter Tight do Google Fonts. */
export const WEB_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com",
  "img-src 'self' data:", "connect-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

interface Asset { body: Buffer; type: string; etag: string }

/** Lê a pasta web/ no arranque: lista fechada de ficheiros, sem acesso ao disco a partir do URL (sem path traversal). */
function loadAssets(dir: string): Map<string, Asset> {
  const out = new Map<string, Asset>();
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      const ext = name.split('.').pop() ?? '';
      if (!TYPES[ext]) continue;
      const body = readFileSync(full);
      out.set(relative(dir, full).split(sep).join('/'), { body, type: TYPES[ext], etag: '"' + createHash('sha256').update(body).digest('base64url').slice(0, 16) + '"' });
    }
  };
  try { walk(dir); } catch { /* sem pasta web: a API continua a funcionar */ }
  return out;
}

export function webRoutes(app: FastifyInstance) {
  const assets = loadAssets(WEB_DIR);
  const pub = { config: { policy: { auth: 'public' as const } } };
  const send = (reply: import('fastify').FastifyReply, a: Asset | undefined, ifNoneMatch?: string) => {
    if (!a) return reply.code(404).send({ error: 'not_found', message: 'Recurso não encontrado.' });
    reply.header('content-security-policy', WEB_CSP);
    reply.header('cache-control', a.type.startsWith('text/html') ? 'no-store' : 'no-cache');
    reply.header('etag', a.etag);
    if (ifNoneMatch === a.etag) return reply.code(304).send();
    return reply.type(a.type).send(a.body);
  };
  const index = () => assets.get('index.html');
  app.get('/', pub, async (_req, reply) => reply.redirect('/app/'));
  app.get('/app', pub, async (_req, reply) => reply.redirect('/app/'));
  app.get('/app/', pub, async (req, reply) => send(reply, index(), req.headers['if-none-match']));
  // link do email de convite: /aceitar-convite#<token> (o token fica no fragmento, nunca chega ao servidor nem aos logs)
  app.get('/aceitar-convite', pub, async (req, reply) => send(reply, index(), req.headers['if-none-match']));
  // página pública de carreiras: /carreiras/<empresa>[/<vaga>]?src=linkedin (sem sessão)
  app.get('/carreiras/*', pub, async (req, reply) => send(reply, assets.get('carreiras.html'), req.headers['if-none-match']));
  app.get('/app/*', pub, async (req, reply) => {
    const path = (req.params as { '*': string })['*'];
    return send(reply, assets.get(path) ?? (path.includes('.') ? undefined : index()), req.headers['if-none-match']);
  });
}
