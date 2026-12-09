import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, loginWithMfa, makeApp, PASS } from './setup.js';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, chefe: Client, sai: Client, colega: Client;
const E: Record<string, string> = {};
let docId = '', doc2 = '', handoverId = '';

async function user(email: string, roles: string[]) {
  const r = await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
async function emp(no: string, name: string, extra: Record<string, unknown>) {
  const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}
const status = async (to: string, extra: Record<string, unknown> = {}) => {
  const v = (await hr.req('GET', `/v1/employees/${E.sai}`)).body.version;
  return hr.req('POST', `/v1/employees/${E.sai}/status`, { to, reason: 'Saída por iniciativa própria', version: v, ...extra });
};
const tomorrow = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const DOC = { title: 'Fecho de caixa diário', purpose: 'Garantir que o dinheiro bate com o sistema.', steps: [{ text: 'Contar o dinheiro' }, { text: 'Comparar com o relatório do POS' }, { text: 'Registar diferenças no livro' }], frequency: 'Diário, 17h', tools: 'POS, livro de caixa', expectedResult: 'Diferença zero ou justificada.' };

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  const uc = await user('chefe@alfa.example', ['manager']), us = await user('sai@alfa.example', ['employee']), ug = await user('colega@alfa.example', ['employee']);
  chefe = await loginWithMfa(app, 'chefe@alfa.example'); sai = await loginWithMfa(app, 'sai@alfa.example'); colega = await loginWithMfa(app, 'colega@alfa.example');
  E.chefe = await emp('K-1', 'Chefe', { userId: uc });
  E.sai = await emp('K-2', 'Quem Sai', { userId: us, managerEmployeeId: E.chefe });
  E.colega = await emp('K-3', 'Colega', { userId: ug, managerEmployeeId: E.chefe });
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E6-D procedimentos', () => {
  it('o próprio cria procedimentos seus; colega não edita; chefia edita com nota de alteração', async () => {
    const r = await sai.req('POST', '/v1/processes', DOC);
    expect(r.status).toBe(201); docId = r.body.id;
    expect((await sai.req('POST', '/v1/processes', { ...DOC, steps: [] })).status).toBe(400);
    expect((await colega.req('POST', '/v1/processes', { ...DOC, ownerEmployeeId: E.sai })).status).toBe(403);
    const d = (await colega.req('GET', `/v1/processes/${docId}`)).body;
    expect(d.owner.fullName).toBe('Quem Sai'); expect(d.canEdit).toBe(false);
    expect((await colega.req('PUT', `/v1/processes/${docId}`, { ...DOC, version: 1, changeNote: 'Tentativa' })).status).toBe(403);
    expect((await chefe.req('PUT', `/v1/processes/${docId}`, { ...DOC, version: 1 })).status).toBe(400);
    const u = await chefe.req('PUT', `/v1/processes/${docId}`, { ...DOC, steps: [...DOC.steps, { text: 'Enviar foto do livro ao gestor' }], version: 1, changeNote: 'Acrescentado envio ao gestor' });
    expect(u.body.version).toBe(2);
    expect((await chefe.req('PUT', `/v1/processes/${docId}`, { ...DOC, version: 1, changeNote: 'Versão antiga' })).body.error).toBe('stale');
    const v = (await sai.req('GET', `/v1/processes/${docId}`)).body.versions;
    expect(v.map((x: { note: string }) => x.note)).toEqual(['Acrescentado envio ao gestor', 'Criação']);
    expect((await sai.req('GET', `/v1/processes/${docId}/versions/1`)).body.steps).toHaveLength(3);
    await expect((async () => { const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); try { await c.query('update process_doc_version set change_note = $1', ['x']); } finally { await c.end(); } })()).rejects.toThrow(/append-only/);
    doc2 = (await sai.req('POST', '/v1/processes', { ...DOC, title: 'Encomendas ao fornecedor' })).body.id;
    expect((await B.c.req('GET', `/v1/processes/${docId}`)).status).toBe(404);
    expect((await colega.req('GET', '/v1/processes?q=caixa')).body.items).toHaveLength(1);
  });
});

