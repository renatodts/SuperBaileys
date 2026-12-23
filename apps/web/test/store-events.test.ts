import { describe, expect, it } from 'vitest';
import {
  type CheckStatus,
  checkLine,
  type EventPage,
  eventDetail,
  eventRecord,
  eventState,
  eventWay,
  joinEvents,
  type StoreEvent,
} from '../lib/store-events';
import { en, pt } from './tr';

// 73-store-check criteria 8, 14 and 15: what the panel says of an event and of the check.

const ID = '1a2b3c4d-0000-4000-8000-000000000000';
const event = (over: Partial<StoreEvent> = {}): StoreEvent => ({
  id: 'e',
  at: '2026-12-22T12:00:00Z',
  direction: 'out',
  type: 'sale.won',
  byCheck: false,
  record: { kind: 'deal', id: ID, exists: true },
  number: null,
  version: 1,
  result: 'done',
  code: null,
  field: null,
  count: 1,
  now: null,
  nextAt: null,
  canRetry: false,
  ...over,
});
const order = (over: Partial<StoreEvent>) =>
  event({ direction: 'in', type: 'order.changed', record: null, number: 1042, ...over });

describe('an event', () => {
  it('names its record without a name of anybody, and opens it only while it exists', () => {
    expect(eventRecord(pt, event())).toEqual({ text: 'Negócio 1a2b3c4d', href: `/sales/${ID}` });
    const gone = event({ record: { kind: 'contact', id: ID, exists: false } });
    expect(eventRecord(en, gone)).toEqual({ text: 'Contact 1a2b3c4d', href: null });
    expect(eventRecord(pt, order({}))).toEqual({ text: 'Pedido 1042', href: null });
    expect(eventRecord(pt, event({ record: null, type: 'orders.check' }))).toBeNull();
  });

  it('says how it ended, and nothing more of one that went well', () => {
    expect(eventState(pt, event())).toEqual({ text: 'Feito', tone: 'good' });
    expect(eventDetail(pt, event())).toBe('');
    expect(eventState(en, event({ result: 'known' })).text).toBe('Nothing to change');
    expect(eventWay(pt, event())).toBe('Enviado');
    expect(eventWay(pt, order({}))).toBe('Recebido');
    expect(eventWay(pt, order({ byCheck: true }))).toBe('Conferência');
  });

  it('says why it failed, how often it was tried and what comes next', () => {
    const failed = event({ result: 'failed', code: 'timeout', count: 3 });
    const waits = { ...failed, now: 'waiting' as const, nextAt: '2026-12-22T15:00:00Z' };
    expect(eventDetail(en, waits)).toMatch(
      /^The store took too long to answer\. Try again\. Tried 3 times\. Next try on Dec 22, 2026/,
    );
    expect(eventState(en, { ...failed, now: 'given_up' }).text).toBe('Stopped after 3 days');
    expect(eventDetail(pt, { ...failed, now: 'replaced' })).toContain('não é mais enviada');
    expect(eventDetail(pt, { ...failed, now: 'off' })).toContain('O envio à loja está desligado');
    for (const code of ['bad_signature', 'rate_limited', 'unauthorized']) {
      expect(eventDetail(en, { ...failed, code, now: 'waiting' })).not.toContain('went wrong');
    }
  });

  it('says what to correct in a refused one, and where the problem is', () => {
    const refused = event({ result: 'refused', code: 'invalid', field: 'data.discountCents' });
    expect(eventDetail(pt, refused)).toBe(
      'O desconto passa do que a loja aceita. Campo: data.discountCents. Corrija e será enviado de novo sozinho.',
    );
  });

  it('says who sends again what the store sent (15)', () => {
    const again = 'A loja envia de novo sozinha';
    const stops = 'Precisa ser corrigido na loja';
    expect(eventDetail(pt, order({ result: 'failed', code: 'busy' }))).toContain(again);
    const bad = order({ result: 'refused', code: 'invalid_order' });
    expect(eventDetail(pt, bad)).toContain(stops);
    expect(eventDetail(pt, { ...bad, byCheck: true })).not.toContain('de novo');
    const stranger = event({
      direction: 'in',
      type: 'message.refused',
      record: null,
      result: 'refused',
      code: 'bad_signature',
      count: 7,
    });
    expect(eventDetail(pt, stranger)).toContain('7 vezes em uma hora.');
    expect(eventDetail(pt, stranger)).toContain(again);
    expect(eventDetail(pt, { ...stranger, code: 'too_large' })).toContain(stops);
    const reader = { ...stranger, type: 'changes.refused', code: 'bad_key' };
    expect(eventDetail(pt, reader)).toContain('A loja lê de novo sozinha.');
  });

  it('counts what a check corrected', () => {
    const check = event({ type: 'orders.check', record: null, count: 0 });
    expect(eventDetail(en, check)).toBe('No order was missing.');
    expect(eventDetail(en, { ...check, count: 1 })).toBe('1 order corrected.');
    const failed = { ...check, result: 'failed' as const, code: 'endless', count: 4 };
    expect(eventDetail(en, failed)).toMatch(/without ever reaching the end.*4 orders corrected\./);
  });

  it('shows one that moved between two reads once', () => {
    const page = (items: StoreEvent[]): EventPage => ({ store: null, items, nextCursor: null });
    const [a, b] = [event({ id: 'a' }), event({ id: 'b' })];
    expect(joinEvents([page([b, a]), page([a])]).map((e) => e.id)).toEqual(['b', 'a']);
  });
});

describe('the check on the store page', () => {
  const status = (over: Partial<CheckStatus>): CheckStatus => ({
    at: null,
    found: 0,
    running: false,
    code: null,
    nextAt: null,
    ...over,
  });
  it('says the last one, one that runs, or why it failed (8)', () => {
    expect(checkLine(pt, status({})).text).toBe(
      'Os pedidos ainda não foram conferidos com a loja.',
    );
    const at = '2026-12-22T12:00:00Z';
    expect(checkLine(pt, status({ at, found: 2 })).text).toMatch(/2 pedidos corrigidos\.$/);
    expect(checkLine(pt, status({ at, running: true })).text).toBe(
      'Conferindo os pedidos da loja.',
    );
    const failed = checkLine(pt, status({ at, code: 'unauthorized', nextAt: at }));
    expect(failed.alert).toBe(true);
    expect(failed.text).toMatch(/Confira a chave de API da loja.*Próxima tentativa em/);
  });
});
