import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, loginWithMfa, makeApp, PASS } from './setup.js';

let db: Db, app: FastifyInstance, dbName: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, sup: Client, mentor: Client, col: Client, other: Client;
const E: Record<string, string> = {};
let tplId = '', planId = '';

const TEMPLATE = {
  name: 'Atendimento — 30/60/90 (sintético)',
  body: { tasks: [
    { key: 'conhecer_equipa', phase: 'w1', title: 'Conhecer a equipa e o mentor', content: 'Almoço com a equipa.', doneCriterion: 'Falou com cada colega da equipa.', requiresEvidence: false },
    { key: 'primeiro_atendimento', phase: 'w1', title: 'Fazer 5 atendimentos acompanhado', doneCriterion: '5 atendimentos registados no sistema com o mentor presente.', requiresEvidence: true },
    { key: 'teste_produtos', phase: 'd30', title: 'Teste de produtos', kind: 'quiz', doneCriterion: 'Nota ≥ 70% no teste.', quiz: { passPct: 70, maxAttempts: 2, questions: [
      { key: 'q1', type: 'single', prompt: 'Qual é o prazo de devolução?', options: ['7 dias', '15 dias', '30 dias'], answer: 1 },
      { key: 'q2', type: 'single', prompt: 'Quem aprova descontos acima de 10%?', options: ['O próprio', 'A chefia'], answer: 1 },
    ] } },
    { key: 'teste_cliente', phase: 'd60', title: 'Caso prático de reclamação', kind: 'quiz', doneCriterion: 'Nota ≥ 70%, corrigida pela grelha.', quiz: { passPct: 70, maxAttempts: 3, questions: [
      { key: 'q1', type: 'single', prompt: 'Primeiro passo numa reclamação?', options: ['Ouvir sem interromper', 'Oferecer desconto'], answer: 0 },
      { key: 'q2', type: 'short', prompt: 'Descreva como responderia a um cliente zangado com atraso na entrega.', rubric: 'Pede desculpa, explica a causa, dá uma data concreta e oferece acompanhamento.' },
    ] } },
  ] },
};

