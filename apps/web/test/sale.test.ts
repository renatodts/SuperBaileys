import { describe, expect, it } from 'vitest';
import { auditSentence } from '../lib/accounts';
import {
  closingNotes,
  type DealSale,
  discountLimit,
  emailChoices,
  mergeTyped,
  queueLines,
  readTerms,
  receivedWarning,
  saleErrorText,
  saleLines,
  saleTotal,
  sendFailureText,
  stopQuestion,
  typedOf,
  winWarnings,
} from '../lib/sale';
import { type DealStatus, dealActivityText, salesErrorText } from '../lib/sales';
import {
  type DealProduct,
  type DealTerms,
  type StoreCatalog,
  type StoreProduct,
  storeErrorText,
} from '../lib/store';
import { en, pt } from './tr';

// 70-store-sale-link: what the deal and store pages say about a won deal in the store.

/** Currency has a no-break space. */
const plain = (s: string) => s.replace(/\u00a0/g, ' ');
const none: DealTerms = { discountCents: 0, shippingCents: null, receivedCents: null };
const item = (variantId: string, over: Partial<DealProduct> = {}): DealProduct => ({
  variantId,
  name: `Produto ${variantId}`,
  variant: '',
  priceCents: 1000,
  quantity: 2,
  pricedAt: '2026-12-22T12:00:00.000Z',
  current: true,
  ...over,
});
const product = (variantId: string, over: Partial<StoreProduct> = {}): StoreProduct => ({
  variantId,
  name: `Produto ${variantId}`,
  variant: '',
  priceCents: 1000,
  status: 'open',
  available: null,
  imageUrl: null,
  ...over,
});
const catalog = (...products: StoreProduct[]): StoreCatalog => ({
  store: { name: 'Example' },
  limits: { maxItems: 20, maxQuantity: 10, maxDiscountPercent: 50 },
  products,
  readAt: '2026-12-22T13:00:00.000Z',
});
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
  itemsCents: 2000,
  link: null,
  hadLink: false,
  returned: false,
  answeredAt: '2026-12-22T12:00:00.000Z',
  can: { renew: false, retry: false, refresh: true },
  to: { name: 'Bia', phone: null, conversationId: null, heldBy: null, noWhatsapp: false },
  sent: null,
  ...over,
});
const texts = (
  s: DealSale,
  items = [item('a')],
  {
    status = s.won ? 'won' : 'lost',
    terms = none,
  }: { status?: DealStatus; terms?: DealTerms } = {},
) =>
  Object.fromEntries(
    saleLines(pt, s, { status, products: { items, terms, sending: true } }).map((l) => [
      l.key,
      plain(l.text),
    ]),
  );

describe('discount, shipping and money received (5, 6)', () => {
  it('has one amount, and a limit rounded down', () => {
    const t = { discountCents: 200, shippingCents: 1500, receivedCents: null };
    expect(saleTotal(10_000, t)).toBe(11_300);
    expect(saleTotal(10_000, { ...t, shippingCents: null })).toBe(9800);
    expect(discountLimit(999, 10)).toBe(99);
  });

  it('reads what was typed: blank shipping is not free, received follows the total', () => {
    const typed = { discount: '', shipping: '', received: null };
    expect(readTerms(pt, typed, 5000)).toEqual({ ok: true, terms: none });
    expect(readTerms(pt, { ...typed, shipping: '0' }, 5000)).toMatchObject({
      terms: { shippingCents: 0 },
    });
    expect(
      readTerms(pt, { discount: '10,50', shipping: '5', received: { amount: null } }, 5000),
    ).toEqual({
      ok: true,
      terms: { discountCents: 1050, shippingCents: 500, receivedCents: 4450 },
    });
    expect(readTerms(pt, { ...typed, received: { amount: '40' } }, 5000)).toMatchObject({
      terms: { receivedCents: 4000 },
    });
    for (const [over, field] of [
      [{ discount: 'x' }, 'Desconto'],
      [{ shipping: '-1' }, 'Frete combinado'],
      [{ received: { amount: '' } }, 'Valor recebido'],
    ] as const) {
      const r = readTerms(pt, { ...typed, ...over }, 5000);
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining(`${field}: `) });
    }
  });

  it('warns of a received amount that is not exact, with the difference', () => {
    expect(receivedWarning(pt, 5000, none)).toBeNull();
    expect(receivedWarning(pt, 5000, { ...none, receivedCents: 5000 })).toBeNull();
    expect(plain(receivedWarning(pt, 5000, { ...none, receivedCents: 4000 }) ?? '')).toBe(
      'A loja só aceita o valor exato: R$ 50,00. A diferença é de R$ 10,00.',
    );
  });
});

