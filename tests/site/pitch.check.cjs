// Verificação do pitch deck: 2 páginas A4, nenhum cartão cortado, PDF com 2 páginas.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const HTML = path.resolve(__dirname, '../../pitch/tursiopsx-pitch.html');
const PDF = path.resolve(__dirname, '../../pitch/tursiopsx-pitch.pdf');
const pdfPages = buf => (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
(async () => {
  const b = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const p = await b.newPage({ viewport: { width: 1123, height: 794 } });
  try {
    await p.goto('file://' + HTML);
    await p.emulateMedia({ media: 'print' });
    assert.equal((await p.$$('.page')).length, 2, 'o pitch tem de ter exactamente 2 páginas');
    const cut = await p.$$eval('.g', els => els.filter(e => e.scrollHeight > e.clientHeight + 2).map(e => (e.querySelector('h2') || e).textContent.trim().slice(0, 40) + ' (+' + (e.scrollHeight - e.clientHeight) + 'px)'));
    assert.deepEqual(cut, [], 'cartões com texto cortado: ' + cut.join('; '));
    const out = await p.$$eval('.wrap', ws => ws.filter(w => { const r = w.getBoundingClientRect(), pg = w.closest('.page').getBoundingClientRect(); return r.bottom > pg.bottom + 1 || w.scrollHeight > w.clientHeight + 2; }).length);
    assert.equal(out, 0, 'conteúdo a sair da página');
    const fresh = await p.pdf({ width: '297mm', height: '210mm', printBackground: true });
    assert.equal(pdfPages(fresh), 2, 'o HTML gera um PDF com 2 páginas');
    assert.equal(pdfPages(fs.readFileSync(PDF)), 2, 'o PDF no repositório tem 2 páginas');
    console.log('pitch: ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
})();
