// E2E do protótipo Professional (file://, sem servidor). Falha com exit 1.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
const U = 'file://' + path.resolve(__dirname, '../../professional.html');
(async () => {
  const b = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const p = await (await b.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true })).newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  p.on('dialog', d => d.accept('Nota de teste'));
  const go = async h => { await p.goto(U + h); await p.waitForTimeout(150); };
  const role = async r => { await p.selectOption('#es-role', r); await p.waitForTimeout(150); };
  try {
    await go('#/dash'); await role('admin'); await go('#/dash');
    assert.ok(await p.isVisible('.pr-chart'), 'gráfico do painel');
    await role('rh'); await go('#/payroll');
    await p.fill('[data-var="bonus"][data-emp="e6"]', '3000');
    await p.dispatchEvent('[data-var="bonus"][data-emp="e6"]', 'change');
    await p.click('[data-act="calc"]');
    await p.click('[data-act="submit-run"]');
    await go('#/approvals');
    assert.equal(await p.$('[data-act="approve-run"]'), null, 'RH não pode aprovar o que submeteu');
    await role('admin'); await go('#/approvals');
    await p.click('[data-act="approve-run"]');
    await role('rh'); await go('#/payroll');
    assert.match(await p.textContent('.es-head'), /Aprovado/);
    const dl = p.waitForEvent('download'); await p.click('[data-act="pay"]'); assert.match((await dl).suggestedFilename(), /banco/);
    await role('colab'); await go('#/portal');
    await p.click('.es-list a'); await p.waitForTimeout(150);
    assert.match(await p.textContent('h1'), /Recibo de vencimento/);
    await go('#/payroll');
    assert.doesNotMatch(await p.textContent('h1'), /Payroll/, 'colaborador sem acesso ao payroll');
    await role('rh'); await go('#/irps');
    await p.fill('#sim-g', '125000'); await p.waitForTimeout(100);
    assert.match(await p.textContent('#sim-o'), /23[\s.]437,50/);
    assert.equal(await p.$$eval('[style]', els => els.length), 0, 'sem estilos inline (CSP)');
    assert.deepEqual(errs, [], 'sem erros na consola');
    console.log('professional e2e: ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
})();
