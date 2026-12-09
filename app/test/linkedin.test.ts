import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import { pdfLines } from '../src/recruiting/pdf-text.js';
import { parseLinkedIn } from '../src/recruiting/linkedin.js';
import { linkedinLines, makePdf } from './fixtures/pdf.js';

const expectProfile = (pdf: Buffer) => {
  const lines = pdfLines(pdf); expect(lines).not.toBeNull();
  const p = parseLinkedIn(lines!); expect(p).not.toBeNull();
  expect(p!.name).toBe('Ana Sintética Exemplo');
  expect(p!.headline).toBe('Técnica de Contabilidade | Reconciliações e fecho mensal');
  expect(p!.location).toBe('Maputo, Moçambique');
  expect(p!.linkedinUrl).toBe('www.linkedin.com/in/ana-sintetica-123');
  expect(p!.skills).toEqual(['Contabilidade', 'Excel avançado', 'Atendimento ao cliente']);
  expect(p!.languages).toHaveLength(2);
  expect(p!.summary).toContain('Cinco anos');
  expect(p!.experience).toEqual([
    { title: 'Técnica Sénior de Contabilidade', organization: 'Empresa Sintética A, Lda', period: expect.stringMatching(/2023 - Presente|2023 - Present/) },
    { title: 'Técnica de Contabilidade', organization: 'Empresa Sintética A, Lda', period: expect.stringMatching(/2021 - .*2022$/) },
    { title: 'Assistente Administrativa', organization: 'Empresa Sintética B', period: expect.stringMatching(/2019 - .*2021$/) },
  ]);
  expect(p!.education).toEqual([{ school: 'Universidade Sintética', detail: 'Licenciatura, Contabilidade e Auditoria', period: '2014 - 2018' }]);
  return p!;
};

describe('E7 · PDF do perfil LinkedIn', () => {
  it('texto simples (WinAnsi), em português', () => { expectProfile(makePdf(linkedinLines('pt'))); });
  it('comprimido, fonte de 2 bytes com ToUnicode, object streams e várias páginas, em inglês', () => {
    expectProfile(makePdf(linkedinLines('en'), { compress: true, cmap: true, objStm: true, perPage: 12 }));
  });
  it('PDF que não é do LinkedIn: texto lido, perfil não reconhecido', () => {
    const lines = pdfLines(makePdf([{ text: 'Curriculum Vitae', size: 20 }, { text: 'Experiência: muita', size: 11 }]));
    expect(lines?.map((l) => l.text)).toEqual(['Curriculum Vitae', 'Experiência: muita']);
    expect(parseLinkedIn(lines!)).toBeNull();
  });
  it('entrada hostil: lixo, truncado, bomba de descompressão → null sem rebentar', () => {
    expect(pdfLines(Buffer.from('não é um pdf'))).toBeNull();
    const ok = makePdf(linkedinLines(), { compress: true });
    expect(pdfLines(ok.subarray(0, Math.floor(ok.length / 2)))).toBeNull();
    const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024, 0x20));
    const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Page /Contents 2 0 R >>\nendobj\n2 0 obj\n<< /Length ${bomb.length} /Filter /FlateDecode >>\nstream\n`), bomb, Buffer.from('\nendstream\nendobj\n%%EOF')]);
    const t = Date.now(); expect(pdfLines(pdf)).toBeNull(); expect(Date.now() - t).toBeLessThan(3000);
  });
});
