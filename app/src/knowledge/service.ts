import type { Tx } from '../db.js';
import { HttpError } from '../errors.js';

/** Itens fixos de qualquer passagem, além de um por procedimento de que a pessoa é dona. */
export const FIXED_ITEMS = [
  { kind: 'tasks', title: 'Registar as tarefas em curso e a quem passam' },
  { kind: 'documents', title: 'Entregar documentos e ficheiros de trabalho (onde estão, a quem)' },
  { kind: 'access', title: 'Devolver equipamento e passar acessos partilhados' },
] as const;

export const docSnapshot = (d: Record<string, any>) => ({
  title: d.title, purpose: d.purpose, steps: d.steps, tools: d.tools, contacts: d.contacts, frequency: d.frequency,
  expectedResult: d.expected_result, ownerEmployeeId: d.owner_employee_id, orgUnitId: d.org_unit_id, status: d.status,
});

export async function recordVersion(tx: Tx, tenantId: string, docId: string, authorId: string, note: string | null) {
  const d = (await tx.query('select * from process_doc where id = $1', [docId])).rows[0];
  await tx.query('insert into process_doc_version (tenant_id, doc_id, version, snapshot, change_note, author_id) values ($1,$2,$3,$4,$5,$6)',
    [tenantId, docId, d.version, JSON.stringify(docSnapshot(d)), note, authorId]);
}

/** Abre (ou devolve) a passagem de testemunho da pessoa, com um item por procedimento activo de que é dona. */
export async function openHandover(tx: Tx, tenantId: string, employeeId: string, userId: string): Promise<{ id: string; created: boolean }> {
  const ex = (await tx.query("select id from handover where employee_id = $1 and status = 'OPEN'", [employeeId])).rows[0];
  if (ex) return { id: ex.id, created: false };
  const id = (await tx.query('insert into handover (tenant_id, employee_id, opened_by) values ($1,$2,$3) returning id', [tenantId, employeeId, userId])).rows[0].id as string;
  const docs = (await tx.query("select id, title from process_doc where owner_employee_id = $1 and status = 'ACTIVE' order by title", [employeeId])).rows;
  for (const d of docs)
    await tx.query("insert into handover_item (tenant_id, handover_id, kind, process_doc_id, title) values ($1,$2,'process',$3,$4)", [tenantId, id, d.id, `Procedimento: ${d.title}`]);
  for (const f of FIXED_ITEMS)
    await tx.query('insert into handover_item (tenant_id, handover_id, kind, title) values ($1,$2,$3,$4)', [tenantId, id, f.kind, f.title]);
  return { id, created: true };
}

/** Bloqueio da cessação: sem passagem concluída (ou excepção do RH), o conhecimento perde-se. */
export async function assertHandoverClosed(tx: Tx, employeeId: string) {
  const hs = (await tx.query('select status from handover where employee_id = $1', [employeeId])).rows;
  if (hs.some((h) => h.status === 'OPEN'))
    throw new HttpError(409, 'handover_incomplete', 'A passagem de testemunho ainda está aberta. Conclua-a (ou o RH regista uma excepção com motivo) antes de marcar como cessado.');
  if (hs.some((h) => h.status === 'DONE' || h.status === 'WAIVED')) return;
  const owned = (await tx.query("select count(*)::int n from process_doc where owner_employee_id = $1 and status = 'ACTIVE'", [employeeId])).rows[0].n;
  if (owned) throw new HttpError(409, 'handover_required', `Esta pessoa é dona de ${owned} procedimento(s). Abra a passagem de testemunho antes da cessação.`);
}

/** Se a saída for anulada (volta a Activo), a passagem aberta é cancelada. */
export async function cancelOpenHandover(tx: Tx, employeeId: string, userId: string) {
  await tx.query("update handover set status = 'CANCELLED', closed_by = $2, closed_at = now(), version = version + 1 where employee_id = $1 and status = 'OPEN'", [employeeId, userId]);
}
