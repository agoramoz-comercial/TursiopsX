import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import type { Db } from '../db.js';
import type { ObjectStore } from '../files/store.js';
import type { Scanner } from '../files/scan.js';
import { MAX_BYTES } from '../files/pipeline.js';
import { HttpError } from '../errors.js';
import { enforcePolicyRegistration } from './policy.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/users.js';
import { auditRoutes } from './routes/audit.js';
import { peopleRoutes } from './routes/people.js';
import { leaveRoutes } from './routes/leave.js';
import { absenceRoutes } from './routes/absences.js';
import { documentRoutes } from './routes/documents.js';
import { contractRoutes } from './routes/contracts.js';
import { onboardingRoutes } from './routes/onboarding.js';
import { invitationRoutes } from './routes/invitations.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { reportRoutes } from './routes/reports.js';
import { recruitingRoutes } from './routes/recruiting.js';
import { learningRoutes } from './routes/learning.js';
import { knowledgeRoutes } from './routes/knowledge.js';
import { reviewRoutes } from './routes/reviews.js';
import { payrollRoutes } from './routes/payroll.js';
import { webRoutes } from './web.js';

export interface AppOptions { db: Db; cookieSecure: boolean; fieldKey: string; store: ObjectStore; scanners: Scanner[]; logger?: boolean; limits?: { loginPerIpPerMin?: number } }

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildApp(o: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: o.logger ? { redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] } : false,
    genReqId: () => randomUUID(),
    bodyLimit: 64 * 1024,
    maxParamLength: 700,  // tokens de links assinados (limitados a 600 no LinkSigner)
    trustProxy: true,
  });
  enforcePolicyRegistration(app);
  await app.register(cookie);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));

  // CSRF: cookie SameSite=Strict + cabeçalho personalizado obrigatório (sem CORS, browsers não o enviam cross-site).
  app.addHook('onRequest', async (req) => {
    if (STATE_CHANGING.has(req.method) && req.headers['x-tx-request'] !== '1')
      throw new HttpError(403, 'csrf', 'Pedido recusado.');
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-request-id', req.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    reply.header('cross-origin-opener-policy', 'same-origin');
    if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message, ...err.details, requestId: req.id });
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
  documentRoutes(app, o);
  contractRoutes(app, o);
  onboardingRoutes(app, o);
  invitationRoutes(app, o);
  dashboardRoutes(app, o);
  reportRoutes(app, o);
  recruitingRoutes(app, o);
  learningRoutes(app, o);
  knowledgeRoutes(app, o);
  reviewRoutes(app, o);
  payrollRoutes(app, o);
  webRoutes(app);
  return app;
}
