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
