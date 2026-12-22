import { describe, expect, it } from 'vitest';
import { auditSentence } from '../lib/accounts';
import { activityText } from '../lib/crm';
import {
  buyerText,
  hasMoreOrders,
  linkedText,
  mergeOrderPages,
  type OrderPage,
  orderFacts,
  orderItemText,
  orderState,
  ordersCountLabel,
  receivingText,
  refundText,
  refusedText,
  type StoreOrder,
  storeName,
} from '../lib/orders';
import { salesFilterCount } from '../lib/sales';
import { en, pt } from './tr';

// 71-store-orders: what the panel says of the store's orders.

const plain = (s: string | null) => s?.replace(/\u00a0/g, ' ') ?? null;
const order = (over: Partial<StoreOrder> = {}): StoreOrder => ({
  id: 'o1',
  number: 1001,
  status: 'paid',
  stage: 'paid',
  canceling: false,
  test: false,
  orderedAt: '2026-12-22T12:00:00.000Z',
  items: [],
  totalCents: 10_000,
  payment: 'pix',
  delivery: 'carrier',
  tracking: null,
  refund: null,
  panelUrl: null,
  contact: { id: 'c1', name: 'Ana Souza', phone: '5511999990000' },
  via: 'contact',
  buyer: { name: 'Ana Souza', whatsapp: '5511999990000', email: null },
  dealId: null,
  ...over,
});
const pageOf = (items: StoreOrder[], over: Partial<OrderPage> = {}): OrderPage => ({
  store: { name: 'Loja Azul' },
  items,
  total: items.length,
  active: 0,
  unlinked: 0,
  page: 1,
  pageSize: 20,
  ...over,
});

describe('the state in words (criterion 17)', () => {
  it.each([
    ['awaiting_payment', null, 'Waiting for payment', 'Aguardando pagamento'],
    ['paid', 'paid', 'Paid', 'Pago'],
    ['paid', 'preparing', 'Preparing', 'Em preparo'],
    ['paid', 'sent', 'Sent', 'Enviado'],
    ['paid', 'undelivered', 'Undelivered', 'Não entregue'],
    ['paid', 'delivered', 'Delivered', 'Entregue'],
    ['expired', null, 'Expired', 'Vencido'],
    ['canceled', null, 'Canceled', 'Cancelado'],
    // words this version does not know
    ['paid', 'gift_wrapping', 'Paid', 'Pago'],
    ['paid', null, 'Paid', 'Pago'],
    ['on_hold', null, 'See the state in the store', 'Veja a situação na loja'],
    // never a property of the object it is looked up in
    ['constructor', null, 'See the state in the store', 'Veja a situação na loja'],
    ['paid', 'constructor', 'Paid', 'Pago'],
  ])('%s, %s', (status, stage, english, portuguese) => {
    const o = order({ status, stage });
    expect(orderState(en, o).text).toBe(english);
    expect(orderState(pt, o).text).toBe(portuguese);
  });

  it('says a withdrawal before any stage', () => {
    const o = order({ stage: 'sent', canceling: true });
    expect(orderState(en, o)).toEqual({ text: 'Being canceled', tone: 'bad' });
    expect(orderState(pt, o).text).toBe('Em cancelamento');
  });

  it("says the refund's own amount, never the total", () => {
    const refund = (state: string | null, cents: number | null) =>
      plain(refundText(en, order({ refund: { state, cents } })));
    expect(refundText(en, order())).toBeNull();
    expect(refund('waiting', 2500)).toBe('Refund of R$25.00: waiting');
    expect(refund('done', 2500)).toBe('Refund of R$25.00: done');
    expect(refund('done', null)).toBe('Refund: done');
    expect(refund('partly', null)).toBe('Refund: see it in the store');
  });
});

describe('what was bought and how it goes', () => {
  it('names the products with their quantity', () => {
    expect(orderItemText(en, { name: 'Camiseta', variant: 'M', quantity: 2 })).toBe(
      '2 × Camiseta (M)',
    );
    expect(orderItemText(en, { name: null, variant: null, quantity: null })).toBe('A product');
  });

  it('leaves out what is not known, and says other words in general', () => {
    expect(orderFacts(en, order({ payment: null, delivery: null }))).toEqual([]);
    expect(
      orderFacts(
        en,
        order({
          payment: 'boleto',
          delivery: 'drone',
          tracking: { carrier: 'Correios', code: 'BR1', url: null },
        }),
      ).map((f) => f.value),
    ).toEqual(['Another way', 'Another way', 'Correios · BR1']);
  });
});

