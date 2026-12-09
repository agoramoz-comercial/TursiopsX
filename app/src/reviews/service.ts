import { z } from 'zod';
import type { Tx } from '../db.js';

/** Escala comum: 3 = cumpre. Qualquer nota diferente de 3 exige evidência (C2). */
export const SCALE: Record<number, string> = { 1: 'Muito abaixo', 2: 'Abaixo', 3: 'Cumpre', 4: 'Acima', 5: 'Muito acima' };
export const MEETS = 3;
/** Diferença (em níveis) entre supervisor e revisor independente que obriga a calibração (C3). */
export const CALIBRATION_GAP = 2;
/** Mínimo de avaliações por supervisor para mostrar sinais agregados (evita expor casos individuais). */
export const SIGNAL_MIN_N = 3;

const key = z.string().regex(/^[a-z0-9_]{1,30}$/);
export const CriterionIn = z.object({ key, label: z.string().trim().min(2).max(80), description: z.string().trim().min(10, 'Descreva o que conta como "cumpre" (mín. 10 caracteres).').max(500), weight: z.number().int().min(1, 'Peso entre 1 e 5.').max(5, 'Peso entre 1 e 5.').default(1) });
export type Criterion = z.infer<typeof CriterionIn>;
export const RatingsIn = z.record(key, z.object({ score: z.number().int().min(1).max(5), evidence: z.string().trim().max(1000).default('') }));
export type Ratings = z.infer<typeof RatingsIn>;

/** Valida uma avaliação contra os critérios fixos do ciclo. Devolve a mensagem de erro, ou null. */
export function ratingProblem(criteria: Criterion[], r: Ratings): string | null {
  const missing = criteria.filter((c) => !r[c.key]).map((c) => c.label);
  if (missing.length) return `Avalie todos os critérios: ${missing.join(', ')}.`;
  if (Object.keys(r).some((k) => !criteria.some((c) => c.key === k))) return 'Só pode avaliar os critérios definidos no ciclo.';
  const noEv = criteria.filter((c) => r[c.key]!.score !== MEETS && r[c.key]!.evidence.length < 10).map((c) => c.label);
  if (noEv.length) return `Notas diferentes de "cumpre" precisam de evidência (facto datado, resultado, documento): ${noEv.join(', ')}.`;
  return null;
}

/** Critérios com diferença ≥ CALIBRATION_GAP entre supervisor e revisor independente. */
export const gaps = (criteria: Criterion[], sup: Ratings, ind: Ratings) =>
  criteria.filter((c) => Math.abs(sup[c.key]!.score - ind[c.key]!.score) >= CALIBRATION_GAP).map((c) => c.key);

/** Resultado sem divergência: média das duas vozes avaliadoras (a auto-avaliação informa, não pontua). */
export const averageFinal = (criteria: Criterion[], sup: Ratings, ind: Ratings) =>
  Object.fromEntries(criteria.map((c) => [c.key, (sup[c.key]!.score + ind[c.key]!.score) / 2]));
/** Resultado global: média ponderada pelos pesos fixados no ciclo (critérios antigos sem peso contam 1). */
export const overall = (final: Record<string, number>, criteria: { key: string; weight?: number }[]) => {
  let sum = 0, w = 0;
  for (const c of criteria) { const v = final[c.key]; if (v == null) continue; const k = c.weight ?? 1; sum += v * k; w += k; }
  return w ? Math.round((sum / w) * 100) / 100 : null;
};

const addDays = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Depois de cada voz: se supervisor e independente já avaliaram, calibra ou publica. */
export async function advance(tx: Tx, reviewId: string): Promise<string> {
  const r = (await tx.query('select r.*, c.criteria, c.contest_days from review r join review_cycle c on c.id = r.cycle_id where r.id = $1 for update of r', [reviewId])).rows[0];
  if (r.status !== 'IN_PROGRESS') return r.status;
  const rows = (await tx.query('select voice, ratings from review_rating where review_id = $1', [reviewId])).rows;
  const sup = rows.find((x) => x.voice === 'supervisor')?.ratings, ind = rows.find((x) => x.voice === 'independent')?.ratings;
  if (!sup || !ind) return r.status;
  if (gaps(r.criteria, sup, ind).length) {
    await tx.query("update review set status = 'CALIBRATION', version = version + 1 where id = $1", [reviewId]);
    return 'CALIBRATION';
  }
  await publish(tx, reviewId, averageFinal(r.criteria, sup, ind), r.contest_days);
  return 'PUBLISHED';
}

