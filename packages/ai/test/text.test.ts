import { describe, expect, it } from 'vitest';
import { chatBody } from '../src/client.js';
import { clip, wellFormed } from '../src/text.js';
import { htmlToText } from '../src/web.js';

// Renato 2026-12-21: a search snippet cut inside an emoji made the provider answer 400
// "Invalid JSON payload: no low surrogate in string".

const strict = (body: unknown) => {
  const json = JSON.stringify(body);
  // a strict parser (Go, protobuf) refuses an escaped lone surrogate
  expect(json).not.toMatch(/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/i);
  expect(json).not.toMatch(/(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i);
};

describe('text safe for providers', () => {
  it('clip never splits an emoji', () => {
    const s = `${'a'.repeat(498)}🎄🎄`;
    const c = clip(s, 500);
    expect(c).toBe(`${'a'.repeat(498)}…`);
    strict(c);
    expect(clip('🎄', 1)).toBe('…');
    expect(clip('abc', 5)).toBe('abc');
  });

  it('lone surrogates become U+FFFD, pairs stay', () => {
    expect(wellFormed('a\uD83Cb')).toBe('a\uFFFDb');
    expect(wellFormed('\uDF84x')).toBe('\uFFFDx');
    expect(wellFormed('🎄')).toBe('🎄');
  });

  it('every message sent to a provider is well-formed, tool results included', () => {
    const body = chatBody(
      { preset: 'custom', baseUrl: 'https://x.example', apiKey: null, publicOnly: false },
      {
        model: 'm',
        maxTokens: 10,
        messages: [
          { role: 'user', content: 'oi \uD83C' },
          { role: 'tool', tool_call_id: 'a', content: `1. Natal \uD83C` },
        ],
      },
    );
    strict(body);
    expect(JSON.stringify(body)).toContain('Natal \uFFFD');
  });

  it('a page text is cut on a code point', () => {
    const t = htmlToText(`<p>${'🎄'.repeat(5000)}</p>`).text;
    strict(clip(t, 8000));
  });
});
