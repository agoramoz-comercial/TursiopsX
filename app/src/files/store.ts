import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Bucket = 'quarantine' | 'private';

/** Armazenamento de objectos. Produção: S3-compatível com buckets separados e cifra em repouso. */
export interface ObjectStore {
  put(bucket: Bucket, key: string, data: Buffer): Promise<void>;
  get(bucket: Bucket, key: string): Promise<Buffer | null>;
  promote(key: string): Promise<void>;            // quarentena -> privado
  remove(bucket: Bucket, key: string): Promise<void>;
}

const SAFE_KEY = /^[a-f0-9-]{36}$/;
const check = (key: string) => { if (!SAFE_KEY.test(key)) throw new Error('unsafe storage key'); return key; };

/** Implementação em disco (dev/testes). Chaves são UUID gerados pelo servidor: sem path traversal. */
export class LocalStore implements ObjectStore {
  constructor(private root: string) {}
  private path(b: Bucket, k: string) { return join(this.root, b, check(k)); }
  async put(b: Bucket, k: string, d: Buffer) { await mkdir(join(this.root, b), { recursive: true, mode: 0o700 }); await writeFile(this.path(b, k), d, { mode: 0o600, flag: 'wx' }); }
  async get(b: Bucket, k: string) { try { return await readFile(this.path(b, k)); } catch { return null; } }
  async promote(k: string) { await mkdir(join(this.root, 'private'), { recursive: true, mode: 0o700 }); await rename(this.path('quarantine', k), this.path('private', k)); }
  async remove(b: Bucket, k: string) { await rm(this.path(b, k), { force: true }); }
}
