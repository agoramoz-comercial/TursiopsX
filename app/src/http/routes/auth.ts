import { FieldCipher } from '../../crypto/field.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import { withoutTenant, withTenant, type Tx } from '../../db.js';
import { hashPassword, passwordProblem, verifyPassword, DUMMY_HASH } from '../../auth/password.js';
import { createSession, COOKIE } from '../../auth/session.js';
import { newSecret, otpauthUri, verifyTotp } from '../../auth/totp.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { seedRoles } from '../../tenancy/provision.js';
import { seedDocumentDefaults, seedTimeDefaults } from '../../tenancy/defaults.js';
import { HttpError, conflict } from '../../errors.js';
import { secured, SEC } from '../policy.js';
import { RateLimiter } from '../ratelimit.js';

const Email = z.string().trim().toLowerCase().email().max(254);
const Signup = z.object({ organization: z.string().trim().min(2).max(200), fullName: z.string().trim().min(2).max(200), email: Email, password: z.string().min(1).max(128) });
const Login = z.object({ email: Email, password: z.string().min(1).max(128) });
const Code = z.object({ code: z.string().regex(/^\d{6}$/) });
const Password = z.object({ password: z.string().min(1).max(128) });

const BAD_LOGIN = () => new HttpError(401, 'invalid_credentials', 'Email ou palavra-passe incorrectos, ou conta temporariamente bloqueada.');

const MFA_FIELD = 'app_user.mfa_secret';

