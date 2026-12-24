import { describe, expect, it } from 'vitest';
import { eventDetail, eventRecord, eventTitle, type StoreEvent } from '../lib/store-events';
import { linesOf, numberChoices } from '../lib/store-messages';
import type { NumberItem } from '../lib/types';
import { en, pt } from './tr';

// 78-store-messages: the card of the store page and the events of the messages the store asks for.

const ID = '1a2b3c4d-0000-4000-8000-000000000000';
const event = (over: Partial<StoreEvent>): StoreEvent => ({
  id: 'e',
  at: '2026-12-22T12:00:00Z',
  direction: 'in',
  type: 'message.requested',
  byCheck: false,
  record: { kind: 'conversation', id: ID, exists: true },
  number: null,
  version: null,
  result: 'done',
  code: null,
  field: null,
  count: 1,
  now: null,
  nextAt: null,
  canRetry: false,
  ...over,
});

it('offers the numbers of the workspace, and the saved one when it is gone', () => {
  const n = (id: string, workspace: string) =>
    ({ id, label: `N ${id}`, workspace: { id: workspace, name: '' } }) as NumberItem;
  const list = [n('1', 'x'), n('2', 'y')];
  expect(numberChoices(en, list, 'x', '1').map((o) => o.value)).toEqual(['', '1']);
  expect(numberChoices(en, list, 'x', '9').at(-1)).toEqual({
    value: '9',
    label: 'A number that is no longer here',
  });
  expect(linesOf(' 48 99999-0000 \n\n+351 912\n')).toEqual(['48 99999-0000', '+351 912']);
});

describe('an event', () => {
  it('opens the conversation of the message', () => {
    expect(eventTitle(pt, event({}))).toBe('Mensagem pedida pela loja');
    expect(eventRecord(pt, event({}))).toEqual({ text: 'Conversa 1a2b3c4d', href: `/?c=${ID}` });
    expect(eventDetail(pt, event({}))).toBe('');
  });
  it('says why it was refused, and who already knows', () => {
    const no = event({ record: null, result: 'refused', code: 'expired' });
    expect(eventDetail(pt, no)).toBe(
      'Foi pedida mais de 10 minutos antes de chegar. Quem pediu na loja viu o motivo.',
    );
    const told = event({ direction: 'out', type: 'message.changed', result: 'refused', code: 'x' });
    expect(eventDetail(pt, told)).toBe('A loja não aceitou este aviso.');
  });
});
