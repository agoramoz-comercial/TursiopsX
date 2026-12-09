// Testes do motor de payroll (INSS/IRPS) — node --test tests/site/payroll-engine.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../assets/js/payroll-engine.js');

test('IRPS: exemplos oficiais (CIRPS art. 65-A)', () => {
  assert.equal(P.irps(125000, 0), 23437.5); // OCAM 2024
  assert.equal(P.irps(25000, 0), 612.5);
});
test('IRPS: isenção abaixo do limiar e por dependentes', () => {
  assert.equal(P.irps(20000, 0), 0);
  assert.equal(P.irps(20500, 0), 25);
  assert.equal(P.irps(20500, 1), 0);
  assert.equal(P.irps(22000, 4), 25);
});
test('IRPS: 4+ dependentes usa a última coluna', () => {
  assert.equal(P.irps(200000, 6), P.irps(200000, 4));
});
test('payslip: INSS 3%/4%, horas extra, faltas e líquido', () => {
  const s = P.payslip({ base: 30000, allowances: 2000, dependents: 1 }, { overtimeHours: 10, absenceDays: 1, advance: 1000 });
  assert.equal(s.overtime, P.r2(10 * 30000 / 195 * 1.5));
  assert.equal(s.absence, 1000);
  assert.equal(s.gross, P.r2(30000 + 2000 + s.overtime - 1000));
  assert.equal(s.inssW, P.r2(s.gross * 0.03));
  assert.equal(s.inssE, P.r2(s.gross * 0.04));
  assert.equal(s.net, P.r2(s.gross - s.inssW - s.irps - 1000));
  assert.equal(s.cost, P.r2(s.gross + s.inssE));
});
