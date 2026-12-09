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
  PHASES, TemplateBody, autoGrade, finalScore, maybeComplete, planState, quizForEmployee, startPlan, type Phase, type Task,
} from '../../learning/service.js';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const TemplateIn = z.object({ name: z.string().trim().min(3).max(120), description: z.string().trim().max(1000).optional(), body: TemplateBody }).strict();
const PlanIn = z.object({ employeeId: uuid, templateId: uuid, supervisorEmployeeId: uuid.optional(), mentorEmployeeId: uuid.nullable().optional(), startDate: isoDate }).strict();
const SubmitIn = z.object({ evidence: z.string().trim().max(2000).optional() }).strict();
const ReviewIn = z.object({ decision: z.enum(['confirm', 'revision']), note: z.string().trim().max(1000).optional() }).strict();
const AttemptIn = z.object({ answers: z.record(z.string(), z.union([z.number().int(), z.string().max(2000)])) }).strict();
const GradeIn = z.object({ points: z.record(z.string(), z.union([z.literal(0), z.literal(0.5), z.literal(1)])), note: z.string().trim().max(1000).optional() }).strict();
const CheckinIn = z.object({ milestone: z.enum(Object.keys(PHASES) as [Phase, ...Phase[]]), comment: z.string().trim().min(5).max(2000), nextSteps: z.string().trim().max(1000).optional() }).strict();

type Role = { self: boolean; supervisor: boolean; mentor: boolean; hr: boolean };

