import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { withoutTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { notify } from '../../notify/notify.js';
import { selfEmployeeId } from '../../people/service.js';
import {
  CriterionIn, RatingsIn, SCALE, advance, biasSignals, expireContestWindows, gaps, overall, publish, ratingProblem, type Criterion, type Ratings,
} from '../../reviews/service.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const CycleIn = z.object({
  name: z.string().trim().min(3).max(120), periodStart: isoDate, periodEnd: isoDate,
  criteria: z.array(CriterionIn).max(8).default([]), contestDays: z.number().int().min(5).max(30).default(10),
}).strict();
const CyclePatch = z.object({
  name: z.string().trim().min(3).max(120).optional(), periodStart: isoDate.optional(), periodEnd: isoDate.optional(),
  criteria: z.array(CriterionIn).max(8).optional(), contestDays: z.number().int().min(5).max(30).optional(), version: z.number().int(),
}).strict();
const AssignIn = z.object({ employeeId: uuid, supervisorEmployeeId: uuid.optional(), reviewerEmployeeId: uuid }).strict();
const FinalIn = z.record(z.string(), z.number().min(1).max(5).multipleOf(0.5));
const CalibrateIn = z.object({ final: FinalIn, note: z.string().trim().min(20, 'Registe a decisão e o motivo (mín. 20 caracteres).').max(2000) }).strict();
const ContestIn = z.object({ reason: z.string().trim().min(20, 'Explique o que contesta e porquê (mín. 20 caracteres).').max(2000) }).strict();
const DecideIn = z.object({ decision: z.enum(['upheld', 'changed']), final: FinalIn.optional(), note: z.string().trim().min(20, 'Fundamente a decisão (mín. 20 caracteres).').max(2000) }).strict();

type Role = { self: boolean; supervisor: boolean; independent: boolean; contestReviewer: boolean; hr: boolean };
const VOICE_LABEL = { self: 'Auto-avaliação', supervisor: 'Supervisor', independent: 'Revisor independente' } as const;