export async function publish(tx: Tx, reviewId: string, final: Record<string, number>, contestDays: number) {
  await tx.query("update review set status = 'PUBLISHED', final = $2, published_at = now(), contest_deadline = $3, version = version + 1 where id = $1",
    [reviewId, JSON.stringify(final), addDays(contestDays)]);
}

/** Fecha automaticamente (FINAL) as publicadas cujo prazo de contestação passou sem resposta. */
export async function expireContestWindows(tx: Tx) {
  await tx.query("update review set status = 'FINAL', version = version + 1 where status = 'PUBLISHED' and contest_deadline < current_date");
}

/**
 * Sinais agregados de enviesamento (C6) — para o RH verificar, nunca uma acusação nem uma decisão automática (C7).
 * 1) Desvio sistemático: média (supervisor − independente) por supervisor, com pelo menos SIGNAL_MIN_N avaliações.
 * 2) Possível retaliação: nota do supervisor desce ≥ 1 nível face ao ciclo anterior, para quem contestou no ciclo anterior.
 */
export async function biasSignals(tx: Tx, cycleId: string) {
  const pairs = (await tx.query(
    `select r.supervisor_employee_id sup, e.full_name sup_name, s.ratings sr, i.ratings ir
       from review r join review_rating s on s.review_id = r.id and s.voice = 'supervisor'
       join review_rating i on i.review_id = r.id and i.voice = 'independent'
       join employee e on e.id = r.supervisor_employee_id where r.cycle_id = $1`, [cycleId])).rows;
  const bySup = new Map<string, { name: string; diffs: number[] }>();
  for (const p of pairs) {
    const keys = Object.keys(p.sr);
    const d = keys.reduce((s, k) => s + (p.sr[k].score - (p.ir[k]?.score ?? p.sr[k].score)), 0) / (keys.length || 1);
    const e = bySup.get(p.sup) ?? { name: p.sup_name as string, diffs: [] as number[] }; e.diffs.push(d); bySup.set(p.sup, e);
  }
  const deviation = [...bySup.entries()].map(([id, v]) => ({ supervisorEmployeeId: id, supervisor: v.name, reviews: v.diffs.length, meanGap: Math.round((v.diffs.reduce((a, b) => a + b, 0) / v.diffs.length) * 100) / 100 }))
    .filter((x) => x.reviews >= SIGNAL_MIN_N)
    .map((x) => ({ ...x, flag: x.meanGap <= -1 ? 'mais_severo' : x.meanGap >= 1 ? 'mais_benevolente' : null }));
  const cyc = (await tx.query('select period_start from review_cycle where id = $1', [cycleId])).rows[0];
  const retaliation = (await tx.query(
    `with cur as (
       select r.employee_id, r.supervisor_employee_id, (select avg((v->>'score')::numeric) from jsonb_each(s.ratings) x(k, v)) score
         from review r join review_rating s on s.review_id = r.id and s.voice = 'supervisor' where r.cycle_id = $1
     ), prev as (
       select distinct on (r.employee_id) r.employee_id, r.final, exists (select 1 from review_contest k where k.review_id = r.id) contested
         from review r join review_cycle c on c.id = r.cycle_id
        where c.period_start < $2 and r.final is not null order by r.employee_id, c.period_start desc
     )
     select cur.supervisor_employee_id, s.full_name, count(*)::int n from cur join prev on prev.employee_id = cur.employee_id
       join employee s on s.id = cur.supervisor_employee_id
      where prev.contested and cur.score <= (select avg(value::numeric) from jsonb_each_text(prev.final)) - 1
      group by 1, 2`, [cycleId, cyc.period_start])).rows;
  return {
    note: 'Sinais para verificação humana. Não são conclusões nem penalizam ninguém automaticamente.',
    minReviews: SIGNAL_MIN_N, deviation,
    retaliation: retaliation.map((r) => ({ supervisorEmployeeId: r.supervisor_employee_id, supervisor: r.full_name as string, cases: r.n })),
  };
}
