// E2E do protótipo Enterprise (file://, sem servidor). Falha com exit 1.
const { chromium } = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');
const U = 'file://' + path.resolve(__dirname, '../../enterprise.html');
const SHOTS = process.env.SHOTS;
(async () => {
  const b = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const p = await (await b.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true })).newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  p.on('dialog', d => d.accept());
  const go = async h => { await p.goto(U + h); await p.waitForTimeout(150); };
  const role = async r => { await p.selectOption('#es-role', r); await p.waitForTimeout(150); };
  const shot = async n => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, n + '.png'), fullPage: true }); };
  try {
    await go('#/group');
    assert.equal((await p.$$('.es-main tbody tr')).length, 3, 'grupo vê 3 empresas');
    await shot('en-group');
    // multiempresa: o administrador da empresa só vê a sua
    await role('coadmin'); await go('#/group');
    assert.equal((await p.$$('.es-main tbody tr')).length, 1, 'admin da empresa vê só a sua');
    assert.ok(await p.$eval('#en-co', s => s.disabled), 'selector de empresa bloqueado');
    await role('group'); await p.selectOption('#en-co', 'c2'); await p.waitForTimeout(150);
    assert.match(await p.textContent('h1'), /Agro Demo/);
    await p.selectOption('#en-co', 'all'); await p.waitForTimeout(100);
    // BI
    await go('#/bi');
    assert.ok(await p.$('.en-heat'), 'mapa de calor');
    const dl = p.waitForEvent('download');
    await p.click('[data-act="bi-csv"]');
    assert.match((await dl).suggestedFilename(), /bi/);
    await shot('en-bi');
    // IA: alertas com evidência + perguntas
    await go('#/ai');
    const n = (await p.$$('.en-ins')).length;
    assert.ok(n >= 2, 'há alertas de IA');
    assert.match(await p.textContent('.es-main'), /Salário fora do padrão/);
    await p.click('[data-act="ins-no"]'); await p.waitForTimeout(100);
    assert.equal((await p.$$('.en-ins')).length, n - 1, 'descartar remove o alerta');
    await p.fill('#ask-q', 'qual é o custo em Nampula?');
    await p.click('#ask-form button'); await p.waitForTimeout(100);
    assert.match(await p.textContent('#ask-o'), /Agro Demo.*MT/);
    await shot('en-ai');
    // API: chave mostrada uma vez, revogação, webhook só https
    await role('dev'); await go('#/api');
    assert.equal(await p.$('a[href="#/group"]'), null, 'integrador não vê o grupo');
    await p.fill('#key-n', 'Teste CI');
    await p.click('#key-form button'); await p.waitForTimeout(100);
    const key = await p.textContent('.en-key');
    assert.match(key, /^txk_live_[0-9a-f]{32}$/);
    await go('#/integrations'); await go('#/api');
    assert.ok(!(await p.textContent('.es-main')).includes(key), 'chave completa não volta a aparecer');
    await p.click('[data-act="revoke"]'); await p.waitForTimeout(100);
    assert.match(await p.textContent('.es-main'), /Revogada/);
    await p.fill('#hook-u', 'http://inseguro.example');
    await p.click('#hook-form button'); await p.waitForTimeout(100);
    assert.match(await p.textContent('#es-toast'), /https/);
    await p.click('[data-act="ping"]'); await p.waitForTimeout(100);
    assert.match(await p.textContent('.en-hook'), /HTTP 200/);
    await shot('en-api');
    // Integrações e gestor de conta
    await role('group'); await go('#/integrations');
    assert.match(await p.textContent('.en-integ'), /Em roadmap/);
    await p.click('[data-act="integ"][data-id="sso"]'); await p.waitForTimeout(100);
    await go('#/account');
    await p.fill('#tk-s', 'Teste');
    await p.click('#tk-form button'); await p.waitForTimeout(100);
    assert.match(await p.textContent('.es-main'), /T-1043/);
    await go('#/audit');
    assert.match(await p.textContent('.es-audit'), /api\.key_revoked/);
    assert.equal(await p.$$eval('[style]', els => els.length), 0, 'sem estilos inline (CSP)');
    assert.deepEqual(errs, [], 'sem erros na consola');
    console.log('enterprise e2e: ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
})();
