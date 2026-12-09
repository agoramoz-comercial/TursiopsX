// Modelo de projecções e avaliação do pitch TursiopsX (estimativas, a validar).
// node pitch/model.mjs
const FX = 64; // MZN por US$ (pressuposto)
const base = { pepm: 3.0, clients: [40, 150, 340], avgEmp: [55, 60, 65], impl: 600, modules: 0.25, costs: [300e3, 480e3, 720e3] };
const years = [2027, 2028, 2029];
const out = years.map((y, i) => {
  const c = base.clients[i], prev = i ? base.clients[i - 1] : 0;
  const avgC = (c + prev) / 2;                       // clientes médios no ano
  const subs = avgC * base.avgEmp[i] * base.pepm * 12;
  const mods = subs * base.modules;                  // recrutamento, payroll avançado, IA
  const impl = (c - prev) * base.impl;               // implementação + migração
  const rev = subs + mods + impl;
  const arr = c * base.avgEmp[i] * base.pepm * 12 * (1 + base.modules);
  return { y, c, workers: c * base.avgEmp[i], subs, mods, impl, rev, arr, cost: base.costs[i], ebit: rev - base.costs[i] };
});
const k = v => (v / 1e3).toFixed(0) + 'k';
console.table(out.map(o => ({ ano: o.y, clientes: o.c, colaboradores: o.workers, subs: k(o.subs), modulos: k(o.mods), impl: k(o.impl), receita: k(o.rev), ARR_fim: k(o.arr), custos: k(o.cost), resultado: k(o.ebit) })));
// Mercado (INSS 2024: 68.799 empresas, 764.333 trabalhadores por conta de outrem)
const tam = 764333 * base.pepm * 12 * (1 + base.modules);
const sam = 420000 * base.pepm * 12 * (1 + base.modules); // pressuposto: empresas ≥10 colab. em Maputo, Beira, Nampula
console.log('TAM', (tam / 1e6).toFixed(1), 'M  SAM', (sam / 1e6).toFixed(1), 'M  SOM(2029 ARR)', k(out[2].arr));
// Ronda: queima média 18 meses
const burn = 32000, raise = 600000;
console.log('runway meses', (raise / burn).toFixed(1));
// Avaliação
const berkus = [400, 450, 300, 250, 150].reduce((a, b) => a + b, 0) * 1e3; // ideia, protótipo, equipa, parcerias, vendas
const scorecard = 2.0e6 * 1.05;  // mediana pré-money pré-seed África Subsariana ~US$2,0M × factor
const vc = out[2].arr * 6 / Math.pow(1 + 0.6, 3) / 1; // múltiplo 6x ARR 2029, TIR alvo 60%
console.log('Berkus', k(berkus), 'Scorecard', k(scorecard), 'VC', k(vc));
const mid = (berkus + scorecard + vc) / 3;
console.log('média', k(mid), 'diluição', (raise / (mid + raise) * 100).toFixed(1) + '%');
for (const [n, f] of [['conservador', 0.55], ['base', 1], ['optimista', 1.5]]) console.log(n, 'receita 2029', k(out[2].rev * f), 'ARR', k(out[2].arr * f));
// Unit economics (2029, cenário base)
const arpa = 65 * base.pepm * (1 + base.modules), gm = 0.75, churn = 0.015, cac = 1500;
const ltv = arpa * gm / churn;
console.log('ARPA/mês', arpa.toFixed(0), 'LTV', k(ltv), 'LTV/CAC', (ltv / cac).toFixed(1), 'payback meses', (cac / (arpa * gm)).toFixed(1));
