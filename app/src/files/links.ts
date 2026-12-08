import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/** URLs temporárias assinadas (HMAC-SHA256), ligadas a documento, tenant, utilizador e expiração. */
export interface LinkClaims { d: string; t: string; u: string; e: number; disp: 'attachment' | 'inline' }

export class LinkSigner {
  private key: Buffer;
  /** purpose separa chaves por uso: um token de um tipo nunca é válido noutro. */
  constructor(masterB64: string, public ttlMs = 5 * 60_000, purpose = 'file-links/v1') {
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(masterB64, 'base64'), Buffer.alloc(0), 'tursiopsx/' + purpose, 32));
  }
  sign(c: Omit<LinkClaims, 'e'>, now = Date.now()): string {
    const body = Buffer.from(JSON.stringify({ ...c, e: now + this.ttlMs })).toString('base64url');
    return body + '.' + createHmac('sha256', this.key).update(body).digest('base64url');
  }
  verify(token: string, now = Date.now()): LinkClaims | null {
    const [body, sig] = token.split('.');
    if (!body || !sig || token.length > 600) return null;
    const exp = createHmac('sha256', this.key).update(body).digest();
    const got = Buffer.from(sig, 'base64url');
    if (got.length !== exp.length || !timingSafeEqual(got, exp)) return null;
    try {
      const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as LinkClaims;
      return typeof c.e === 'number' && c.e > now ? c : null;
    } catch { return null; }
  }
}
