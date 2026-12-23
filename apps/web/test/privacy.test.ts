import { describe, expect, it } from 'vitest';
import { auditSentence } from '../lib/accounts';
import { activityText } from '../lib/crm';
import { erasedLines, erasureNotes, isWord } from '../lib/privacy';
import { en, pt } from './tr';

// 88-privacy criteria 2 and 8: what the dialog says will go, and the log of who was erased.

const none = {
  conversations: 0,
  messages: 0,
  files: 0,
  deals: 0,
  dealsWon: 0,
  salesOpen: 0,
  groupMessages: 0,
  orders: 0,
};
const row = (action: string, detail: Record<string, unknown>) => ({
  id: '1',
  at: '2026-12-23T10:00:00.000Z',
  agency: null,
  actorName: 'Dora',
  action,
  targetType: 'contact',
  targetId: null,
  detail,
});

describe('the dialog', () => {
  it('says only what there is, and the deals that were won', () => {
    expect(erasedLines(en, none)).toEqual(['The contact and its fields']);
    expect(
      erasedLines(en, { ...none, conversations: 1, messages: 1200, deals: 3, dealsWon: 2 }),
    ).toEqual(['The contact and its fields', '1 conversation', '1200 messages', '3 deals, 2 won']);
    expect(erasedLines(pt, { ...none, deals: 1, dealsWon: 1 })[1]).toBe('1 negócio, 1 ganho');
    expect(erasureNotes(en, none)).toEqual([]);
    expect(erasureNotes(en, { ...none, salesOpen: 1, orders: 2 })).toEqual([
      '1 sale is waiting for payment and will be canceled in the store.',
      '2 store orders stay, without the data of who bought.',
    ]);
  });

  it('takes the word in any case, and nothing else', () => {
    expect(isWord(' apagar ', 'APAGAR')).toBe(true);
    expect(isWord('', 'APAGAR')).toBe(false);
    expect(isWord('apaga', 'APAGAR')).toBe(false);
  });
});

describe('the log of somebody erased', () => {
  it('says what was done, by whom, and not to whom', () => {
    expect(auditSentence(en, row('deal.move', { erased: true }))).toBe(
      'Dora moved a deal of a contact whose data was erased',
    );
    expect(auditSentence(pt, row('contact.delete', { erased: true }))).toBe(
      'Dora excluiu um contato',
    );
    expect(auditSentence(en, row('contact.unknown', { erased: true }))).toContain('was erased');
    expect(auditSentence(en, row('contact.erase', { messages: 3 }))).toBe(
      'Dora erased the data of a contact',
    );
    // others keep their sentence
    expect(auditSentence(en, row('contact.delete', { name: 'Ana' }))).toContain('Ana');
  });

  it('names nobody on the page of the other one of two people', () => {
    const text = activityText(en, {
      ...row('contact.not_duplicate', { other: { erased: true } }),
      createdAt: '2026-12-23T10:00:00.000Z',
    });
    expect(text).toContain('a contact whose data was erased');
  });
});
