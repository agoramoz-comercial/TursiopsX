import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Db, Tx } from '../../db.js';
import { withoutTenant, withTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { conflict, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { RateLimiter } from '../ratelimit.js';
import { FieldCipher } from '../../crypto/field.js';
import { hashPassword, passwordProblem } from '../../auth/password.js';
import { roleIdsByKey } from '../../tenancy/provision.js';
import { SYSTEM_ROLES } from '../../authz/catalog.js';

export const INVITE_TTL_DAYS = 7;
export const MAX_RESENDS = 3;
const uuid = z.string().uuid();
const RoleKey = z.enum(Object.keys(SYSTEM_ROLES) as [string, ...string[]]);
const InviteIn = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  fullName: z.string().trim().min(2).max(160),
  roleKeys: z.array(RoleKey).min(1).max(6),
  employeeId: uuid.optional(),
  expiresInDays: z.number().int().min(1).max(30).default(INVITE_TTL_DAYS),
}).strict();
const AcceptIn = z.object({ token: z.string().min(20).max(100), password: z.string().min(1).max(128) }).strict();

export const tokenHash = (t: string) => createHash('sha256').update(t).digest();
const INVALID = () => new HttpError(400, 'invalid_invitation', 'Convite inválido ou expirado. Peça um novo convite ao administrador.');

const view = (r: Record<string, any>) => ({
  id: r.id, email: r.email, fullName: r.full_name, roleKeys: r.role_keys, employeeId: r.employee_id, status: r.status,
  emailStatus: r.email_status, expiresAt: r.expires_at, resendCount: r.resend_count, createdAt: r.created_at, version: r.version,
});

