import { describe, expect, it } from 'vitest';
import type { StoreView } from '../lib/store';
import {
  contactLines,
  readingText,
  refusedContactsText,
  type StoreContacts,
} from '../lib/store-contacts';
import { en, pt } from './tr';

// 72-store-contacts criteria 12 and 19: what the store page says of the contacts.

const store = (over: { active?: boolean; sending?: boolean; feedKey?: boolean } = {}) =>
  ({
    active: over.active ?? true,
    secrets: { feedKey: over.feedKey ?? true },
    sales: { sending: over.sending ?? true },
  }) as unknown as StoreView;
const contacts = (over: Partial<StoreContacts> = {}): StoreContacts => ({
  told: 0,
  waiting: 0,
  givenUp: 0,
  refused: 0,
  refusedContacts: [],
  hold: null,
  readAt: null,
  ...over,
});
const texts = (tr: typeof pt, s: StoreView, c: StoreContacts) =>
  contactLines(tr, s, c).map((l) => l.text);

describe('the counts', () => {
  it('says how many the store has, wait and stopped', () => {
    expect(texts(pt, store(), contacts({ told: 12, waiting: 1, givenUp: 2 }))).toEqual([
      'A loja tem 12 contatos.',
      '1 contato esperando para ser enviado.',
      '2 contatos parados depois de 3 dias de falhas.',
    ]);
    expect(texts(en, store(), contacts({ told: 1 }))).toEqual(['The store has 1 contact.']);
    expect(texts(en, store(), contacts())).toEqual(['No contact has bought from this store yet.']);
  });

  it('says that they go when the sending is turned on, while it is off', () => {
    const c = contacts({
      waiting: 3,
      givenUp: 1,
      hold: { until: '2026-12-22T12:00:00Z', code: 'busy' },
    });
    const said = ['4 contatos serão enviados quando o envio à loja começar.'];
    expect(texts(pt, store({ sending: false }), c)).toEqual(said);
    expect(texts(pt, store({ active: false }), c)).toEqual(said);
  });

  it('says why they wait', () => {
    const hold = { until: '2026-12-22T12:00:00Z', code: 'busy' };
    const [first] = contactLines(pt, store(), contacts({ hold, waiting: 1 }));
    expect(first).toMatchObject({ tone: 'alert' });
    expect(first?.text).toContain('A loja não está recebendo contatos.');
  });

  it('says who was refused, also when the contact is gone', () => {
    const some = [{ id: 'c1', name: 'Ana' }];
    expect(refusedContactsText(pt, contacts())).toBe('');
    expect(refusedContactsText(pt, contacts({ refused: 1, refusedContacts: some }))).toContain(
      'A loja não aceitou 1 contato.',
    );
    expect(refusedContactsText(en, contacts({ refused: 9, refusedContacts: some }))).toContain(
      '9 contacts',
    );
    expect(refusedContactsText(en, contacts({ refused: 1 }))).toContain('deleted contact');
  });
});

describe('the reading of changes', () => {
  it('says what is missing for it, or when it last happened', () => {
    expect(readingText(pt, store({ feedKey: false }), null)).toEqual({
      ok: false,
      text: 'Para a loja consultar contatos e vendas, preencha e salve, em Conexão, a chave de API desta plataforma.',
    });
    expect(readingText(pt, store({ active: false }), null).ok).toBe(false);
    expect(readingText(pt, store(), null).text).toBe('A loja ainda não consultou as mudanças.');
    expect(readingText(pt, store(), '2026-12-22T12:00:00Z').text).toMatch(
      /^Última consulta da loja: /,
    );
  });
});
