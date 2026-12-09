/**
 * Extracção de texto de PDF, mínima e sem dependências (E7).
 * Serve só para ler o "Guardar em PDF" do LinkedIn: objectos, object streams, FlateDecode,
 * fontes com ToUnicode (1 ou 2 bytes) e operadores de texto (Tj, TJ, ', ", Td, TD, Tm, T*).
 * Entrada não confiável: limites de tamanho, de objectos, de descompressão e de tempo; qualquer
 * falha devolve null (o ficheiro fica só como anexo).
 */
import { inflateSync } from 'node:zlib';

export type Line = { text: string; size: number };

const LIMITS = { inputBytes: 5 * 1024 * 1024, objects: 5000, streamOut: 4 * 1024 * 1024, totalOut: 16 * 1024 * 1024, ms: 1500, lines: 4000 };

type Obj = { dict: string; stream?: Buffer };

class Budget {
  private start = Date.now(); private out = 0;
  take(n: number) { this.out += n; if (this.out > LIMITS.totalOut) throw new Error('pdf: demasiado conteúdo'); this.tick(); }
  tick() { if (Date.now() - this.start > LIMITS.ms) throw new Error('pdf: tempo esgotado'); }
}

function inflate(buf: Buffer, b: Budget): Buffer {
  const out = inflateSync(buf, { maxOutputLength: LIMITS.streamOut });
  b.take(out.length);
  return out;
}

const refOf = (dict: string, key: string) => { const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict); return m ? Number(m[1]) : null; };

/** Devolve o conteúdo `<< … >>` (equilibrado) a seguir a `/key`, ou null. */
function subDict(dict: string, key: string): string | null {
  const i = dict.search(new RegExp(`/${key}\\s*<<`));
  if (i < 0) return null;
  let j = dict.indexOf('<<', i), depth = 0;
  for (let k = j; k < dict.length - 1; k++) {
    if (dict[k] === '<' && dict[k + 1] === '<') { depth++; k++; }
    else if (dict[k] === '>' && dict[k + 1] === '>') { depth--; k++; if (depth === 0) return dict.slice(j + 2, k - 1); }
  }
  return null;
}

function parseObjects(pdf: Buffer, b: Budget): Map<number, Obj> {
  const s = pdf.toString('latin1');
  const objs = new Map<number, Obj>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null, n = 0;
  while ((m = re.exec(s))) {
    if (++n > LIMITS.objects) throw new Error('pdf: demasiados objectos');
    const num = Number(m[1]), start = re.lastIndex;
    const firstEnd = s.indexOf('endobj', start); if (firstEnd < 0) break;
    const head = s.slice(start, firstEnd);
    const si = head.search(/\bstream\r?\n/);
    let obj: Obj, end = firstEnd;
    if (si >= 0) {
      const dict = head.slice(0, si);
      const dataStart = start + si + head.slice(si).indexOf('\n') + 1;
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      let dataEnd = len ? dataStart + Number(len[1]) : -1;
      if (dataEnd < 0 || dataEnd > s.length || !/^\s*endstream/.test(s.slice(dataEnd, dataEnd + 24))) {
        dataEnd = s.indexOf('endstream', dataStart); if (dataEnd < 0) break;
        if (s[dataEnd - 1] === '\n') dataEnd--; if (s[dataEnd - 1] === '\r') dataEnd--;
      }
      end = s.indexOf('endobj', dataEnd); if (end < 0) end = s.length;
      let raw = pdf.subarray(dataStart, Math.max(dataStart, dataEnd));
      if (/\/Filter\s*\[?\s*\/FlateDecode/.test(dict)) { try { raw = inflate(raw, b); } catch (e) { if ((e as Error).message.startsWith('pdf:')) throw e; raw = Buffer.alloc(0); } }
      else if (/\/Filter/.test(dict)) raw = Buffer.alloc(0); // outros filtros: ignorar
      obj = { dict, stream: raw };
    } else obj = { dict: head };
    objs.set(num, obj);
    re.lastIndex = end + 6;
    b.tick();
  }
  // object streams (PDF 1.5+)
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const N = Number(/\/N\s+(\d+)/.exec(o.dict)?.[1] ?? 0), first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] ?? 0);
    const txt = o.stream.toString('latin1');
    const head = txt.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < Math.min(N, head.length / 2, LIMITS.objects); i++) {
      const num = head[2 * i]!, off = first + head[2 * i + 1]!, next = i + 1 < N ? first + head[2 * i + 3]! : txt.length;
      if (!objs.has(num)) objs.set(num, { dict: txt.slice(off, next) });
    }
  }
  return objs;
}

type CMap = { bytes: number; map: Map<number, string> };

