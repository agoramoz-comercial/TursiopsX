/** Gerador de PDFs sintéticos para testes (não é código de produção). */
import { deflateSync } from 'node:zlib';

export type PdfLine = { text: string; size?: number };
export type PdfOpts = { compress?: boolean; cmap?: boolean; objStm?: boolean; perPage?: number };

/** Perfil sintético com o layout do "Guardar em PDF" do LinkedIn (coluna lateral primeiro, depois a principal). */
export function linkedinLines(lang: 'en' | 'pt' = 'pt'): PdfLine[] {
  const pt = lang === 'pt';
  return [
    { text: pt ? 'Contacto' : 'Contact', size: 13 },
    { text: 'ana.sintetica@exemplo.test', size: 10.5 },
    { text: 'www.linkedin.com/in/ana-sintetica-', size: 10.5 },
    { text: '123 (LinkedIn)', size: 10.5 },
    { text: pt ? 'Principais competências' : 'Top Skills', size: 13 },
    { text: 'Contabilidade', size: 10.5 },
    { text: 'Excel avançado', size: 10.5 },
    { text: 'Atendimento ao cliente', size: 10.5 },
    { text: pt ? 'Idiomas' : 'Languages', size: 13 },
    { text: 'Português (Native or Bilingual)', size: 10.5 },
    { text: 'Inglês (Professional Working)', size: 10.5 },
    { text: 'Ana Sintética Exemplo', size: 26 },
    { text: 'Técnica de Contabilidade | Reconciliações e', size: 12 },
    { text: 'fecho mensal', size: 12 },
    { text: 'Maputo, Moçambique', size: 10.5 },
    { text: pt ? 'Resumo' : 'Summary', size: 15.75 },
    { text: 'Cinco anos de experiência em contabilidade de PME.', size: 10.5 },
    { text: pt ? 'Experiência' : 'Experience', size: 15.75 },
    { text: 'Empresa Sintética A, Lda', size: 12 },
    { text: pt ? '3 anos 2 meses' : '3 years 2 months', size: 10.5 },
    { text: 'Técnica Sénior de Contabilidade', size: 11.5 },
    { text: pt ? 'janeiro de 2023 - Presente (2 anos)' : 'January 2023 - Present (2 years)', size: 10.5 },
    { text: 'Maputo', size: 10.5 },
    { text: 'Técnica de Contabilidade', size: 11.5 },
    { text: pt ? 'outubro de 2021 - dezembro de 2022 (1 ano 3 meses)' : 'October 2021 - December 2022 (1 year 3 months)', size: 10.5 },
    { text: 'Matola', size: 10.5 },
    { text: 'Fechos mensais e reconciliações bancárias.', size: 10.5 },
    { text: 'Empresa Sintética B', size: 12 },
    { text: 'Assistente Administrativa', size: 11.5 },
    { text: pt ? 'março de 2019 - setembro de 2021 (2 anos 7 meses)' : 'March 2019 - September 2021 (2 years 7 months)', size: 10.5 },
    { text: pt ? 'Formação académica' : 'Education', size: 15.75 },
    { text: 'Universidade Sintética', size: 12 },
    { text: 'Licenciatura, Contabilidade e Auditoria · (2014 - 2018)', size: 10.5 },
    { text: 'Page 1 of 1', size: 9 },
  ];
}

function enc(text: string, cmap: Map<string, number> | null): string {
  if (cmap) {
    let hex = '';
    for (const ch of text) { if (!cmap.has(ch)) cmap.set(ch, cmap.size + 1); hex += cmap.get(ch)!.toString(16).padStart(4, '0'); }
    return `<${hex}> Tj`;
  }
  const bytes = Buffer.from(text, 'latin1'); // WinAnsi ≈ latin1 para pt
  let out = '';
  for (const b of bytes) out += b === 0x28 || b === 0x29 || b === 0x5c ? '\\' + String.fromCharCode(b) : b > 126 ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b);
  return `(${out}) Tj`;
}

