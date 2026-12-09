import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pdfLines } from '../../recruiting/pdf-text.js';
import { parseLinkedIn, ProfileIn } from '../../recruiting/linkedin.js';
import type { AppOptions } from '../app.js';
import type { Tx } from '../../db.js';
import { withoutTenant, withTenant } from '../../db.js';
import type { Principal } from '../../authz/policy.js';
import { audit, securityEvent } from '../../audit/audit.js';
import { conflict, forbidden, HttpError, notFound } from '../../errors.js';
import { secured } from '../policy.js';
import { RateLimiter } from '../ratelimit.js';
import { LinkSigner } from '../../files/links.js';
import { ingest } from '../../files/pipeline.js';
import { FieldCipher } from '../../crypto/field.js';
import { tokenHash, INVITE_TTL_DAYS } from './invitations.js';
import { CONTRACT_TYPES, selfEmployeeId, today } from '../../people/service.js';
import { parseCsv } from '../../people/csv.js';
import { startPlan } from '../../learning/service.js';
import {
  CONSENT_VERSION, STAGE_TRANSITIONS, STAGES, TERMINAL, bumpRetention, consentText, cvCategoryId, eraseExpiredCandidates,
  slugify, sourceOf, weightedScore, type Criterion, type Stage,
} from '../../recruiting/service.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const CV_MAX = 5 * 1024 * 1024;
const MIN_FILL_MS = 3_000;
const key = z.string().regex(/^[a-z0-9_]{1,30}$/);
const CriterionIn = z.object({ key, label: z.string().trim().min(2).max(80), weight: z.number().int().min(1).max(5) });
const QuestionIn = z.object({ key, label: z.string().trim().min(5).max(200) });
const JobBase = z.object({
  title: z.string().trim().min(3).max(120), orgUnitId: uuid.nullable().optional(), hiringManagerEmployeeId: uuid.nullable().optional(),
  location: z.string().trim().max(120).nullable().optional(), contractType: z.enum(CONTRACT_TYPES),
  description: z.string().trim().min(20).max(8000), requirements: z.string().trim().max(4000).nullable().optional(),
  closesOn: isoDate.nullable().optional(),
});
const JobIn = JobBase.extend({ criteria: z.array(CriterionIn).max(6).default([]), questions: z.array(QuestionIn).max(3).default([]) });
// sem valores por defeito: um campo omitido não é alterado
const JobPatch = JobBase.partial().extend({ criteria: z.array(CriterionIn).max(6).optional(), questions: z.array(QuestionIn).max(3).optional(), version: z.number().int() });
const SettingsIn = z.object({
  publicSlug: z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/, 'Use 3–50 letras minúsculas, números ou hífens.'),
  retentionDays: z.number().int().min(30).max(730),
});
const ApplyIn = z.object({
  formToken: z.string().min(20).max(600),
  fullName: z.string().trim().min(2).max(160), email: z.string().trim().toLowerCase().email().max(254),
  phone: z.string().trim().regex(/^\+[1-9][0-9]{6,14}$/, 'Use o formato internacional, ex.: +258841234567').optional().or(z.literal('').transform(() => undefined)),
  answers: z.record(key, z.string().trim().max(1000)).default({}),
  consent: z.literal(true, { message: 'É necessário aceitar o tratamento de dados para se candidatar.' }),
  src: z.string().max(20).optional(), website: z.string().max(200).optional(),
}).strict();
const StageIn = z.object({ to: z.enum(STAGES), note: z.string().trim().max(1000).optional(), reason: z.string().trim().min(3).max(300).optional(), version: z.number().int() });
const ScoreIn = z.object({
  scores: z.record(key, z.object({ score: z.number().int().min(1).max(5), evidence: z.string().trim().min(10, 'Cada nota precisa de evidência concreta (mín. 10 caracteres).').max(600) })),
  recommendation: z.enum(['advance', 'hold', 'reject']),
}).strict();
const HireIn = z.object({
  employeeNo: z.string().trim().min(1).max(30), hireDate: isoDate, jobTitle: z.string().trim().min(1).max(120).optional(),
  contractType: z.enum(CONTRACT_TYPES).optional(), orgUnitId: uuid.nullable().optional(), managerEmployeeId: uuid.nullable().optional(),
  workEmail: z.string().trim().toLowerCase().email().max(254).optional(), invite: z.boolean().default(true), version: z.number().int(),
  learningTemplateId: uuid.optional(), mentorEmployeeId: uuid.optional(), supervisorEmployeeId: uuid.optional(),
}).strict();
const ImportIn = z.object({ csv: z.string().min(1).max(1_000_000), candidatesInformed: z.literal(true, { message: 'Confirme que os candidatos foram informados do tratamento dos dados.' }) }).strict();

type Access = { all: boolean; selfEmp: string | null };