describe('amounts changed by somebody else meanwhile (7)', () => {
  it('keeps what the person changed and shows the rest as it is now', () => {
    const before = typedOf(pt, none);
    const now = typedOf(pt, { discountCents: 300, shippingCents: null, receivedCents: 4500 });
    expect(mergeTyped({ ...before, discount: '1' }, before, now)).toEqual({
      discount: '1',
      shipping: '',
      received: { amount: '45,00' },
    });
    expect(mergeTyped({ ...before, received: { amount: null } }, before, now)).toEqual({
      discount: '3,00',
      shipping: '',
      received: { amount: null },
    });
  });
});

describe('before the status changes (20, 30)', () => {
  const products = { items: [item('a'), item('b')], terms: none };

  it('says nothing when the store has the same', () => {
    expect(winWarnings(pt, products, catalog(product('a'), product('b')), null)).toEqual([]);
  });

  it('names what is different, and compares the money with the prices of the store', () => {
    const said = (terms: DealTerms, ...p: StoreProduct[]) =>
      winWarnings(pt, { ...products, terms }, catalog(...p), null).map(plain);
    expect(said(none, product('a', { priceCents: 1200 }))).toEqual([
      'Produto a: R$ 10,00 aqui e R$ 12,00 na loja, que cobra o preço dela.',
      'Produto b não está mais na loja.',
    ]);
    expect(said(none, product('a', { available: 1 }), product('b', { status: 'off' }))).toEqual([
      'Produto a: 2 no negócio e só 1 na loja.',
      'Produto b não está à venda agora.',
    ]);
    expect(
      said(none, product('a', { available: 0 }), product('b', { status: 'sold_out' })),
    ).toEqual(['Produto a está esgotado.', 'Produto b está esgotado.']);
    const paid = { ...none, receivedCents: 4000 };
    expect(said(paid, product('a'), product('b'))).toEqual([]);
    expect(said(paid, product('a', { priceCents: 1200 }), product('b')).at(-1)).toBe(
      'O valor recebido é R$ 40,00, e a loja espera R$ 44,00.',
    );
  });

  it('says when the store could not be read, and never blames the products', () => {
    expect(winWarnings(pt, products, null, 'Motivo.')).toEqual([
      'Não foi possível conferir os produtos com a loja. Motivo.',
    ]);
  });

  it('asks before what breaks the link, the money or the order', () => {
    const deal = (status: 'open' | 'won', over: object = {}) => ({
      status,
      products: { hasSale: true, terms: none, ...over },
    });
    const paid = { ...none, receivedCents: 100 };
    const count = (d: Parameters<typeof closingNotes>[1], s: DealSale | null) =>
      closingNotes(en, d, s);
    expect(count(deal('won', { hasSale: false, terms: paid }), null)).toEqual([]);
    expect(count(deal('open'), sale({ won: false }))).toEqual([]);
    expect(count(deal('won'), null)).toEqual([en('sale.closeLink')]);
    expect(count(deal('won', { terms: paid }), sale())).toEqual([
      en('sale.closeLink'),
      en('sale.closeReceived'),
    ]);
    const paidSale = sale({ state: 'ordered', orderNumber: '7' });
    expect(count(deal('won'), paidSale)).toEqual([en('sale.closeOrdered')]);
    // 111-deal-actions criterion 8
    expect(closingNotes(en, deal('won'), paidSale, 'ending')).toEqual([en('sale.closeEnding')]);
    expect(count(deal('won'), { ...paidSale, returned: true })).toEqual([]);
  });
});