export function invitationRoutes(app: FastifyInstance, { db, fieldKey }: AppOptions) {
  const cipher = new FieldCipher(fieldKey);
  const acceptLimit = new RateLimiter(20, 60_000);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const newToken = () => randomBytes(32).toString('base64url');

  async function loadOr404(tx: Tx, req: FastifyRequest, p: Principal) {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const r = (await tx.query('select * from invitation where id = $1 for update', [id.data])).rows[0];
    if (!r) {
      if ((await tx.query('select invitation_tenant_of($1) t', [id.data])).rows[0].t)
        await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'invitation', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    return r;
  }
  /** Expira por tempo no momento da leitura. */
  async function refresh(tx: Tx, r: Record<string, any>) {
    if (r.status === 'SENT' && new Date(r.expires_at).getTime() <= Date.now()) {
      await tx.query("update invitation set status = 'EXPIRED', token_enc = null, version = version + 1 where id = $1", [r.id]);
      r.status = 'EXPIRED';
    }
    return r;
  }

  secured(app, db, 'GET', '/v1/invitations', { auth: 'session', permission: 'users.manage' }, async ({ tx }) => {
    const rows = (await tx.query('select * from invitation order by created_at desc limit 500')).rows;
    for (const r of rows) await refresh(tx, r);
    return { items: rows.map(view) };
  });

  secured(app, db, 'POST', '/v1/invitations', { auth: 'session', permission: 'users.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 100) throw new HttpError(400, 'idempotency_key_required', 'Cabeçalho Idempotency-Key obrigatório.');
    const prev = (await tx.query('select * from invitation where idempotency_key = $1', [key])).rows[0];
    if (prev) return reply.code(200).send({ ...view(prev), replayed: true });
    const b = InviteIn.parse(req.body);
    if (b.roleKeys.includes('admin') && !p.grants.has('roles.manage')) throw new HttpError(403, 'forbidden', 'Só quem gere funções pode convidar Administradores.');
    if (b.employeeId) {
      const e = (await tx.query('select user_id from employee where id = $1', [b.employeeId])).rows[0];
      if (!e) throw new HttpError(400, 'invalid_employee', 'Colaborador inválido.');
      if (e.user_id) throw conflict('employee_has_account', 'Este colaborador já tem conta.');
    }
    // mesma resposta se o email já tiver conta (sem enumeração): o convite fica criado mas a aceitação falhará
    const token = newToken();
    let r;
    try {
      r = (await tx.query(
        `insert into invitation (tenant_id, email, full_name, role_keys, employee_id, token_hash, token_enc, expires_at, invited_by, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(days => $8), $9, $10) returning *`,
        [p.tenantId, b.email, b.fullName, b.roleKeys, b.employeeId ?? null, tokenHash(token), cipher.encrypt(token, p.tenantId, 'invitation.token'), b.expiresInDays, p.userId, key])).rows[0];
    } catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('already_invited', 'Já existe um convite pendente para este email.'); throw e; }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'invitation.sent', resourceType: 'invitation', resourceId: r.id, diff: { roles: b.roleKeys, employeeId: b.employeeId ?? null }, ...ctx(req) });
    return reply.code(201).send(view(r));
  });

  secured(app, db, 'POST', '/v1/invitations/:id/resend', { auth: 'session', permission: 'users.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await refresh(tx, await loadOr404(tx, req, p));
    if (r.status !== 'SENT' && r.status !== 'EXPIRED') throw conflict('not_resendable', 'Este convite já não pode ser reenviado.');
    if (r.resend_count >= MAX_RESENDS) throw conflict('resend_limit', `Limite de ${MAX_RESENDS} reenvios atingido. Revogue e crie um novo convite.`);
    const token = newToken();   // roda o token: o link anterior deixa de funcionar
    const u = (await tx.query(
      `update invitation set token_hash = $2, token_enc = $3, email_status = 'PENDING', status = 'SENT', resend_count = resend_count + 1,
              expires_at = now() + make_interval(days => $4), version = version + 1 where id = $1 returning *`,
      [r.id, tokenHash(token), cipher.encrypt(token, p.tenantId, 'invitation.token'), INVITE_TTL_DAYS])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'invitation.resent', resourceType: 'invitation', resourceId: r.id, diff: { resendCount: u.resend_count }, ...ctx(req) });
    return view(u);
  });

  secured(app, db, 'POST', '/v1/invitations/:id/revoke', { auth: 'session', permission: 'users.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const r = await refresh(tx, await loadOr404(tx, req, p));
    if (r.status !== 'SENT') throw conflict('not_revocable', 'Só convites pendentes podem ser revogados.');
    const u = (await tx.query("update invitation set status = 'REVOKED', token_enc = null, version = version + 1 where id = $1 returning *", [r.id])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'invitation.revoked', resourceType: 'invitation', resourceId: r.id, ...ctx(req) });
    return view(u);
  });

  // público: o token é a credencial. Respostas genéricas; nunca confirma se o email existe.
  app.post('/v1/invitations/accept', { config: { policy: { auth: 'public' } } }, async (req, reply) => {
    if (!acceptLimit.take(req.ip)) throw new HttpError(429, 'rate_limited', 'Demasiadas tentativas. Tente mais tarde.');
    const b = AcceptIn.parse(req.body);
    const hit = await withoutTenant(db, async (tx) => (await tx.query('select * from find_invitation($1)', [tokenHash(b.token)])).rows[0]);
    if (!hit) { await securityEvent(db, 'invitation.invalid_token', {}, { ip: req.ip, requestId: req.id }); throw INVALID(); }
    const out = await withTenant(db, hit.tenant_id, async (tx) => {
      const r = await refresh(tx, (await tx.query('select * from invitation where id = $1 for update', [hit.id])).rows[0]);
      if (r.status !== 'SENT') return null;
      const prob = passwordProblem(b.password, { email: r.email }); if (prob) throw new HttpError(400, 'weak_password', prob);
      if ((await tx.query('select email_taken($1) t', [r.email])).rows[0].t) return null;
      const userId = (await tx.query('insert into app_user (tenant_id, email, full_name, password_hash) values ($1,$2,$3,$4) returning id',
        [r.tenant_id, r.email, r.full_name, await hashPassword(b.password)])).rows[0].id;
      const ids = await roleIdsByKey(tx, r.role_keys);
      for (const k of r.role_keys as string[]) await tx.query('insert into user_role (tenant_id, user_id, role_id) values ($1,$2,$3)', [r.tenant_id, userId, ids.get(k)]);
      if (r.employee_id) await tx.query('update employee set user_id = $2, version = version + 1, updated_at = now() where id = $1 and user_id is null', [r.employee_id, userId]);
      await tx.query("update invitation set status = 'ACCEPTED', accepted_user_id = $2, token_enc = null, version = version + 1 where id = $1", [r.id, userId]);
      await audit(tx, { tenantId: r.tenant_id, actorId: userId, action: 'invitation.accepted', resourceType: 'invitation', resourceId: r.id, ...ctx(req) });
      await audit(tx, { tenantId: r.tenant_id, actorId: userId, action: 'user.created', resourceType: 'app_user', resourceId: userId, diff: { roles: r.role_keys, via: 'invitation' }, ...ctx(req) });
      return { ok: true };
    });
    if (!out) throw INVALID();
    return reply.code(201).send({ status: 'accepted', message: 'Conta criada. Pode entrar com o seu email e a palavra-passe escolhida.' });
  });
}

/** Envio dos emails de convite (outbox próprio: o destinatário ainda não é utilizador). */
export async function processInvitations(db: Db, fieldKey: string, sender: { send(m: { to: string; subject: string; text: string }): Promise<void> }, publicUrl = '') {
  const cipher = new FieldCipher(fieldKey);
  const tenants = await withoutTenant(db, async (tx) => (await tx.query('select * from tenant_ids_for_jobs() id')).rows.map((r) => r.id as string));
  let sent = 0;
  for (const t of tenants) {
    await withTenant(db, t, async (tx) => {
      const org = (await tx.query('select coalesce(trade_name, legal_name) n from tenant')).rows[0].n;
      const rows = (await tx.query("select * from invitation where status = 'SENT' and email_status = 'PENDING' and token_enc is not null for update skip locked limit 50")).rows;
      for (const r of rows) {
        let ok = true;
        try {
          const token = cipher.decrypt(r.token_enc, t, 'invitation.token');
          await sender.send({ to: r.email, subject: `Convite para ${org} no Tursiops X`,
            text: `Olá ${r.full_name},\n\nFoi convidado(a) para ${org}. Para criar a sua conta abra:\n${publicUrl}/aceitar-convite#${token}\n\nO convite expira a ${new Date(r.expires_at).toISOString().slice(0, 10)}.` });
        } catch { ok = false; }
        await tx.query('update invitation set email_status = $2, token_enc = case when $3 then null else token_enc end where id = $1', [r.id, ok ? 'SENT' : 'FAILED', ok]);
        if (ok) sent++;
      }
    });
  }
  return { sent };
}
