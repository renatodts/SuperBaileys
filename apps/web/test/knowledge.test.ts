import { describe, expect, it } from 'vitest';
import { charsText, kbErrorText, usageText } from '../lib/knowledge';
import { pt } from './tr';

// 36-knowledge-base criteria 1 and 21: the usage line and an error text for every api code.

describe('knowledge texts', () => {
  it('writes the usage line in Portuguese', () => {
    expect(
      usageText(pt, { documents: 12, chars: 48_000, maxDocuments: 200, maxChars: 2_000_000 }),
    ).toBe('12 de 200 documentos · 48.000 de 2.000.000 caracteres');
    expect(charsText(pt, 1)).toBe('1 caractere');
    expect(charsText(pt, 1200)).toBe('1.200 caracteres');
  });

  it('has a text for every code the api answers', () => {
    const codes = [
      'invalid_document',
      'title_taken',
      'kb_limit',
      'not_editable',
      'not_page',
      'not_pdf',
      'pdf_unreadable',
      'pdf_no_text',
      'kb_busy',
      'invalid_url',
      'page_not_html',
      'page_no_text',
      'page_unreadable',
    ];
    const fallback = kbErrorText(pt, undefined);
    for (const c of codes) expect(kbErrorText(pt, c)).not.toBe(fallback);
    expect(kbErrorText(pt, undefined, 413)).toContain('10 MB');
  });
});
