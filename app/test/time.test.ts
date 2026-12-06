import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { adminWithMfa, Client, dropDb, freshDb, login, loginWithMfa, makeApp, PASS } from './setup.js';
import { workingDays, addDays } from '../src/time/workdays.js';
import { processOutbox, MAX_ATTEMPTS } from '../src/notify/worker.js';

let db: Db, app: FastifyInstance, dbName: string, adminUrl: string;
let A: Awaited<ReturnType<typeof adminWithMfa>>, B: Awaited<ReturnType<typeof adminWithMfa>>;
let hr: Client, mgr: Client, col: Client, peer: Client, med: Client, mgr2: Client;
const E: Record<string, string> = {};
const Y = new Date().getUTCFullYear() + 1;
/** segunda-feira da semana n (1..50) do ano Y */
const monday = (n: number) => { const d = new Date(Date.UTC(Y, 0, 1)); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); d.setUTCDate(d.getUTCDate() + 7 * (n - 1)); return d.toISOString().slice(0, 10); };
let k = 0; const key = () => ({ headers: { 'idempotency-key': 'idem-key-' + ++k } });

async function user(email: string, roles: string[]) { return (await A.c.req('POST', '/v1/users', { email, fullName: 'U ' + email.split('@')[0], roleKeys: roles, initialPassword: PASS })).body.id as string; }
async function emp(no: string, name: string, extra: Record<string, unknown>) {
  const r = await hr.req('POST', '/v1/employees', { employeeNo: no, fullName: name, hireDate: '2024-01-15', jobTitle: 'T', contractType: 'Prazo certo', ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.id as string;
}

beforeAll(async () => {
  ({ db, dbName, adminUrl } = await freshDb());
  app = await makeApp(db);
  A = await adminWithMfa(app, 'Empresa Alfa Lda', 'admin@alfa.example');
  B = await adminWithMfa(app, 'Empresa Beta Lda', 'admin@beta.example');
  await user('rh@alfa.example', ['hr']); hr = await loginWithMfa(app, 'rh@alfa.example');
  const um = await user('gestor@alfa.example', ['manager']), uc = await user('colab@alfa.example', ['employee']), up = await user('par@alfa.example', ['employee']);
  const um2 = await user('gestor2@alfa.example', ['manager']); await user('med@alfa.example', ['hr', 'hr_medical']);
  E.dir = await emp('D-1', 'Directora', {});
  E.mgr = await emp('D-2', 'Gestor Um', { managerEmployeeId: E.dir, userId: um });
  E.col = await emp('D-3', 'Colaboradora', { managerEmployeeId: E.mgr, userId: uc });
  E.peer = await emp('D-4', 'Colega Par', { managerEmployeeId: E.mgr, userId: up });
  E.mgr2 = await emp('D-5', 'Gestor Dois', { managerEmployeeId: E.dir, userId: um2 });
  mgr = await login(app, 'gestor@alfa.example'); col = await login(app, 'colab@alfa.example'); peer = await login(app, 'par@alfa.example');
  mgr2 = await login(app, 'gestor2@alfa.example'); med = await loginWithMfa(app, 'med@alfa.example');
});
afterAll(async () => { await app?.close(); await db?.end(); await dropDb(dbName); });

describe('E2-1 política versionada e feriados', () => {
  it('dias úteis excluem fins de semana e feriados; meio dia', () => {
    const h = new Set(['2027-03-03']);
    expect(workingDays('2027-03-01', '2027-03-07', { weekendDays: [0, 6], holidays: h })).toBe(4);
    expect(workingDays('2027-03-01', '2027-03-05', { weekendDays: [0, 6], holidays: new Set(), halfDayEnd: true })).toBe(4.5);
  });
  it('sem política: pedido recusado com mensagem clara', async () => {
    const r = await col.req('POST', '/v1/leave/requests', { startDate: monday(10), endDate: addDays(monday(10), 4) }, key());
    expect(r.body.error).toBe('no_policy');
  });
  it('RH cria versão; colaborador não pode', async () => {
    expect((await col.req('POST', '/v1/leave/policy', { rules: { annualDays: 22 } })).status).toBe(403);
    const r = await hr.req('POST', '/v1/leave/policy', { activeFrom: '2020-01-01', rules: { annualDays: 22, minNoticeDays: 5, maxConsecutiveDays: 15 } });
    expect(r.body.version).toBe(1);
    expect((await hr.req('POST', '/v1/leave/policy', { rules: { annualDays: 22, foo: 1 } })).status).toBe(400);
    const g = await col.req('GET', '/v1/leave/policy');
    expect(g.body.current.rules.annualDays).toBe(22); expect(g.body.disclaimer).toMatch(/não valida conformidade legal/);
  });
  it('versões antigas são imutáveis na BD', async () => {
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    await expect(a.query('update leave_policy set rules = $1', ['{}'])).rejects.toThrow(/versioned/);
    await a.end();
  });
  it('feriados configuráveis', async () => {
    expect((await hr.req('PUT', `/v1/holidays/${addDays(monday(12), 2)}`, { name: 'Feriado de teste' })).status).toBe(200);
    expect((await col.req('GET', `/v1/holidays?year=${Y}`)).body.items).toHaveLength(1);
  });
});

describe('E2-2/E2-3 pedido, reserva e aprovação', () => {
  let id: string, v: number;
  it('cotação considera feriado', async () => {
    const q = await col.req('POST', '/v1/leave/quote', { startDate: monday(12), endDate: addDays(monday(12), 4) });
    expect(q.body).toMatchObject({ workingDays: 4, available: 22, availableAfter: 18, approverEmployeeId: E.mgr });
  });
  it('exige Idempotency-Key; duplo envio não duplica', async () => {
    expect((await col.req('POST', '/v1/leave/requests', { startDate: monday(12), endDate: addDays(monday(12), 4) })).body.error).toBe('idempotency_key_required');
    const h = key();
    const a = await col.req('POST', '/v1/leave/requests', { startDate: monday(12), endDate: addDays(monday(12), 4), note: 'Viagem' }, h);
    const b = await col.req('POST', '/v1/leave/requests', { startDate: monday(12), endDate: addDays(monday(12), 4), note: 'Viagem' }, h);
    expect(a.status).toBe(201); expect(b.body.replayed).toBe(true); id = a.body.id; v = a.body.version;
    const bal = (await col.req('GET', `/v1/leave/balance?cycle=${Y}`)).body;
    expect(bal).toMatchObject({ reserved: 4, used: 0, available: 18 });
  });
  it('sobreposição bloqueada pela BD', async () => {
    expect((await col.req('POST', '/v1/leave/requests', { startDate: addDays(monday(12), 3), endDate: addDays(monday(12), 8) }, key())).body.error).toBe('overlap');
  });
  it('regras: antecedência, máximo consecutivo, saldo, ano cruzado', async () => {
    const t = new Date().toISOString().slice(0, 10);
    expect((await col.req('POST', '/v1/leave/requests', { startDate: addDays(t, 1), endDate: addDays(t, 1) }, key())).body.error).toBe('notice');
    expect((await col.req('POST', '/v1/leave/requests', { startDate: monday(20), endDate: addDays(monday(20), 25) }, key())).body.error).toBe('too_long');
    expect((await col.req('POST', '/v1/leave/requests', { startDate: `${Y}-12-28`, endDate: `${Y + 1}-01-04` }, key())).body.error).toBe('crosses_cycle');
  });
  it('gestor de outra equipa não decide; colega também não', async () => {
    expect((await mgr2.req('POST', `/v1/leave/requests/${id}/decision`, { decision: 'approve', version: v })).status).toBe(403);
    expect((await peer.req('POST', `/v1/leave/requests/${id}/decision`, { decision: 'approve', version: v })).status).toBe(403);
  });
  it('rejeitar/devolver exigem motivo', async () => {
    expect((await mgr.req('POST', `/v1/leave/requests/${id}/decision`, { decision: 'reject', version: v })).body.error).toBe('reason_required');
  });
  it('gestor aprova: reservado -> usado; colaborador é notificado', async () => {
    const r = await mgr.req('POST', `/v1/leave/requests/${id}/decision`, { decision: 'approve', version: v });
    expect(r.body.status).toBe('APPROVED');
    expect((await col.req('GET', `/v1/leave/balance?cycle=${Y}`)).body).toMatchObject({ reserved: 0, used: 4, available: 18 });
    expect((await col.req('GET', '/v1/notifications')).body.items.map((n: { title: string }) => n.title)).toContain('Férias aprovadas');
  });
  it('decisão concorrente / repetida -> 409 stale', async () => {
    expect((await mgr.req('POST', `/v1/leave/requests/${id}/decision`, { decision: 'approve', version: v })).body.error).toBe('stale');
  });
  it('ninguém aprova o próprio pedido (nem com escopo tenant)', async () => {
    const r = await mgr.req('POST', '/v1/leave/requests', { startDate: monday(14), endDate: addDays(monday(14), 1) }, key());
    const self = await mgr.req('POST', `/v1/leave/requests/${r.body.id}/decision`, { decision: 'approve', version: r.body.version });
    expect(self.body.error).toBe('self_approval');
    // a Directora (aprovadora) não tem conta: o pedido escala para quem tem leave.approve com escopo organização
    const hrInbox = (await hr.req('GET', '/v1/notifications')).body.items;
    expect(hrInbox.map((n: { title: string }) => n.title)).toContain('Novo pedido de férias');
    expect((await hr.req('POST', `/v1/leave/requests/${r.body.id}/decision`, { decision: 'approve', version: r.body.version })).body.status).toBe('APPROVED');
  });
  it('devolver -> reenviar recalcula a reserva', async () => {
    const r = await col.req('POST', '/v1/leave/requests', { startDate: monday(16), endDate: addDays(monday(16), 4) }, key());
    const d = await mgr.req('POST', `/v1/leave/requests/${r.body.id}/decision`, { decision: 'return', reason: 'Escolha outra semana', version: r.body.version });
    expect(d.body.status).toBe('RETURNED_FOR_CHANGES');
    const u = await col.req('PUT', `/v1/leave/requests/${r.body.id}`, { startDate: monday(17), endDate: addDays(monday(17), 1), version: d.body.version });
    expect(u.body.status).toBe('PENDING_APPROVAL');
    expect((await col.req('GET', `/v1/leave/balance?cycle=${Y}`)).body).toMatchObject({ reserved: 2, used: 4, available: 16 });
    const c = await col.req('POST', `/v1/leave/requests/${r.body.id}/cancel`, { version: u.body.version });
    expect(c.body.status).toBe('CANCELLED');
    expect((await col.req('GET', `/v1/leave/balance?cycle=${Y}`)).body.reserved).toBe(0);
  });
  it('cancelar férias aprovadas exige decisão e devolve os dias', async () => {
    const c = await col.req('POST', `/v1/leave/requests/${id}/cancel`, { version: v + 1 });
    expect(c.body.status).toBe('CANCELLATION_REQUESTED');
    const d = await mgr.req('POST', `/v1/leave/requests/${id}/cancellation-decision`, { approve: true, version: c.body.version });
    expect(d.body.status).toBe('CANCELLED');
    expect((await col.req('GET', `/v1/leave/balance?cycle=${Y}`)).body).toMatchObject({ used: 0, available: 22 });
  });
  it('saldo insuficiente e ajuste auditado pelo RH', async () => {
    expect((await col.req('POST', '/v1/leave/requests', { startDate: monday(30), endDate: addDays(monday(30), 4) }, key())).status).toBe(201);
    for (let w = 31; w <= 34; w++) await col.req('POST', '/v1/leave/requests', { startDate: monday(w), endDate: addDays(monday(w), 4) }, key());
    const over = await col.req('POST', '/v1/leave/requests', { startDate: monday(36), endDate: addDays(monday(36), 4) }, key());
    expect(over.body.error).toBe('insufficient_balance');
    expect((await mgr.req('POST', '/v1/leave/balance/adjustments', { employeeId: E.col, cycle: Y, delta: 3, reason: 'Compensação' })).status).toBe(403);
    expect((await hr.req('POST', '/v1/leave/balance/adjustments', { employeeId: E.col, cycle: Y, delta: 3, reason: 'Compensação acordada' })).status).toBe(201);
    const bal = (await col.req('GET', `/v1/leave/balance?cycle=${Y}`)).body;
    expect(bal.adjusted).toBe(3); expect(bal.adjustments[0].reason).toBe('Compensação acordada');
  });
  it('colaborador não vê saldo de outro; outra empresa não vê nada', async () => {
    expect((await col.req('GET', `/v1/leave/balance?employeeId=${E.peer}`)).status).toBe(403);
    expect((await B.c.req('GET', `/v1/leave/requests/${id}`)).status).toBe(404);
  });
});

describe('E2-4 delegação', () => {
  it('gestor delega; o delegado decide pedidos da equipa durante o período', async () => {
    const t = new Date().toISOString().slice(0, 10);
    const r = await peer.req('POST', '/v1/leave/requests', { startDate: monday(40), endDate: addDays(monday(40), 1) }, key());
    expect((await mgr2.req('POST', `/v1/leave/requests/${r.body.id}/decision`, { decision: 'approve', version: r.body.version })).status).toBe(403);
    const d = await mgr.req('POST', '/v1/leave/delegations', { delegateEmployeeId: E.mgr2, startsOn: t, endsOn: addDays(t, 10) });
    expect(d.status).toBe(201);
    expect((await mgr2.req('GET', '/v1/leave/requests?scope=team')).body.items.map((x: { id: string }) => x.id)).toContain(r.body.id);
    expect((await mgr2.req('POST', `/v1/leave/requests/${r.body.id}/decision`, { decision: 'approve', version: r.body.version })).body.status).toBe('APPROVED');
    await mgr.req('POST', `/v1/leave/delegations/${d.body.id}/revoke`);
    const r2 = await peer.req('POST', '/v1/leave/requests', { startDate: monday(42), endDate: monday(42) }, key());
    expect((await mgr2.req('POST', `/v1/leave/requests/${r2.body.id}/decision`, { decision: 'approve', version: r2.body.version })).status).toBe(403);
  });
});

describe('E2-5 ausências e confidencialidade', () => {
  let sick: string, cats: Record<string, string> = {};
  beforeAll(async () => { for (const c of (await col.req('GET', '/v1/absence-categories')).body.items) cats[c.name] = c.id; });
  it('categorias por defeito criadas no registo da empresa', () => { expect(Object.keys(cats)).toEqual(expect.arrayContaining(['Doença', 'Justificada', 'Injustificada'])); });
  it('categoria confidencial não pode mostrar justificativo ao gestor', async () => {
    expect((await hr.req('POST', '/v1/absence-categories', { name: 'Teste', requiresProof: true, confidentiality: 'confidential', managerSeesProof: true })).status).toBe(400);
  });
  it('doença sem justificativo fica a aguardar; depois em análise', async () => {
    const r = await col.req('POST', '/v1/absences', { categoryId: cats['Doença'], startDate: '2026-11-02', endDate: '2026-11-03', note: 'Febre' });
    expect(r.body.status).toBe('JUSTIFICATION_REQUIRED'); sick = r.body.id;
    const p = await col.req('POST', `/v1/absences/${sick}/proof`, { proof: 'Atestado médico — Dr. X (sintético)', version: 1 });
    expect(p.body.status).toBe('UNDER_REVIEW');
  });
  it('gestor vê apenas o estado: sem categoria, nota nem justificativo', async () => {
    const v = (await mgr.req('GET', `/v1/absences/${sick}`)).body;
    expect(v).toMatchObject({ category: 'Ausência', proof: 'restricted', status: 'UNDER_REVIEW' });
    expect(v.note).toBeUndefined(); expect(v.categoryId).toBeUndefined();
    expect((await mgr.req('GET', `/v1/absences/${sick}?reveal=proof`)).body.error).toBe('proof_restricted');
    expect((await mgr.req('POST', `/v1/absences/${sick}/decision`, { decision: 'justify', version: 2 })).status).toBe(403);
  });
  it('RH comum também não vê justificativo altamente restrito; RH saúde vê e fica auditado', async () => {
    expect((await hr.req('GET', `/v1/absences/${sick}`)).body.proof).toBe('restricted');
    const m = (await med.req('GET', `/v1/absences/${sick}?reveal=proof`)).body;
    expect(m.proof).toMatch(/Atestado/); expect(m.category).toBe('Doença');
    const acts = (await A.c.req('GET', '/v1/audit?limit=200')).body.items;
    const viewed = acts.find((a: { action: string }) => a.action === 'absence.proof_viewed');
    expect(viewed.diff.confidentiality).toBe('highly_restricted');
    expect(JSON.stringify(acts)).not.toMatch(/Atestado|Febre/);
  });
  it('justificativo cifrado na BD', async () => {
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    const row = (await a.query('select proof_enc from absence where id = $1', [sick])).rows[0]; await a.end();
    expect(row.proof_enc).not.toMatch(/Atestado/);
  });
  it('RH decide; o próprio não; gestor decide categoria interna da equipa', async () => {
    expect((await col.req('POST', `/v1/absences/${sick}/decision`, { decision: 'justify', version: 2 })).body.error).toBe('self_approval');
    expect((await hr.req('POST', `/v1/absences/${sick}/decision`, { decision: 'justify', version: 2 })).body.status).toBe('JUSTIFIED');
    const j = await col.req('POST', '/v1/absences', { categoryId: cats['Justificada'], startDate: '2026-11-10', endDate: '2026-11-10', note: 'Assunto pessoal' });
    const mv = (await mgr.req('GET', `/v1/absences/${j.body.id}`)).body;
    expect(mv.category).toBe('Justificada'); expect(mv.note).toBe('Assunto pessoal');
    expect((await mgr.req('POST', `/v1/absences/${j.body.id}/decision`, { decision: 'unjustify', version: 1 })).body.error).toBe('reason_required');
    expect((await mgr.req('POST', `/v1/absences/${j.body.id}/decision`, { decision: 'justify', version: 1 })).body.status).toBe('JUSTIFIED');
  });
  it('gestor regista ausência da equipa mas não de fora dela', async () => {
    expect((await mgr.req('POST', '/v1/absences', { employeeId: E.peer, categoryId: cats['Injustificada'], startDate: '2026-11-11', endDate: '2026-11-11' })).status).toBe(201);
    expect((await mgr.req('POST', '/v1/absences', { employeeId: E.mgr2, categoryId: cats['Injustificada'], startDate: '2026-11-11', endDate: '2026-11-11' })).status).toBe(403);
  });
});

describe('E2-6 calendário da equipa', () => {
  it('colega vê "Ausente" sem motivo; gestor vê categoria só se interna', async () => {
    const pc = (await peer.req('GET', '/v1/calendar?from=2026-11-01&to=2026-11-30')).body;
    const ofCol = pc.events.filter((e: { employeeId: string; type: string }) => e.employeeId === E.col && e.type === 'absence');
    expect(ofCol.length).toBe(2); expect(ofCol.every((e: { label: string }) => e.label === 'Ausente')).toBe(true);
    const mc = (await mgr.req('GET', '/v1/calendar?from=2026-11-01&to=2026-11-30')).body.events.filter((e: { employeeId: string; type: string }) => e.employeeId === E.col && e.type === 'absence').map((e: { label: string }) => e.label).sort();
    expect(mc).toEqual(['Ausência', 'Justificada']);
  });
  it('intervalo limitado e férias aparecem', async () => {
    expect((await mgr.req('GET', `/v1/calendar?from=${Y}-01-01&to=${Y}-12-31`)).status).toBe(400);
    const r = (await mgr.req('GET', `/v1/calendar?from=${monday(30)}&to=${addDays(monday(30), 30)}`)).body;
    expect(r.events.some((e: { type: string; employeeId: string }) => e.type === 'leave' && e.employeeId === E.col)).toBe(true);
  });
});

describe('E2-7 notificações', () => {
  it('preferências: desligar email para um tipo', async () => {
    await mgr.req('PUT', '/v1/notification-preferences', { items: [{ kind: 'leave.submitted', inApp: true, email: false }] });
    await col.req('POST', '/v1/leave/requests', { startDate: monday(44), endDate: monday(44) }, key());
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    const last = (await a.query("select email_status from notification n join app_user u on u.id = n.user_id where u.email = 'gestor@alfa.example' order by n.created_at desc limit 1")).rows[0];
    await a.end();
    expect(last.email_status).toBe('SKIPPED');
  });
  it('outbox: envia, re-tenta com backoff e manda para DLQ após o máximo', async () => {
    const sent: string[] = [];
    const r1 = await processOutbox(db, { async send(m) { sent.push(m.to); } }, 500);
    expect(r1.sent).toBeGreaterThan(0); expect(sent.every((t) => t.endsWith('.example'))).toBe(true);
    // volta a ligar o email do gestor: o próximo pedido gera exactamente 1 email pendente
    await mgr.req('PUT', '/v1/notification-preferences', { items: [{ kind: 'leave.submitted', inApp: true, email: true }] });
    await col.req('POST', '/v1/leave/requests', { startDate: monday(48), endDate: monday(48) }, key());
    const a = new pg.Client({ connectionString: adminUrl }); await a.connect();
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      await a.query("update notification set next_attempt_at = now() where email_status = 'PENDING'");
      const r = await processOutbox(db, { async send() { throw new Error('smtp down'); } }, 500);
      if (i < MAX_ATTEMPTS) expect(r.retry).toBe(1); else expect(r.dead).toBe(1);
    }
    const dead = (await a.query("select attempts, last_error from notification where email_status = 'DEAD'")).rows;
    await a.end();
    expect(dead).toHaveLength(1); expect(dead[0]).toMatchObject({ attempts: MAX_ATTEMPTS, last_error: 'smtp down' });
  });
  it('marcar como lida; não é possível marcar notificação de outro', async () => {
    const n = (await col.req('GET', '/v1/notifications?unread=true')).body.items[0];
    expect((await mgr.req('POST', `/v1/notifications/${n.id}/read`)).status).toBe(404);
    expect((await col.req('POST', `/v1/notifications/${n.id}/read`)).status).toBe(200);
  });
});

describe('auditoria E2', () => {
  it('cadeia íntegra', async () => {
    const acts = (await A.c.req('GET', '/v1/audit?limit=200')).body.items.map((i: { action: string }) => i.action);
    for (const a of ['policy.versioned', 'leave.submitted', 'leave.approved', 'leave.returned_for_changes', 'leave.cancellation_approved', 'leave.balance_adjusted', 'delegation.created', 'absence.reported', 'absence.justified'])
      expect(acts).toContain(a);
    expect((await A.c.req('GET', '/v1/audit/verify')).body.ok).toBe(true);
  });
});
