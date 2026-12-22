import { describe, expect, it } from 'vitest';
import { servesTranscription, suggestedModel } from '../lib/transcription';
import { pt } from './tr';

// 39-mistral-preset criterion 6: the transcription form's suggestion for a Mistral connection.

describe('transcription settings per preset', () => {
  it('suggests Voxtral for Mistral and keeps the existing suggestions', () => {
    expect(suggestedModel('mistral')).toBe('voxtral-mini-latest');
    expect(suggestedModel('groq')).toBe('whisper-large-v3-turbo');
    expect(suggestedModel('openai')).toBe('gpt-transcribe');
    expect(suggestedModel('custom')).toBe('');
  });

  it('counts Mistral among the presets that transcribe', () => {
    expect(servesTranscription('mistral')).toBe(true);
    expect(servesTranscription('anthropic')).toBe(false);
  });
});

describe('Cloudflare Workers AI (42-cloudflare-preset criterion 9)', () => {
  it('suggests Whisper for Cloudflare and names the quota and URL errors', async () => {
    expect(suggestedModel('cloudflare')).toBe('@cf/openai/whisper-large-v3-turbo');
    expect(servesTranscription('cloudflare')).toBe(true);
    const { transcriptReasonText } = await import('../lib/transcription');
    expect(transcriptReasonText(pt, 'ai_quota_exhausted')).toContain('cota gratuita');
    const { aiErrorText } = await import('../lib/ai');
    expect(aiErrorText(pt, 'cloudflare_account_url', {}, 'connection')).toContain(
      '/accounts/<ID da conta>/ai/v1',
    );
  });
});
