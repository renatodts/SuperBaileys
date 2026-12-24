import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contactSales, workspaceSales } from '../src/closed-sales.js';
import { dealSales, deals } from '../src/schema.js';
import { type Fixture, startFixture } from './store-fixture.js';

// What a contact bought, in one list (88-chat-sales-panel criteria 1 to 4).

let f: Fixture;
let buyer: string;
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  buyer = await f.contact({ phone: '5548999990000' });
});

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 22, 12, minutes));
const read = (page?: number, who = f.admin, contact = buyer) =>
  f.inX((tx) => contactSales(tx, who, contact, page));
const order = (number: number, over: Parameters<Fixture['order']>[0] = {}) =>
  f.order({ number, contactId: buyer, createdAt: at(number).toISOString(), ...over });
/** The deal's sale as the store left it. */
const sale = (dealId: string, set: Partial<typeof dealSales.$inferInsert>) =>
  f.asOwner((tx) => tx.update(dealSales).set(set).where(eq(dealSales.dealId, dealId)));
const SETTLED = { settledVersion: 99, code: null, problem: null };
const rows = async () =>
  (await read()).items.map((i) => (i.kind === 'deal' ? i.id : i.order.number));

describe('contactSales', () => {
  it('is for the members of the workspace (1)', async () => {
    await expect(read(1, { ...f.admin, roleIn: () => null })).rejects.toMatchObject({
      status: 404,
    });
    await expect(read(1, f.admin, f.id.x)).rejects.toMatchObject({ status: 404 });
    expect(await read()).toEqual({ goingOn: 0, items: [], total: 0, page: 1, pageSize: 20 });
  });

  it('shows an order in its deal, and any other on its own (2)', async () => {
    const won = await f.deal(buyer, { closedAt: at(50), valueCents: 900 });
    const lost = await f.deal(buyer, { closedAt: at(40), status: 'lost' }, null);
    const open = await f.deal(buyer, { status: 'open', closedAt: null }, null);
    const elsewhere = await f.deal(await f.contact(), { closedAt: at(45) }, null);
    const gone = await f.deal(buyer, {}, null);
    await order(1);
    await order(2, { saleId: won, status: 'expired' });
    await order(3, { saleId: won });
    await order(4, { saleId: open });
    // the contact it names is another one's than its deal's
    await order(5, { saleId: elsewhere });
    await order(6, { saleId: gone });
    await f.asOwner((tx) => tx.delete(deals).where(eq(deals.id, gone)));
    // order 3 speaks for the won deal; 2, of the same sale, does not
    expect(await rows()).toEqual([won, lost, 6, 5, 4, 2, 1]);
    const { items, total } = await read();
    expect(total).toBe(7);
    expect(items[0]).toMatchObject({
      kind: 'deal',
      title: 'D',
      valueCents: 900,
      status: 'won',
      at: at(50).toISOString(),
      order: { number: 3, status: 'paid' },
    });
    expect(items[1]).toMatchObject({ status: 'lost', order: null, trouble: false });
  });

  it('keeps the order of a deal that went to another contact (2)', async () => {
    const other = await f.contact();
    const won = await f.deal(buyer, { closedAt: at(50) });
    await order(3, { saleId: won });
    await f.setDeal(won, { contactId: other });
    expect(await rows()).toEqual([3]);
    // the deal shows its state there, although the order is this one's
    expect((await read(1, f.admin, other)).items).toMatchObject([
      { id: won, order: { number: 3 } },
    ]);
  });

  it('pages without repeating or skipping, also in the same instant (3)', async () => {
    for (let i = 0; i < 12; i++) await f.deal(buyer, { closedAt: at(1) }, null);
    for (let i = 0; i < 12; i++) await order(100 + i, { createdAt: at(1).toISOString() });
    const [one, two, three] = [await read(1), await read(2), await read(3)];
    expect([one.items.length, two.items.length, three.items.length]).toEqual([20, 4, 0]);
    expect(new Set([...one.items, ...two.items].map((i) => i.id)).size).toBe(24);
    expect([one.goingOn, two.goingOn, three.goingOn]).toEqual([12, 12, 12]);
  });

  it('counts an open deal and its own order once (4)', async () => {
    const open = await f.deal(buyer, { status: 'open', closedAt: null }, null);
    await order(1, { saleId: open, status: 'awaiting_payment' });
    expect((await read()).goingOn).toBe(1);
    await order(2, { stage: 'delivered' });
    await order(3, { status: 'expired' });
    expect((await read()).goingOn).toBe(1);
    await order(4);
    expect((await read()).goingOn).toBe(2);
    // of a won deal it is on its way, and the deal is not
    const won = await f.deal(buyer);
    expect((await read()).goingOn).toBe(2);
    await order(5, { saleId: won });
    expect((await read()).goingOn).toBe(3);
  });

  it('says what the page of a deal says (4)', async () => {
    const won = await f.deal(buyer);
    const now = async () => {
      const [i] = (await read()).items;
      return i?.kind === 'deal' ? [i.trouble, i.saleState] : null;
    };
    expect(await now()).toEqual([false, null]);
    await sale(won, { ...SETTLED, state: 'waiting' });
    expect(await now()).toEqual([false, 'waiting']);
    await sale(won, { problem: 'sold_out' });
    expect(await now()).toEqual([true, 'waiting']);
    await sale(won, { problem: null, code: 'invalid_discount' });
    expect(await now()).toEqual([true, null]);
    // not answered yet: sending, given up, and with the store off
    await sale(won, { settledVersion: 0, code: null, nextAt: new Date() });
    expect(await now()).toEqual([false, null]);
    await sale(won, { nextAt: null });
    expect(await now()).toEqual([true, null]);
    await sale(won, { nextAt: new Date() });
    await f.setStore({ sending: false });
    expect(await now()).toEqual([true, null]);
    // a sale of the store before this one says nothing
    await f.setStore({ siteSince: new Date(Date.now() + 60_000) });
    expect(await now()).toEqual([false, null]);
  });

  it('does not call a lost deal the store refused a problem (4)', async () => {
    const lost = await f.deal(buyer);
    await f.setDeal(lost, { status: 'lost' });
    await sale(lost, { ...SETTLED, code: 'x', triedAt: new Date() });
    expect((await read()).items).toMatchObject([{ status: 'lost', trouble: false }]);
    await sale(lost, { code: null, problem: 'paid_after_loss' });
    expect((await read()).items).toMatchObject([{ status: 'lost', trouble: true }]);
  });

  it('is over with a lost deal once its paid order is given back (111-deal-actions 9)', async () => {
    const lost = await f.deal(buyer);
    await f.setDeal(lost, { status: 'lost' });
    await sale(lost, {
      ...SETTLED,
      state: 'ordered',
      orderNumber: '7',
      problem: 'changed_after_order',
      triedAt: new Date(),
    });
    let version = 1;
    const with7 = async (over: Parameters<Fixture['order']>[0]) => {
      await order(7, { saleId: lost, version: version++, ...over });
      const [i] = (await read()).items;
      const listed = await f.inX((tx) => workspaceSales(tx, f.admin, f.id.x));
      const row = listed.items.find((r) => r.kind === 'deal' && r.id === lost);
      expect(row?.trouble ?? false).toBe(i?.kind === 'deal' && i.trouble);
      return i?.kind === 'deal' && i.trouble;
    };
    expect(await with7({})).toBe(true);
    expect(await with7({ withdrawalAskedAt: at(9).toISOString() })).toBe(true);
    expect(await with7({ status: 'canceled', refund: { state: 'waiting', cents: 100 } })).toBe(
      true,
    );
    expect(await with7({ status: 'canceled', refund: { state: 'done', cents: 100 } })).toBe(false);
    // money received outside the store is given back by hand: it says nothing of it
    expect(await with7({ status: 'canceled' })).toBe(false);
    expect(await with7({ status: 'canceled', payment: 'outside' })).toBe(true);
    // another problem is not about the order
    await sale(lost, { problem: 'refund_due' });
    expect((await read()).items).toMatchObject([{ trouble: true }]);
  });
});
