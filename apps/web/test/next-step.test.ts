import { describe, expect, it } from 'vitest';
import { nextStep, orderOf, type StepDeal, saleEdits } from '../lib/next-step';
import type { StoreOrder } from '../lib/orders';
import type { DealSale } from '../lib/sale';
import type { DealProducts } from '../lib/store';
import { pt } from './tr';

// 85-deal-page criteria 3-5: the title, the one highlighted button and the way of each situation.

const products = (over: Partial<DealProducts> = {}): DealProducts => ({
  store: { name: 'Example' },
  items: [
    {
      variantId: 'a',
      name: 'Produto',
      variant: '',
      priceCents: 1000,
      quantity: 1,
      pricedAt: '2026-12-22T12:00:00.000Z',
      current: true,
    },
  ],
  storeCents: null,
  terms: { discountCents: 0, shippingCents: null, receivedCents: null },
  can: { discountPercent: 10, receive: true },
  sending: true,
  hasSale: true,
  ...over,
});
const deal = (status: StepDeal['status'], over: Partial<StepDeal> = {}): StepDeal => ({
  status,
  canManage: true,
  products: products(),
  ...over,
});
const won = deal('won');
const LINK = 'https://example.com/v/1';
const chat = { name: 'Bia', phone: null, conversationId: 'c1', heldBy: null, noWhatsapp: false };
const sale = (over: Partial<DealSale> = {}): DealSale => ({
  won: true,
  asked: { created: null, lost: null },
  status: 'settled',
  code: null,
  field: null,
  product: null,
  nextAt: null,
  state: 'waiting',
  problem: null,
  pending: false,
  orderNumber: null,
  itemsCents: 1000,
  link: null,
  hadLink: false,
  returned: false,
  answeredAt: '2026-12-22T12:00:00.000Z',
  can: { renew: false, retry: false, refresh: true },
  to: chat,
  sent: null,
  ...over,
});
const sent = {
  by: 'Ana',
  at: '2026-12-22T12:00:00.000Z',
  conversationId: 'c1',
  store: false,
  old: false,
};
type Order = Pick<StoreOrder, 'number' | 'status' | 'stage' | 'canceling' | 'panelUrl'>;
const order = (over: Partial<Order> = {}): Order => ({
  number: 12,
  status: 'paid',
  stage: 'paid',
  canceling: false,
  panelUrl: 'https://example.com/orders/12',
  ...over,
});
const step = (d: StepDeal, s: DealSale | null, o: Order | null = null) => nextStep(pt, d, s, o);
const done = (s: ReturnType<typeof step>) => s.progress?.filter((p) => p.done).length;

