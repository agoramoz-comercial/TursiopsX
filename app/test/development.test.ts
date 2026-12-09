import { overall } from '../src/reviews/service.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, loginWithMfa, makeApp, PASS } from './setup.js';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, sup: Client, ind: Client, colA: Client, outro: Client;
const E = {} as Record<string, string>; const R = {} as { [k: string]: string };
let cycleId = '';

const CRIT = [
  { key: 'qualidade', label: 'Qualidade', description: 'Entregas sem erros que obriguem a refazer.' },
  { key: 'prazos', label: 'Prazos', description: 'Cumpre os prazos combinados ou avisa com antecedência.' },
  { key: 'equipa', label: 'Trabalho em equipa', description: 'Partilha informação e ajuda colegas quando pedido.' },
];
const ratings = (score: number | number[], ev = 'Facto datado: relatório de 12/10 entregue com 2 dias de atraso.') =>
  Object.fromEntries(CRIT.map((c, i) => { const s = Array.isArray(score) ? score[i]! : score; return [c.key, { score: s, evidence: s === 3 ? '' : ev }]; }));
const rate = (c: Client, id: string | undefined, score: number | number[]) => c.req('POST', `/v1/reviews/${id}/ratings`, { ratings: ratings(score) });
async function user(email: string, roles: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
async function emp(no: string, name: string, extra: Record<string, unknown>) {
  const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => { const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  const us = await user('sup@alfa.example', ['manager']), ui = await user('ind@alfa.example', ['manager']);
  const ua = await user('cola@alfa.example', ['employee']), uo = await user('outro@alfa.example', ['manager']);
  sup = await loginWithMfa(app, 'sup@alfa.example'); ind = await loginWithMfa(app, 'ind@alfa.example');
  colA = await loginWithMfa(app, 'cola@alfa.example'); outro = await loginWithMfa(app, 'outro@alfa.example');
  E.sup = await emp('S-1', 'Supervisora', { userId: us });
  E.ind = await emp('I-1', 'Revisor Independente', { userId: ui });
  E.outro = await emp('O-1', 'Outra Chefia', { userId: uo });
  E.a = await emp('A-1', 'Ana', { userId: ua, managerEmployeeId: E.sup });
  E.b = await emp('B-1', 'Bento', { managerEmployeeId: E.sup });
  E.c = await emp('C-1', 'Carla', { managerEmployeeId: E.sup });
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E6-C ciclo e regras', () => {
  it('C1: só abre com 3+ critérios descritos; depois de abrir os critérios ficam fixos', async () => {
    const c = await hr.req('POST', '/v1/review-cycles', { name: '2026 · 2.º semestre', periodStart: '2026-07-01', periodEnd: '2026-12-31', criteria: CRIT.slice(0, 2) });
    expect(c.status).toBe(201); cycleId = c.body.id;
    expect((await hr.req('POST', `/v1/review-cycles/${cycleId}/open`)).body.error).toBe('criteria_required');
    const v = (await hr.req('PATCH', `/v1/review-cycles/${cycleId}`, { criteria: CRIT, version: 1 })).body.version;
    for (const [k, e] of [['a', E.a], ['b', E.b], ['c', E.c]] as const) R[k] = (await hr.req('POST', `/v1/review-cycles/${cycleId}/reviews`, { employeeId: e, reviewerEmployeeId: E.ind })).body.id;
    expect((await hr.req('POST', `/v1/review-cycles/${cycleId}/reviews`, { employeeId: E.outro, supervisorEmployeeId: E.ind, reviewerEmployeeId: E.ind })).body.error).toBe('same_person');
    expect((await hr.req('POST', `/v1/review-cycles/${cycleId}/open`)).body.status).toBe('OPEN');
    expect((await hr.req('PATCH', `/v1/review-cycles/${cycleId}`, { criteria: CRIT.slice(1), version: v })).body.error).toBe('criteria_locked');
    expect((await sup.req('GET', `/v1/review-cycles/${cycleId}`)).status).toBe(403);
  });

  it('C2: nota diferente de "cumpre" sem evidência é recusada; submetida fica imutável', async () => {
    const noEv = await colA.req('POST', `/v1/reviews/${R.a}/ratings`, { ratings: { qualidade: { score: 5 }, prazos: { score: 3 }, equipa: { score: 3 } } });
    expect(noEv.status).toBe(422); expect(noEv.body.message).toContain('Qualidade');
    expect((await colA.req('POST', `/v1/reviews/${R.a}/ratings`, { ratings: { qualidade: { score: 3 } } })).body.message).toContain('Avalie todos');
    expect((await rate(colA, R.a, 4)).status).toBe(201);
    expect((await rate(colA, R.a, 5)).body.error).toBe('already_submitted');
    await expect(owner((c) => c.query("update review_rating set ratings = '{}'"))).rejects.toThrow(/immutable/);
    expect((await rate(outro, R.a, 3)).status).toBe(404);
    expect((await B.c.req('GET', `/v1/reviews/${R.a}`)).status).toBe(404);
  });

  it('C3: supervisor e revisor independente não se vêem até ambos submeterem; o próprio só vê na publicação', async () => {
    expect((await rate(sup, R.a, 3)).body.status).toBe('IN_PROGRESS');
    const s = (await sup.req('GET', `/v1/reviews/${R.a}`)).body;
    expect(s.voices.map((v: { voice: string }) => v.voice).sort()).toEqual(['self', 'supervisor']);
    expect((await colA.req('GET', `/v1/reviews/${R.a}`)).body.voices.map((v: { voice: string }) => v.voice)).toEqual(['self']);
    expect((await colA.req('GET', `/v1/reviews/${R.a}`)).body.final).toBeNull();
    const r = await rate(ind, R.a, 4);
    expect(r.body.status).toBe('PUBLISHED'); // diferença de 1 nível: sem calibração
  });

  it('C4: o próprio vê notas, evidência e quem avaliou; pode contestar no prazo', async () => {
    const v = (await colA.req('GET', `/v1/reviews/${R.a}`)).body;
    expect(v.voices).toHaveLength(3);
    expect(v.voices.find((x: { voice: string }) => x.voice === 'independent').author).toBe('U ind');
    expect(v.final).toEqual({ qualidade: 3.5, prazos: 3.5, equipa: 3.5 });
    expect(v.contestDeadline).toBeTruthy();
    expect((await sup.req('POST', `/v1/reviews/${R.a}/contest`, { reason: 'Não concordo com nada disto aqui.' })).status).toBe(403);
    expect((await colA.req('POST', `/v1/reviews/${R.a}/contest`, { reason: 'curto' })).status).toBe(400);
    expect((await colA.req('POST', `/v1/reviews/${R.a}/contest`, { reason: 'O atraso de 12/10 foi causado pela falta de dados do fornecedor, com email a avisar.' })).body.status).toBe('CONTESTED');
  });

  it('C4: a contestação é revista por alguém que não é o supervisor; decisão fundamentada e histórico mantido', async () => {
    expect((await hr.req('POST', `/v1/reviews/${R.a}/contest/assign`, { reviewerEmployeeId: E.sup })).body.error).toBe('reviewer_conflict');
    expect((await hr.req('POST', `/v1/reviews/${R.a}/contest/assign`, { reviewerEmployeeId: E.outro })).body.ok).toBe(true);
    expect((await sup.req('POST', `/v1/reviews/${R.a}/contest/decide`, { decision: 'upheld', note: 'Mantenho a avaliação na íntegra.' })).status).toBe(403);
    expect((await outro.req('POST', `/v1/reviews/${R.a}/contest/decide`, { decision: 'changed', note: 'curta' })).status).toBe(400);
    const d = await outro.req('POST', `/v1/reviews/${R.a}/contest/decide`, { decision: 'changed', final: { qualidade: 4, prazos: 4, equipa: 3.5 }, note: 'O email de 10/10 confirma que o atraso não dependia da colaboradora.' });
    expect(d.body).toEqual({ status: 'FINAL', decision: 'changed' });
    const v = (await colA.req('GET', `/v1/reviews/${R.a}`)).body;
    expect(v.final.prazos).toBe(4); expect(v.contest.previousFinal.prazos).toBe(3.5); expect(v.contest.note).toContain('email de 10/10');
    const audit = await owner((c) => c.query("select count(*)::int n from audit_event where action like 'review.%'"));
    expect(audit.rows[0].n).toBeGreaterThan(8);
  });

  it('C3: divergência ≥ 2 níveis obriga a calibração pelo RH, com motivo; sem conflito de interesses', async () => {
    await rate(sup, R.b, 2); const r = await rate(ind, R.b, 4);
    expect(r.body.status).toBe('CALIBRATION');
    const v = (await hr.req('GET', `/v1/reviews/${R.b}`)).body;
    expect(v.gaps.sort()).toEqual(['equipa', 'prazos', 'qualidade']);
    expect((await sup.req('POST', `/v1/reviews/${R.b}/calibrate`, { final: { qualidade: 3, prazos: 3, equipa: 3 }, note: 'Decisão da calibração com o RH presente.' })).status).toBe(403);
    expect((await hr.req('POST', `/v1/reviews/${R.b}/calibrate`, { final: { qualidade: 3 }, note: 'Decisão da calibração com o RH presente.' })).body.error).toBe('invalid_final');
    const c = await hr.req('POST', `/v1/reviews/${R.b}/calibrate`, { final: { qualidade: 3, prazos: 3.5, equipa: 3 }, note: 'Sessão de 5/12 com ambos: evidência do supervisor era de um só episódio.' });
    expect(c.body.status).toBe('PUBLISHED');
  });

  it('C6: sinais agregados — supervisor sistematicamente mais severo (≥ 3 avaliações)', async () => {
    await rate(sup, R.c, 3); await rate(ind, R.c, 4);
    const s = (await hr.req('GET', `/v1/review-cycles/${cycleId}/signals`)).body;
    expect(s.note).toContain('Não são conclusões');
    const d = s.deviation.find((x: { supervisorEmployeeId: string }) => x.supervisorEmployeeId === E.sup);
    expect(d.reviews).toBe(3); expect(d.meanGap).toBeCloseTo(-4 / 3, 2); expect(d.flag).toBe('mais_severo');
    expect((await sup.req('GET', `/v1/review-cycles/${cycleId}/signals`)).status).toBe(403);
  });

  it('C6: possível retaliação — nota desce ≥ 1 nível no ciclo seguinte a uma contestação', async () => {
    const c2 = (await hr.req('POST', '/v1/review-cycles', { name: '2027 · 1.º semestre', periodStart: '2027-01-01', periodEnd: '2027-06-30', criteria: CRIT })).body.id;
    const r2 = (await hr.req('POST', `/v1/review-cycles/${c2}/reviews`, { employeeId: E.a, reviewerEmployeeId: E.ind })).body.id;
    await hr.req('POST', `/v1/review-cycles/${c2}/open`);
    await rate(sup, r2, 2);
    const s = (await hr.req('GET', `/v1/review-cycles/${c2}/signals`)).body;
    expect(s.retaliation).toEqual([{ supervisorEmployeeId: E.sup, supervisor: 'Supervisora', cases: 1 }]);
    // lista "As minhas avaliações" do supervisor mostra o que tem por fazer
    const mine = (await sup.req('GET', '/v1/reviews')).body.items;
    expect(mine.find((x: { id: string }) => x.id === r2).todo).toBe(false);
    expect((await ind.req('GET', '/v1/reviews')).body.items.find((x: { id: string }) => x.id === r2).todo).toBe(true);
  });

  it('E7-3: pesos por critério — validados, fixos depois de abrir, média ponderada', async () => {
    const W = CRIT.map((c, i) => ({ ...c, weight: [3, 1, 1][i] }));
    expect((await hr.req('POST', '/v1/review-cycles', { name: 'Pesos inválidos', periodStart: '2028-01-01', periodEnd: '2028-06-30', criteria: CRIT.map((c) => ({ ...c, weight: 6 })) })).status).toBe(400);
    const c3 = await hr.req('POST', '/v1/review-cycles', { name: '2028 · pesos', periodStart: '2028-01-01', periodEnd: '2028-06-30', criteria: W });
    expect(c3.status).toBe(201);
    const v = (await hr.req('GET', `/v1/review-cycles/${c3.body.id}`)).body;
    expect(v.criteria.map((c: { weight: number }) => c.weight)).toEqual([3, 1, 1]);
    await hr.req('POST', `/v1/review-cycles/${c3.body.id}/reviews`, { employeeId: E.b, reviewerEmployeeId: E.ind });
    expect((await hr.req('POST', `/v1/review-cycles/${c3.body.id}/open`)).status).toBe(200);
    expect((await hr.req('PATCH', `/v1/review-cycles/${c3.body.id}`, { criteria: CRIT, version: v.version + 1 })).body.error).toBe('criteria_locked');
    const rid = (await hr.req('GET', `/v1/review-cycles/${c3.body.id}`)).body.reviews[0].id;
    await rate(sup, rid, [5, 3, 3]); await rate(ind, rid, [4, 3, 3]);
    const r = (await hr.req('GET', `/v1/reviews/${rid}`)).body;
    expect(r.status).toBe('PUBLISHED');
    expect(r.overall).toBe(3.9); // (4,5×3 + 3 + 3) / 5
    // ciclo sem pesos (critérios antigos): média simples
    expect(overall({ a: 5, b: 3 }, [{ key: 'a' }, { key: 'b' }])).toBe(4);
    expect(overall({ a: 5, b: 3 }, [{ key: 'a', weight: 3 }, { key: 'b', weight: 1 }])).toBe(4.5);
  });
});
