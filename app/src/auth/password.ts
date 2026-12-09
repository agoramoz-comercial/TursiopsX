import { scrypt as _scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
// OWASP Password Storage: scrypt N=2^17, r=8, p=1
const N = 2 ** 17, R = 8, P = 1, LEN = 32, MAXMEM = 256 * 1024 * 1024;

const COMMON = new Set(['123456789012', 'password1234', 'qwertyuiop12', 'tursiopsx123', 'mocambique123', 'maputo123456']);

export function passwordProblem(pw: string, ctx: { email?: string } = {}): string | null {
  if (pw.length < 12) return 'A palavra-passe deve ter pelo menos 12 caracteres.';
  if (pw.length > 128) return 'A palavra-passe não pode exceder 128 caracteres.';
  if (COMMON.has(pw.toLowerCase())) return 'Esta palavra-passe é demasiado comum.';
  const local = ctx.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && pw.toLowerCase().includes(local)) return 'A palavra-passe não pode conter o seu email.';
  return null;
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw.normalize('NFKC'), salt, LEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ['scrypt', N, R, P, salt.toString('base64'), h.toString('base64')].join('$');
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, s, h] = stored.split('$');
  if (alg !== 'scrypt' || !n || !r || !p || !s || !h) return false;
  const expected = Buffer.from(h, 'base64');
  const got = await scrypt(pw.normalize('NFKC'), Buffer.from(s, 'base64'), expected.length, { N: +n, r: +r, p: +p, maxmem: MAXMEM });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Hash fixo para igualar o tempo de resposta quando o email não existe (anti-enumeração). */
export const DUMMY_HASH = 'scrypt$131072$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