function hexToUtf16(hex: string): string {
  const h = hex.length % 4 ? hex.padStart(Math.ceil(hex.length / 4) * 4, '0') : hex;
  let out = '';
  for (let i = 0; i < h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
  return out;
}

export function parseCMap(src: string): CMap {
  const map = new Map<number, string>(); let bytes = 1;
  for (const blk of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of blk[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      bytes = Math.max(bytes, m[1]!.length / 2); map.set(parseInt(m[1]!, 16), hexToUtf16(m[2]!));
    }
  }
  for (const blk of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      bytes = Math.max(bytes, m[1]!.length / 2);
      const lo = parseInt(m[1]!, 16), hi = Math.min(parseInt(m[2]!, 16), lo + 65535);
      if (m[3]!.startsWith('[')) {
        const items = [...m[3]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]!);
        items.forEach((d, i) => { if (lo + i <= hi) map.set(lo + i, hexToUtf16(d)); });
      } else {
        const base = m[3]!.slice(1, -1), pre = hexToUtf16(base.slice(0, -4)), last = parseInt(base.slice(-4) || '0', 16);
        for (let c = lo; c <= hi; c++) map.set(c, pre + String.fromCharCode(last + (c - lo)));
      }
    }
  }
  return { bytes: Math.min(bytes, 2), map };
}

const WIN = new TextDecoder('windows-1252');
function decodeBytes(bytes: number[], cmap: CMap | undefined): string {
  if (!cmap || !cmap.map.size) return WIN.decode(Uint8Array.from(bytes));
  let out = '';
  for (let i = 0; i < bytes.length; i += cmap.bytes) {
    const code = cmap.bytes === 2 ? (bytes[i]! << 8) | (bytes[i + 1] ?? 0) : bytes[i]!;
    out += cmap.map.get(code) ?? '';
  }
  return out;
}

type Tok = { k: 'num'; v: number } | { k: 'name'; v: string } | { k: 'str'; v: number[] } | { k: 'arr'; v: Tok[] } | { k: 'op'; v: string };

function* tokens(s: string, b: Budget): Generator<Tok> {
  let i = 0;
  const ws = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
  const delim = (c: string) => '()<>[]{}/%'.includes(c);
  const stack: Tok[][] = [];
  const emit = function* (t: Tok): Generator<Tok> { if (stack.length) stack[stack.length - 1]!.push(t); else yield t; };
  let steps = 0;
  while (i < s.length) {
    if (++steps % 5000 === 0) b.tick();
    const c = s[i]!;
    if (ws(c)) { i++; continue; }
    if (c === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '(') {
      const out: number[] = []; let depth = 1; i++;
      while (i < s.length && depth) {
        const ch = s[i]!;
        if (ch === '\\') {
          const n = s[i + 1] ?? '';
          const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
          if (n in esc) { out.push(esc[n]!); i += 2; }
          else if (/[0-7]/.test(n)) { const o = /^[0-7]{1,3}/.exec(s.slice(i + 1, i + 4))![0]; out.push(parseInt(o, 8) & 255); i += 1 + o.length; }
          else if (n === '\r' || n === '\n') { i += 2; if (n === '\r' && s[i] === '\n') i++; }
          else { i++; }
          continue;
        }
        if (ch === '(') depth++; else if (ch === ')') { depth--; if (!depth) { i++; break; } }
        out.push(ch.charCodeAt(0) & 255); i++;
      }
      yield* emit({ k: 'str', v: out }); continue;
    }
    if (c === '<' && s[i + 1] === '<') { // dicionário inline: saltar
      let depth = 0;
      while (i < s.length - 1) { if (s[i] === '<' && s[i + 1] === '<') { depth++; i += 2; } else if (s[i] === '>' && s[i + 1] === '>') { depth--; i += 2; if (!depth) break; } else i++; }
      continue;
    }
    if (c === '<') {
      const end = s.indexOf('>', i); const hex = s.slice(i + 1, end < 0 ? s.length : end).replace(/\s+/g, '');
      const h = hex.length % 2 ? hex + '0' : hex; const out: number[] = [];
      for (let k = 0; k < h.length; k += 2) out.push(parseInt(h.slice(k, k + 2), 16) || 0);
      i = end < 0 ? s.length : end + 1; yield* emit({ k: 'str', v: out }); continue;
    }
    if (c === '[') { stack.push([]); i++; continue; }
    if (c === ']') { const arr = stack.pop(); i++; if (arr) yield* emit({ k: 'arr', v: arr }); continue; }
    if (c === '/') { let j = i + 1; while (j < s.length && !ws(s[j]!) && !delim(s[j]!)) j++; yield* emit({ k: 'name', v: s.slice(i + 1, j) }); i = j; continue; }
    if (c === '{' || c === '}' || c === '>' || c === ')') { i++; continue; }
    let j = i; while (j < s.length && !ws(s[j]!) && !delim(s[j]!)) j++;
    if (j === i) { i++; continue; }
    const w = s.slice(i, j); i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) yield* emit({ k: 'num', v: Number(w) });
    else if (stack.length && (w === 'true' || w === 'false' || w === 'null')) continue;
    else { stack.length = 0; yield { k: 'op', v: w }; }
  }
}