export function authRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o;
  const ipLimit = new RateLimiter(o.limits?.loginPerIpPerMin ?? 20, 60_000), emailLimit = new RateLimiter(10, 15 * 60_000), mfaLimit = new RateLimiter(5, 5 * 60_000), signupLimit = new RateLimiter(5, 60 * 60_000);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const cipher = new FieldCipher(o.fieldKey);
  /** Segredo TOTP: lido da coluna cifrada; valores antigos em texto são cifrados e apagados na primeira leitura. */
  async function mfaSecret(tx: Tx, tenantId: string, userId: string, u: { mfa_secret: string | null; mfa_secret_enc: string | null }) {
    if (u.mfa_secret_enc) return cipher.decrypt(u.mfa_secret_enc, tenantId, MFA_FIELD);
    if (!u.mfa_secret) return null;
    await tx.query('update app_user set mfa_secret = null, mfa_secret_enc = $2 where id = $1', [userId, cipher.encrypt(u.mfa_secret, tenantId, MFA_FIELD)]);
    return u.mfa_secret;
  }

  const setCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(COOKIE, token, { httpOnly: true, secure: o.cookieSecure, sameSite: 'strict', path: '/', maxAge: SEC.sessionAbsoluteMs / 1000 });

  /** Rotação: revoga a sessão actual e emite nova (após MFA). */
  async function rotate(tx: Tx, req: FastifyRequest, reply: FastifyReply, tenantId: string, userId: string, sessionId: string) {
    await tx.query('update session set revoked_at = now() where id = $1', [sessionId]);
    setCookie(reply, await createSession(tx, { tenantId, userId, mfaVerified: true, ip: req.ip, ua: req.headers['user-agent'] }));
  }

  app.post('/v1/signup', { config: { policy: { auth: 'public' } } }, async (req, reply) => {
    if (!signupLimit.take(req.ip)) throw new HttpError(429, 'rate_limited', 'Demasiadas tentativas. Tente mais tarde.');
    const b = Signup.parse(req.body);
    const prob = passwordProblem(b.password, { email: b.email });
    if (prob) throw new HttpError(400, 'weak_password', prob);
    const hash = await hashPassword(b.password);
    await withoutTenant(db, async (tx) => {
      // resposta idêntica se o email já existir (anti-enumeração); em produção segue email de verificação
      if ((await tx.query('select email_taken($1) t', [b.email])).rows[0].t) return;
      const tenantId = (await tx.query('select create_tenant($1) id', [b.organization])).rows[0].id as string;
      await tx.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
      const roles = await seedRoles(tx, tenantId);
      await seedTimeDefaults(tx, tenantId);
      await seedDocumentDefaults(tx, tenantId);
      const userId = (await tx.query('insert into app_user (tenant_id, email, full_name, password_hash) values ($1,$2,$3,$4) returning id', [tenantId, b.email, b.fullName, hash])).rows[0].id;
      await tx.query('insert into user_role (tenant_id, user_id, role_id) values ($1,$2,$3)', [tenantId, userId, roles.admin]);
      await audit(tx, { tenantId, actorId: userId, action: 'tenant.created', resourceType: 'tenant', resourceId: tenantId, diff: { legal_name: b.organization }, ...ctx(req) });
      await audit(tx, { tenantId, actorId: userId, action: 'user.created', resourceType: 'app_user', resourceId: userId, diff: { roles: ['admin'] }, ...ctx(req) });
    });
    return reply.code(202).send({ status: 'accepted', message: 'Se os dados forem válidos, a conta foi criada. Verifique o seu email.' });
  });

  app.post('/v1/auth/login', { config: { policy: { auth: 'public' } } }, async (req, reply) => {
    const b = Login.parse(req.body);
    if (!ipLimit.take(req.ip) || !emailLimit.take(b.email)) throw new HttpError(429, 'rate_limited', 'Demasiadas tentativas. Tente mais tarde.');
    const u = await withoutTenant(db, async (tx) => (await tx.query('select * from find_login($1)', [b.email])).rows[0]);
    if (!u) { await verifyPassword(b.password, DUMMY_HASH); throw BAD_LOGIN(); }
    const ok = await verifyPassword(b.password, u.password_hash);
    const result = await withTenant(db, u.tenant_id, async (tx) => {
      const locked = u.locked_until && new Date(u.locked_until).getTime() > Date.now();
      if (!ok || locked || u.status !== 'ACTIVE') {
        if (!ok) {
          const r = (await tx.query(
            `update app_user set failed_logins = failed_logins + 1,
               locked_until = case when failed_logins + 1 >= $2 then now() + make_interval(secs => $3) else locked_until end
             where id = $1 returning failed_logins, locked_until`, [u.user_id, SEC.maxFailedLogins, SEC.lockoutMs / 1000])).rows[0];
          if (r.failed_logins >= SEC.maxFailedLogins) await audit(tx, { tenantId: u.tenant_id, actorId: null, action: 'auth.locked', resourceType: 'app_user', resourceId: u.user_id, ...ctx(req) });
        }
        await securityEvent(tx, 'auth.login_failed', { reason: !ok ? 'password' : locked ? 'locked' : 'disabled' }, { tenantId: u.tenant_id, userId: u.user_id, ...ctx(req) });
        return null;
      }
      await tx.query('update app_user set failed_logins = 0, locked_until = null where id = $1', [u.user_id]);
      const token = await createSession(tx, { tenantId: u.tenant_id, userId: u.user_id, mfaVerified: false, ip: req.ip, ua: req.headers['user-agent'] });
      await audit(tx, { tenantId: u.tenant_id, actorId: u.user_id, action: 'auth.login', resourceType: 'session', ...ctx(req) });
      return token;
    });
    if (!result) throw BAD_LOGIN();
    setCookie(reply, result);
    return { mfaRequired: u.mfa_enabled };
  });

  secured(app, db, 'POST', '/v1/auth/mfa/verify', { auth: 'session', allowMfaPending: true }, async ({ req, reply, p, tx }) => {
    if (!mfaLimit.take(p.sessionId)) throw new HttpError(429, 'rate_limited', 'Demasiadas tentativas. Inicie sessão novamente.');
    const { code } = Code.parse(req.body);
    const u = (await tx.query('select mfa_secret, mfa_secret_enc, mfa_enabled, mfa_last_step from app_user where id = $1', [p.userId])).rows[0];
    u.mfa_secret = await mfaSecret(tx, p.tenantId, p.userId, u);
    if (!u.mfa_enabled) throw conflict('mfa_not_enabled', 'A verificação em dois passos não está activa.');
    const step = verifyTotp(u.mfa_secret, code, u.mfa_last_step == null ? null : Number(u.mfa_last_step));
    if (step == null) { await securityEvent(db, 'auth.mfa_failed', {}, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) }); throw new HttpError(401, 'invalid_code', 'Código inválido.'); }
    await tx.query('update app_user set mfa_last_step = $2 where id = $1', [p.userId, step]);
    await rotate(tx, req, reply, p.tenantId, p.userId, p.sessionId);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'auth.mfa_verified', resourceType: 'session', ...ctx(req) });
    return { ok: true };
  });

  secured(app, db, 'POST', '/v1/auth/mfa/setup', { auth: 'session' }, async ({ p, tx }) => {
    const u = (await tx.query('select email, mfa_enabled from app_user where id = $1', [p.userId])).rows[0];
    if (u.mfa_enabled) throw conflict('mfa_already_enabled', 'A verificação em dois passos já está activa.');
    const secret = newSecret();
    await tx.query('update app_user set mfa_secret = null, mfa_secret_enc = $2 where id = $1', [p.userId, cipher.encrypt(secret, p.tenantId, MFA_FIELD)]);
    return { secret, otpauthUri: otpauthUri(secret, u.email) };
  });

  secured(app, db, 'POST', '/v1/auth/mfa/enable', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    if (!mfaLimit.take(p.sessionId)) throw new HttpError(429, 'rate_limited', 'Demasiadas tentativas.');
    const { code } = Code.parse(req.body);
    const u = (await tx.query('select mfa_secret, mfa_secret_enc, mfa_enabled from app_user where id = $1', [p.userId])).rows[0];
    u.mfa_secret = await mfaSecret(tx, p.tenantId, p.userId, u);
    if (u.mfa_enabled) throw conflict('mfa_already_enabled', 'A verificação em dois passos já está activa.');
    if (!u.mfa_secret) throw conflict('mfa_setup_required', 'Inicie a configuração primeiro.');
    const step = verifyTotp(u.mfa_secret, code, null);
    if (step == null) throw new HttpError(401, 'invalid_code', 'Código inválido.');
    await tx.query('update app_user set mfa_enabled = true, mfa_last_step = $2 where id = $1', [p.userId, step]);
    await rotate(tx, req, reply, p.tenantId, p.userId, p.sessionId);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'auth.mfa_enabled', resourceType: 'app_user', resourceId: p.userId, ...ctx(req) });
    return { ok: true };
  });

  secured(app, db, 'POST', '/v1/auth/reauth', { auth: 'session' }, async ({ req, p, tx }) => {
    const { password } = Password.parse(req.body);
    const u = (await tx.query('select password_hash from app_user where id = $1', [p.userId])).rows[0];
    if (!(await verifyPassword(password, u.password_hash))) { await securityEvent(db, 'auth.reauth_failed', {}, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) }); throw new HttpError(401, 'invalid_credentials', 'Palavra-passe incorrecta.'); }
    await tx.query('update session set authenticated_at = now() where id = $1', [p.sessionId]);
    return { ok: true };
  });

  secured(app, db, 'POST', '/v1/auth/logout', { auth: 'session', allowMfaPending: true }, async ({ req, reply, p, tx }) => {
    await tx.query('update session set revoked_at = now() where id = $1', [p.sessionId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'auth.logout', resourceType: 'session', ...ctx(req) });
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  secured(app, db, 'GET', '/v1/me', { auth: 'session' }, async ({ p, tx }) => {
    const u = (await tx.query('select id, email, full_name, mfa_enabled from app_user where id = $1', [p.userId])).rows[0];
    const t = (await tx.query('select id, legal_name, status, timezone, locale from tenant')).rows[0];
    return { user: { id: u.id, email: u.email, fullName: u.full_name, mfaEnabled: u.mfa_enabled }, tenant: t, roles: p.roles, permissions: Object.fromEntries(p.grants) };
  });
}
