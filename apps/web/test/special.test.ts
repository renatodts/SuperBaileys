import { describe, expect, it } from 'vitest';
import { kindLabel } from '../lib/format';
import { eventWhen, replacesText, safeLink, votesText } from '../lib/special';
import { pt } from './tr';

describe('special messages in the bubble (62-special-messages)', () => {
  it('links only http and https, by their host (criterion 2)', () => {
    expect(safeLink('https://loja.com/x')).toEqual({
      href: 'https://loja.com/x',
      host: 'loja.com',
    });
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'loja', '', undefined]) {
      expect(safeLink(bad)).toBeNull();
    }
  });
  it('a card replaces the text, an answer and a notice do not', () => {
    expect(replacesText({ type: 'poll', question: '', options: [], multiple: false })).toBe(true);
    expect(replacesText({ type: 'choice', description: 'x' })).toBe(false);
    expect(replacesText(null)).toBe(false);
  });
  it('labels a contact, and leaves the notice to its card (criteria 5, 6)', () => {
    expect(kindLabel(pt, { kind: 'contact' })).toBe('[Contato]');
    expect(kindLabel(pt, { kind: 'other', special: { type: 'phone_only' } })).toBeNull();
    expect(kindLabel(pt, { kind: 'other' })).toBe('[Mensagem não suportada]');
  });
  it('says votes and dates', () => {
    expect(votesText(pt, 1)).toBe('1 voto');
    expect(votesText(pt, 0)).toBe('0 votos');
    expect(eventWhen(pt, undefined, undefined)).toBeNull();
    expect(eventWhen(pt, '2026-12-22T12:00:00Z', '2026-12-22T13:00:00Z')).toContain(' até ');
  });
});
