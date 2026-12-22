import { describe, expect, it } from 'vitest';
import { AI_CONTEXT_TEXT_MAX, contextText } from '../src/index.js';

// 27-audio-transcription criterion 17: what the model reads for an audio.

describe('contextText of an audio', () => {
  it('reads the transcript after the label, else the bare label as before', () => {
    expect(
      contextText({ direction: 'in', kind: 'audio', text: null, transcript: 'quero agendar' }),
    ).toBe('[áudio] quero agendar');
    expect(contextText({ direction: 'in', kind: 'audio', text: null, transcript: null })).toBe(
      '[áudio]',
    );
    expect(contextText({ direction: 'in', kind: 'audio', text: null })).toBe('[áudio]');
    expect(contextText({ direction: 'in', kind: 'audio', text: null, transcript: '   ' })).toBe(
      '[áudio]',
    );
  });

  it('clips a long transcript and ignores a transcript on other kinds', () => {
    const long = 'a'.repeat(AI_CONTEXT_TEXT_MAX + 50);
    expect(
      contextText({ direction: 'in', kind: 'audio', text: null, transcript: long }).length,
    ).toBeLessThanOrEqual(AI_CONTEXT_TEXT_MAX);
    expect(
      contextText({ direction: 'in', kind: 'image', text: null, caption: 'foto', transcript: 'x' }),
    ).toBe('[imagem] foto');
  });
});

describe('contextText of a place and a contact (61-special-messages criterion 10)', () => {
  it('names them, with the coordinates of the place', () => {
    const location = { latitude: -23.5, longitude: -46.6 };
    const m = { direction: 'in' as const, text: 'Loja' };
    expect(contextText({ ...m, kind: 'location', location })).toBe(
      '[localização] (-23.5, -46.6) Loja',
    );
    expect(contextText({ ...m, kind: 'contact' })).toBe('[contato] Loja');
  });
});
