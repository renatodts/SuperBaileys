import { describe, expect, it } from 'vitest';
import {
  type CompanySale,
  type CompanySales,
  mergeCompanySales,
  type SaleFilter,
  saleAction,
  saleFilters,
  saleFrom,
  saleStateText,
  saleWhat,
  saleWho,
} from '../lib/closed-sales';
import type { StoreOrder } from '../lib/orders';
import { en, pt } from './tr';

// 92-sales-tabs: what a row of the closed sales says.

const order = (over: Partial<StoreOrder> = {}) =>
  ({
    number: 1042,
    status: 'paid',
    stage: 'sent',
    canceling: false,
    buyer: { name: 'Zé', whatsapp: null, email: null },
    ...over,
  }) as StoreOrder;
const sale = (over: Partial<CompanySale> = {}): CompanySale => ({
  kind: 'deal',
  id: 'd',
  at: '2026-12-22T12:00:00Z',
  state: 'done',
  deal: { id: 'd', title: 'Mug', status: 'won' },
  valueCents: 100,
  contact: { id: 'c', name: 'Bruna', phone: '5548999990000' },
  owner: 'Ana',
  inConversation: false,
  askedBy: null,
  site: false,
  linkSent: false,
  trouble: false,
  order: null,
  ...over,
});

describe('a row (criteria 3, 8, 9)', () => {
  it('says its state in words, never "paid" of a sale nobody said was paid', () => {
    const said = (over: Partial<CompanySale>) => saleStateText(pt, sale(over));
    expect(said({})).toEqual({ text: 'Venda fechada', tone: 'good' });
    expect(said({ state: 'attention', trouble: true, order: order() }).text).toBe(
      'Precisa de atenção',
    );
    expect(said({ state: 'attention', order: order({ canceling: true }) }).text).toBe(
      'Em cancelamento',
    );
    expect(said({ state: 'paid' })).toEqual({ text: 'Pago', tone: 'good' });
    expect(said({ state: 'paid', order: order() }).text).toBe('Enviado');
    expect(said({ state: 'link', order: order({ status: 'expired' }) }).text).toBe(
      'Falta enviar o link',
    );
    expect(said({ state: 'waiting', order: order({ status: 'expired' }) }).text).toBe(
      'Aguardando pagamento',
    );
    expect(said({ state: 'canceled', order: order({ status: 'expired' }) }).text).toBe('Vencido');
    expect(said({ state: 'canceled' }).tone).toBe('bad');
    expect(said({ state: 'sending' }).text).toBe(pt('dealPage.sending'));
    expect(said({ state: 'other' }).text).toBe('Veja a situação na loja');
  });

  it('says who, what, and by whom or where', () => {
    const alone = sale({ kind: 'order', deal: null, contact: null, order: order(), site: true });
    expect([saleWho(pt, alone), saleWhat(pt, alone), saleFrom(pt, alone)]).toEqual([
      'Zé',
      'Pedido 1042',
      'Direto no site',
    ]);
    expect(
      saleWho(en, { ...alone, order: order({ buyer: { ...order().buyer, name: null } }) }),
    ).toBe('Without contact');
    expect([saleWho(pt, sale()), saleWhat(pt, sale())]).toEqual(['Bruna', 'Mug']);
    expect(saleFrom(pt, sale({ inConversation: true }))).toBe('Ana, na conversa');
    expect(saleFrom(pt, sale())).toBe('Ana');
    expect(saleFrom(pt, sale({ owner: null }))).toBe('Sem responsável');
    expect(saleFrom(pt, sale({ askedBy: 'Rui' }))).toBe('Rui, no painel da loja');
  });

  it('names its button with what it needs', () => {
    const says = (over: Partial<CompanySale>) => saleAction(pt, sale(over)).text;
    expect(says({ state: 'link' })).toBe('Enviar link');
    expect(says({ state: 'waiting', linkSent: true })).toBe('Reenviar link');
    expect(says({ state: 'waiting' })).toBe('Ver venda');
    expect(says({ kind: 'order', contact: null, state: 'waiting' })).toBe('Escolher contato');
    expect(says({})).toBe('Ver venda');
  });
});

describe('the list (criteria 4, 8)', () => {
  const none = { all: 9 } as Record<SaleFilter | 'all', number>;
  for (const s of 'attention paid link waiting returned canceled sending done other none'.split(
    ' ',
  )) {
    none[s as SaleFilter] = 0;
  }

  it('offers the filters that have something, and the one picked', () => {
    const labels = (picked: SaleFilter | null) =>
      saleFilters(pt, { ...none, link: 2, done: 7, other: 1 }, picked).map((f) => f.label);
    expect(labels(null)).toEqual(['Todas · 9', 'Falta enviar o link · 2', 'Fora da loja · 7']);
    expect(labels('none')).toContain('Sem contato · 0');
  });

  it('joins pages once, with the numbers of the first', () => {
    const page = (n: number, ids: string[]): CompanySales => ({
      items: ids.map((id) => sale({ id })),
      total: 41,
      page: n,
      pageSize: 20,
      ...(n === 1 ? { counts: none, month: { team: 1, site: 2 }, store: true } : {}),
    });
    const joined = mergeCompanySales([page(1, ['a', 'b']), page(2, ['b', 'c'])]);
    expect(joined?.items.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(joined).toMatchObject({ more: true, month: { team: 1, site: 2 } });
    expect(mergeCompanySales([page(1, ['a']), page(2, []), page(3, [])])?.more).toBe(false);
    expect(mergeCompanySales([])).toBeNull();
  });
});