describe('E6-D passagem de testemunho', () => {
  it('cessação imediata de quem é dono de procedimentos é bloqueada', async () => {
    const r = await status('TERMINATED');
    expect(r.status).toBe(409); expect(r.body.error).toBe('handover_required');
  });

  it('cessação pendente abre a passagem com um item por procedimento + itens fixos', async () => {
    const r = await status('TERMINATION_PENDING', { effectiveDate: tomorrow() });
    expect(r.status).toBe(200); handoverId = r.body.handoverId;
    const h = (await chefe.req('GET', `/v1/handovers/${handoverId}`)).body;
    expect(h.items.filter((i: { kind: string }) => i.kind === 'process')).toHaveLength(2);
    expect(h.items).toHaveLength(5);
    expect((await status('TERMINATED')).body.error).toBe('handover_incomplete');
    expect((await colega.req('GET', `/v1/handovers/${handoverId}`)).status).toBe(404);
    expect((await sai.req('GET', `/v1/handovers/${handoverId}`)).body.viewer.leaving).toBe(true);
    expect((await chefe.req('GET', '/v1/handovers')).body.items).toHaveLength(1);
  });

  it('quem sai acrescenta itens mas não confirma; procedimento exige novo dono activo ≠ quem sai', async () => {
    expect((await sai.req('POST', `/v1/handovers/${handoverId}/items`, { kind: 'tasks', title: 'Proposta para o cliente X a meio' })).status).toBe(201);
    const h = (await chefe.req('GET', `/v1/handovers/${handoverId}`)).body;
    const proc = h.items.find((i: { processId: string }) => i.processId === docId);
    const url = `/v1/handovers/${handoverId}/items/${proc.id}/complete`;
    expect((await sai.req('POST', url, { newOwnerEmployeeId: E.colega })).status).toBe(403);
    expect((await chefe.req('POST', url, {})).body.error).toBe('new_owner_required');
    expect((await chefe.req('POST', url, { newOwnerEmployeeId: E.sai })).body.error).toBe('invalid_owner');
    expect((await chefe.req('POST', url, { newOwnerEmployeeId: E.colega, note: 'Revisto com o titular a 9/12' })).body.status).toBe('DONE');
    const d = (await colega.req('GET', `/v1/processes/${docId}`)).body;
    expect(d.owner.id).toBe(E.colega); expect(d.canEdit).toBe(true);
    expect(d.versions[0].note).toContain('Passagem de testemunho');
    expect((await chefe.req('POST', `/v1/handovers/${handoverId}/close`)).body.error).toBe('items_pending');
  });

  it('concluir todos os itens desbloqueia a cessação', async () => {
    const h = (await hr.req('GET', `/v1/handovers/${handoverId}`)).body;
    for (const i of h.items.filter((x: { status: string }) => x.status === 'PENDING'))
      expect((await hr.req('POST', `/v1/handovers/${handoverId}/items/${i.id}/complete`, i.kind === 'process' ? { newOwnerEmployeeId: E.chefe } : { note: 'Entregue' })).status).toBe(200);
    expect((await hr.req('POST', `/v1/handovers/${handoverId}/close`)).body.status).toBe('DONE');
    expect((await hr.req('GET', `/v1/processes?ownerEmployeeId=${E.sai}`)).body.items).toHaveLength(0);
    expect((await status('TERMINATED')).status).toBe(200);
  });

  it('excepção do RH: com motivo, só RH, fica registada', async () => {
    const ug = await user('saida2@alfa.example', ['employee']); const s2 = await loginWithMfa(app, 'saida2@alfa.example');
    const id = await emp('K-4', 'Saída Imediata', { userId: ug, managerEmployeeId: E.chefe });
    await s2.req('POST', '/v1/processes', { ...DOC, title: 'Pagamentos a fornecedores' });
    const o = await hr.req('POST', `/v1/employees/${id}/handover`);
    expect(o.status).toBe(201);
    expect((await chefe.req('POST', `/v1/handovers/${o.body.id}/waive`, { reason: 'Saída imediata por justa causa' })).status).toBe(403);
    expect((await hr.req('POST', `/v1/handovers/${o.body.id}/waive`, { reason: 'curto' })).status).toBe(400);
    const w = await hr.req('POST', `/v1/handovers/${o.body.id}/waive`, { reason: 'Saída imediata por justa causa' });
    expect(w.body).toEqual({ status: 'WAIVED', pendingItems: 4 });
    const v = (await hr.req('GET', `/v1/employees/${id}`)).body.version;
    expect((await hr.req('POST', `/v1/employees/${id}/status`, { to: 'TERMINATED', reason: 'Justa causa', version: v })).status).toBe(200);
    // procedimento órfão continua visível e marcado para reatribuir
    const list = (await hr.req('GET', '/v1/processes?q=Pagamentos')).body.items;
    expect(list[0].owner.leaving).toBe(true);
  });
});
