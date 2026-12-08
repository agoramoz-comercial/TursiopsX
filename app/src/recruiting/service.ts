import type { Tx } from '../db.js';

/** Fases do pipeline e transições permitidas (docs/essential/13-RECRUITING-DEVELOPMENT.md). */
export const STAGES = ['RECEIVED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
export type Stage = typeof STAGES[number];
export const STAGE_LABEL: Record<Stage, string> = {
  RECEIVED: 'Recebida', SCREENING: 'Triagem', INTERVIEW: 'Entrevista', OFFER: 'Proposta',
  HIRED: 'Contratado', REJECTED: 'Não seleccionado', WITHDRAWN: 'Desistiu',
};
export const STAGE_TRANSITIONS: Record<Stage, Stage[]> = {
  RECEIVED: ['SCREENING', 'REJECTED', 'WITHDRAWN'],
  SCREENING: ['INTERVIEW', 'REJECTED', 'WITHDRAWN'],
  INTERVIEW: ['OFFER', 'SCREENING', 'REJECTED', 'WITHDRAWN'],
  OFFER: ['REJECTED', 'WITHDRAWN'],           // HIRED só pela acção "Contratar"
  HIRED: [], REJECTED: [], WITHDRAWN: [],
};
export const TERMINAL = new Set<Stage>(['HIRED', 'REJECTED', 'WITHDRAWN']);

export const SOURCES = ['linkedin', 'site', 'whatsapp', 'facebook', 'email', 'referral', 'import', 'other'] as const;
export type Source = typeof SOURCES[number];
/** ?src= da página pública → origem registada (desconhecido = 'site'). */
export const sourceOf = (raw: unknown): Source => {
  const s = String(raw ?? '').toLowerCase().slice(0, 20);
  if (s === 'import') return 'site';                 // 'import' só por importação de CSV autenticada
  return (SOURCES as readonly string[]).includes(s) ? s as Source : 'site';
};

export const CONSENT_VERSION = 'candidatura-v1';
export const consentText = (org: string, days: number) =>
  `Autorizo ${org} a tratar os meus dados (nome, contactos, CV e respostas) apenas para este e outros processos de recrutamento da organização. ` +
  `Se não for seleccionado(a), os dados são eliminados automaticamente ${days} dias após a decisão. Posso pedir a eliminação antes, a qualquer momento.`;

export interface Criterion { key: string; label: string; weight: number }

/** Média ponderada 1–5 das notas do scorecard. */
export function weightedScore(criteria: Criterion[], scores: Record<string, { score: number }>) {
  let sum = 0, w = 0;
  for (const c of criteria) { const s = scores[c.key]; if (s) { sum += s.score * c.weight; w += c.weight; } }
  return w ? Math.round((sum / w) * 100) / 100 : 0;
}

export const slugify = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'vaga';

/** Categoria de sistema para CV de candidatos (criada à primeira utilização; fora da gestão de documentos). */
export async function cvCategoryId(tx: Tx, tenantId: string): Promise<string> {
  const ex = (await tx.query("select id from document_category where system_key = 'candidate_cv'")).rows[0];
  if (ex) return ex.id;
  return (await tx.query(
    `insert into document_category (tenant_id, name, classification, employee_can_view, employee_can_upload, manager_can_view, expiry_alert_days, system_key)
     values ($1, 'CV de candidato (sistema)', 'confidential', false, false, false, '{}', 'candidate_cv') returning id`, [tenantId])).rows[0].id;
}

/** Retenção: data a partir da qual um candidato sem processos activos é apagado. */
export async function bumpRetention(tx: Tx, candidateId: string) {
  await tx.query(
    `update candidate c set erase_after = greatest(c.erase_after, current_date + t.candidate_retention_days)
       from tenant t where c.id = $1 and t.id = c.tenant_id`, [candidateId]);
}

/** Apaga candidatos cujo prazo passou e que não têm candidaturas em curso. Devolve contagens (sem dados pessoais). */
export async function eraseExpiredCandidates(tx: Tx, candidateIds?: string[]) {
  const ids = candidateIds ?? (await tx.query(
    `select c.id from candidate c where c.erase_after < current_date
        and not exists (select 1 from application a where a.candidate_id = c.id and a.stage not in ('HIRED','REJECTED','WITHDRAWN'))`)).rows.map((r) => r.id);
  if (!ids.length) return { candidates: 0, documents: 0 };
  // todos os ficheiros enviados pelo candidato (incluindo os recusados), só da categoria de sistema
  const docs = (await tx.query('select id from document where uploaded_by = any($1)', [ids])).rows.map((r) => r.id);
  // candidaturas de contratados mantêm o vínculo ao colaborador, mas os dados do candidato saem
  const n = (await tx.query('delete from candidate where id = any($1)', [ids])).rowCount ?? 0;
  const d = docs.length ? (await tx.query('select erase_candidate_documents($1) n', [docs])).rows[0].n : 0;
  return { candidates: n, documents: d };
}