describe('the sale in words (19)', () => {
  it('says the state, the order and the time', () => {
    // the title of the box says the state of a sale the store has as it is (85-deal-page)
    expect(texts(sale())).toEqual({ time: expect.stringContaining('Situação de') });
    const waits = { status: 'waiting', code: 'timeout' } as const;
    expect(texts(sale({ ...waits, state: 'paying', pending: true }))).toMatchObject({
      state: 'O cliente está pagando.',
      pending: 'A última mudança vale se este pagamento não for concluído.',
    });
    expect(texts(sale({ ...waits, state: 'ordered', orderNumber: '1042' })).state).toBe(
      'Pago. Pedido 1042.',
    );
    expect(texts(sale({ won: false, state: 'canceled' })).state).toBe('Cancelada na loja.');
    expect(texts(sale({ state: 'new_word', problem: 'new_problem' }))).toMatchObject({
      state: 'A loja está com a venda. Confira a situação lá.',
      problem: 'A loja aponta um problema nesta venda. Confira lá.',
    });
  });

  it('never blames the sale of a deal for being open again (111-deal-actions 2, 4)', () => {
    const again = (over: Partial<DealSale>, terms = none) => {
      const { time, ...said } = texts(sale({ won: false, state: 'canceled', ...over }), undefined, {
        status: 'open',
        terms,
      });
      return said;
    };
    const stopped = { earlier: pt('dealPage.linkStopped') };
    const received = { ...none, receivedCents: 1000 };
    expect(again({})).toEqual({});
    expect(again({ hadLink: true })).toEqual(stopped);
    expect(again({ hadLink: true, status: 'sending', state: 'waiting' }).status).toBe(
      'Pausando o link na loja…',
    );
    // the store was not told, or the customer is paying: the link did not stop
    expect(again({ hadLink: true, status: 'given_up', state: 'waiting' })).not.toHaveProperty(
      'earlier',
    );
    expect(again({ hadLink: true, state: 'paying' })).toEqual({ state: 'O cliente está pagando.' });
    const paid = { state: 'ordered', orderNumber: '7', problem: 'changed_after_order' };
    expect(again(paid)).toEqual({ earlier: pt('dealPage.orderGoesOn') });
    // money received outside is told with the order too
    expect(again(paid, received)).toEqual({
      earlier: pt('dealPage.orderGoesOn'),
      received: pt('sale.closeReceived'),
    });
    expect(again({ ...paid, problem: null, returned: true }, received)).toEqual({
      earlier: pt('dealPage.sellAgain'),
      received: pt('sale.closeReceived'),
    });
    expect(again({ hadLink: true, problem: 'refund_due' }, received)).toEqual({
      ...stopped,
      received: pt('sale.closeReceived'),
    });
    // lost before: the mark of the money is gone, the money is not
    expect(again({ hadLink: true, problem: 'refund_due' })).toEqual({
      ...stopped,
      problem: pt('sale.problemRefundDue'),
    });
  });

  it('keeps the state and the order beside a problem, which takes the title', () => {
    const paid = { state: 'ordered', orderNumber: '12', problem: 'changed_after_order' };
    expect(texts(sale(paid))).toMatchObject({
      state: 'Pago. Pedido 12.',
      problem: expect.stringContaining('mudou depois de paga'),
    });
  });

  it('shows both sums only when they differ', () => {
    expect(texts(sale())).not.toHaveProperty('sum');
    expect(texts(sale({ itemsCents: 2500 })).sum).toBe(
      'Os produtos somam R$ 25,00 na loja e R$ 20,00 aqui. A loja cobra o valor dela.',
    );
  });

  it('says why it waits or stopped, and keeps the last answer apart', () => {
    const waiting = texts(
      sale({ status: 'waiting', code: 'timeout', nextAt: '2026-12-22T12:30:00.000Z' }),
    );
    expect(waiting.status).toContain('A loja demorou demais para responder.');
    expect(waiting.last).toContain('Última resposta da loja');
    expect(waiting).not.toHaveProperty('time');
    expect(texts(sale({ status: 'given_up', code: 'busy' })).status).toContain('3 dias');
    expect(texts(sale({ status: 'off', state: null }))).toEqual({
      status: expect.stringContaining('Nada está sendo enviado'),
    });
    expect(texts(sale({ status: 'sending', won: false, state: null })).status).toContain(
      'cancelada',
    );
  });

  it.each([
    [{ field: 'data.items.0.variantId', product: 'Vela (P)' }, 'Vela (P)'],
    [{ field: 'data.items' }, 'as quantidades'],
    [{ code: 'message_too_large' }, 'as quantidades'],
    [{ field: 'data.discountCents' }, 'O desconto passa'],
    [{ field: 'shippingCents' }, 'frete'],
    [{ field: 'data.receivedCents' }, 'valor recebido'],
    [{ field: 'data.contact.whatsapp' }, 'telefone'],
    [{ field: 'data.itemsOther' }, 'avise quem cuida'],
    [{ field: null }, 'avise quem cuida'],
  ])('says what to correct for %o', (over, said) => {
    const text = texts(sale({ status: 'refused', code: 'invalid', state: null, ...over })).status;
    expect(text).toContain('A loja recusou esta venda.');
    expect(text).toContain(said);
  });

  it.each([
    ['sold_out', null, 'esgotou'],
    ['not_for_sale', null, 'fora de venda'],
    ['link_expired', null, 'Renove'],
    ['link_expired', '9', 'Crie outro negócio'],
    ['changed_after_order', '9', 'mudou depois de paga'],
    ['refund_due', null, 'devolver'],
  ])('says what to do about %s', (problem, orderNumber, said) => {
    expect(texts(sale({ problem, orderNumber })).problem).toContain(said);
  });
});

