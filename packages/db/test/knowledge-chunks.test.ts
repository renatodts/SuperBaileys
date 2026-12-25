import { describe, expect, it } from 'vitest';
import { CHUNK_MAX, chunkText } from '../src/knowledge-chunks.js';

// 132-knowledge-by-meaning S1: one subject for each passage, and nothing lost.

const squeezed = (s: string) => s.replace(/\s+/g, '');
const sentence = 'Esta frase explica como a loja cuida de cada pedido que chega. ';

describe('chunkText (132 criteria 1 to 3)', () => {
  it('opens a passage at each title and question, and repeats the title of a long subject', () => {
    const long = Array.from({ length: 4 }, () => sentence.repeat(5).trim()).join('\n\n');
    const parts = chunkText(
      [
        '# Trocas',
        '',
        sentence.repeat(3).trim(),
        '',
        'Vocês entregam no interior?',
        sentence.repeat(3).trim(),
        '',
        'FORMAS DE PAGAMENTO',
        '',
        long,
      ].join('\n'),
    );
    expect(parts.map((p) => p.split('\n')[0])).toEqual([
      '# Trocas',
      'Vocês entregam no interior?',
      'FORMAS DE PAGAMENTO',
      'FORMAS DE PAGAMENTO',
    ]);
  });

  it('joins very short subjects, and keeps a list with the line that announces it', () => {
    const parts = chunkText(
      'Troca em 7 dias?\nSim.\n\nTem estacionamento?\nTem.\n\nAceitamos:\n\n- dinheiro\n- cartão',
    );
    expect(parts).toHaveLength(1);
    expect(parts[0]).toContain('Aceitamos:\n- dinheiro\n- cartão');
  });

  it('cuts what is too long at a sentence end, never inside a character', () => {
    const parts = chunkText(sentence.repeat(60));
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((p) => p.length <= CHUNK_MAX && p.endsWith('.'))).toBe(true);
    const emoji = chunkText(`a${'😀'.repeat(1500)}`);
    expect(emoji.every((p) => p.length <= CHUNK_MAX && p === Buffer.from(p).toString())).toBe(true);
    expect(emoji.join('')).toBe(`a${'😀'.repeat(1500)}`);
  });

  it('takes a line too long for a title as a paragraph, whatever it starts with', () => {
    for (const n of [150, 201, 1190, 1199, 2400, 3000]) {
      for (const start of ['# ', '###### ', '']) {
        for (const body of ['', `\n${sentence.repeat(30)}`, `\n\n${sentence.repeat(30)}`]) {
          const parts = chunkText(`${start}${'palavra '.repeat(n / 8)}?${body}`);
          expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(CHUNK_MAX);
          expect(parts.length).toBeLessThan(9);
        }
      }
    }
  });

  it('loses no line, whatever the shape', () => {
    const lines = Array.from(
      { length: 400 },
      (_, i) =>
        [
          `Item ${i}`,
          `Pergunta ${i}?`,
          `TITULO ${'X'.repeat(i % 7)}`,
          '',
          `- valor R$ ${i},00`,
          sentence,
        ][(i * 5 + (i % 3)) % 6] ?? '',
    );
    const text = lines.join('\n');
    const all = squeezed(chunkText(text).join('\n'));
    for (const line of lines) expect(all).toContain(squeezed(line));
    expect(chunkText('x')).toEqual(['x']);
  });
});