export function reviewRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o;
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const hr = (p: Principal) => p.grants.get('review.manage') === 'tenant';
  const userOf = async (tx: Tx, emp: string | null) => emp ? (await tx.query('select user_id from employee where id = $1', [emp])).rows[0]?.user_id as string | null : null;
  const pgCheck = (e: unknown) => { if ((e as { code?: string }).code === '23514') return new HttpError(422, 'same_person', 'Colaborador, supervisor e revisor independente têm de ser três pessoas diferentes.'); if ((e as { code?: string }).code === '23505') return conflict('already_assigned', 'Esta pessoa já está neste ciclo.'); return e; };

  async function cycleOr404(tx: Tx, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const c = (await tx.query(`select *, period_start::text ps, period_end::text pe from review_cycle where id = $1${forUpdate ? ' for update' : ''}`, [id.data])).rows[0];
    if (!c) throw notFound(); return c;
  }
  async function reviewOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    await expireContestWindows(tx);
    const r = (await tx.query(
      `select r.*, c.criteria, c.name cycle_name, c.status cycle_status, c.contest_days, r.contest_deadline::text deadline, k.contest_reviewer_employee_id contest_reviewer
         from review r join review_cycle c on c.id = r.cycle_id left join review_contest k on k.review_id = r.id where r.id = $1${forUpdate ? ' for update of r' : ''}`, [id.data])).rows[0];
    if (!r) {
      const t = await withoutTenant(db, async (x) => (await x.query('select review_tenant_of($1) t', [id.data])).rows[0].t);
      if (t) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'review', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    const self = await selfEmployeeId(tx, p.userId);
    const role: Role = {
      self: !!self && r.employee_id === self, supervisor: !!self && r.supervisor_employee_id === self, independent: !!self && r.reviewer_employee_id === self,
      contestReviewer: !!self && r.contest_reviewer === self, hr: hr(p),
    };
    if (!Object.values(role).some(Boolean)) throw notFound();
    return { r, role };
  }

  /** Visibilidade: o próprio vê tudo depois de publicado (notas, evidência e quem avaliou); supervisor e independente
   *  não se vêem um ao outro até ambos submeterem (independência). O RH vê tudo. */
  async function view(tx: Tx, r: Record<string, any>, role: Role) {
    const ratings = (await tx.query('select v.voice, v.ratings, v.submitted_at, u.full_name author from review_rating v join app_user u on u.id = v.author_id where v.review_id = $1', [r.id])).rows;
    const names = (await tx.query('select id, full_name from employee where id = any($1)', [[r.employee_id, r.supervisor_employee_id, r.reviewer_employee_id, r.contest_reviewer].filter(Boolean)])).rows;
    const nm = (id: string) => names.find((n) => n.id === id)?.full_name ?? null;
    const published = ['PUBLISHED', 'CONTESTED', 'FINAL'].includes(r.status);
    const both = ratings.some((x) => x.voice === 'supervisor') && ratings.some((x) => x.voice === 'independent');
    const canSee = (voice: string) => {
      if (role.hr || role.contestReviewer) return true;
      if (role.self) return voice === 'self' || published;
      if (role.supervisor) return voice === 'supervisor' || voice === 'self' || both;
      if (role.independent) return voice === 'independent' || voice === 'self' || both;
      return false;
    };
    const contest = (await tx.query('select k.*, u.full_name decided_by_name from review_contest k left join app_user u on u.id = k.decided_by where k.review_id = $1', [r.id])).rows[0];
    const myVoice = role.self ? 'self' : role.supervisor ? 'supervisor' : role.independent ? 'independent' : null;
    return {
      id: r.id, cycle: { id: r.cycle_id, name: r.cycle_name, status: r.cycle_status }, status: r.status, version: r.version,
      employee: { id: r.employee_id, fullName: nm(r.employee_id) }, supervisor: { id: r.supervisor_employee_id, fullName: nm(r.supervisor_employee_id) },
      reviewer: { id: r.reviewer_employee_id, fullName: nm(r.reviewer_employee_id) },
      criteria: r.criteria, scale: SCALE, viewer: role, myVoice,
      submitted: ratings.map((x) => x.voice),
      voices: ratings.filter((x) => canSee(x.voice)).map((x) => ({ voice: x.voice, label: VOICE_LABEL[x.voice as keyof typeof VOICE_LABEL], author: x.author, ratings: x.ratings, at: x.submitted_at })),
      gaps: (role.hr && r.status === 'CALIBRATION') ? gaps(r.criteria, ratings.find((x) => x.voice === 'supervisor').ratings, ratings.find((x) => x.voice === 'independent').ratings) : [],
      final: published || role.hr ? r.final : null, overall: (published || role.hr) && r.final ? overall(r.final, r.criteria) : null,
      calibrationNote: published || role.hr ? r.calibration_note : null, contestDeadline: r.deadline, acceptedAt: r.accepted_at,
      contest: contest && (role.self || role.hr || role.contestReviewer) ? {
        reason: contest.reason, openedAt: contest.opened_at, reviewer: contest.contest_reviewer_employee_id ? { id: contest.contest_reviewer_employee_id, fullName: nm(contest.contest_reviewer_employee_id) } : null,
        decision: contest.decision, note: contest.decision_note, previousFinal: contest.previous_final, decidedBy: contest.decided_by_name, decidedAt: contest.decided_at,
      } : null,
    };
  }

  // ---------------- ciclos (RH) ----------------
  const cycleView = (c: Record<string, any>) => ({ id: c.id, name: c.name, periodStart: c.ps, periodEnd: c.pe, criteria: c.criteria, contestDays: c.contest_days, status: c.status, openedAt: c.opened_at, version: c.version });

  secured(app, db, 'GET', '/v1/review-cycles', { auth: 'session', permission: 'review.manage' }, async ({ tx }) => ({
    items: (await tx.query(`select c.*, c.period_start::text ps, c.period_end::text pe, (select count(*)::int from review r where r.cycle_id = c.id) reviews from review_cycle c order by c.period_start desc`)).rows
      .map((c) => ({ ...cycleView(c), reviews: c.reviews })),
  }));

  secured(app, db, 'POST', '/v1/review-cycles', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = CycleIn.parse(req.body);
    if (b.periodEnd <= b.periodStart) throw new HttpError(400, 'invalid_period', 'O fim do período tem de ser depois do início.');
    if (new Set(b.criteria.map((c) => c.key)).size !== b.criteria.length) throw new HttpError(400, 'duplicate_key', 'Critérios repetidos.');
    const c = (await tx.query(`insert into review_cycle (tenant_id, name, period_start, period_end, criteria, contest_days, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning *, period_start::text ps, period_end::text pe`,
      [p.tenantId, b.name, b.periodStart, b.periodEnd, JSON.stringify(b.criteria), b.contestDays, p.userId])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.cycle_created', resourceType: 'review_cycle', resourceId: c.id, diff: { criteria: b.criteria.map((x) => x.key) }, ...ctx(req) });
    return reply.code(201).send(cycleView(c));
  });

  secured(app, db, 'PATCH', '/v1/review-cycles/:id', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const c = await cycleOr404(tx, (req.params as { id: string }).id, true);
    const b = CyclePatch.parse(req.body);
    // C1: critérios e regras fixos a partir da abertura
    if (c.status !== 'DRAFT') throw conflict('criteria_locked', 'Os critérios ficam fixos depois de o ciclo abrir. Para mudar, crie um novo ciclo.');
    if (b.version !== c.version) throw conflict('stale', 'O ciclo foi alterado por outra pessoa. Recarregue.');
    const r = (await tx.query(
      `update review_cycle set name = coalesce($2, name), period_start = coalesce($3, period_start), period_end = coalesce($4, period_end),
              criteria = coalesce($5, criteria), contest_days = coalesce($6, contest_days), version = version + 1 where id = $1 returning *, period_start::text ps, period_end::text pe`,
      [c.id, b.name ?? null, b.periodStart ?? null, b.periodEnd ?? null, b.criteria ? JSON.stringify(b.criteria) : null, b.contestDays ?? null])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.cycle_updated', resourceType: 'review_cycle', resourceId: c.id, ...ctx(req) });
    return cycleView(r);
  });

  secured(app, db, 'GET', '/v1/review-cycles/:id', { auth: 'session', permission: 'review.manage' }, async ({ req, tx }) => {
    await expireContestWindows(tx);
    const c = await cycleOr404(tx, (req.params as { id: string }).id);
    const reviews = (await tx.query(
      `select r.id, r.status, r.final, e.full_name emp, s.full_name sup, v.full_name rev, array(select voice from review_rating x where x.review_id = r.id) voices
         from review r join employee e on e.id = r.employee_id join employee s on s.id = r.supervisor_employee_id join employee v on v.id = r.reviewer_employee_id
        where r.cycle_id = $1 order by e.full_name`, [c.id])).rows;
    return { ...cycleView(c), reviews: reviews.map((r) => ({ id: r.id, status: r.status, employee: r.emp, supervisor: r.sup, reviewer: r.rev, submitted: r.voices, overall: r.final ? overall(r.final, c.criteria) : null })) };
  });

  secured(app, db, 'POST', '/v1/review-cycles/:id/reviews', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const c = await cycleOr404(tx, (req.params as { id: string }).id);
    if (c.status === 'CLOSED') throw conflict('cycle_closed', 'Ciclo fechado.');
    const b = AssignIn.parse(req.body);
    const sup = b.supervisorEmployeeId ?? (await tx.query('select manager_employee_id m from employment_record where employee_id = $1 and effective_to is null order by effective_from desc limit 1', [b.employeeId])).rows[0]?.m;
    if (!sup) throw new HttpError(422, 'supervisor_required', 'Indique o supervisor: a pessoa não tem chefia registada.');
    for (const id of [b.employeeId, sup, b.reviewerEmployeeId]) if (!(await tx.query('select 1 from employee where id = $1', [id])).rowCount) throw new HttpError(400, 'invalid_employee', 'Colaborador inválido.');
    let id: string;
    try { id = (await tx.query('insert into review (tenant_id, cycle_id, employee_id, supervisor_employee_id, reviewer_employee_id) values ($1,$2,$3,$4,$5) returning id', [p.tenantId, c.id, b.employeeId, sup, b.reviewerEmployeeId])).rows[0].id; }
    catch (e) { throw pgCheck(e); }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.assigned', resourceType: 'review', resourceId: id, diff: { employeeId: b.employeeId, supervisor: sup, reviewer: b.reviewerEmployeeId }, ...ctx(req) });
    if (c.status === 'OPEN') await notifyVoices(tx, p.tenantId, id);
    return reply.code(201).send({ id });
  });

  async function notifyVoices(tx: Tx, tenantId: string, reviewId: string) {
    const r = (await tx.query('select employee_id, supervisor_employee_id, reviewer_employee_id from review where id = $1', [reviewId])).rows[0];
    const users = (await Promise.all([r.employee_id, r.supervisor_employee_id, r.reviewer_employee_id].map((e) => userOf(tx, e)))).filter(Boolean) as string[];
    if (users.length) await notify(tx, tenantId, users, { kind: 'review.open', title: 'Avaliação de desempenho aberta', body: 'Tem uma avaliação para preencher, com critérios definidos à partida.', link: `/avaliacoes/${reviewId}` });
  }

  secured(app, db, 'POST', '/v1/review-cycles/:id/open', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const c = await cycleOr404(tx, (req.params as { id: string }).id, true);
    if (c.status !== 'DRAFT') throw conflict('not_draft', 'Só ciclos em rascunho podem abrir.');
    if ((c.criteria as Criterion[]).length < 3) throw new HttpError(422, 'criteria_required', 'Defina 3 a 8 critérios, cada um com a descrição do que é "cumpre".');
    await tx.query("update review_cycle set status = 'OPEN', opened_at = now(), version = version + 1 where id = $1", [c.id]);
    for (const r of (await tx.query('select id from review where cycle_id = $1', [c.id])).rows) await notifyVoices(tx, p.tenantId, r.id);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.cycle_opened', resourceType: 'review_cycle', resourceId: c.id, diff: { criteria: (c.criteria as Criterion[]).map((x) => x.key) }, ...ctx(req) });
    return { status: 'OPEN' };
  });

  secured(app, db, 'POST', '/v1/review-cycles/:id/close', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const c = await cycleOr404(tx, (req.params as { id: string }).id, true);
    if (c.status !== 'OPEN') throw conflict('not_open', 'Só ciclos abertos podem fechar.');
    const open = (await tx.query("select count(*)::int n from review where cycle_id = $1 and status in ('IN_PROGRESS','CALIBRATION','CONTESTED')", [c.id])).rows[0].n;
    if (open) throw new HttpError(422, 'reviews_open', `Ainda há ${open} avaliação(ões) por concluir.`);
    await tx.query("update review_cycle set status = 'CLOSED', version = version + 1 where id = $1", [c.id]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.cycle_closed', resourceType: 'review_cycle', resourceId: c.id, ...ctx(req) });
    return { status: 'CLOSED' };
  });

  secured(app, db, 'GET', '/v1/review-cycles/:id/signals', { auth: 'session', permission: 'review.manage' }, async ({ req, p, tx }) => {
    const c = await cycleOr404(tx, (req.params as { id: string }).id);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.signals_viewed', resourceType: 'review_cycle', resourceId: c.id, ...ctx(req) });
    return biasSignals(tx, c.id);
  });

  // ---------------- avaliações (cada voz) ----------------
  secured(app, db, 'GET', '/v1/reviews', { auth: 'session' }, async ({ p, tx }) => {
    await expireContestWindows(tx);
    const self = await selfEmployeeId(tx, p.userId); if (!self) return { items: [] };
    const rows = (await tx.query(
      `select r.id, r.status, c.name cycle, e.full_name emp, r.employee_id, r.supervisor_employee_id, r.reviewer_employee_id, k.contest_reviewer_employee_id cr, k.decision,
              array(select voice from review_rating x where x.review_id = r.id) voices
         from review r join review_cycle c on c.id = r.cycle_id join employee e on e.id = r.employee_id left join review_contest k on k.review_id = r.id
        where c.status <> 'DRAFT' and $1 in (r.employee_id, r.supervisor_employee_id, r.reviewer_employee_id, k.contest_reviewer_employee_id) order by c.period_start desc, e.full_name`, [self])).rows;
    return { items: rows.map((r) => {
      const as = r.employee_id === self ? 'self' : r.supervisor_employee_id === self ? 'supervisor' : r.reviewer_employee_id === self ? 'independent' : 'contest';
      const todo = as === 'contest' ? !r.decision && r.status === 'CONTESTED' : r.status === 'IN_PROGRESS' && !r.voices.includes(as) || (as === 'self' && r.status === 'PUBLISHED');
      return { id: r.id, cycle: r.cycle, employee: r.emp, status: r.status, as, todo };
    }) };
  });

  secured(app, db, 'GET', '/v1/reviews/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const { r, role } = await reviewOr404(tx, req, p, (req.params as { id: string }).id);
    return view(tx, r, role);
  });

  secured(app, db, 'POST', '/v1/reviews/:id/ratings', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const { r, role } = await reviewOr404(tx, req, p, (req.params as { id: string }).id, true);
    const voice = role.self ? 'self' : role.supervisor ? 'supervisor' : role.independent ? 'independent' : null;
    if (!voice) throw forbidden('not_a_voice', 'Não é avaliador nesta avaliação.');
    if (r.cycle_status !== 'OPEN' || r.status !== 'IN_PROGRESS') throw conflict('not_open', 'Esta avaliação já não aceita notas.');
    // a auto-avaliação vem antes: o colaborador não ajusta a sua depois de ver as dos outros (que só vê na publicação)
    const ratings: Ratings = RatingsIn.parse((req.body as { ratings?: unknown })?.ratings);
    const prob = ratingProblem(r.criteria, ratings); if (prob) throw new HttpError(422, 'invalid_ratings', prob);
    try { await tx.query('insert into review_rating (tenant_id, review_id, voice, ratings, author_id) values ($1,$2,$3,$4,$5)', [p.tenantId, r.id, voice, JSON.stringify(ratings), p.userId]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('already_submitted', 'Já submeteu a sua avaliação. As notas submetidas não podem ser alteradas.'); throw e; }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.rated', resourceType: 'review', resourceId: r.id, diff: { voice }, ...ctx(req) });
    const status = await advance(tx, r.id);
    if (status === 'PUBLISHED') { const u = await userOf(tx, r.employee_id); if (u) await notify(tx, p.tenantId, [u], { kind: 'review.published', title: 'A sua avaliação foi publicada', body: 'Veja as notas, a evidência e quem avaliou. Pode aceitar ou contestar dentro do prazo.', link: `/avaliacoes/${r.id}` }); }
    if (status === 'CALIBRATION') await audit(tx, { tenantId: p.tenantId, actorId: null, actorType: 'system', action: 'review.calibration_required', resourceType: 'review', resourceId: r.id });
    return reply.code(201).send({ voice, status });
  });

  /** C3: divergência ≥ 2 níveis → o RH decide, com motivo. Quem calibra não pode ser o supervisor nem o revisor desta avaliação. */
  secured(app, db, 'POST', '/v1/reviews/:id/calibrate', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const { r, role } = await reviewOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (role.self || role.supervisor || role.independent) throw forbidden('conflict_of_interest', 'Não pode calibrar uma avaliação em que é avaliado ou avaliador.');
    if (r.status !== 'CALIBRATION') throw conflict('not_calibration', 'Esta avaliação não está em calibração.');
    const b = CalibrateIn.parse(req.body);
    const crit = r.criteria as Criterion[];
    if (crit.some((c) => b.final[c.key] === undefined) || Object.keys(b.final).some((k) => !crit.some((c) => c.key === k))) throw new HttpError(422, 'invalid_final', 'Indique a nota final de cada critério do ciclo.');
    await tx.query('update review set calibration_note = $2, calibrated_by = $3 where id = $1', [r.id, b.note, p.userId]);
    await publish(tx, r.id, b.final, r.contest_days);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.calibrated', resourceType: 'review', resourceId: r.id, diff: { final: b.final, note: b.note }, ...ctx(req) });
    const u = await userOf(tx, r.employee_id); if (u) await notify(tx, p.tenantId, [u], { kind: 'review.published', title: 'A sua avaliação foi publicada', body: 'Inclui a decisão de calibração e o motivo.', link: `/avaliacoes/${r.id}` });
    return { status: 'PUBLISHED' };
  });

  secured(app, db, 'POST', '/v1/reviews/:id/accept', { auth: 'session' }, async ({ req, p, tx }) => {
    const { r, role } = await reviewOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!role.self) throw forbidden('only_employee', 'Só o próprio aceita a sua avaliação.');
    if (r.status !== 'PUBLISHED') throw conflict('not_published', 'Só avaliações publicadas podem ser aceites.');
    await tx.query("update review set status = 'FINAL', accepted_at = now(), version = version + 1 where id = $1", [r.id]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.accepted', resourceType: 'review', resourceId: r.id, ...ctx(req) });
    return { status: 'FINAL' };
  });

  /** C4: contestação dentro do prazo; vai ao RH, que nomeia um revisor que não é o supervisor. */
  secured(app, db, 'POST', '/v1/reviews/:id/contest', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const { r, role } = await reviewOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!role.self) throw forbidden('only_employee', 'Só o próprio contesta a sua avaliação.');
    if (r.status !== 'PUBLISHED') throw conflict('not_published', 'O prazo de contestação terminou ou a avaliação não está publicada.');
    const b = ContestIn.parse(req.body);
    await tx.query('insert into review_contest (tenant_id, review_id, reason, opened_by) values ($1,$2,$3,$4)', [p.tenantId, r.id, b.reason, p.userId]);
    await tx.query("update review set status = 'CONTESTED', version = version + 1 where id = $1", [r.id]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.contested', resourceType: 'review', resourceId: r.id, ...ctx(req) });
    const hrUsers = (await tx.query(`select distinct ur.user_id u from user_role ur join role_permission rp on rp.role_id = ur.role_id join app_user au on au.id = ur.user_id
                                     where rp.permission_code = 'review.manage' and au.status = 'ACTIVE'`)).rows.map((x) => x.u).filter((u) => u !== p.userId);
    if (hrUsers.length) await notify(tx, p.tenantId, hrUsers, { kind: 'review.contested', title: 'Avaliação contestada', body: 'Nomeie um revisor que não seja o supervisor.', link: `/avaliacoes/${r.id}` });
    return reply.code(201).send({ status: 'CONTESTED' });
  });

  secured(app, db, 'POST', '/v1/reviews/:id/contest/assign', { auth: 'session', permission: 'review.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const { r } = await reviewOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (r.status !== 'CONTESTED') throw conflict('not_contested', 'Esta avaliação não está contestada.');
    const { reviewerEmployeeId } = z.object({ reviewerEmployeeId: uuid }).strict().parse(req.body);
    if ([r.employee_id, r.supervisor_employee_id].includes(reviewerEmployeeId)) throw new HttpError(422, 'reviewer_conflict', 'Quem revê a contestação não pode ser o supervisor nem o próprio.');
    if (!(await tx.query("select 1 from employee where id = $1 and status in ('ACTIVE','ONBOARDING')", [reviewerEmployeeId])).rowCount) throw new HttpError(400, 'invalid_employee', 'Revisor inválido.');
    await tx.query('update review_contest set contest_reviewer_employee_id = $2 where review_id = $1 and decision is null', [r.id, reviewerEmployeeId]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.contest_assigned', resourceType: 'review', resourceId: r.id, diff: { reviewer: reviewerEmployeeId }, ...ctx(req) });
    const u = await userOf(tx, reviewerEmployeeId); if (u) await notify(tx, p.tenantId, [u], { kind: 'review.contest_assigned', title: 'Contestação para rever', body: 'Reveja a avaliação, a evidência e o motivo da contestação.', link: `/avaliacoes/${r.id}` });
    return { ok: true };
  });

  secured(app, db, 'POST', '/v1/reviews/:id/contest/decide', { auth: 'session' }, async ({ req, p, tx }) => {
    const { r, role } = await reviewOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!role.contestReviewer || role.supervisor || role.self) throw forbidden('not_contest_reviewer', 'Só o revisor nomeado para a contestação decide.');
    if (r.status !== 'CONTESTED') throw conflict('not_contested', 'Esta avaliação não está contestada.');
    const b = DecideIn.parse(req.body);
    const crit = r.criteria as Criterion[];
    let final = r.final;
    if (b.decision === 'changed') {
      if (!b.final || crit.some((c) => b.final![c.key] === undefined)) throw new HttpError(422, 'invalid_final', 'Indique a nova nota final de cada critério.');
      final = b.final;
    }
    await tx.query('update review_contest set decision = $2, decision_note = $3, previous_final = $4, decided_by = $5, decided_at = now() where review_id = $1', [r.id, b.decision, b.note, JSON.stringify(r.final), p.userId]);
    await tx.query("update review set status = 'FINAL', final = $2, version = version + 1 where id = $1", [r.id, JSON.stringify(final)]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'review.contest_decided', resourceType: 'review', resourceId: r.id, diff: { decision: b.decision, previous: r.final, final }, ...ctx(req) });
    const u = await userOf(tx, r.employee_id); if (u) await notify(tx, p.tenantId, [u], { kind: 'review.contest_decided', title: 'Decisão sobre a sua contestação', body: b.decision === 'changed' ? 'A avaliação foi alterada.' : 'A avaliação foi mantida, com fundamentação.', link: `/avaliacoes/${r.id}` });
    return { status: 'FINAL', decision: b.decision };
  });
}
