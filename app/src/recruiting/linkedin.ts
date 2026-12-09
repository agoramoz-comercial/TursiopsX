/**
 * Leitura do PDF "Guardar em PDF" do perfil LinkedIn (E7).
 * Só organiza o texto que o candidato enviou: não pontua, não ordena, não decide.
 * O RH revê e confirma; se o layout não for reconhecido, o PDF fica apenas como anexo.
 */
import { z } from 'zod';
import type { Line } from './pdf-text.js';

const str = (max: number) => z.string().trim().max(max);
export const ProfileIn = z.object({
  name: str(200).nullable(), headline: str(300).nullable(), location: str(120).nullable(), linkedinUrl: str(200).nullable(),
  summary: str(2000).nullable(),
  skills: z.array(str(80).min(1)).max(15), languages: z.array(str(80).min(1)).max(10), certifications: z.array(str(160).min(1)).max(15),
  experience: z.array(z.object({ title: str(160).min(1), organization: str(160).nullable(), period: str(80).nullable() })).max(20),
  education: z.array(z.object({ school: str(160).min(1), detail: str(240).nullable(), period: str(40).nullable() })).max(10),
}).strict();
export type Profile = z.infer<typeof ProfileIn>;

const H: Record<string, RegExp> = {
  contact: /^(contact|contacto|contato|contactos|contatos|informações de contacto|informações de contato)$/i,
  skills: /^(top skills|principais competências|competências principais|skills|competências)$/i,
  languages: /^(languages|idiomas|línguas)$/i,
  certifications: /^(certifications|certificações|licenças e certificados|licenses & certifications)$/i,
  other: /^(honors-awards|honors & awards|prémios|prêmios|publications|publicações|patents|patentes|projects|projetos|projectos|volunteer experience|voluntariado)$/i,
  summary: /^(summary|resumo|sobre|about)$/i,
  experience: /^(experience|experiência|experiência profissional)$/i,
  education: /^(education|formação académica|formação acadêmica|formação|educação|escolaridade)$/i,
};
const M = '(?:january|february|march|april|may|june|july|august|september|october|november|december|janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|jan|feb|fev|mar|apr|abr|may|mai|jun|jul|aug|ago|sep|set|oct|out|nov|dec|dez)\\.?(?:\\s+de)?';
const PERIOD = new RegExp(`^(?:${M}\\s+)?\\d{4}\\s*[-–—]\\s*(?:(?:${M}\\s+)?\\d{4}|present|presente|o momento|momento|atualmente|actualmente|hoje)\\b`, 'i');
const DURATION = /^\(?\d+\s+(?:years?|yrs?|anos?|months?|mos?|meses|mês)\b/i;
const FOOTER = /^(page|página)\s+\d+\s+(of|de)\s+\d+$/i;
const EDU = /(\(|·\s*)\(?\s*((?:\w+\.?\s+)?\d{4})\s*[-–—]\s*((?:\w+\.?\s+)?\d{4})\s*\)?\s*$/;

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const sectionOf = (t: string) => Object.keys(H).find((k) => H[k]!.test(t.trim())) ?? null;

/** Devolve o perfil estruturado, ou null se o texto não tiver o formato do LinkedIn. */
export function parseLinkedIn(raw: Line[]): Profile | null {
  const lines = raw.map((l) => ({ text: l.text.replace(/\s+/g, ' ').trim(), size: l.size })).filter((l) => l.text && !FOOTER.test(l.text));
  const heads = new Map<number, string>();
  lines.forEach((l, i) => { const s = sectionOf(l.text); if (s && l.text.length < 40) heads.set(i, s); });
  const has = (k: string) => [...heads.values()].includes(k);
  const allText = lines.map((l) => l.text).join('\n');
  const urlLines = allText.replace(/\n(?=[\w-]*\s*\(LinkedIn\))/g, '').replace(/(linkedin\.com\/in\/[\w%-]*)-\n/gi, '$1-');
  const url = /(?:www\.)?linkedin\.com\/in\/[\w%-]+/i.exec(urlLines)?.[0] ?? null;
  const recognised = (has('experience') || has('education')) && (has('skills') || has('summary') || has('contact') || !!url);
  if (!recognised) return null;

  const idx = [...heads.keys()].sort((a, b) => a - b);
  const sectionLines = (k: string, stopAt?: number) => {
    const start = idx.find((i) => heads.get(i) === k); if (start == null) return [] as string[];
    const next = idx.find((i) => i > start) ?? lines.length;
    return lines.slice(start + 1, Math.min(next, stopAt ?? next)).map((l) => l.text);
  };

  // nome: a linha com a maior letra (claramente acima das restantes)
  const sizes = lines.map((l) => l.size).filter((s) => s > 0).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)] ?? 0, max = sizes[sizes.length - 1] ?? 0;
  const nameIdx = max > median * 1.4 ? lines.findIndex((l, i) => l.size === max && !heads.has(i)) : -1;
  let name: string | null = null, headline: string | null = null, location: string | null = null;
  if (nameIdx >= 0) {
    name = lines[nameIdx]!.text;
    const nextHead = idx.find((i) => i > nameIdx) ?? lines.length;
    const after = lines.slice(nameIdx + 1, nextHead).map((l) => l.text);
    if (after.length >= 2) { location = after[after.length - 1]!; headline = after.slice(0, -1).join(' '); }
    else if (after.length === 1) headline = after[0]!;
  }
  // a coluna lateral (contacto, competências…) termina onde começa o nome
  const side = (k: string) => sectionLines(k, nameIdx > 0 ? nameIdx : undefined);
  const list = (k: string, n: number, len: number) => side(k).filter((t) => !PERIOD.test(t)).slice(0, n).map((t) => cut(t, len));

  const summaryText = sectionLines('summary').join(' ');
  const exp: Profile['experience'] = [];
  const el = sectionLines('experience');
  let prevPeriod = -10, prevOrg: string | null = null;
  el.forEach((t, i) => {
    if (!PERIOD.test(t) || i === 0 || exp.length >= 20) return;
    const title = el[i - 1]!;
    const j = i - 2;
    let org: string | null;
    if (j >= 1 && DURATION.test(el[j]!)) org = el[j - 1]!; // empregador com várias funções: "Empresa / 5 anos / Função"
    else if (j < 0 || j <= prevPeriod + 1) org = j < 0 ? null : prevOrg; // função seguinte no mesmo empregador
    else org = el[j]!;
    exp.push({ title: cut(title, 160), organization: org ? cut(org, 160) : null, period: cut(t.replace(/\s*\([^)]*\)\s*$/, ''), 80) });
    prevPeriod = i; prevOrg = org;
  });

  const edu: Profile['education'] = [];
  const ed = sectionLines('education');
  ed.forEach((t, i) => {
    const m = EDU.exec(t); if (!m || i === 0 || edu.length >= 10) return;
    const detail = t.slice(0, m.index).replace(/[·,\s]+$/, '').trim();
    edu.push({ school: cut(ed[i - 1]!, 160), detail: detail ? cut(detail, 240) : null, period: `${m[2]} - ${m[3]}` });
  });

  return ProfileIn.parse({
    name: name ? cut(name, 200) : null, headline: headline ? cut(headline, 300) : null, location: location ? cut(location, 120) : null,
    linkedinUrl: url ? cut(url.replace(/^(?!www\.)/i, 'www.'), 200) : null,
    summary: summaryText ? cut(summaryText, 2000) : null,
    skills: list('skills', 15, 80), languages: list('languages', 10, 80), certifications: list('certifications', 15, 160),
    experience: exp, education: edu,
  });
}
