import { describe, expect, it } from 'vitest';
import { auditSentence } from '../lib/accounts';
import { activityText } from '../lib/crm';
import {
  erasedLines,
  erasureNotes,
  isWord,
  keepsLess,
  type PrivacyRequest,
  privacyErrorText,
  processingRecord,
  requestState,
  retentionLines,
  retentionText,
} from '../lib/privacy';
import { en, pt } from './tr';

// 93-privacy criteria 2 and 8: what the dialog says will go, and the log of who was erased.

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

describe('the requests of people', () => {
  const request: PrivacyRequest = {
    id: 'r1',
    kind: 'copy',
    contact: null,
    receivedOn: '2026-12-01',
    dueOn: '2026-12-16',
    late: false,
    outcome: null,
    closedAt: null,
    closedByName: null,
  };

  it('say the deadline while open, and how they ended after', () => {
    expect(requestState(en, request)).toMatch(/^Answer by .*16/);
    expect(requestState(pt, { ...request, late: true })).toMatch(/^Atrasado: 16/);
    expect(
      requestState(pt, { ...request, outcome: 'identity', closedAt: '2026-12-10T12:00:00.000Z' }),
    ).toMatch(/^Recusado: identidade não comprovada, 10/);
  });

  it('are in the log in words, and say nobody', () => {
    expect(auditSentence(en, row('privacy.request', { kind: 'copy' }))).toBe(
      'Dora registered a privacy request: Copy of the data',
    );
    expect(
      auditSentence(pt, row('privacy.request_close', { kind: 'erasure', outcome: 'legal_duty' })),
    ).toBe(
      'Dora respondeu um pedido de privacidade (Apagar os dados): Recusado: a lei exige guardar',
    );
    expect(auditSentence(en, row('privacy.details', { changed: ['law'] }))).toBe(
      'Dora changed who answers for the data',
    );
  });

  it('have a text for what the server refuses', () => {
    expect(privacyErrorText(en, 'copy_rate_limited')).toContain('minute');
    expect(privacyErrorText(pt, 'date_in_future')).toBe('A data não pode ser no futuro.');
  });
});

describe('the copy of the data in the log', () => {
  it('names the person until the person is erased', () => {
    expect(auditSentence(en, row('contact.data_export', { name: 'Ana', phone: null }))).toBe(
      'Dora downloaded the data of Ana',
    );
    expect(auditSentence(en, row('contact.data_export', { erased: true }))).toBe(
      'Dora downloaded the data of a contact whose data was erased',
    );
  });
});

describe('how long data is kept (23, 24)', () => {
  it('asks only for a time that deletes more, and says when it starts', () => {
    expect(keepsLess(null, 12)).toBe(true);
    expect(keepsLess(24, 12)).toBe(true);
    expect(keepsLess(12, 24)).toBe(false);
    expect(keepsLess(12, null)).toBe(false);
    const now = new Date('2026-12-01T12:00:00Z');
    expect(retentionText(en, { months: null, from: null }, now)).toBe('Forever');
    expect(retentionText(pt, { months: 12, from: '2026-11-01T12:00:00Z' }, now)).toBe('12 meses');
    expect(retentionText(pt, { months: 6, from: '2026-12-02T12:00:00Z' }, now)).toBe(
      '6 meses, a partir de 02/12/2026',
    );
    expect(retentionLines(pt, { messages: 1, files: 0, contacts: 2 })).toEqual([
      '1 mensagem',
      '2 contatos sem mensagens, negócios ou pedidos',
    ]);
  });

  it('is in the log, and what it erased names nobody', () => {
    expect(auditSentence(en, row('privacy.retention', { from: null, to: 12 }))).toBe(
      'Dora chose to keep data for 12 months',
    );
    const gone = auditSentence(en, row('contact.erase', { retention: true }));
    expect(gone).toContain('without activity was erased');
    expect(gone).not.toContain('Dora');
    expect(auditSentence(pt, row('contact.ai_off', { from: false, to: true }))).toContain('IA');
  });
});

describe('the record of processing (29)', () => {
  it('has who answers, who receives and for how long, and what the company still has to write', () => {
    const text = processingRecord(
      en,
      {
        company: 'Shop',
        open: 0,
        details: { law: 'gdpr', controller: 'Shop Ltd', contactEmail: '', basis: 'contract' },
        retention: { months: 24, from: '2026-01-01T00:00:00Z' },
        recipients: [
          { kind: 'ai', name: 'Main', host: 'api.example.com' },
          { kind: 'mcp', name: '[x](http://y)\n# <b>', host: null },
          { kind: 'http', name: '', host: null },
        ],
      },
      new Date('2026-12-01T12:00:00Z'),
    );
    for (const part of [
      '# Record of processing',
      'Controller: Shop Ltd',
      'Contact: (not filled in)',
      'Law: GDPR',
      '24 months',
      'Main: AI answers · api.example.com',
      '- \\[x\\](http://y) \\# \\<b\\>: ',
      'Address varies: Bot integration',
      '## For the company to complete',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('privacy.');
  });
});
