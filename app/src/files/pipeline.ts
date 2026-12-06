import { createHash, randomUUID } from 'node:crypto';
import type { Tx } from '../db.js';
import type { ObjectStore } from './store.js';
import { ALLOWED, detect, extOf, safeName } from './detect.js';
import { scanAll, type Scanner } from './scan.js';

export const MAX_BYTES = 10 * 1024 * 1024;

export interface Ingest { tenantId: string; employeeId: string | null; categoryId: string; fileName: string; data: Buffer; expiresOn: string | null; published: boolean; uploadedBy: string; replacesId?: string | null }
export type IngestResult = { id: string; status: 'AVAILABLE'; sha256: string; mime: string } | { id: string; status: 'REJECTED'; reason: string };

/**
 * Pipeline (docs/essential/07-SECURITY.md#ficheiros):
 * quarentena → tipo real pela assinatura (= extensão) → antivírus + conteúdo activo → SHA-256 → duplicados → privado.
 * Cada estado fica registado; ficheiro rejeitado é apagado da quarentena (só metadados ficam).
 */
export async function ingest(tx: Tx, store: ObjectStore, scanners: Scanner[], f: Ingest): Promise<IngestResult> {
  const id = randomUUID(), key = randomUUID(), name = safeName(f.fileName);
  await store.put('quarantine', key, f.data);
  await tx.query(
    `insert into document (id, tenant_id, employee_id, category_id, file_name, storage_key, size_bytes, status, expires_on, published, replaces_id, uploaded_by)
     values ($1,$2,$3,$4,$5,$6,$7,'QUARANTINED',$8,$9,$10,$11)`,
    [id, f.tenantId, f.employeeId, f.categoryId, name, key, f.data.length, f.expiresOn, f.published, f.replacesId ?? null, f.uploadedBy]);

  const reject = async (reason: string): Promise<IngestResult> => {
    await store.remove('quarantine', key);
    await tx.query("update document set status = 'REJECTED', reject_reason = $2 where id = $1", [id, reason]);
    return { id, status: 'REJECTED', reason };
  };

  const ext = extOf(name), detected = detect(f.data);
  if (!(ext in ALLOWED)) return reject('Tipo não permitido. Aceites: PDF, PNG, JPEG, DOCX.');
  if (!detected) return reject('O conteúdo do ficheiro não corresponde a nenhum tipo permitido.');
  const same = detected === ext || (detected === 'jpg' && ext === 'jpeg');
  if (!same) return reject(`O conteúdo não corresponde à extensão .${ext} (assinatura de ${detected}).`);

  await tx.query("update document set status = 'SCANNING' where id = $1", [id]);
  const scan = await scanAll(scanners, f.data, detected);
  if (!scan.clean) return reject(scan.reason ?? 'Ficheiro recusado pela verificação.');

  const sha = createHash('sha256').update(f.data).digest('hex');
  const dup = (await tx.query(
    `select id from document where status = 'AVAILABLE' and category_id = $1 and sha256 = $2 and employee_id is not distinct from $3`,
    [f.categoryId, sha, f.employeeId])).rows[0];
  if (dup) return reject('Este ficheiro já existe nesta categoria (duplicado).');

  await store.promote(key);
  await tx.query("update document set status = 'AVAILABLE', sha256 = $2, mime = $3 where id = $1", [id, sha, ALLOWED[detected]]);
  return { id, status: 'AVAILABLE', sha256: sha, mime: ALLOWED[detected] };
}