export function makePdf(lines: PdfLine[], o: PdfOpts = {}): Buffer {
  const per = o.perPage ?? 60;
  const pagesLines: PdfLine[][] = [];
  for (let i = 0; i < lines.length; i += per) pagesLines.push(lines.slice(i, i + per));
  const cmap = o.cmap ? new Map<string, number>() : null;
  const contents = pagesLines.map((pl) => {
    let y = 800, s = '';
    for (const l of pl) {
      const size = l.size ?? 11;
      // metade das linhas posicionada com Tm (tamanho na matriz), metade com Td (tamanho no Tf)
      s += y % 2 ? `BT /F1 1 Tf ${size} 0 0 ${size} 40 ${y} Tm ${enc(l.text, cmap)} ET\n` : `BT /F1 ${size} Tf 40 ${y} Td ${enc(l.text, cmap)} ET\n`;
      y -= Math.round(size * 1.4) | 1;
    }
    return s;
  });
  // objectos: 1 catálogo, 2 páginas, 3 fonte, 4 ToUnicode, depois página+conteúdo
  const objs: { n: number; body: string; stream?: Buffer }[] = [];
  const stream = (n: number, data: string | Buffer, extra = '') => {
    let buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
    let f = '';
    if (o.compress) { buf = deflateSync(buf); f = ' /Filter /FlateDecode'; }
    objs.push({ n, body: `<< /Length ${buf.length}${f}${extra} >>`, stream: buf });
  };
  const pageNums = pagesLines.map((_, i) => 5 + i * 2);
  objs.push({ n: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' });
  objs.push({ n: 2, body: `<< /Type /Pages /Kids [${pageNums.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageNums.length} /Resources << /Font << /F1 3 0 R >> >> >>` });
  pageNums.forEach((p, i) => {
    objs.push({ n: p, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents ${p + 1} 0 R >>` });
    stream(p + 1, contents[i]!);
  });
  if (cmap) {
    const pairs = [...cmap.entries()].map(([ch, id]) => `<${id.toString(16).padStart(4, '0')}> <${Buffer.from(ch, 'utf16le').swap16().toString('hex')}>`);
    const chunks: string[] = []; for (let i = 0; i < pairs.length; i += 100) chunks.push(`${Math.min(100, pairs.length - i)} beginbfchar\n${pairs.slice(i, i + 100).join('\n')}\nendbfchar`);
    objs.push({ n: 3, body: '<< /Type /Font /Subtype /Type0 /BaseFont /Sintetica /Encoding /Identity-H /ToUnicode 4 0 R >>' });
    stream(4, `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n${chunks.join('\n')}\nendcmap CMapName currentdict /CMap defineresource pop end end`);
  } else objs.push({ n: 3, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' });

  let direct = objs;
  if (o.objStm) { // catálogo, árvore de páginas, páginas e fonte dentro de um object stream
    const inner = objs.filter((x) => !x.stream);
    direct = objs.filter((x) => x.stream);
    let head = '', bodyS = '';
    for (const x of inner) { head += `${x.n} ${bodyS.length} `; bodyS += x.body + '\n'; }
    const data = head + '\n' + bodyS;
    const buf = deflateSync(Buffer.from(data, 'latin1'));
    direct.push({ n: 99, body: `<< /Type /ObjStm /N ${inner.length} /First ${head.length + 1} /Length ${buf.length} /Filter /FlateDecode >>`, stream: buf });
  }
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  for (const x of direct) {
    parts.push(Buffer.from(`${x.n} 0 obj\n${x.body}\n`, 'latin1'));
    if (x.stream) parts.push(Buffer.from('stream\n', 'latin1'), x.stream, Buffer.from('\nendstream\n', 'latin1'));
    parts.push(Buffer.from('endobj\n', 'latin1'));
  }
  parts.push(Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'));
  return Buffer.concat(parts);
}
