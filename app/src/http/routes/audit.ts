import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import { verifyChain } from '../../audit/audit.js';
import { secured } from '../policy.js';

const Q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().positive().optional() });

export function auditRoutes(app: FastifyInstance, { db }: AppOptions) {
  secured(app, db, 'GET', '/v1/audit', { auth: 'session', permission: 'audit.read' }, async ({ req, tx }) => {
    const q = Q.parse(req.query);
    const { rows } = await tx.query(
      `select seq, occurred_at, actor_id, actor_type, action, resource_type, resource_id, diff, request_id
         from audit_event where ($2::bigint is null or seq < $2) order by seq desc limit $1`, [q.limit, q.before ?? null]);
    return { items: rows.map((r) => ({ ...r, seq: Number(r.seq) })) };
  });
  secured(app, db, 'GET', '/v1/audit/verify', { auth: 'session', permission: 'audit.read' }, async ({ p, tx }) => verifyChain(tx, p.tenantId));
}