async function user(email: string, roles: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
async function emp(no: string, name: string, extra: Record<string, unknown>) {
  const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
const plan = (c: Client) => c.req('GET', `/v1/learning-plans/${planId}`);
const task = (body: any, key: string) => body.tasks.find((t: { key: string }) => t.key === key);

beforeAll(async () => {
  ({ db, dbName } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  const us = await user('sup@alfa.example', ['manager']), um = await user('mentor@alfa.example', ['employee']);
  const uc = await user('colab@alfa.example', ['employee']), uo = await user('outro@alfa.example', ['manager']);
  sup = await loginWithMfa(app, 'sup@alfa.example'); mentor = await loginWithMfa(app, 'mentor@alfa.example');
  col = await loginWithMfa(app, 'colab@alfa.example'); other = await loginWithMfa(app, 'outro@alfa.example');
  E.sup = await emp('S-1', 'Supervisora', { userId: us });
  E.mentor = await emp('M-1', 'Mentor', { userId: um, managerEmployeeId: E.sup });
  E.other = await emp('O-1', 'Outro gestor', { userId: uo });
  E.col = await emp('C-1', 'Colaboradora Nova', { userId: uc, managerEmployeeId: E.sup });
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E6-B modelos', () => {
  it('exige critério de "feito" em cada tarefa e grelha nas respostas abertas', async () => {
    const noCrit = structuredClone(TEMPLATE); (noCrit.body.tasks[0] as any).doneCriterion = '';
    expect((await hr.req('POST', '/v1/learning-templates', noCrit)).status).toBe(400);
    const noRubric = structuredClone(TEMPLATE); (noRubric.body.tasks[3]!.quiz!.questions[1] as any).rubric = '';
    expect((await hr.req('POST', '/v1/learning-templates', noRubric)).status).toBe(400);
    const r = await hr.req('POST', '/v1/learning-templates', TEMPLATE);
    expect(r.status).toBe(201); tplId = r.body.id;
    expect((await col.req('GET', '/v1/learning-templates')).status).toBe(403);
  });
});

describe('E6-B plano', () => {
  it('inicia com a chefia como supervisora; mentor não pode ser o supervisor; um plano activo por pessoa', async () => {
    expect((await hr.req('POST', '/v1/learning-plans', { employeeId: E.col, templateId: tplId, mentorEmployeeId: E.sup, startDate: '2026-01-05' })).body.error).toBe('invalid_people');
    const r = await hr.req('POST', '/v1/learning-plans', { employeeId: E.col, templateId: tplId, mentorEmployeeId: E.mentor, startDate: '2026-01-05' });
    expect(r.status).toBe(201); planId = r.body.id;
    expect((await hr.req('POST', '/v1/learning-plans', { employeeId: E.col, templateId: tplId, startDate: '2026-01-05' })).body.error).toBe('plan_exists');
    const v = (await plan(hr)).body;
    expect(v.supervisor.fullName).toBe('Supervisora'); expect(v.mentor.fullName).toBe('Mentor');
    expect(v.phases.map((p: { key: string; due: string }) => `${p.key}:${p.due}`)).toEqual(['w1:2026-01-12', 'd30:2026-02-04', 'd60:2026-03-06']);
  });

  it('o colaborador vê o seu plano sem respostas certas nem grelhas; outros gestores e outra organização não vêem', async () => {
    const me = (await col.req('GET', '/v1/me/learning-plan')).body.plan;
    expect(me.id).toBe(planId);
    const s = JSON.stringify(me.tasks);
    expect(s).not.toContain('"answer"'); expect(s).not.toContain('rubric');
    expect(JSON.stringify((await plan(sup)).body.tasks)).toContain('rubric');
    expect((await plan(mentor)).status).toBe(200);
    expect((await plan(other)).status).toBe(404);
    expect((await plan(B.c)).status).toBe(404);
    expect((await sup.req('GET', '/v1/learning-plans')).body.items.map((x: { id: string }) => x.id)).toEqual([planId]);
    expect((await other.req('GET', '/v1/learning-plans')).body.items).toHaveLength(0);
  });

  it('tarefa com evidência obrigatória; só o próprio marca; supervisor confirma ou pede revisão com motivo', async () => {
    const url = (k: string, a: string) => `/v1/learning-plans/${planId}/tasks/${k}/${a}`;
    expect((await sup.req('POST', url('primeiro_atendimento', 'submit'), {})).status).toBe(403);
    expect((await col.req('POST', url('primeiro_atendimento', 'submit'), { evidence: 'feito' })).body.error).toBe('evidence_required');
    expect((await col.req('POST', url('primeiro_atendimento', 'submit'), { evidence: '5 atendimentos: tickets 101 a 105, com o mentor.' })).status).toBe(200);
    expect((await col.req('POST', url('primeiro_atendimento', 'review'), { decision: 'confirm' })).status).toBe(403);
    expect((await mentor.req('POST', url('primeiro_atendimento', 'review'), { decision: 'confirm' })).status).toBe(403);
    expect((await sup.req('POST', url('primeiro_atendimento', 'review'), { decision: 'revision' })).body.error).toBe('note_required');
    expect((await sup.req('POST', url('primeiro_atendimento', 'review'), { decision: 'revision', note: 'O ticket 104 foi feito sem o mentor presente.' })).body.status).toBe('REVISION');
    expect(task((await plan(col)).body, 'primeiro_atendimento').reviewNote).toContain('ticket 104');
    await col.req('POST', url('primeiro_atendimento', 'submit'), { evidence: 'Repeti o 104 com o mentor (ticket 106).' });
    expect((await sup.req('POST', url('primeiro_atendimento', 'review'), { decision: 'confirm' })).body.status).toBe('CONFIRMED');
    await col.req('POST', url('conhecer_equipa', 'submit'), {});
    expect((await hr.req('POST', url('conhecer_equipa', 'review'), { decision: 'confirm' })).body.status).toBe('CONFIRMED');
  });

  it('teste de escolha: nota automática, tentativas limitadas', async () => {
    const u = `/v1/learning-plans/${planId}/tasks/teste_produtos/attempts`;
    expect((await col.req('POST', u, { answers: { q1: 1 } })).body.error).toBe('answer_missing');
    const a1 = await col.req('POST', u, { answers: { q1: 0, q2: 1 } });
    expect(a1.body).toMatchObject({ status: 'GRADED', scorePct: 50, passed: false, attemptsLeft: 1 });
    const a2 = await col.req('POST', u, { answers: { q1: 1, q2: 1 } });
    expect(a2.body).toMatchObject({ scorePct: 100, passed: true });
    expect((await col.req('POST', u, { answers: { q1: 1, q2: 1 } })).body.error).toBe('already_passed');
  });

  it('resposta aberta: supervisor corrige pela grelha, não mexe nas automáticas, justifica pontos retirados', async () => {
    const u = `/v1/learning-plans/${planId}/tasks/teste_cliente/attempts`;
    const a = await col.req('POST', u, { answers: { q1: 0, q2: 'Pedia desculpa e dava uma nova data.' } });
    expect(a.body.status).toBe('PENDING_REVIEW');
    expect((await col.req('POST', u, { answers: { q1: 0, q2: 'x' } })).body.error).toBe('pending_review');
    const g = `/v1/learning-plans/${planId}/attempts/${a.body.id}/grade`;
    expect((await col.req('POST', g, { points: { q2: 1 } })).status).toBe(403);
    expect((await sup.req('POST', g, { points: { q1: 0, q2: 1 } })).body.error).toBe('auto_locked');
    expect((await sup.req('POST', g, { points: { q2: 0.5 } })).body.error).toBe('note_required');
    const r = await sup.req('POST', g, { points: { q2: 0.5 }, note: 'Faltou explicar a causa do atraso e oferecer acompanhamento.' });
    expect(r.body).toMatchObject({ scorePct: 75, passed: true, planCompleted: true });
    const v = (await plan(col)).body;
    expect(v.status).toBe('COMPLETED'); expect(v.progress.pct).toBe(100);
    expect(task(v, 'teste_cliente').attempts[0].gradeNote).toContain('acompanhamento');
  });

  it('check-ins 30/60/90 pelo supervisor, um por marco, visíveis ao colaborador', async () => {
    const u = `/v1/learning-plans/${planId}/checkins`;
    expect((await col.req('POST', u, { milestone: 'd30', comment: 'Correu bem.' })).status).toBe(403);
    expect((await sup.req('POST', u, { milestone: 'd30', comment: 'Domina os produtos; ganhar confiança nas reclamações.', nextSteps: 'Acompanhar 3 reclamações.' })).status).toBe(201);
    expect((await sup.req('POST', u, { milestone: 'd30', comment: 'Duplicado aqui.' })).body.error).toBe('checkin_exists');
    expect((await col.req('GET', '/v1/me/learning-plan')).body.plan.checkins[0].nextSteps).toBe('Acompanhar 3 reclamações.');
  });
});