describe('the store page (2, 4, 28)', () => {
  it('says what waits and why', () => {
    expect(queueLines(pt, { waiting: 0, givenUp: 0, hold: null })).toEqual([]);
    const q = {
      waiting: 2,
      givenUp: 1,
      hold: { until: '2026-12-22T12:00:00.000Z', code: 'unauthorized' },
    };
    const [hold, waiting, givenUp] = queueLines(pt, q);
    expect(hold?.text).toContain('segredo do webhook de saída');
    expect(waiting?.text).toBe('2 vendas esperando para ser enviadas.');
    expect(givenUp?.text).toBe('1 venda parada depois de 3 dias de falhas.');
    expect(stopQuestion(pt, q)).toContain('Ainda há 3 vendas esperando.');
    expect(stopQuestion(pt, { ...q, waiting: 0 })).toContain('Ainda há 1 venda esperando.');
    expect(stopQuestion(pt, null)).not.toContain('Ainda');
  });

  it('offers the e-mail fields, and keeps one that is gone', () => {
    const fields = [
      { key: 'mail', label: 'E-mail', type: 'email' },
      { key: 'cpf', label: 'CPF', type: 'text' },
    ];
    expect(emailChoices(pt, fields, 'mail').map((o) => o.value)).toEqual(['', 'mail']);
    expect(emailChoices(pt, fields, 'cpf')[1]).toEqual({
      value: 'cpf',
      label: 'CPF (não é mais um campo de e-mail)',
    });
  });
});

describe('refusals and history', () => {
  it('has a text of its own for each refusal', () => {
    const generic = pt('common.somethingWentWrongTryAgain');
    const codes = [
      ...['invalid_terms', 'terms_changed', 'no_products', 'deal_closed', 'no_link'],
      ...['no_conversation', 'cannot_renew', 'cannot_retry', 'not_owner', 'received_locked'],
      ...['sale_ordered', 'store_secret_required', 'store_off', 'store_rate_limited'],
    ];
    const said = codes.map((c) => saleErrorText(pt, c));
    expect(said).not.toContain(generic);
    expect(new Set(said).size).toBe(codes.length);
    expect(saleErrorText(pt, 'other')).toBe(generic);
    expect(sendFailureText(pt, 'key_unreadable')).toContain('chaves salvas');
    const tooMuch = { reason: 'discount_too_high', max: 1000 };
    for (const text of [
      saleErrorText(pt, 'invalid_terms', tooMuch),
      storeErrorText(pt, 'invalid_items', tooMuch),
    ]) {
      expect(plain(text)).toBe('O desconto vai até R$ 10,00.');
    }
    expect(storeErrorText(pt, 'invalid_store', { field: 'agentDiscountPercent' })).toContain('100');
    expect(salesErrorText(pt, 'products_of_other_store', { name: 'Vela' })).toContain('Vela');
  });

  it('tells the history of the amounts, the link and the rules', () => {
    const line = (action: string, detail: object = {}) =>
      plain(
        dealActivityText(pt, {
          id: '1',
          action,
          actorName: 'Ana',
          detail: detail as Record<string, unknown>,
          createdAt: '2026-12-22T12:00:00.000Z',
        }),
      );
    const changes = {
      discountCents: { from: 0, to: 500 },
      shippingCents: { from: null, to: 0 },
    };
    expect(line('deal.terms', { changes, valueCents: { from: 5000, to: 4500 } })).toBe(
      'Ana mudou Desconto de R$ 0,00 para R$ 5,00; Frete combinado de — para R$ 0,00. Valor: de R$ 50,00 para R$ 45,00',
    );
    expect(
      line('deal.items', {
        products: [{ name: 'Vela', from: { quantity: 1, priceCents: 5000 }, to: null }],
        terms: { discountCents: { from: 500, to: 0 } },
        valueCents: { from: 4500, to: null },
      }),
    ).toContain('Vela removido; Desconto de R$ 5,00 para R$ 0,00');
    expect(line('deal.link_send')).toBe('Ana enviou o link de compra ao cliente');
    const audit = (action: string, detail: object) =>
      auditSentence(pt, {
        id: '1',
        at: '2026-12-22T12:00:00.000Z',
        workspace: null,
        actorName: 'Ana',
        action,
        targetType: 'store',
        targetId: null,
        detail: detail as Record<string, unknown>,
      });
    expect(audit('store.sending_on', { address: 'https://loja.example' })).toContain(
      'ligou o envio de vendas e contatos para a loja https://loja.example',
    );
    const rules = {
      agentDiscountPercent: { from: 10, to: 20 },
      agentsMarkReceived: { from: false, to: true },
      emailField: { from: null, to: 'mail' },
    };
    expect(audit('store.rules', { changes: rules })).toContain(
      'desconto dos atendentes de 10% para 20%; atendentes podem marcar dinheiro como recebido; campo do e-mail de nenhum para mail',
    );
    // 78-store-messages: which settings, never the numbers
    const changed = ['testNumbers', 'tellMessages'];
    expect(audit('store.messages', { changed, tellMessages: true })).toContain(
      'mudou as mensagens da loja (números de teste; a loja é avisada de cada mensagem)',
    );
  });
});