export function learningRoutes(app: FastifyInstance, o: AppOptions) {
  const { db } = o;
  const ctx = (req: FastifyRequest) => ({ ip: req.ip, requestId: req.id });
  const pgErr = (e: unknown) => {
    const c = (e as { code?: string }).code;
    if (c === '23505') return conflict('plan_exists', 'Este colaborador já tem um plano de integração activo.');
    if (c === '23514') return new HttpError(422, 'invalid_people', 'Supervisor, mentor e colaborador têm de ser pessoas diferentes.');
    if (c === 'invalid_template' || c === 'supervisor_required' || c === 'invalid_people') return new HttpError(422, c, (e as Error).message);
    return e;
  };

  async function planOr404(tx: Tx, req: FastifyRequest, p: Principal, raw: string, forUpdate = false) {
    const id = uuid.safeParse(raw); if (!id.success) throw notFound();
    const plan = (await tx.query(`select lp.*, lp.start_date::text start_date from learning_plan lp where id = $1${forUpdate ? ' for update' : ''}`, [id.data])).rows[0];
    if (!plan) {
      const t = await withoutTenant(db, async (x) => (await x.query('select learning_plan_tenant_of($1) t', [id.data])).rows[0].t);
      if (t) await securityEvent(db, 'security.cross_tenant_attempt', { resource: 'learning_plan', id: id.data }, { tenantId: p.tenantId, userId: p.userId, ...ctx(req) });
      throw notFound();
    }
    const self = await selfEmployeeId(tx, p.userId);
    const role: Role = { self: !!self && plan.employee_id === self, supervisor: !!self && plan.supervisor_employee_id === self, mentor: !!self && plan.mentor_employee_id === self, hr: p.grants.has('learning.manage') };
    if (!role.self && !role.supervisor && !role.mentor && !role.hr) throw notFound();
    return { plan, role };
  }
  const taskOf = (plan: Record<string, any>, raw: string): Task => {
    const t = (plan.snapshot.tasks as Task[]).find((x) => x.key === raw); if (!t) throw notFound(); return t;
  };
  const userOfEmployee = async (tx: Tx, empId: string) => (await tx.query('select user_id from employee where id = $1', [empId])).rows[0]?.user_id as string | null;

  /** Vista do plano adaptada a quem pede: o colaborador nunca vê respostas certas nem grelhas. */
  async function view(tx: Tx, plan: Record<string, any>, role: Role) {
    const s = await planState(tx, plan);
    const names = (await tx.query('select id, full_name from employee where id = any($1)', [[plan.employee_id, plan.supervisor_employee_id, plan.mentor_employee_id].filter(Boolean)])).rows;
    const nm = (id: string | null) => names.find((n) => n.id === id)?.full_name ?? null;
    const reviewer = role.supervisor || role.hr;
    const checkins = (await tx.query(`select c.milestone, c.comment, c.next_steps, c.created_at, u.full_name author from learning_checkin c join app_user u on u.id = c.author_id where c.plan_id = $1 order by c.created_at`, [plan.id])).rows;
    return {
      id: plan.id, status: plan.status, startDate: s.start, version: plan.version, completedAt: plan.completed_at,
      employee: { id: plan.employee_id, fullName: nm(plan.employee_id) },
      supervisor: { id: plan.supervisor_employee_id, fullName: nm(plan.supervisor_employee_id) },
      mentor: plan.mentor_employee_id ? { id: plan.mentor_employee_id, fullName: nm(plan.mentor_employee_id) } : null,
      progress: { done: s.done, total: s.total, pct: s.pct }, phases: s.phases, currentPhase: s.current,
      viewer: role,
      tasks: s.items.map(({ t, row, attempts, done, due }) => ({
        key: t.key, phase: t.phase, title: t.title, content: t.content, doneCriterion: t.doneCriterion, requiresEvidence: t.requiresEvidence, kind: t.kind, due, done,
        status: t.kind === 'quiz' ? (done ? 'PASSED' : attempts.some((a) => a.status === 'PENDING_REVIEW') ? 'PENDING_REVIEW' : attempts.length >= (t.quiz?.maxAttempts ?? 0) ? 'FAILED' : 'TODO') : row?.status ?? 'TODO',
        evidence: row?.evidence ?? null, reviewNote: row?.review_note ?? null, reviewedAt: row?.reviewed_at ?? null,
        quiz: t.kind === 'quiz' ? (reviewer ? t.quiz : quizForEmployee(t)) : undefined,
        attempts: attempts.map((a) => ({ id: a.id, attempt: a.attempt, status: a.status, scorePct: a.score_pct === null ? null : Number(a.score_pct), passed: a.passed, gradeNote: a.grade_note, createdAt: a.created_at,
          ...(reviewer ? { answers: a.answers, points: a.points } : {}) })),
      })),
      checkins: checkins.map((c) => ({ milestone: c.milestone, comment: c.comment, nextSteps: c.next_steps, author: c.author, at: c.created_at })),
    };
  }

  // ---------------- modelos ----------------
  secured(app, db, 'GET', '/v1/learning-templates', { auth: 'session', permission: 'learning.manage' }, async ({ tx }) => ({
    items: (await tx.query("select id, name, description, active, version, created_at, jsonb_array_length(body->'tasks') tasks from learning_template order by created_at desc")).rows
      .map((r) => ({ id: r.id, name: r.name, description: r.description, active: r.active, tasks: r.tasks, version: r.version, createdAt: r.created_at })),
  }));
  secured(app, db, 'GET', '/v1/learning-templates/:id', { auth: 'session', permission: 'learning.manage' }, async ({ req, tx }) => {
    const id = uuid.safeParse((req.params as { id: string }).id); if (!id.success) throw notFound();
    const r = (await tx.query('select * from learning_template where id = $1', [id.data])).rows[0]; if (!r) throw notFound();
    return { id: r.id, name: r.name, description: r.description, body: r.body, active: r.active, version: r.version };
  });
  secured(app, db, 'POST', '/v1/learning-templates', { auth: 'session', permission: 'learning.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = TemplateIn.parse(req.body);
    const id = (await tx.query('insert into learning_template (tenant_id, name, description, body, created_by) values ($1,$2,$3,$4,$5) returning id',
      [p.tenantId, b.name, b.description ?? null, JSON.stringify(b.body), p.userId])).rows[0].id;
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.template_created', resourceType: 'learning_template', resourceId: id, diff: { tasks: b.body.tasks.length }, ...ctx(req) });
    return reply.code(201).send({ id });
  });

  // ---------------- planos ----------------
  secured(app, db, 'POST', '/v1/learning-plans', { auth: 'session', permission: 'learning.manage', mfa: 'required' }, async ({ req, reply, p, tx }) => {
    const b = PlanIn.parse(req.body);
    if (!(await tx.query('select 1 from employee where id = $1', [b.employeeId])).rowCount) throw new HttpError(400, 'invalid_employee', 'Colaborador inválido.');
    let id: string;
    try { id = await startPlan(tx, { tenantId: p.tenantId, userId: p.userId, ...b }); } catch (e) { throw pgErr(e); }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.plan_started', resourceType: 'learning_plan', resourceId: id, diff: { employeeId: b.employeeId, templateId: b.templateId }, ...ctx(req) });
    const u = await userOfEmployee(tx, b.employeeId);
    if (u) await notify(tx, p.tenantId, [u], { kind: 'learning.plan_started', title: 'O seu plano de integração', body: 'Já pode ver o que fazer na primeira semana.', link: '/meu-plano' });
    return reply.code(201).send({ id });
  });

  /** RH vê todos; supervisor e mentor vêem os planos onde estão indicados. */
  secured(app, db, 'GET', '/v1/learning-plans', { auth: 'session' }, async ({ p, tx }) => {
    const self = await selfEmployeeId(tx, p.userId);
    const hr = p.grants.has('learning.manage');
    if (!hr && !self) return { items: [] };
    const plans = (await tx.query(
      `select lp.*, lp.start_date::text start_date from learning_plan lp where lp.status <> 'CANCELLED' and ($1 or lp.supervisor_employee_id = $2 or lp.mentor_employee_id = $2) order by lp.created_at desc limit 300`,
      [hr, self])).rows;
    const out = [];
    for (const pl of plans) {
      const s = await planState(tx, pl);
      const name = (await tx.query('select full_name from employee where id = $1', [pl.employee_id])).rows[0]?.full_name;
      const toReview = s.items.filter((i) => i.row?.status === 'SUBMITTED' || i.attempts.some((a) => a.status === 'PENDING_REVIEW')).length;
      const overdue = s.items.filter((i) => !i.done && i.due < new Date().toISOString().slice(0, 10)).length;
      out.push({ id: pl.id, employee: name, employeeId: pl.employee_id, status: pl.status, startDate: s.start, progress: { done: s.done, total: s.total, pct: s.pct }, currentPhase: s.current, toReview, overdue,
        role: pl.supervisor_employee_id === self ? 'supervisor' : pl.mentor_employee_id === self ? 'mentor' : 'hr' });
    }
    return { items: out };
  });

  secured(app, db, 'GET', '/v1/me/learning-plan', { auth: 'session' }, async ({ p, tx }) => {
    const self = await selfEmployeeId(tx, p.userId);
    const plan = self && (await tx.query("select lp.*, lp.start_date::text start_date from learning_plan lp where employee_id = $1 and status <> 'CANCELLED' order by created_at desc limit 1", [self])).rows[0];
    if (!plan) return { plan: null };
    return { plan: await view(tx, plan, { self: true, supervisor: false, mentor: false, hr: false }) };
  });

  secured(app, db, 'GET', '/v1/learning-plans/:id', { auth: 'session' }, async ({ req, p, tx }) => {
    const { plan, role } = await planOr404(tx, req, p, (req.params as { id: string }).id);
    // quem é o próprio vê a vista do colaborador, mesmo que tenha também perfil RH
    return view(tx, plan, role.self ? { ...role, hr: false, supervisor: false } : role);
  });

  secured(app, db, 'POST', '/v1/learning-plans/:id/tasks/:key/submit', { auth: 'session' }, async ({ req, p, tx }) => {
    const { plan, role } = await planOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!role.self) throw forbidden('only_employee', 'Só o próprio colaborador marca as suas tarefas como feitas.');
    if (plan.status !== 'ACTIVE') throw conflict('plan_closed', 'Este plano já não está activo.');
    const t = taskOf(plan, (req.params as { key: string }).key);
    if (t.kind !== 'task') throw conflict('is_quiz', 'Os testes concluem-se respondendo às perguntas.');
    const b = SubmitIn.parse(req.body ?? {});
    if (t.requiresEvidence && (!b.evidence || b.evidence.length < 10)) throw new HttpError(422, 'evidence_required', 'Esta tarefa precisa de evidência: descreva o que fez ou o resultado (mín. 10 caracteres).');
    const cur = (await tx.query('select status from learning_task where plan_id = $1 and task_key = $2', [plan.id, t.key])).rows[0];
    if (cur?.status === 'CONFIRMED') throw conflict('already_confirmed', 'Tarefa já confirmada.');
    await tx.query(`insert into learning_task (tenant_id, plan_id, task_key, status, evidence, submitted_at) values ($1,$2,$3,'SUBMITTED',$4, now())
                    on conflict (plan_id, task_key) do update set status = 'SUBMITTED', evidence = excluded.evidence, submitted_at = now()`, [p.tenantId, plan.id, t.key, b.evidence ?? null]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.task_submitted', resourceType: 'learning_plan', resourceId: plan.id, diff: { task: t.key }, ...ctx(req) });
    const su = await userOfEmployee(tx, plan.supervisor_employee_id);
    if (su) await notify(tx, p.tenantId, [su], { kind: 'learning.task_submitted', title: 'Tarefa de integração para confirmar', body: t.title, link: `/integracao/${plan.id}` });
    return { status: 'SUBMITTED' };
  });

  secured(app, db, 'POST', '/v1/learning-plans/:id/tasks/:key/review', { auth: 'session' }, async ({ req, p, tx }) => {
    const { plan, role } = await planOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (role.self) throw forbidden('self_review', 'Não pode confirmar as suas próprias tarefas.');
    if (!role.supervisor && !role.hr) throw forbidden('not_supervisor', 'Só o supervisor (ou o RH) confirma tarefas.');
    const t = taskOf(plan, (req.params as { key: string }).key);
    const b = ReviewIn.parse(req.body);
    // justiça: pedir revisão exige motivo escrito, ligado ao critério de "feito" definido à partida
    if (b.decision === 'revision' && (!b.note || b.note.length < 10)) throw new HttpError(422, 'note_required', 'Explique o que falta em relação ao critério de "feito" (mín. 10 caracteres).');
    const cur = (await tx.query('select status from learning_task where plan_id = $1 and task_key = $2 for update', [plan.id, t.key])).rows[0];
    if (cur?.status !== 'SUBMITTED') throw conflict('not_submitted', 'Só é possível rever tarefas marcadas como feitas pelo colaborador.');
    const st = b.decision === 'confirm' ? 'CONFIRMED' : 'REVISION';
    await tx.query('update learning_task set status = $3, reviewed_by = $4, review_note = $5, reviewed_at = now() where plan_id = $1 and task_key = $2', [plan.id, t.key, st, p.userId, b.note ?? null]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.task_reviewed', resourceType: 'learning_plan', resourceId: plan.id, diff: { task: t.key, decision: b.decision }, ...ctx(req) });
    const eu = await userOfEmployee(tx, plan.employee_id);
    if (eu) await notify(tx, p.tenantId, [eu], { kind: 'learning.task_reviewed', title: st === 'CONFIRMED' ? 'Tarefa confirmada' : 'Tarefa: revisão pedida', body: `${t.title}${b.note ? ' — ' + b.note : ''}`, link: '/meu-plano' });
    const completed = st === 'CONFIRMED' && await maybeComplete(tx, plan);
    return { status: st, planCompleted: completed };
  });

  secured(app, db, 'POST', '/v1/learning-plans/:id/tasks/:key/attempts', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const { plan, role } = await planOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (!role.self) throw forbidden('only_employee', 'Só o próprio colaborador faz os seus testes.');
    if (plan.status !== 'ACTIVE') throw conflict('plan_closed', 'Este plano já não está activo.');
    const t = taskOf(plan, (req.params as { key: string }).key);
    if (t.kind !== 'quiz') throw notFound();
    const prev = (await tx.query('select passed, status from quiz_attempt where plan_id = $1 and task_key = $2', [plan.id, t.key])).rows;
    if (prev.some((a) => a.passed)) throw conflict('already_passed', 'Já passou neste teste.');
    if (prev.some((a) => a.status === 'PENDING_REVIEW')) throw conflict('pending_review', 'A tentativa anterior ainda está a ser corrigida.');
    if (prev.length >= t.quiz!.maxAttempts) throw conflict('no_attempts_left', 'Esgotou as tentativas. Fale com o seu supervisor.');
    const { answers } = AttemptIn.parse(req.body);
    for (const q of t.quiz!.questions) if (answers[q.key] === undefined || answers[q.key] === '') throw new HttpError(422, 'answer_missing', 'Responda a todas as perguntas.');
    const clean = Object.fromEntries(t.quiz!.questions.map((q) => [q.key, answers[q.key]]));
    const g = autoGrade(t, clean);
    const fin = g.pending ? null : finalScore(t, g.points);
    const r = (await tx.query(
      `insert into quiz_attempt (tenant_id, plan_id, task_key, attempt, answers, points, score_pct, status, passed, graded_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9, case when $8 = 'GRADED' then now() end) returning id`,
      [p.tenantId, plan.id, t.key, prev.length + 1, JSON.stringify(clean), JSON.stringify(g.points), fin?.pct ?? null, g.pending ? 'PENDING_REVIEW' : 'GRADED', fin?.passed ?? null])).rows[0];
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.quiz_attempted', resourceType: 'learning_plan', resourceId: plan.id, diff: { task: t.key, attempt: prev.length + 1, scorePct: fin?.pct ?? null }, ...ctx(req) });
    if (g.pending) { const su = await userOfEmployee(tx, plan.supervisor_employee_id); if (su) await notify(tx, p.tenantId, [su], { kind: 'learning.quiz_to_grade', title: 'Teste para corrigir', body: t.title, link: `/integracao/${plan.id}` }); }
    const completed = !!fin?.passed && await maybeComplete(tx, plan);
    return reply.code(201).send({ id: r.id, attempt: prev.length + 1, status: g.pending ? 'PENDING_REVIEW' : 'GRADED', scorePct: fin?.pct ?? null, passed: fin?.passed ?? null, attemptsLeft: t.quiz!.maxAttempts - prev.length - 1, planCompleted: completed });
  });

  /** Correcção das respostas abertas com a grelha. As notas automáticas não podem ser alteradas. */
  secured(app, db, 'POST', '/v1/learning-plans/:id/attempts/:attemptId/grade', { auth: 'session' }, async ({ req, p, tx }) => {
    const { plan, role } = await planOr404(tx, req, p, (req.params as { id: string }).id, true);
    if (role.self) throw forbidden('self_review', 'Não pode corrigir os seus próprios testes.');
    if (!role.supervisor && !role.hr) throw forbidden('not_supervisor', 'Só o supervisor (ou o RH) corrige testes.');
    const aid = uuid.safeParse((req.params as { attemptId: string }).attemptId); if (!aid.success) throw notFound();
    const a = (await tx.query('select * from quiz_attempt where id = $1 and plan_id = $2 for update', [aid.data, plan.id])).rows[0]; if (!a) throw notFound();
    if (a.status !== 'PENDING_REVIEW') throw conflict('already_graded', 'Esta tentativa já foi corrigida.');
    const t = taskOf(plan, a.task_key);
    const b = GradeIn.parse(req.body);
    const open = t.quiz!.questions.filter((q) => q.type === 'short').map((q) => q.key);
    if (Object.keys(b.points).some((k) => !open.includes(k))) throw new HttpError(422, 'auto_locked', 'Só as respostas abertas são corrigidas à mão; as de escolha têm correcção automática.');
    if (open.some((k) => b.points[k] === undefined)) throw new HttpError(422, 'points_missing', 'Corrija todas as respostas abertas.');
    if (open.some((k) => b.points[k]! < 1) && (!b.note || b.note.length < 10)) throw new HttpError(422, 'note_required', 'Quando retira pontos, explique com base na grelha (mín. 10 caracteres).');
    const points = { ...a.points, ...b.points };
    const fin = finalScore(t, points);
    await tx.query("update quiz_attempt set points = $2, score_pct = $3, passed = $4, status = 'GRADED', graded_by = $5, grade_note = $6, graded_at = now() where id = $1",
      [a.id, JSON.stringify(points), fin.pct, fin.passed, p.userId, b.note ?? null]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.quiz_graded', resourceType: 'learning_plan', resourceId: plan.id, diff: { task: a.task_key, attempt: a.attempt, scorePct: fin.pct }, ...ctx(req) });
    const eu = await userOfEmployee(tx, plan.employee_id);
    if (eu) await notify(tx, p.tenantId, [eu], { kind: 'learning.quiz_graded', title: fin.passed ? 'Teste aprovado' : 'Teste corrigido', body: `${t.title}: ${fin.pct}%`, link: '/meu-plano' });
    const completed = fin.passed && await maybeComplete(tx, plan);
    return { scorePct: fin.pct, passed: fin.passed, planCompleted: completed };
  });

  secured(app, db, 'POST', '/v1/learning-plans/:id/checkins', { auth: 'session' }, async ({ req, reply, p, tx }) => {
    const { plan, role } = await planOr404(tx, req, p, (req.params as { id: string }).id);
    if (role.self || (!role.supervisor && !role.hr)) throw forbidden('not_supervisor', 'Só o supervisor (ou o RH) regista check-ins.');
    const b = CheckinIn.parse(req.body);
    try {
      await tx.query('insert into learning_checkin (tenant_id, plan_id, milestone, comment, next_steps, author_id) values ($1,$2,$3,$4,$5,$6)', [p.tenantId, plan.id, b.milestone, b.comment, b.nextSteps ?? null, p.userId]);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw conflict('checkin_exists', 'Este check-in já foi registado.'); throw e; }
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.checkin', resourceType: 'learning_plan', resourceId: plan.id, diff: { milestone: b.milestone }, ...ctx(req) });
    const eu = await userOfEmployee(tx, plan.employee_id);
    if (eu) await notify(tx, p.tenantId, [eu], { kind: 'learning.checkin', title: `Check-in ${PHASES[b.milestone].label}`, body: b.comment.slice(0, 140), link: '/meu-plano' });
    return reply.code(201).send({ ok: true });
  });

  secured(app, db, 'POST', '/v1/learning-plans/:id/cancel', { auth: 'session', permission: 'learning.manage', mfa: 'required' }, async ({ req, p, tx }) => {
    const { plan } = await planOr404(tx, req, p, (req.params as { id: string }).id, true);
    const { reason } = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
    if (plan.status !== 'ACTIVE') throw conflict('plan_closed', 'Este plano já não está activo.');
    await tx.query("update learning_plan set status = 'CANCELLED', version = version + 1 where id = $1", [plan.id]);
    await audit(tx, { tenantId: p.tenantId, actorId: p.userId, action: 'learning.plan_cancelled', resourceType: 'learning_plan', resourceId: plan.id, diff: { reason }, ...ctx(req) });
    return { status: 'CANCELLED' };
  });
}

export { startPlan };