export function recruitingRoutes(app: FastifyInstance, o: AppOptions) {
  const { db, store, scanners } = o;
  const fileLinks = new LinkSigner(o.fieldKey);
  const formTokens = new LinkSigner(o.fieldKey, 2 * 60 * 60_000, 'apply-form/v1');
  const uploadTokens = new LinkSigner(o.fieldKey, 30 * 60_000, 'cv-upload/v1');
  const cipher = new FieldCipher(o.fieldKey);
  const pageLimit = new RateLimiter(120, 60_000);
  const applyLimit = new RateLimiter(5, 10 * 60_000);
  const uploadLimit = new RateLimiter(10, 10 * 60_000);
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const origin = (req: FastifyRequest) => `${req.protocol}://${req.headers.host ?? 'localhost'}`;

  async function access(tx: Tx, p: Principal): Promise<Access> {
    const all = p.grants.get('candidate.read') === 'tenant' || p.grants.has('job.manage');
    return { all, selfEmp: all ? null : await selfEmployeeId(tx, p.userId) };
  }
  const canSeeJob = (a: Access, j: Record<string, any>) => a.all || (!!a.selfEmp && j.hiring_manager_employee_id === a.selfEmp);

  async function jobOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const j = (await tx.query(`select * from job_opening where id = $1${forUpdate ? ' for update' : ''}`, [id.data])).rows[0];
    if (!j) {
      await crossTenant(req, p, 'job_opening', id.data, 'select tenant_id t from job_opening where id = $1');
      throw notFound();
    }
    if (!canSeeJob(await access(tx, p), j)) throw notFound();
    return j;
  }
  async function crossTenant(req: FastifyRequest, p: Principal, resource: string, id: string, _q: string) {
    if (resource !== 'application') return;
    const t = await withoutTenant(db, async (tx) => (await tx.query('select application_tenant_of($1) t', [id])).rows[0].t);
    if (t) await securityEvent(db, 'security.cross_tenant_attempt', { resource, id }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
  }
  async function applicationOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const a = (await tx.query(
      `select a.*, c.full_name, c.email, c.phone, c.consent_at, c.erase_after::text erase_after, j.title job_title, j.criteria, j.questions, j.hiring_manager_employee_id, j.org_unit_id, j.contract_type,
              (select full_name from app_user where id = a.linkedin_confirmed_by) linkedin_confirmer
         from application a join candidate c on c.id = a.candidate_id join job_opening j on j.id = a.job_id where a.id = $1${forUpdate ? ' for update of a' : ''}`, [id.data])).rows[0];
    if (!a) { await crossTenant(req, p, 'application', id.data, ''); throw notFound(); }
    if (!canSeeJob(await access(tx, p), a)) throw notFound();
    return a;
  }
  const event = (tx: Tx, tenantId: string, appId: string, kind: string, actorId: string | null, x: { from?: string; to?: string; note?: string } = {}) =>
    tx.query('insert into application_event (tenant_id, application_id, kind, from_stage, to_stage, note, actor_id) values ($1,$2,$3,$4,$5,$6,$7)',
      [tenantId, appId, kind, x.from ?? null, x.to ?? null, x.note ?? null, actorId]);

  const jobView = (j: Record<string, any>) => ({
    id: j.id, slug: j.slug, title: j.title, orgUnitId: j.org_unit_id, hiringManagerEmployeeId: j.hiring_manager_employee_id, location: j.location,
    contractType: j.contract_type, description: j.description, requirements: j.requirements, closesOn: j.closes_on_text ?? null,
    criteria: j.criteria, questions: j.questions, status: j.status, openedAt: j.opened_at, closedAt: j.closed_at, version: j.version, createdAt: j.created_at,
  });
  const jobSelect = `select j.*, j.closes_on::text closes_on_text from job_opening j`;

  /** Links de partilha (N1): o LinkedIn não aceita novas integrações de publicação — partilha + página própria com origem. */
  function shareLinks(req: FastifyRequest, tenantSlug: string | null, j: Record<string, any>) {
    if (!tenantSlug || j.status !== 'OPEN') return null;
    const url = (src: string) => `${origin(req)}/carreiras/${tenantSlug}/${j.slug}?src=${src}`;
    const text = `Estamos a recrutar: ${j.title}${j.location ? ' · ' + j.location : ''}. Candidate-se aqui:`;
    return {
      publicUrl: url('site'),
      linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url('linkedin'))}`,
      linkedinJobUrl: url('linkedin'),
      whatsapp: `https://wa.me/?text=${encodeURIComponent(text + ' ' + url('whatsapp'))}`,
      facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url('facebook'))}`,
      email: `mailto:?subject=${encodeURIComponent('Vaga: ' + j.title)}&body=${encodeURIComponent(text + '\n' + url('email'))}`,
      postText: `${text} ${url('linkedin')}`,
    };
  }

  // ---------------- configuração ----------------
  secured(app, db, 'GET', '/v1/recruiting/settings', { auth: 'session', permission: 'job.manage' }, async ({ tx }) => {
    const t = (await tx.query('select legal_name, public_slug, candidate_retention_days from tenant')).rows[0];
    return { publicSlug: t.public_slug, retentionDays: t.candidate_retention_days, suggestedSlug: t.public_slug ?? slugify(t.legal_name).slice(0, 50) };
  });
  secured(app, db, 'PUT', '/v1/recruiting/settings', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const b = SettingsIn.parse(req.body);
    try { await tx.query('update tenant set public_slug = $1, candidate_retention_days = $2, updated_at = now()', [b.publicSlug, b.retentionDays]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('slug_taken', 'Este endereço já está em uso. Escolha outro.'); throw e; }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'recruiting.settings_updated', resourceType: 'tenant', resourceId: p.tenantId, diff: b, ...ctx(req) });
    return b;
  });

  // ---------------- vagas ----------------
  secured(app, db, 'GET', '/v1/jobs', { auth: 'session', permission: 'candidate.read' }, async ({ p, tx }) => {
    const a = await access(tx, p);
    const slug = (await tx.query('select public_slug from tenant')).rows[0].public_slug;
    const jobs = (await tx.query(`${jobSelect} order by (j.status = 'OPEN') desc, j.created_at desc limit 300`)).rows.filter((j) => canSeeJob(a, j));
    const counts = (await tx.query(`select job_id, source, stage, count(*)::int n from application group by 1,2,3`)).rows;
    return { publicSlug: slug, items: jobs.map((j) => {
      const mine = counts.filter((c) => c.job_id === j.id);
      const bySource: Record<string, number> = {}, byStage: Record<string, number> = {};
      for (const c of mine) { bySource[c.source] = (bySource[c.source] ?? 0) + c.n; byStage[c.stage] = (byStage[c.stage] ?? 0) + c.n; }
      return { ...jobView(j), total: mine.reduce((s, c) => s + c.n, 0), bySource, byStage, publicPath: slug && j.status === 'OPEN' ? `/carreiras/${slug}/${j.slug}` : null };
    }) };
  });

  secured(app, db, 'POST', '/v1/jobs', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = JobIn.parse(req.body);
    await checkRefs(tx, b);
    let slug = slugify(b.title);
    if ((await tx.query('select 1 from job_opening where slug = $1', [slug])).rowCount) slug = `${slug.slice(0, 70)}-${randomBytes(3).toString('hex')}`;
    const j = (await tx.query(
      `insert into job_opening (tenant_id, slug, title, org_unit_id, hiring_manager_employee_id, location, contract_type, description, requirements, closes_on, criteria, questions, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning *, closes_on::text closes_on_text`,
      [p.tenantId, slug, b.title, b.orgUnitId ?? null, b.hiringManagerEmployeeId ?? null, b.location ?? null, b.contractType, b.description, b.requirements ?? null,
        b.closesOn ?? null, JSON.stringify(b.criteria), JSON.stringify(b.questions), p.userId])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'job.created', resourceType: 'job_opening', resourceId: j.id, diff: { title: b.title, criteria: b.criteria.length }, ...ctx(req) });
    return reply.code(201).send(jobView(j));
  });

  async function checkRefs(tx: Tx, b: { orgUnitId?: string | null; hiringManagerEmployeeId?: string | null; criteria?: Criterion[]; questions?: { key: string }[] }) {
    if (b.orgUnitId && !(await tx.query('select 1 from org_unit where id = $1', [b.orgUnitId])).rowCount) throw new HttpError(400, 'invalid_unit', 'Unidade inválida.');
    if (b.hiringManagerEmployeeId && !(await tx.query('select 1 from employee where id = $1', [b.hiringManagerEmployeeId])).rowCount) throw new HttpError(400, 'invalid_manager', 'Gestor inválido.');
    for (const list of [b.criteria, b.questions]) if (list && new Set(list.map((x) => x.key)).size !== list.length) throw new HttpError(400, 'duplicate_key', 'Há chaves repetidas nos critérios ou perguntas.');
  }

  secured(app, db, 'GET', '/v1/jobs/:id', { auth: 'session', permission: 'candidate.read' }, async ({ req, p, tx }) => {
    const j = await jobOr404(tx, req, p, (req.params as { id: string }).id);
    const t = (await tx.query('select public_slug, candidate_retention_days from tenant')).rows[0];
    const counts = (await tx.query('select source, stage, count(*)::int n from application where job_id = $1 group by 1,2', [j.id])).rows;
    const bySource: Record<string, number> = {}, byStage: Record<string, number> = {};
    for (const c of counts) { bySource[c.source] = (bySource[c.source] ?? 0) + c.n; byStage[c.stage] = (byStage[c.stage] ?? 0) + c.n; }
    j.closes_on_text = j.closes_on ? new Date(j.closes_on).toISOString().slice(0, 10) : null;
    return { ...jobView(j), bySource, byStage, publicSlug: t.public_slug, share: shareLinks(req, t.public_slug, j) };
  });

  secured(app, db, 'PATCH', '/v1/jobs/:id', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const j = await jobOr404(tx, req, p, (req.params as { id: string }).id, true);
    const b = JobPatch.parse(req.body);
    if (b.version !== j.version) throw conflict('stale', 'A vaga foi alterada por outra pessoa. Recarregue.');
    if (j.status === 'CLOSED') throw conflict('job_closed', 'Vaga fechada: não pode ser alterada.');
    // justiça: critérios e perguntas ficam fixos a partir do momento em que a vaga abre
    if (j.status === 'OPEN' && (b.criteria || b.questions))
      throw conflict('criteria_locked', 'Os critérios de avaliação ficam fixos depois de a vaga abrir, para todos os candidatos serem avaliados da mesma forma.');
    await checkRefs(tx, b);
    const set: [string, unknown][] = [];
    const map: Record<string, string> = { title: 'title', orgUnitId: 'org_unit_id', hiringManagerEmployeeId: 'hiring_manager_employee_id', location: 'location', contractType: 'contract_type', description: 'description', requirements: 'requirements', closesOn: 'closes_on' };
    for (const [k, col] of Object.entries(map)) if ((b as Record<string, unknown>)[k] !== undefined) set.push([col, (b as Record<string, unknown>)[k]]);
    if (b.criteria) set.push(['criteria', JSON.stringify(b.criteria)]);
    if (b.questions) set.push(['questions', JSON.stringify(b.questions)]);
    if (!set.length) return jobView(j);
    const r = (await tx.query(`update job_opening set ${set.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, version = version + 1 where id = $1 returning *, closes_on::text closes_on_text`,
      [j.id, ...set.map(([, v]) => v)])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'job.updated', resourceType: 'job_opening', resourceId: j.id, diff: { fields: set.map(([c]) => c) }, ...ctx(req) });
    return jobView(r);
  });

  secured(app, db, 'POST', '/v1/jobs/:id/open', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const j = await jobOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (j.status !== 'DRAFT') throw conflict('not_draft', 'Só vagas em rascunho podem ser abertas.');
    const crit = j.criteria as Criterion[];
    if (crit.length < 3) throw new HttpError(422, 'criteria_required', 'Defina 3 a 6 critérios de avaliação antes de abrir a vaga ("Como vamos avaliar").');
    if (!(await tx.query('select public_slug from tenant')).rows[0].public_slug) throw new HttpError(422, 'public_slug_required', 'Defina primeiro o endereço público de carreiras da organização.');
    const r = (await tx.query("update job_opening set status = 'OPEN', opened_at = now(), version = version + 1 where id = $1 returning *, closes_on::text closes_on_text", [j.id])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'job.opened', resourceType: 'job_opening', resourceId: j.id, diff: { criteria: crit.map((c) => c.key) }, ...ctx(req) });
    return jobView(r);
  });

  secured(app, db, 'POST', '/v1/jobs/:id/close', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const j = await jobOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (j.status !== 'OPEN') throw conflict('not_open', 'Só vagas abertas podem ser fechadas.');
    const r = (await tx.query("update job_opening set status = 'CLOSED', closed_at = now(), version = version + 1 where id = $1 returning *, closes_on::text closes_on_text", [j.id])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'job.closed', resourceType: 'job_opening', resourceId: j.id, ...ctx(req) });
    return jobView(r);
  });

  // ---------------- candidaturas ----------------
  secured(app, db, 'GET', '/v1/jobs/:id/applications', { auth: 'session', permission: 'candidate.read' }, async ({ req, p, tx }) => {
    const j = await jobOr404(tx, req, p, (req.params as { id: string }).id);
    const rows = (await tx.query(
      `select a.id, a.stage, a.source, a.created_at, a.version, a.cv_document_id is not null has_cv, a.linkedin_status li, a.linkedin_confirmed_at is not null li_ok, c.full_name,
              (select count(*)::int from scorecard s where s.application_id = a.id) scorecards,
              (select round(avg(s.weighted), 2)::float from scorecard s where s.application_id = a.id) avg_score,
              exists (select 1 from scorecard s where s.application_id = a.id and s.reviewer_id = $2) scored_by_me
         from application a join candidate c on c.id = a.candidate_id where a.job_id = $1 order by a.created_at desc limit 1000`, [j.id, p.userId])).rows;
    // avaliação independente: a média dos outros só aparece a quem já avaliou (ou ao RH)
    const all = p.grants.has('job.manage');
    return { items: rows.map((r) => ({ id: r.id, fullName: r.full_name, stage: r.stage, source: r.source, hasCv: r.has_cv, linkedin: r.li ? (r.li_ok ? 'confirmed' : r.li === 'PARSED' ? 'parsed' : 'attached') : null, createdAt: r.created_at, version: r.version,
      scorecards: r.scorecards, scoredByMe: r.scored_by_me, avgScore: all || r.scored_by_me ? r.avg_score : null })) };
  });

  secured(app, db, 'GET', '/v1/applications/:id', { auth: 'session', permission: 'candidate.read' }, async ({ req, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id);
    const events = (await tx.query(
      `select e.kind, e.from_stage, e.to_stage, e.note, e.created_at, u.full_name actor from application_event e left join app_user u on u.id = e.actor_id
        where e.application_id = $1 order by e.id`, [a.id])).rows;
    const cards = (await tx.query(
      `select s.reviewer_id, u.full_name reviewer, s.scores, s.recommendation, s.weighted::float weighted, s.updated_at from scorecard s join app_user u on u.id = s.reviewer_id where s.application_id = $1 order by s.created_at`, [a.id])).rows;
    const mine = cards.find((c) => c.reviewer_id === p.userId) ?? null;
    const showOthers = p.grants.has('job.manage') || !!mine;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.viewed', resourceType: 'application', resourceId: a.id, ...ctx(req) });
    return {
      id: a.id, jobId: a.job_id, jobTitle: a.job_title, stage: a.stage, source: a.source, version: a.version, createdAt: a.created_at,
      candidate: { id: a.candidate_id, fullName: a.full_name, email: a.email, phone: a.phone, consentAt: a.consent_at, eraseAfter: a.erase_after },
      answers: (a.questions as { key: string; label: string }[]).map((q) => ({ key: q.key, label: q.label, answer: a.answers[q.key] ?? '' })),
      hasCv: !!a.cv_document_id,
      linkedin: a.linkedin_document_id ? { status: a.linkedin_status, profile: a.linkedin_profile, confirmedAt: a.linkedin_confirmed_at, confirmedBy: a.linkedin_confirmer ?? null } : null,
      rejectionReason: a.rejection_reason, hiredEmployeeId: a.hired_employee_id,
      criteria: a.criteria, allowed: STAGE_TRANSITIONS[a.stage as Stage],
      events: events.map((e) => ({ kind: e.kind, from: e.from_stage, to: e.to_stage, note: e.note, at: e.created_at, actor: e.actor ?? 'Candidato' })),
      myScorecard: mine && { scores: mine.scores, recommendation: mine.recommendation, weighted: mine.weighted },
      scorecards: showOthers ? cards.map((c) => ({ reviewer: c.reviewer, scores: c.scores, recommendation: c.recommendation, weighted: c.weighted, at: c.updated_at })) : null,
    };
  });

  secured(app, db, 'POST', '/v1/applications/:id/stage', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id, true);
    const b = StageIn.parse(req.body);
    if (b.version !== a.version) throw conflict('stale', 'A candidatura foi alterada por outra pessoa. Recarregue.');
    if (!STAGE_TRANSITIONS[a.stage as Stage].includes(b.to)) throw conflict('invalid_transition', 'Mudança de fase não permitida.');
    if (b.to === 'REJECTED' && !b.reason) throw new HttpError(422, 'reason_required', 'Indique o motivo (fica no registo; não é enviado ao candidato).');
    // justiça: só se passa à entrevista/proposta com pelo menos um scorecard fundamentado
    if ((b.to === 'INTERVIEW' || b.to === 'OFFER') && !(await tx.query('select 1 from scorecard where application_id = $1', [a.id])).rowCount)
      throw new HttpError(422, 'scorecard_required', 'Registe pelo menos um scorecard (com evidência) antes de avançar o candidato.');
    const r = (await tx.query('update application set stage = $2, rejection_reason = coalesce($3, rejection_reason), version = version + 1 where id = $1 returning version', [a.id, b.to, b.reason ?? null])).rows[0];
    await event(tx, p.tenantId, a.id, 'stage', p.userId, { from: a.stage, to: b.to, note: b.note ?? b.reason });
    if (TERMINAL.has(b.to)) await bumpRetention(tx, a.candidate_id);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.stage_changed', resourceType: 'application', resourceId: a.id, diff: { from: a.stage, to: b.to }, ...ctx(req) });
    return { id: a.id, stage: b.to, version: r.version };
  });

  secured(app, db, 'POST', '/v1/applications/:id/notes', { auth: 'session', permission: 'candidate.read' }, async ({ req, reply, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id);
    const { note } = z.object({ note: z.string().trim().min(2).max(1000) }).strict().parse(req.body);
    await event(tx, p.tenantId, a.id, 'note', p.userId, { note });
    return reply.code(201).send({ ok: true });
  });

  secured(app, db, 'PUT', '/v1/applications/:id/scorecard', { auth: 'session', permission: 'candidate.read' }, async ({ req, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id);
    if (TERMINAL.has(a.stage)) throw conflict('application_closed', 'Esta candidatura já está decidida.');
    const b = ScoreIn.parse(req.body);
    const crit = a.criteria as Criterion[];
    const missing = crit.filter((c) => !b.scores[c.key]).map((c) => c.label);
    if (missing.length) throw new HttpError(422, 'criteria_missing', `Avalie todos os critérios da vaga: ${missing.join(', ')}.`);
    const extra = Object.keys(b.scores).filter((k) => !crit.some((c) => c.key === k));
    if (extra.length) throw new HttpError(422, 'unknown_criteria', 'Só pode avaliar os critérios definidos na vaga.');
    const w = weightedScore(crit, b.scores);
    await tx.query(
      `insert into scorecard (tenant_id, application_id, reviewer_id, scores, recommendation, weighted) values ($1,$2,$3,$4,$5,$6)
       on conflict (application_id, reviewer_id) do update set scores = excluded.scores, recommendation = excluded.recommendation, weighted = excluded.weighted, updated_at = now()`,
      [p.tenantId, a.id, p.userId, JSON.stringify(b.scores), b.recommendation, w]);
    await event(tx, p.tenantId, a.id, 'scorecard', p.userId, { note: `Scorecard: ${w.toFixed(2)} / 5 (${b.recommendation})` });
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.scored', resourceType: 'application', resourceId: a.id, diff: { weighted: w, recommendation: b.recommendation }, ...ctx(req) });
    return { weighted: w, recommendation: b.recommendation };
  });

  /** E7: o RH revê o resumo extraído do PDF do LinkedIn (pode corrigir) e confirma. Nada é pontuado automaticamente. */
  secured(app, db, 'PUT', '/v1/applications/:id/linkedin', { auth: 'session', permission: 'job.manage' }, async ({ req, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id, true);
    const b = z.object({ profile: ProfileIn, version: z.number().int() }).strict().parse(req.body);
    if (b.version !== a.version) throw conflict('stale', 'A candidatura foi alterada por outra pessoa. Recarregue.');
    if (a.linkedin_status !== 'PARSED') throw conflict('linkedin_not_parsed', 'Não há resumo do LinkedIn para confirmar.');
    const r = (await tx.query(
      'update application set linkedin_profile = $2, linkedin_confirmed_at = now(), linkedin_confirmed_by = $3, version = version + 1 where id = $1 returning version',
      [a.id, JSON.stringify(b.profile), p.userId])).rows[0];
    await event(tx, p.tenantId, a.id, 'linkedin', p.userId, { note: 'Resumo do LinkedIn confirmado' });
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.linkedin_confirmed', resourceType: 'application', resourceId: a.id, ...ctx(req) });
    return { version: r.version };
  });

  secured(app, db, 'POST', '/v1/applications/:id/linkedin-link', { auth: 'session', permission: 'candidate.read' }, async ({ req, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id);
    if (!a.linkedin_document_id) throw notFound();
    const d = (await tx.query('select status from document where id = $1', [a.linkedin_document_id])).rows[0];
    if (d?.status !== 'AVAILABLE') throw conflict('not_available', 'O PDF não está disponível.');
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.linkedin_link_issued', resourceType: 'application', resourceId: a.id, ...ctx(req) });
    return { url: `/v1/files/${fileLinks.sign({ d: a.linkedin_document_id, t: p.tenantId, u: p.userId, disp: 'attachment' })}`, expiresInSeconds: fileLinks.ttlMs / 1000 };
  });

  secured(app, db, 'POST', '/v1/applications/:id/cv-link', { auth: 'session', permission: 'candidate.read' }, async ({ req, p, tx }) => {
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id);
    if (!a.cv_document_id) throw notFound();
    const d = (await tx.query('select status from document where id = $1', [a.cv_document_id])).rows[0];
    if (d?.status !== 'AVAILABLE') throw conflict('not_available', 'O CV não está disponível.');
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.cv_link_issued', resourceType: 'application', resourceId: a.id, ...ctx(req) });
    return { url: `/v1/files/${fileLinks.sign({ d: a.cv_document_id, t: p.tenantId, u: p.userId, disp: 'attachment' })}`, expiresInSeconds: fileLinks.ttlMs / 1000 };
  });

  /** Contratar: cria a ficha (rascunho/activa), regista o vínculo e, se possível, o convite de acesso. */
  secured(app, db, 'POST', '/v1/applications/:id/hire', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    if (!p.grants.has('employee.manage')) throw forbidden();
    const a = await applicationOr404(tx, req, p, (req.params as { id: string }).id, true);
    const b = HireIn.parse(req.body);
    if (b.version !== a.version) throw conflict('stale', 'A candidatura foi alterada por outra pessoa. Recarregue.');
    if (a.stage !== 'OFFER') throw conflict('not_offer', 'Só é possível contratar a partir da fase "Proposta".');
    const workEmail = b.workEmail ?? a.email;
    let empId: string;
    try {
      empId = (await tx.query(
        `insert into employee (tenant_id, employee_no, full_name, work_email, phone, status, hire_date) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [p.tenantId, b.employeeNo, a.full_name, workEmail, a.phone, b.hireDate <= today() ? 'ACTIVE' : 'DRAFT', b.hireDate])).rows[0].id;
    } catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('duplicate', 'Já existe um colaborador com este número ou email.'); throw e; }
    await tx.query(
      `insert into employment_record (tenant_id, employee_id, org_unit_id, job_title, manager_employee_id, contract_type, effective_from, reason, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,'Admissão (recrutamento)',$8)`,
      [p.tenantId, empId, b.orgUnitId ?? a.org_unit_id ?? null, b.jobTitle ?? a.job_title, b.managerEmployeeId ?? a.hiring_manager_employee_id ?? null, b.contractType ?? a.contract_type, b.hireDate, p.userId]);
    let invitationId: string | null = null;
    if (b.invite && p.grants.has('users.manage')) {
      const token = randomBytes(32).toString('base64url');
      try {
        invitationId = (await tx.query(
          `insert into invitation (tenant_id, email, full_name, role_keys, employee_id, token_hash, token_enc, expires_at, invited_by, idempotency_key)
           values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(days => $8), $9, $10) returning id`,
          [p.tenantId, workEmail, a.full_name, ['employee'], empId, tokenHash(token), cipher.encrypt(token, p.tenantId, 'invitation.token'), INVITE_TTL_DAYS, p.userId, 'hire:' + a.id])).rows[0].id;
        await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'invitation.sent', resourceType: 'invitation', resourceId: invitationId!, diff: { roles: ['employee'], employeeId: empId }, ...ctx(req) });
      } catch (e) { if ((e as { code?: string }).code !== '23505') throw e; }
    }
    // plano de integração "Dia 1" (opcional): começa na data de admissão, supervisor = chefia
    let planId: string | null = null;
    if (b.learningTemplateId) {
      if (!p.grants.has('learning.manage')) throw forbidden();
      try { planId = await startPlan(tx, { tenantId: p.tenantId, userId: p.userId, employeeId: empId, templateId: b.learningTemplateId, supervisorEmployeeId: b.supervisorEmployeeId ?? b.managerEmployeeId ?? a.hiring_manager_employee_id ?? null, mentorEmployeeId: b.mentorEmployeeId ?? null, startDate: b.hireDate }); }
      catch (e) { const c = (e as { code?: string }).code; if (c === '23514') throw new HttpError(422, 'invalid_people', 'Supervisor e mentor têm de ser pessoas diferentes.'); if (c && /^[a-z_]+$/.test(c)) throw new HttpError(422, c, (e as Error).message); throw e; }
      await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.plan_started', resourceType: 'learning_plan', resourceId: planId, diff: { employeeId: empId, templateId: b.learningTemplateId }, ...ctx(req) });
    }
    const r = (await tx.query("update application set stage = 'HIRED', hired_employee_id = $2, version = version + 1 where id = $1 returning version", [a.id, empId])).rows[0];
    await event(tx, p.tenantId, a.id, 'stage', p.userId, { from: 'OFFER', to: 'HIRED' });
    await bumpRetention(tx, a.candidate_id);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'employee.created', resourceType: 'employee', resourceId: empId, diff: { employeeNo: b.employeeNo, fromApplication: a.id }, ...ctx(req) });
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'application.hired', resourceType: 'application', resourceId: a.id, diff: { employeeId: empId, invitationId }, ...ctx(req) });
    return { employeeId: empId, invitationId, planId, inviteSkipped: b.invite && !invitationId, version: r.version };
  });

  /** Pedido do titular: eliminar já o candidato (e CV). Só se não houver processo em curso. */
  secured(app, db, 'POST', '/v1/candidates/:id/erase', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    if (!(await tx.query('select 1 from candidate where id = $1', [id.data])).rowCount) throw notFound();
    if ((await tx.query("select 1 from application where candidate_id = $1 and stage = 'OFFER'", [id.data])).rowCount)
      throw conflict('offer_in_progress', 'Há uma proposta em curso: feche-a antes de eliminar.');
    const r = await eraseExpiredCandidates(tx, [id.data]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'candidate.erased_on_request', resourceType: 'candidate', resourceId: id.data, diff: r, ...ctx(req) });
    return r;
  });

  /** N2: importar CSV exportado (LinkedIn Recruiter, folha de cálculo). Colunas: nome, email, telefone. */
  secured(app, db, 'POST', '/v1/jobs/:id/candidate-imports', { auth: 'session', permission: 'job.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const j = await jobOr404(tx, req, p, (req.params as { id: string }).id);
    if (j.status === 'CLOSED') throw conflict('job_closed', 'Vaga fechada.');
    const b = ImportIn.parse(req.body);
    const rows = parseCsv(b.csv);
    const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
    const col = (names: string[]) => head.findIndex((h) => names.includes(h));
    const iName = col(['nome', 'nome_completo', 'name', 'full name', 'first name']), iLast = col(['last name', 'apelido']), iEmail = col(['email', 'e-mail', 'email address']), iPhone = col(['telefone', 'phone', 'phone number']);
    if (iName < 0 || iEmail < 0) throw new HttpError(422, 'invalid_headers', 'O ficheiro precisa das colunas "nome" e "email".');
    if (rows.length > 501) throw new HttpError(422, 'too_many_rows', 'Máximo 500 candidatos por importação.');
    const days = (await tx.query('select candidate_retention_days d from tenant')).rows[0].d;
    let created = 0, duplicates = 0; const errors: { line: number; message: string }[] = [];
    for (const [i, r] of rows.slice(1).entries()) {
      const name = [r[iName], iLast >= 0 ? r[iLast] : ''].filter(Boolean).join(' ').trim();
      const em = z.string().trim().toLowerCase().email().max(254).safeParse(r[iEmail]);
      const ph = iPhone >= 0 && r[iPhone] ? r[iPhone]!.replace(/[\s-]/g, '') : null;
      if (name.length < 2 || !em.success) { errors.push({ line: i + 2, message: 'Nome ou email inválido.' }); continue; }
      const cand = (await tx.query(
        `insert into candidate (tenant_id, full_name, email, phone, consent_at, consent_text_version, erase_after) values ($1,$2,$3,$4, now(), 'import-informado', current_date + $5::int)
         on conflict (tenant_id, email) do update set erase_after = greatest(candidate.erase_after, excluded.erase_after) returning id`,
        [p.tenantId, name.slice(0, 160), em.data, ph && /^\+[1-9][0-9]{6,14}$/.test(ph) ? ph : null, days])).rows[0].id;
      const ins = (await tx.query(`insert into application (tenant_id, job_id, candidate_id, source) values ($1,$2,$3,'import') on conflict (job_id, candidate_id) do nothing returning id`, [p.tenantId, j.id, cand])).rows[0];
      if (!ins) { duplicates++; continue; }
      await event(tx, p.tenantId, ins.id, 'received', p.userId, { to: 'RECEIVED', note: 'Importado de ficheiro' });
      created++;
    }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'candidates.imported', resourceType: 'job_opening', resourceId: j.id, diff: { created, duplicates, errors: errors.length }, ...ctx(req) });
    return { created, duplicates, errors };
  });

  // ---------------- público (sem sessão) ----------------
  const pub = { config: { policy: { auth: 'public' as const } } };
  const tenantBySlug = async (slug: string) => {
    if (!/^[a-z0-9-]{3,50}$/.test(slug)) return null;
    return withoutTenant(db, async (tx) => (await tx.query('select public_job_tenant($1) t', [slug])).rows[0].t as string | null);
  };
  const limitOr429 = (l: RateLimiter, k: string) => { if (!l.take(k)) throw new HttpError(429, 'rate_limited', 'Demasiados pedidos. Tente novamente dentro de alguns minutos.'); };
  const openJobWhere = "status = 'OPEN' and (closes_on is null or closes_on >= current_date)";

  app.get('/v1/public/jobs/:tenantSlug', pub, async (req) => {
    limitOr429(pageLimit, req.ip);
    const t = await tenantBySlug((req.params as { tenantSlug: string }).tenantSlug); if (!t) throw notFound();
    return withTenant(db, t, async (tx) => {
      const org = (await tx.query('select legal_name from tenant')).rows[0].legal_name;
      const jobs = (await tx.query(`select slug, title, location, contract_type, closes_on::text closes_on from job_opening where ${openJobWhere} order by opened_at desc limit 100`)).rows;
      return { organization: org, jobs: jobs.map((j) => ({ slug: j.slug, title: j.title, location: j.location, contractType: j.contract_type, closesOn: j.closes_on })) };
    });
  });

  app.get('/v1/public/jobs/:tenantSlug/:jobSlug', pub, async (req) => {
    limitOr429(pageLimit, req.ip);
    const { tenantSlug, jobSlug } = req.params as { tenantSlug: string; jobSlug: string };
    const t = await tenantBySlug(tenantSlug); if (!t) throw notFound();
    return withTenant(db, t, async (tx) => {
      const org = (await tx.query('select legal_name, candidate_retention_days d from tenant')).rows[0];
      const j = (await tx.query(`select id, title, location, contract_type, description, requirements, questions, closes_on::text closes_on from job_opening where slug = $1 and ${openJobWhere}`, [jobSlug])).rows[0];
      if (!j) throw notFound();
      return {
        organization: org.legal_name, title: j.title, location: j.location, contractType: j.contract_type, description: j.description, requirements: j.requirements,
        closesOn: j.closes_on, questions: j.questions, retentionDays: org.d, consentText: consentText(org.legal_name, org.d), consentVersion: CONSENT_VERSION,
        cv: { required: false, maxBytes: CV_MAX, accept: ['pdf', 'docx'] },
        formToken: formTokens.sign({ d: j.id, t, u: 'form', disp: 'attachment' }),
      };
    });
  });

  /** Resposta idêntica para envio novo, repetido ou suspeito (sem enumeração de candidatos). */
  const RECEIVED = (uploadToken: string, linkedinUploadToken: string) => ({ status: 'received', message: 'Candidatura recebida. Obrigado! Se o seu perfil avançar, a organização contacta-o(a) pelos dados indicados.', uploadToken, linkedinUploadToken });
  const decoy = () => uploadTokens.sign({ d: '00000000-0000-0000-0000-000000000000', t: '00000000-0000-0000-0000-000000000000', u: 'decoy', disp: 'attachment' });

  app.post('/v1/public/jobs/:tenantSlug/:jobSlug/apply', pub, async (req, reply) => {
    limitOr429(applyLimit, req.ip);
    const { tenantSlug, jobSlug } = req.params as { tenantSlug: string; jobSlug: string };
    const b = ApplyIn.parse(req.body);
    const t = await tenantBySlug(tenantSlug); if (!t) throw notFound();
    const f = formTokens.verify(b.formToken);
    if (!f || f.t !== t || f.u !== 'form') throw new HttpError(400, 'form_expired', 'O formulário expirou. Recarregue a página e tente de novo.');
    const issuedAt = f.e - formTokens.ttlMs;
    // honeypot preenchido ou envio em menos de 3 s: robô provável — mesma resposta, nada gravado
    if (b.website || Date.now() - issuedAt < MIN_FILL_MS) {
      await securityEvent(db, 'security.apply_bot_suspected', { reason: b.website ? 'honeypot' : 'too_fast' }, { tenantId: t, userId: null, ...ctx(req) });
      return reply.code(202).send(RECEIVED(decoy(), decoy()));
    }
    const out = await withTenant(db, t, async (tx) => {
      const j = (await tx.query(`select id, questions from job_opening where id = $1 and slug = $2 and ${openJobWhere}`, [f.d, jobSlug])).rows[0];
      if (!j) throw notFound();
      const keys = new Set((j.questions as { key: string }[]).map((q) => q.key));
      const answers = Object.fromEntries(Object.entries(b.answers).filter(([k]) => keys.has(k)));
      const days = (await tx.query('select candidate_retention_days d from tenant')).rows[0].d;
      const cand = (await tx.query(
        `insert into candidate (tenant_id, full_name, email, phone, consent_at, consent_text_version, erase_after) values ($1,$2,$3,$4, now(), $5, current_date + $6::int)
         on conflict (tenant_id, email) do update set consent_at = now(), consent_text_version = excluded.consent_text_version,
           erase_after = greatest(candidate.erase_after, excluded.erase_after) returning id`,
        [t, b.fullName, b.email, b.phone ?? null, CONSENT_VERSION, days])).rows[0].id;
      const ins = (await tx.query(`insert into application (tenant_id, job_id, candidate_id, source, answers) values ($1,$2,$3,$4,$5) on conflict (job_id, candidate_id) do nothing returning id`,
        [t, j.id, cand, sourceOf(b.src), JSON.stringify(answers)])).rows[0];
      if (!ins) return null; // repetida: não altera nada
      await event(tx, t, ins.id, 'received', null, { to: 'RECEIVED' });
      await audit(tx, { tenantId: t, actorId: null, action: 'application.received', resourceType: 'application', resourceId: ins.id, diff: { jobId: j.id, source: sourceOf(b.src) }, ...ctx(req) });
      return ins.id as string;
    });
    return reply.code(202).send(out ? RECEIVED(uploadTokens.sign({ d: out, t, u: 'cv', disp: 'attachment' }), uploadTokens.sign({ d: out, t, u: 'linkedin', disp: 'attachment' })) : RECEIVED(decoy(), decoy()));
  });

  /** Envio do CV (passo 2): corpo binário, ≤ 5 MB, mesmo pipeline dos documentos (quarentena, assinatura, antivírus). */
  app.post('/v1/public/uploads/:token', { ...pub, bodyLimit: CV_MAX }, async (req, reply) => {
    limitOr429(uploadLimit, req.ip);
    const c = uploadTokens.verify((req.params as { token: string }).token);
    if (!c) throw new HttpError(400, 'upload_expired', 'O prazo para enviar o CV terminou. Envie a candidatura de novo.');
    const isLi = c.u === 'linkedin';
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'file_required', isLi ? 'Envie o PDF do perfil LinkedIn.' : 'Envie o ficheiro do CV (PDF ou DOCX).');
    const fileName = String(req.headers['x-file-name'] ?? (isLi ? 'perfil-linkedin.pdf' : 'cv.pdf')).slice(0, 120);
    if (isLi ? !/\.pdf$/i.test(fileName) : !/\.(pdf|docx)$/i.test(fileName)) throw new HttpError(422, 'file_rejected', isLi ? 'O perfil LinkedIn tem de ser o PDF exportado do LinkedIn.' : 'Aceitamos apenas CV em PDF ou DOCX.');
    if (c.u === 'decoy') return reply.code(202).send({ status: 'received' });
    const data = req.body as Buffer;
    const r = await withTenant(db, c.t, async (tx) => {
      const a = (await tx.query('select id, candidate_id, cv_document_id, linkedin_document_id from application where id = $1 for update', [c.d])).rows[0];
      if (!a) throw notFound();
      if (isLi ? a.linkedin_document_id : a.cv_document_id) throw conflict(isLi ? 'linkedin_already_sent' : 'cv_already_sent', isLi ? 'O perfil LinkedIn desta candidatura já foi recebido.' : 'O CV desta candidatura já foi recebido.');
      // o mesmo PDF como CV e perfil: reutiliza o documento (o pipeline recusaria o duplicado)
      const sha = createHash('sha256').update(data).digest('hex');
      const other = isLi ? a.cv_document_id : a.linkedin_document_id;
      const same = other ? (await tx.query("select id from document where id = $1 and sha256 = $2 and status = 'AVAILABLE'", [other, sha])).rows[0] : null;
      const res: { id: string; status: string; reason?: string; sha256?: string } = same ? { id: same.id, status: 'AVAILABLE', sha256: sha }
        : await ingest(tx, store, scanners, { tenantId: c.t, employeeId: null, categoryId: await cvCategoryId(tx, c.t), fileName, data, expiresOn: null, published: false, uploadedBy: a.candidate_id });
      if (res.status === 'AVAILABLE') {
        if (isLi) {
          const lines = pdfLines(data), profile = lines ? parseLinkedIn(lines) : null;
          await tx.query('update application set linkedin_document_id = $2, linkedin_status = $3, linkedin_profile = $4 where id = $1',
            [a.id, res.id, profile ? 'PARSED' : 'UNRECOGNIZED', profile ? JSON.stringify(profile) : null]);
          await event(tx, c.t, a.id, 'linkedin', null, { note: profile ? 'Perfil LinkedIn recebido e lido (por confirmar pelo RH)' : 'Perfil LinkedIn recebido (formato não reconhecido; fica como anexo)' });
        } else {
          await tx.query('update application set cv_document_id = $2 where id = $1', [a.id, res.id]);
          await event(tx, c.t, a.id, 'cv', null, { note: 'CV recebido' });
        }
      }
      const what = isLi ? 'linkedin' : 'cv';
      await audit(tx, { tenantId: c.t, actorId: null, action: res.status === 'AVAILABLE' ? `application.${what}_received` : `application.${what}_rejected`, resourceType: 'application', resourceId: a.id, diff: res.status === 'AVAILABLE' ? { sha256: res.sha256 } : { reason: res.reason }, ...ctx(req) });
      return res;
    });
    if (r.status !== 'AVAILABLE') return reply.code(422).send({ error: 'file_rejected', message: r.reason });
    return reply.code(202).send({ status: 'received' });
  });
}
