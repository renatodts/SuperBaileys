import { describe, expect, it } from 'vitest';
import {
  type ClosedSale,
  type ClosedSales,
  closedSaleState,
  hasMoreSales,
  mergeSales,
  readPanel,
  salesButtonLabel,
  writePanel,
} from '../lib/chat-panel';
import type { StoreOrder } from '../lib/orders';
import { en, pt } from './tr';

// 88-chat-sales-panel: what the panel remembers and what a row says.

describe('the panel left open (criterion 7)', () => {
  it('is kept by person, and closed is kept too', () => {
    const kept = new Map<string, string>();
    const store = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    };
    expect(readPanel(store, 'ana')).toBeNull();
    writePanel(store, 'ana', 'sales');
    expect([readPanel(store, 'ana'), readPanel(store, 'bia')]).toEqual(['sales', null]);
    writePanel(store, 'ana', null);
    expect(readPanel(store, 'ana')).toBeNull();
    store.setItem([...kept.keys()][0] ?? '', 'orders');
    expect(readPanel(store, 'ana')).toBeNull();
  });

  it('starts closed in a browser that keeps nothing', () => {
    const fail = () => {
      throw new Error('denied');
    };
    const store = { getItem: fail, setItem: fail };
    expect(readPanel(store, 'ana')).toBeNull();
    expect(() => writePanel(store, 'ana', 'sales')).not.toThrow();
  });
});

const order = (over: Partial<StoreOrder> = {}) =>
  ({ status: 'paid', stage: 'sent', canceling: false, ...over }) as StoreOrder;
const deal = (over: Partial<Extract<ClosedSale, { kind: 'deal' }>> = {}): ClosedSale => ({
  kind: 'deal',
  id: 'd',
  title: 'D',
  valueCents: 1,
  status: 'won',
  at: '2026-12-22T12:00:00Z',
  trouble: false,
  saleState: null,
  order: null,
  ...over,
});

describe('the state of a row (criterion 4)', () => {
  const said = (s: ClosedSale) => {
    const { text, tone } = closedSaleState(pt, s);
    return [text, tone];
  };
  it('is one, the first that applies', () => {
    expect(said(deal({ trouble: true, order: order() }))).toEqual(['Precisa de atenção', 'bad']);
    expect(said(deal({ trouble: true, status: 'lost' }))).toEqual(['Precisa de atenção', 'bad']);
    expect(said(deal({ status: 'lost', order: order() }))).toEqual(['Perdido', 'plain']);
    expect(said(deal({ order: order(), saleState: 'ordered' }))).toEqual(['Enviado', 'good']);
    expect(said(deal({ saleState: 'ordered' }))).toEqual(['Pago', 'good']);
    expect(said(deal({ saleState: 'paying' }))).toEqual(['Aguardando pagamento', 'plain']);
    expect(said(deal({ saleState: 'canceled' }))).toEqual(['Cancelada na loja', 'bad']);
    expect(said(deal())).toEqual(['Venda fechada', 'good']);
    expect(said({ kind: 'order', id: 'o', at: '', order: order() })).toEqual(['Enviado', 'good']);
  });

  it('is waiting again after an order that ended without being paid', () => {
    const expired = order({ status: 'expired', stage: null });
    expect(said(deal({ order: expired, saleState: 'waiting' }))[0]).toBe('Aguardando pagamento');
    expect(said(deal({ order: expired }))).toEqual(['Vencido', 'bad']);
  });
});

it('reads pages as one list', () => {
  const page = (n: number, ids: string[]): ClosedSales => ({
    goingOn: n,
    items: ids.map((id) => deal({ id })),
    total: 21,
    page: n,
    pageSize: 20,
  });
  const all = mergeSales([page(1, ['a', 'b']), page(2, ['b', 'c'])]);
  expect(all?.items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
  expect(all?.goingOn).toBe(2);
  expect([hasMoreSales(page(1, [])), hasMoreSales(page(2, []))]).toEqual([true, false]);
  expect(mergeSales([])).toBeNull();
});

it('says what the number of the button is', () => {
  expect(salesButtonLabel(pt, 2)).toBe('Vendas: 2 em andamento');
  expect(salesButtonLabel(en, 0)).toBe('Sales');
});
