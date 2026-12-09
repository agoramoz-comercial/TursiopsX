import { connect } from 'node:net';

export interface ScanResult { clean: boolean; reason?: string }
export interface Scanner { name: string; scan(buf: Buffer, ext: string): Promise<ScanResult> }

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/**
 * Verificações de conteúdo activo (sempre corridas, mesmo com antivírus):
 * PDF com JavaScript/acções/anexos; DOCX com macros ou objectos OLE embutidos.
 */
export const contentPolicy: Scanner = {
  name: 'content-policy',
  async scan(buf, ext) {
    const s = buf.toString('latin1');
    if (s.includes(EICAR)) return { clean: false, reason: 'malware: EICAR test signature' };
    if (ext === 'pdf' && /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA)\b/.test(s)) return { clean: false, reason: 'PDF com conteúdo activo (JavaScript, acções ou anexos)' };
    if (ext === 'docx' && /vbaProject\.bin|word\/embeddings\/|oleObject/i.test(s)) return { clean: false, reason: 'Documento com macros ou objectos embutidos' };
    return { clean: true };
  },
};

/** ClamAV via clamd (protocolo INSTREAM). Obrigatório em produção. */
export function clamd(host: string, port = 3310, timeoutMs = 15000): Scanner {
  return {
    name: 'clamav',
    scan: (buf) => new Promise((resolve, reject) => {
      const sock = connect(port, host); let out = '';
      sock.setTimeout(timeoutMs, () => { sock.destroy(); reject(new Error('clamd timeout')); });
      sock.on('error', reject);
      sock.on('data', (d) => { out += d.toString(); });
      sock.on('end', () => {
        const r = out.replace(/\0/g, '').trim();
        if (/: OK$/.test(r)) resolve({ clean: true });
        else if (/FOUND$/.test(r)) resolve({ clean: false, reason: 'malware: ' + r.replace(/^stream: /, '').replace(/ FOUND$/, '') });
        else reject(new Error('clamd: ' + r));
      });
      sock.write('zINSTREAM\0');
      for (let i = 0; i < buf.length; i += 64 * 1024) {
        const chunk = buf.subarray(i, i + 64 * 1024), len = Buffer.alloc(4); len.writeUInt32BE(chunk.length);
        sock.write(len); sock.write(chunk);
      }
      sock.end(Buffer.alloc(4));
    }),
  };
}

/** Corre todos os scanners; qualquer falha técnica = ficheiro rejeitado (fail closed). */
export async function scanAll(scanners: Scanner[], buf: Buffer, ext: string): Promise<ScanResult> {
  for (const s of scanners) {
    try { const r = await s.scan(buf, ext); if (!r.clean) return r; }
    catch { return { clean: false, reason: `Verificação indisponível (${s.name}); tente mais tarde` }; }
  }
  return { clean: true };
}
