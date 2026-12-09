import type { Tx } from '../db.js';

/** Categorias iniciais de ausência (editáveis pela organização no onboarding, passo 5). */
export const DEFAULT_ABSENCE_CATEGORIES = [
  { name: 'Doença', requiresProof: true, confidentiality: 'highly_restricted', managerSeesProof: false, managerCanDecide: false },
  { name: 'Assistência familiar', requiresProof: true, confidentiality: 'confidential', managerSeesProof: false, managerCanDecide: false },
  { name: 'Justificada', requiresProof: false, confidentiality: 'internal', managerSeesProof: true, managerCanDecide: true },
  { name: 'Injustificada', requiresProof: false, confidentiality: 'internal', managerSeesProof: true, managerCanDecide: true },
  { name: 'Licença', requiresProof: true, confidentiality: 'confidential', managerSeesProof: false, managerCanDecide: false },
  { name: 'Autorizada pela empresa', requiresProof: false, confidentiality: 'internal', managerSeesProof: true, managerCanDecide: true },
] as const;

export async function seedTimeDefaults(tx: Tx, tenantId: string) {
  for (const c of DEFAULT_ABSENCE_CATEGORIES)
    await tx.query(
      `insert into absence_category (tenant_id, name, requires_proof, confidentiality, manager_sees_proof, manager_can_decide) values ($1,$2,$3,$4,$5,$6)`,
      [tenantId, c.name, c.requiresProof, c.confidentiality, c.managerSeesProof, c.managerCanDecide]);
}

export const DEFAULT_DOCUMENT_CATEGORIES = [
  { name: 'Contrato de trabalho', classification: 'confidential', required: true, employeeCanView: true, employeeCanUpload: false, managerCanView: false },
  { name: 'Documento de identificação', classification: 'confidential', required: true, employeeCanView: true, employeeCanUpload: true, managerCanView: false },
  { name: 'Certificado / formação', classification: 'internal', required: false, employeeCanView: true, employeeCanUpload: true, managerCanView: true },
  { name: 'Atestado médico', classification: 'highly_restricted', required: false, employeeCanView: true, employeeCanUpload: true, managerCanView: false },
] as const;

export async function seedDocumentDefaults(tx: Tx, tenantId: string) {
  await tx.query('insert into tenant_setting (tenant_id) values ($1) on conflict do nothing', [tenantId]);
  for (const c of DEFAULT_DOCUMENT_CATEGORIES)
    await tx.query(
      `insert into document_category (tenant_id, name, classification, required, employee_can_view, employee_can_upload, manager_can_view) values ($1,$2,$3,$4,$5,$6,$7)`,
      [tenantId, c.name, c.classification, c.required, c.employeeCanView, c.employeeCanUpload, c.managerCanView]);
}