describe('whose it is (criteria 18, 20)', () => {
  it('says how it was linked only when that may be wrong', () => {
    expect(linkedText(en, order({ via: 'phone' }))).toBe('Linked by the phone number');
    expect(linkedText(en, order({ via: 'email' }))).toBe('Linked by the e-mail');
    expect(linkedText(en, order({ via: 'created' }))).toBe('The contact was created by this order');
    for (const via of ['contact', 'sale', 'person', null]) {
      expect(linkedText(en, order({ via }))).toBeNull();
    }
    expect(linkedText(en, order({ via: 'phone', contact: null }))).toBeNull();
  });

  it("names the buyer when it is not the contact's name", () => {
    const buyer = (name: string | null) =>
      buyerText(en, order({ buyer: { name, whatsapp: null, email: null } }));
    expect(buyer('ANA  SOUZÁ')).toBeNull();
    expect(buyer(null)).toBeNull();
    expect(buyer('Bruno')).toBe('Bought by Bruno');
  });

  it('shows all the store knows of a buyer without contact', () => {
    const o = order({
      contact: null,
      buyer: { name: 'Bruno', whatsapp: '+5511988887777', email: 'b@example.com' },
    });
    expect(buyerText(en, o)).toMatch(/^Bought by Bruno · .*98888.*7777 · b@example\.com$/);
    const none = { name: null, whatsapp: null, email: null };
    expect(buyerText(en, order({ contact: null, buyer: none }))).toBeNull();
  });
});

describe('pages', () => {
  it('joins them once, keeping the newest numbers', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => order({ id })) as [
      StoreOrder,
      StoreOrder,
      StoreOrder,
    ];
    const joined = mergeOrderPages([
      pageOf([a, b], { total: 41, active: 1 }),
      pageOf([b, c], { total: 42, active: 2, page: 2 }),
    ]);
    expect(joined?.items.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(joined).toMatchObject({ total: 42, active: 2 });
    expect(joined && hasMoreOrders(joined)).toBe(true);
    expect(hasMoreOrders(pageOf([a], { total: 40, page: 2 }))).toBe(false);
    expect(mergeOrderPages([])).toBeNull();
  });

  it('names the store and what is going on', () => {
    expect(storeName(pt, pageOf([]))).toBe('Loja Azul');
    expect(storeName(pt, pageOf([], { store: { name: null } }))).toBe('Loja');
    expect(ordersCountLabel(pt, 2)).toBe('Pedidos: 2 em andamento');
    expect(ordersCountLabel(pt, 0)).toBe('Pedidos');
  });
});

describe('the store page (criterion 6)', () => {
  const secrets = { readKey: true, sendSecret: true, receiveSecret: true, feedKey: true };
  it('says what is missing', () => {
    expect(receivingText(en, { active: true, secrets })).toMatchObject({ ok: true });
    expect(receivingText(en, { active: false, secrets }).text).toMatch(/store is off/);
    const without = { ...secrets, receiveSecret: false };
    expect(receivingText(en, { active: true, secrets: without }).text).toMatch(/secret/);
  });

  it('has a reason for every refusal it keeps', () => {
    const codes = [
      'too_large',
      'no_secret',
      'bad_signature',
      'store_off',
      'invalid_order',
      'wrong_environment',
    ];
    const said = codes.map((c) => refusedText(pt, c));
    expect(new Set(said).size).toBe(codes.length);
    expect(said).not.toContain(refusedText(pt, 'other'));
  });
});

it('tells who linked an order, in the company history and on the contact', () => {
  const row = { id: 'x', action: 'store_order.link', actorName: 'Rui', detail: { number: 1001 } };
  expect(
    auditSentence(pt, {
      ...row,
      at: '2026-12-22T12:00:00.000Z',
      agency: null,
      targetType: 'contact',
      targetId: null,
    }),
  ).toBe('Rui ligou o pedido 1001 da loja a um contato');
  expect(activityText(pt, { ...row, createdAt: '2026-12-22T12:00:00.000Z' })).toBe(
    'Rui ligou o pedido 1001 da loja a este contato',
  );
});

it('counts the filter by payment', () => {
  expect(salesFilterCount({ status: 'won', mine: false, payment: 'unpaid' })).toBe(2);
});