describe('the one highlighted button (4)', () => {
  const retry = { renew: false, retry: true, refresh: false };
  const locked = deal('won', {
    products: products({
      terms: { discountCents: 0, shippingCents: null, receivedCents: 1000 },
      can: { discountPercent: 10, receive: false },
    }),
  });
  const refused = (over: Partial<DealSale>) =>
    sale({ status: 'refused', code: 'invalid', ...over });
  it.each([
    ['open', deal('open'), null, null, 'close'],
    ['open again after a sale', deal('open'), sale({ won: false, can: retry }), null, 'close'],
    ['lost', deal('lost'), null, null, null],
    ['lost, given up', deal('lost'), sale({ status: 'given_up', can: retry }), null, 'retry'],
    ['lost with a refund', deal('lost'), sale({ problem: 'refund_due' }), order(), 'order'],
    ['lost with a refund, no order', deal('lost'), sale({ problem: 'refund_due' }), null, null],
    ['won without a sale', won, null, null, null],
    ['sending', won, sale({ status: 'sending' }), null, null],
    ['waiting', won, sale({ status: 'waiting', code: 'timeout' }), null, null],
    ['given up', won, sale({ status: 'given_up', can: retry }), null, 'retry'],
    ['off, admin', won, sale({ status: 'off' }), null, 'store'],
    ['off, agent', deal('won', { canManage: false }), sale({ status: 'off' }), null, null],
    ['refused contact', won, refused({ field: 'data.contact.phone' }), null, 'contact'],
    ['refused product', won, refused({ product: 'Produto' }), null, 'products'],
    ['refused discount', won, refused({ field: 'data.discountCents' }), null, 'products'],
    ['refused discount, locked', locked, refused({ field: 'data.discountCents' }), null, null],
    ['refused otherwise', won, refused({ field: null }), null, null],
    ['sold out', won, sale({ problem: 'sold_out' }), null, 'products'],
    ['sold out, locked', locked, sale({ problem: 'sold_out' }), null, null],
    [
      'expired',
      won,
      sale({ problem: 'link_expired', can: { ...retry, retry: false, renew: true } }),
      null,
      'renew',
    ],
    [
      'expired with an order',
      won,
      sale({ problem: 'link_expired', orderNumber: '12' }),
      order(),
      null,
    ],
    ['changed after the order', won, sale({ problem: 'changed_after_order' }), order(), 'order'],
    ['an unknown problem', won, sale({ problem: 'new_word' }), order({ panelUrl: null }), null],
    ['link ready', won, sale({ link: LINK }), null, 'send'],
    [
      'sent before a renewal',
      won,
      sale({ link: LINK, sent: { ...sent, old: true } }),
      null,
      'send',
    ],
    [
      'no conversation',
      won,
      sale({ link: LINK, to: { ...chat, conversationId: null } }),
      null,
      'copy',
    ],
    [
      'somebody else answers',
      won,
      sale({ link: LINK, to: { ...chat, heldBy: 'Leo' } }),
      null,
      'copy',
    ],
    ['link sent', won, sale({ link: LINK, sent }), null, null],
    ['paying', won, sale({ link: LINK, state: 'paying' }), null, null],
    ['a change waits for the payment', won, sale({ state: 'paying', pending: true }), null, null],
    ['paid', won, sale({ state: 'ordered', orderNumber: '12' }), order(), null],
    ['paid, being canceled', won, sale({ state: 'ordered' }), order({ canceling: true }), 'order'],
    ['paid and canceled', won, sale({ state: 'ordered', returned: true }), null, 'lose'],
    ['canceled there', won, sale({ state: 'canceled' }), null, null],
    ['an unknown state', won, sale({ state: 'new_word' }), null, null],
  ] as const)('%s', (_, d, s, o, primary) => {
    const got = step(d, s, o);
    expect(got.primary).toBe(primary);
    // that one is on the order's card (111-deal-actions criterion 10)
    if (primary && primary !== 'order') expect(got.actions).toContain(primary);
  });

  it('never offers what the api refuses, and keeps the rest as plain buttons', () => {
    expect(step(won, sale({ link: LINK, sent })).actions).toEqual(['send', 'copy']);
    expect(step(won, sale({ link: LINK, to: { ...chat, heldBy: '' } })).actions).toEqual(['copy']);
    // 88-chat-sales-panel criterion 13
    const nowhere = sale({ link: LINK, to: { ...chat, noWhatsapp: true } });
    expect(step(won, nowhere)).toMatchObject({ primary: 'copy', actions: ['copy'] });
    expect(step(won, sale({ state: 'canceled' })).actions).toEqual([]);
    expect(step(deal('open'), sale({ won: false, can: retry })).actions).toEqual([
      'close',
      'retry',
      'lose',
    ]);
    expect(step(deal('lost'), null).actions).toEqual(['reopen']);
  });
});

describe('a deal that is open again, by its earlier sale (111-deal-actions 2, 3)', () => {
  const open = deal('open');
  const before = (over: Partial<DealSale> = {}) => sale({ won: false, state: 'canceled', ...over });
  const paid = before({ state: 'ordered', orderNumber: '12' });
  const linked = before({ hadLink: true });
  const bare = deal('open', { products: products({ items: [] }) });
  const off = deal('open', { products: products({ sending: false }) });
  const never = deal('open', { products: products({ hasSale: false }) });
  const canceling = order({ canceling: true });
  const T = {
    open: 'Em negociação',
    paid: 'Pedido 12: Pago',
    ending: 'Pedido 12: Em cancelamento',
  };
  it.each([
    ['never sold', never, null, null, T.open, 'close', ['close', 'lose'], 'closeWithLink'],
    ['the sale could not be read', open, null, null, T.open, 'close', ['close', 'lose'], 'close'],
    ['never had a link', open, before(), null, T.open, 'close', ['close', 'lose'], 'closeWithLink'],
    ['a link not paid', open, linked, null, T.open, 'close', ['close', 'lose'], 'backToLink'],
    [
      'being paid',
      open,
      { ...linked, state: 'paying' },
      null,
      T.open,
      'close',
      ['close', 'lose'],
      'backToLink',
    ],
    ['a link, products gone', bare, linked, null, T.open, 'close', ['close', 'lose'], 'close'],
    ['a link, sending off', off, linked, null, T.open, 'close', ['close', 'lose'], 'close'],
    ['paid', open, paid, order(), T.paid, 'close', ['close', 'lose'], 'backToSale'],
    ['paid, sending off', off, paid, order(), T.paid, 'close', ['close', 'lose'], 'backToSale'],
    ['being canceled', open, paid, canceling, T.ending, 'order', ['lose'], null],
    [
      'being canceled, no address',
      open,
      paid,
      { ...canceling, panelUrl: null },
      T.ending,
      'lose',
      ['lose'],
      null,
    ],
    [
      'given back',
      open,
      { ...paid, returned: true },
      order({ status: 'canceled' }),
      'Pedido 12: Cancelado',
      'lose',
      ['lose'],
      null,
    ],
  ] as const)('%s', (_, d, s, o, title, primary, actions, close) => {
    const got = step(d, s, o);
    expect(got).toMatchObject({ title, primary, actions });
    if (close) expect(got.close.split('.')[1]).toBe(close);
  });
});

