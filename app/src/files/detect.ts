/** Detecção do tipo real pelo conteúdo (assinatura), nunca pela extensão ou pelo Content-Type do cliente. */
export const ALLOWED = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;
export type Ext = keyof typeof ALLOWED;

const starts = (b: Buffer, sig: number[]) => sig.every((x, i) => b[i] === x);

export function detect(buf: Buffer): Ext | null {
  if (starts(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';                         // %PDF-
  if (starts(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (starts(buf, [0xff, 0xd8, 0xff])) return 'jpg';
  if (starts(buf, [0x50, 0x4b, 0x03, 0x04])) {                                           // ZIP: só aceite se for documento Word
    const s = buf.toString('latin1');
    if (s.includes('[Content_Types].xml') && s.includes('word/document.xml')) return 'docx';
  }
  return null;
}

export function extOf(name: string): string { const m = /\.([A-Za-z0-9]{1,8})$/.exec(name); return m ? m[1]!.toLowerCase() : ''; }

/** Nome seguro para mostrar: sem caminho, sem caracteres de controlo, comprimento limitado. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'ficheiro';
  const clean = base.normalize('NFC').replace(/[\u0000-\u001f\u007f"<>|*?:]/g, '').replace(/\s+/g, ' ').trim();
  return (clean || 'ficheiro').slice(-120);
}
