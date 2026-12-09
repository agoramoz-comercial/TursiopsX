import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Cifra de campo AES-256-GCM. Formato: "v1:<iv b64>:<tag b64>:<ct b64>".
 * AAD = tenant_id + nome do campo: um valor copiado para outro tenant/campo não decifra.
 * Em produção a chave vem do KMS (envelope encryption); aqui de FIELD_KEY.
 */
export class FieldCipher {
  private key: Buffer;
  constructor(keyB64: string) {
    this.key = Buffer.from(keyB64, 'base64');
    if (this.key.length !== 32) throw new Error('FIELD_KEY must be 32 bytes base64');
  }
  encrypt(plain: string, tenantId: string, field: string): string {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    c.setAAD(Buffer.from(tenantId + '|' + field));
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
  }
  decrypt(blob: string, tenantId: string, field: string): string {
    const [v, iv, tag, ct] = blob.split(':');
    if (v !== 'v1' || !iv || !tag || !ct) throw new Error('bad ciphertext');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
    d.setAAD(Buffer.from(tenantId + '|' + field)); d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  }
}