describe('the title and the way (3)', () => {
  it('names the situation', () => {
    const title = (s: DealSale | null, o: Order | null = null) => step(won, s, o).title;
    expect(step(deal('open'), null).title).toBe('Em negociação');
    expect(title(null)).toBe('Negócio ganho');
    expect(title(sale({ link: LINK }))).toBe('Link pronto');
    expect(title(sale({ link: LINK, sent }))).toBe('Aguardando pagamento');
    expect(title(sale({ state: 'paying' }))).toBe('O cliente está pagando');
    const paid = sale({ state: 'ordered', orderNumber: '12' });
    expect(title(paid)).toBe('Pedido 12: Pago');
    expect(title(paid, order({ stage: 'sent' }))).toBe('Pedido 12: Enviado');
    expect(title(sale({ state: 'ordered' }))).toBe('Pago');
    expect(step(won, sale({ problem: 'sold_out' }))).toMatchObject({ alert: true });
    expect(step(deal('lost'), null)).toMatchObject({ title: 'Negócio perdido', alert: false });
    expect(step(deal('lost'), sale({ problem: 'refund_due' })).alert).toBe(true);
  });

  it('counts a step when a later one happened, and shows none for what was canceled', () => {
    const paid = sale({ state: 'ordered', orderNumber: '12' });
    expect(done(step(won, sale({ link: LINK })))).toBe(1);
    expect(done(step(won, sale({ link: LINK, sent: { ...sent, old: true } })))).toBe(1);
    expect(done(step(won, sale({ link: LINK, sent })))).toBe(2);
    expect(done(step(won, paid))).toBe(3);
    expect(done(step(won, paid, order({ stage: 'delivered' })))).toBe(4);
    expect(step(won, paid, order({ canceling: true })).progress).toBeNull();
    expect(step(won, paid, order({ status: 'canceled' })).progress).toBeNull();
    expect(step(won, sale({ state: 'canceled' })).progress).toBeNull();
    // a won deal left without products: the store is told that the sale ended
    expect(step(won, sale({ won: false, status: 'sending' }))).toMatchObject({
      title: 'Negócio ganho',
      progress: null,
    });
    expect(step(won, null).progress).toBeNull();
    expect(step(deal('open'), sale({ won: false })).progress).toBeNull();
  });

  it('finds the order of the sale by its number', () => {
    const list = [{ number: 11 }, { number: 12 }];
    expect(orderOf(sale({ orderNumber: '12' }), list)).toBe(list[1]);
    expect(orderOf(sale({ orderNumber: '13' }), list)).toBeNull();
    expect(orderOf(sale(), list)).toBeNull();
  });
});

describe('what may change (4, 9)', () => {
  const paid = sale({ state: 'ordered', orderNumber: '12' });
  it.each([
    ['open', deal('open'), null, true, true],
    ['open, store off', deal('open', { products: products({ store: null }) }), null, true, false],
    ['won', won, sale(), true, true],
    [
      'won without a sale',
      deal('won', { products: products({ hasSale: false }) }),
      null,
      false,
      true,
    ],
    ['paid', won, paid, false, false],
    ['lost', deal('lost'), sale(), false, false],
  ] as const)('%s', (_, d, s, p, amounts) => {
    expect(saleEdits(d, s)).toMatchObject({ products: p, amounts });
  });
});
