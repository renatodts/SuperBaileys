import { describe, expect, it } from 'vitest';
import { ContentId } from '../lib/composer';
import { answerError, readyPoll } from '../lib/poll';

describe('poll dialog (62-special-messages criterion 12)', () => {
  const poll = { question: ' Dia? ', options: [' Seg', 'Ter ', ' '], multiple: false };
  it('is ready only within the limits, trimmed', () => {
    expect(readyPoll(poll)).toEqual({ question: 'Dia?', options: ['Seg', 'Ter'], multiple: false });
    const options = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
    expect(readyPoll({ ...poll, options: options(12) })).not.toBeNull();
    for (const bad of [
      { question: ' ' },
      { question: 'x'.repeat(256) },
      { options: ['Seg'] },
      { options: ['Seg', 'Seg '] },
      { options: ['Seg', 'x'.repeat(101)] },
      { options: options(13) },
    ]) {
      expect(readyPoll({ ...poll, ...bad })).toBeNull();
    }
    expect(answerError('x'.repeat(100))).toBeNull();
  });

  it('keeps the id of the same poll after no answer, never for another one', () => {
    let n = 0;
    const ids = new ContentId(() => `id${++n}`);
    expect([ids.of(poll), ids.of({ ...poll })]).toEqual(['id1', 'id1']);
    ids.failed(true);
    expect(ids.of(poll)).toBe('id1');
    expect(ids.of({ ...poll, multiple: true })).toBe('id2');
    ids.failed(false);
    expect(ids.of({ ...poll, multiple: true })).toBe('id3');
  });
});
