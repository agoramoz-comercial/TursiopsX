import { z } from 'zod';
import type { Tx } from '../db.js';

/** Fases do plano e dia (desde o início) em que cada uma deve estar concluída. */
export const PHASES = { w1: { label: 'Semana 1', day: 7 }, d30: { label: '30 dias', day: 30 }, d60: { label: '60 dias', day: 60 }, d90: { label: '90 dias', day: 90 } } as const;
export type Phase = keyof typeof PHASES;
const PHASE_KEYS = Object.keys(PHASES) as [Phase, ...Phase[]];

const key = z.string().regex(/^[a-z0-9_]{1,30}$/);
const Single = z.object({ key, type: z.literal('single'), prompt: z.string().trim().min(5).max(300), options: z.array(z.string().trim().min(1).max(200)).min(2).max(6), answer: z.number().int().min(0) })
  .refine((q) => q.answer < q.options.length, { message: 'A resposta certa tem de ser uma das opções.' });
const Short = z.object({ key, type: z.literal('short'), prompt: z.string().trim().min(5).max(300), rubric: z.string().trim().min(10, 'Respostas abertas precisam de grelha de correcção (o que conta como certo).').max(1000) });
export const QuizIn = z.object({ questions: z.array(z.union([Single, Short])).min(1).max(15), passPct: z.number().int().min(50).max(100).default(70), maxAttempts: z.number().int().min(1).max(5).default(3) });
export const TaskIn = z.object({
  key, phase: z.enum(PHASE_KEYS), title: z.string().trim().min(3).max(140), content: z.string().trim().max(4000).default(''),
  // critério de "feito" definido à partida: o supervisor confirma contra isto, não contra a opinião do dia
  doneCriterion: z.string().trim().min(5, 'Defina o critério de "feito" de cada tarefa.').max(400),
  requiresEvidence: z.boolean().default(false), kind: z.enum(['task', 'quiz']).default('task'), quiz: QuizIn.optional(),
}).refine((t) => (t.kind === 'quiz') === !!t.quiz, { message: 'Testes precisam de perguntas; tarefas não.' });
export const TemplateBody = z.object({ tasks: z.array(TaskIn).min(1).max(60) })
  .refine((b) => new Set(b.tasks.map((t) => t.key)).size === b.tasks.length, { message: 'Chaves de tarefa repetidas.' })
  .refine((b) => b.tasks.flatMap((t) => t.quiz?.questions ?? []).length <= 200, { message: 'Demasiadas perguntas.' });
export type Template = z.infer<typeof TemplateBody>;
export type Task = Template['tasks'][number];

/** Vista do teste para quem o faz: sem respostas certas nem grelhas. */
export const quizForEmployee = (t: Task) => t.quiz && {
  passPct: t.quiz.passPct, maxAttempts: t.quiz.maxAttempts,
  questions: t.quiz.questions.map((q) => (q.type === 'single' ? { key: q.key, type: q.type, prompt: q.prompt, options: q.options } : { key: q.key, type: q.type, prompt: q.prompt })),
};

/** Correcção automática das perguntas de escolha; as abertas ficam para a grelha do supervisor. */
export function autoGrade(t: Task, answers: Record<string, unknown>) {
  const points: Record<string, number> = {}; let pending = false;
  for (const q of t.quiz!.questions) {
    if (q.type === 'single') points[q.key] = answers[q.key] === q.answer ? 1 : 0;
    else pending = true;
  }
  return { points, pending };
}
export function finalScore(t: Task, points: Record<string, number>) {
  const n = t.quiz!.questions.length;
  const pct = Math.round((Object.values(points).reduce((s, x) => s + x, 0) / n) * 10000) / 100;
  return { pct, passed: pct >= t.quiz!.passPct };
}

export const dueDate = (start: string, phase: Phase) => { const d = new Date(start + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + PHASES[phase].day); return d.toISOString().slice(0, 10); };

/** Estado consolidado do plano: tarefas com estado, tentativas e progresso por fase. */
export async function planState(tx: Tx, plan: Record<string, any>) {
  const tpl = plan.snapshot as Template;
  const tasks = (await tx.query('select * from learning_task where plan_id = $1', [plan.id])).rows;
  const attempts = (await tx.query('select * from quiz_attempt where plan_id = $1 order by attempt', [plan.id])).rows;
  const start = typeof plan.start_date === 'string' ? plan.start_date : new Date(plan.start_date).toISOString().slice(0, 10);
  const items = tpl.tasks.map((t) => {
    const row = tasks.find((x) => x.task_key === t.key);
    const at = attempts.filter((a) => a.task_key === t.key);
    const done = t.kind === 'quiz' ? at.some((a) => a.passed) : row?.status === 'CONFIRMED';
    return { t, row, attempts: at, done, due: dueDate(start, t.phase) };
  });
  const total = items.length, doneN = items.filter((i) => i.done).length;
  const phases = (Object.keys(PHASES) as Phase[]).map((p) => {
    const its = items.filter((i) => i.t.phase === p);
    return { key: p, label: PHASES[p].label, due: dueDate(start, p), total: its.length, done: its.filter((i) => i.done).length };
  }).filter((p) => p.total);
  return { start, items, total, done: doneN, pct: total ? Math.round((doneN / total) * 100) : 0, phases, current: phases.find((p) => p.done < p.total)?.key ?? null };
}

/** Marca o plano como concluído quando todas as tarefas estão feitas. */
export async function maybeComplete(tx: Tx, plan: Record<string, any>) {
  const s = await planState(tx, plan);
  if (s.done === s.total && plan.status === 'ACTIVE') {
    await tx.query("update learning_plan set status = 'COMPLETED', completed_at = now(), version = version + 1 where id = $1", [plan.id]);
    return true;
  }
  return false;
}

/** Inicia um plano a partir de um modelo. Supervisor por omissão = chefia actual do colaborador. */
export async function startPlan(tx: Tx, a: { tenantId: string; employeeId: string; templateId: string; supervisorEmployeeId?: string | null; mentorEmployeeId?: string | null; startDate: string; userId: string }) {
  const tpl = (await tx.query('select id, body from learning_template where id = $1 and active', [a.templateId])).rows[0];
  if (!tpl) throw Object.assign(new Error('Modelo inválido.'), { code: 'invalid_template' });
  const sup = a.supervisorEmployeeId ?? (await tx.query('select manager_employee_id m from employment_record where employee_id = $1 and effective_to is null order by effective_from desc limit 1', [a.employeeId])).rows[0]?.m;
  if (!sup) throw Object.assign(new Error('Indique o supervisor: o colaborador não tem chefia registada.'), { code: 'supervisor_required' });
  for (const id of [sup, a.mentorEmployeeId].filter(Boolean)) if (!(await tx.query('select 1 from employee where id = $1', [id])).rowCount) throw Object.assign(new Error('Supervisor ou mentor inválido.'), { code: 'invalid_people' });
  const id = (await tx.query(
    `insert into learning_plan (tenant_id, employee_id, template_id, snapshot, supervisor_employee_id, mentor_employee_id, start_date, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [a.tenantId, a.employeeId, tpl.id, JSON.stringify(tpl.body), sup, a.mentorEmployeeId ?? null, a.startDate, a.userId])).rows[0].id as string;
  return id;
}
