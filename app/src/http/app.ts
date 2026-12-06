import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import type { Db } from '../db.js';
import { HttpError } from '../errors.js';
import { enforcePolicyRegistration } from './policy.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { auditRoutes } from './routes/audit.js';
import { peopleRoutes } from './routes/people.js';
import { leaveRoutes } from './routes/leave.js';
import { absenceRoutes } from './routes/absences.js';

export interface AppOptions { db: Db; cookieSecure: boolean; fieldKey: string; logger?: boolean; limits?: { loginPerIpPerMin?: number } }

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: o.logger ? { redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] } : false,
    genReqId: () => randomUUID(),
    bodyLimit: 64 * 1024,
    trustProxy: true,
  });
  enforcePolicyRegistration(app);
  await app.register(cookie);

  // CSRF: cookie SameSite=Strict + cabeçalho personalizado obrigatório (sem CORS, browsers não o enviam cross-site).
  app.addHook('onRequest', async (req) => {
    if (STATE_CHANGING.has(req.method) && req.headers['x-tx-request'] !== '1')
      throw new HttpError(403, 'csrf', 'Pedido recusado.');
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-request-id', req.id);
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message, requestId: req.id });
    if (err instanceof ZodError) return reply.code(400).send({ error: 'validation', message: 'Dados inválidos.', fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), requestId: req.id });
    const fe = err as { statusCode?: number; code?: string };
    if (fe.statusCode && fe.statusCode < 500) return reply.code(fe.statusCode).send({ error: 'bad_request', message: 'Pedido inválido.', requestId: req.id });
    req.log?.error({ err }, 'unhandled');
    return reply.code(500).send({ error: 'internal', message: 'Ocorreu um erro. Tente novamente.', requestId: req.id });
  });
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: 'not_found', message: 'Recurso não encontrado.', requestId: req.id }));

  app.get('/healthz', { config: { policy: { auth: 'public' } } }, async () => ({ ok: true }));
  authRoutes(app, o);
  userRoutes(app, o);
  auditRoutes(app, o);
  peopleRoutes(app, o);
  leaveRoutes(app, o);
  absenceRoutes(app, o);
  return app;
}
