/* Tursiops X — motor de payroll (Moçambique). Funções puras, sem DOM.
   INSS: trabalhador 3%, entidade empregadora 4% (Lei 4/2007 e regulamento).
   IRPS: tabela de retenção na fonte, 1.ª categoria (CIRPS, art. 65-A).
   Fonte da tabela: OCAM, formação contínua IRPS (2024). Confirmar alterações anuais
   com contabilista/AT antes de uso real; a tabela é configurável. */
(function (root) {
  'use strict';
  var IRPS_TABLE = [ // [limite inferior, [0,1,2,3,4+ dependentes], coeficiente]; null = não há retenção
    [0, [0, 0, 0, 0, 0], 0],
    [20250, [0, null, null, null, null], 0.10],
    [20750, [50, 0, null, null, null], 0.10],
    [21000, [75, 25, 0, null, null], 0.10],
    [21250, [100, 50, 25, 0, null], 0.10],
    [21750, [150, 100, 75, 50, 0], 0.10],
    [22250, [200, 150, 125, 100, 50], 0.15],
    [32750, [1775, 1725, 1700, 1675, 1625], 0.20],
    [60750, [7375, 7325, 7300, 7275, 7225], 0.25],
    [144750, [28375, 28325, 28300, 28275, 28225], 0.32]
  ];
  var r2 = function (n) { return Math.round(n * 100) / 100; };

  function irps(gross, dependents, table) {
    table = table || IRPS_TABLE;
    var d = Math.min(Math.max(dependents | 0, 0), 4), row = table[0];
    for (var i = 0; i < table.length; i++) if (gross >= table[i][0]) row = table[i];
    if (row[0] === 0) return 0;
    var base = row[1][d];
    if (base == null) return 0; // abaixo do limiar para este nº de dependentes
    return r2(base + (gross - row[0]) * row[2]);
  }

  // e: { base, allowances, dependents }  v: { overtimeHours, absenceDays, bonus, advance }
  function payslip(e, v, cfg) {
    cfg = cfg || {}; v = v || {};
    var hourly = e.base / (cfg.monthHours || 195);
    var overtime = r2((v.overtimeHours || 0) * hourly * (cfg.overtimeRate || 1.5));
    var absence = r2((v.absenceDays || 0) * e.base / 30);
    var gross = r2(e.base + (e.allowances || 0) + overtime + (v.bonus || 0) - absence);
    var inssW = r2(gross * (cfg.inssWorker == null ? 0.03 : cfg.inssWorker));
    var inssE = r2(gross * (cfg.inssEmployer == null ? 0.04 : cfg.inssEmployer));
    var tax = irps(gross, e.dependents, cfg.irpsTable);
    var advance = v.advance || 0;
    var net = r2(gross - inssW - tax - advance);
    return { base: e.base, allowances: e.allowances || 0, overtime: overtime, bonus: v.bonus || 0, absence: absence, gross: gross, inssW: inssW, irps: tax, advance: advance, net: net, inssE: inssE, cost: r2(gross + inssE) };
  }

  var api = { IRPS_TABLE: IRPS_TABLE, irps: irps, payslip: payslip, r2: r2 };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TXPayroll = api;
})(this);