function textOf(content: string, fonts: Map<string, CMap | undefined>, b: Budget, lines: Line[]) {
  let font: CMap | undefined, fsize = 12, scale = 1, cur = '', curSize = 0;
  const ops: Tok[] = [];
  const flush = () => { const t = cur.replace(/\s+/g, ' ').trim(); if (t) lines.push({ text: t, size: Math.round(curSize * 10) / 10 }); cur = ''; curSize = 0; if (lines.length > LIMITS.lines) throw new Error('pdf: demasiadas linhas'); };
  const show = (bytes: number[]) => { cur += decodeBytes(bytes, font); curSize = Math.max(curSize, fsize * scale); };
  const num = (k: number) => { const t = ops[ops.length - k]; return t?.k === 'num' ? t.v : 0; };
  for (const t of tokens(content, b)) {
    if (t.k !== 'op') { ops.push(t); if (ops.length > 64) ops.shift(); continue; }
    switch (t.v) {
      case 'BT': scale = 1; break;
      case 'Tf': { const nm = ops[ops.length - 2]; if (nm?.k === 'name') font = fonts.get(nm.v); fsize = Math.abs(num(1)) || fsize; break; }
      case 'Tm': { const nb = Math.hypot(num(4), num(3)) || 1; flush(); scale = nb; break; }
      case 'Td': case 'TD': if (Math.abs(num(1)) > 0.01) flush(); else if (num(2) > 0.5 && cur && !cur.endsWith(' ')) cur += ' '; break;
      case 'T*': flush(); break;
      case 'Tj': { const s = ops[ops.length - 1]; if (s?.k === 'str') show(s.v); break; }
      case "'": case '"': { flush(); const s = ops[ops.length - 1]; if (s?.k === 'str') show(s.v); break; }
      case 'TJ': {
        const a = ops[ops.length - 1];
        if (a?.k === 'arr') for (const x of a.v) { if (x.k === 'str') show(x.v); else if (x.k === 'num' && x.v < -200 && !cur.endsWith(' ')) cur += ' '; }
        break;
      }
      case 'ET': flush(); break;
    }
    ops.length = 0;
  }
  flush();
}

/** Texto do PDF, linha a linha, com o tamanho de letra aproximado; null se não for legível. */
export function pdfLines(pdf: Buffer): Line[] | null {
  try {
    if (pdf.length > LIMITS.inputBytes || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') return null;
    const b = new Budget();
    const objs = parseObjects(pdf, b);
    const get = (n: number | null) => (n == null ? undefined : objs.get(n));
    const cmapCache = new Map<number, CMap | undefined>();
    const fontsOf = (page: Obj): Map<string, CMap | undefined> => {
      let res: string | null = null, p: Obj | undefined = page, hops = 0;
      while (p && hops++ < 20) {
        const r = refOf(p.dict, 'Resources');
        res = r != null ? get(r)?.dict ?? null : subDict(p.dict, 'Resources');
        if (res) break;
        p = get(refOf(p.dict, 'Parent'));
      }
      const out = new Map<string, CMap | undefined>();
      if (!res) return out;
      const fr = refOf(res, 'Font');
      const fd = fr != null ? get(fr)?.dict ?? '' : subDict(res, 'Font') ?? '';
      for (const m of fd.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
        const fnum = Number(m[2]);
        if (!cmapCache.has(fnum)) {
          const tu = refOf(get(fnum)?.dict ?? '', 'ToUnicode');
          const st = get(tu)?.stream;
          cmapCache.set(fnum, st ? parseCMap(st.toString('latin1')) : undefined);
        }
        out.set(m[1]!, cmapCache.get(fnum));
      }
      return out;
    };
    // ordem das páginas pela árvore /Pages; recurso: ordem dos objectos
    const pages: Obj[] = [];
    const rootNum = refOf(pdf.toString('latin1', Math.max(0, pdf.length - 4096)), 'Root') ?? [...objs.entries()].find(([, o]) => /\/Type\s*\/Catalog/.test(o.dict))?.[0] ?? null;
    const walk = (n: number | null, depth: number) => {
      const o = get(n); if (!o || depth > 30 || pages.length > 200) return;
      if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) { pages.push(o); return; }
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] ?? '';
      for (const k of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), depth + 1);
    };
    walk(refOf(get(rootNum)?.dict ?? '', 'Pages'), 0);
    if (!pages.length) for (const o of objs.values()) if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) pages.push(o);
    const lines: Line[] = [];
    for (const pg of pages) {
      const arr = /\/Contents\s*\[([^\]]*)\]/.exec(pg.dict)?.[1];
      const refs = arr ? [...arr.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1])) : [refOf(pg.dict, 'Contents')];
      const content = refs.map((r) => get(r)?.stream?.toString('latin1') ?? '').join('\n');
      textOf(content, fontsOf(pg), b, lines);
    }
    return lines.length ? lines : null;
  } catch {
    return null;
  }
}
