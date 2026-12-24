import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SALE_STATES, workspaceSales } from '../src/closed-sales.js';
import {
  auditLog,
  dealSales,
  type deals,
  messages,
  storeRequests,
  stores,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { readOrder } from '../src/store-orders.js';
import { type Fixture, startFixture } from './store-fixture.js';

// What a workspace sold, with what each sale still needs (92-sales-tabs criteria 1 to 5).

let f: Fixture;
let buyer: string;
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.asOwner((tx) => tx.delete(auditLog));
  buyer = await f.contact({ name: 'Márcia', phone: '5548999990000' });
});

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);
type Filters = Parameters<typeof workspaceSales>[3];
const read = (filters: Filters = {}, page?: number, who = f.admin) =>
  f.inX((tx) => workspaceSales(tx, who, f.id.x, filters, page));
let number = 0;
const order = (over: Parameters<Fixture['order']>[0] = {}) =>
  f.order({ number: ++number, contactId: buyer, createdAt: ago(5).toISOString(), ...over });
const sale = (dealId: string, set: Partial<typeof dealSales.$inferInsert>) =>
  f.asOwner((tx) => tx.update(dealSales).set(set).where(eq(dealSales.dealId, dealId)));
const ANSWERED = { settledVersion: 99, code: null, problem: null, link: Buffer.from('x') };
const NEVER = { paidAt: null, stage: null };
const states = async (filters?: Filters) =>
  Object.fromEntries(
    (await read(filters)).items.map((i) => [i.deal?.title ?? i.order?.number, i.state]),
  );
/** A message with the link, sent from here. */
const send = async (dealId: string, status: 'pending' | 'sent' | 'failed', at = new Date()) => {
  const conversationId = await f.talk(buyer);
  await f.asOwner(async (tx) => {
    const [n] = await tx.select().from(waNumbers).limit(1);
    const of = { workspaceId: f.id.x };
    const [m] = await tx
      .insert(messages)
      .values({
        ...of,
        waNumberId: n?.id as string,
        conversationId,
        direction: 'out',
        authorType: 'user',
        kind: 'text',
        status,
        payload: {},
      })
      .returning();
    await tx.insert(auditLog).values({
      ...of,
      actorName: 'Ana',
      action: 'deal.link_send',
      targetType: 'deal',
      targetId: dealId,
      detail: { messageId: m?.id },
      createdAt: at,
    });
  });
};

describe('workspaceSales', () => {
  it('is for the members of the workspace (1)', async () => {
    await expect(read({}, 1, { ...f.admin, roleIn: () => null })).rejects.toMatchObject({
      status: 404,
    });
    await order();
    const mine = (await read()).items[0]?.order?.id as string;
    await expect(
      f.inX((tx) => readOrder(tx, { ...f.admin, roleIn: () => null }, mine)),
    ).rejects.toMatchObject({ status: 404 });
    await expect(f.inX((tx) => readOrder(tx, f.admin, f.id.x))).rejects.toMatchObject({
      status: 404,
    });
    expect(await f.inX((tx) => readOrder(tx, f.admin, mine))).toMatchObject({ id: mine });
  });

  it('lists each sale once, newest first, by pages (1, 2)', async () => {
    const won = await f.deal(buyer, { title: 'won', closedAt: ago(1) });
    await f.deal(buyer, { title: 'lost', status: 'lost', closedAt: ago(2) }, null);
    const open = await f.deal(buyer, { title: 'open', status: 'open', closedAt: null }, null);
    await order({ number: 1001, saleId: won });
    await order({ number: 1002, saleId: won, ...NEVER, status: 'expired' });
    await order({ number: 1003, saleId: open });
    await order({ number: 1004 });
    const { items, total } = await read();
    expect(items.map((i) => i.order?.number)).toEqual([1001, 1004, 1003, 1002]);
    expect(items[0]).toMatchObject({ kind: 'deal', id: won, state: 'paid', site: false });
    expect(items[1]).toMatchObject({ kind: 'order', deal: null, site: true });
    expect(items[2]).toMatchObject({ kind: 'order', deal: { id: open, status: 'open' } });
    expect(total).toBe(4);
    for (let i = 0; i < 18; i++) await f.deal(buyer, { closedAt: ago(60) }, null);
    const [one, two, three] = [await read(), await read({}, 2), await read({}, 3)];
    expect([one.items.length, two.items.length, one.total, two.total]).toEqual([20, 2, 22, 22]);
    expect(new Set([...one.items, ...two.items].map((i) => i.id)).size).toBe(22);
    expect(three.items).toEqual([]);
    expect(one.counts?.all).toBe(22);
    expect(two).not.toHaveProperty('counts');
    expect(two).not.toHaveProperty('month');
  });

  it('gives each one state, which its filter and its count follow (3, 4)', async () => {
    const make = async (
      title: string,
      set: Partial<typeof dealSales.$inferInsert> | null,
      o: Parameters<Fixture['order']>[0] | null = null,
      over: Partial<typeof deals.$inferInsert> = {},
    ) => {
      const id = await f.deal(buyer, { title, ...over }, set ? {} : null);
      if (set) await sale(id, set);
      if (o) await order({ saleId: id, ...o });
      return id;
    };
    await make('refused', { settledVersion: 99, code: 'invalid' });
    await make('link expired', { ...ANSWERED, state: 'waiting', problem: 'link_expired' });
    await make('canceling', ANSWERED, { withdrawalAskedAt: ago(1).toISOString() });
    await make('not delivered', ANSWERED, { stage: 'undelivered' });
    await make('order paid', { ...ANSWERED, state: 'ordered' }, {});
    await make('ordered, none here', { ...ANSWERED, state: 'ordered' });
    await make('link due', { ...ANSWERED, state: 'waiting' });
    await make(
      'link due after one expired',
      { ...ANSWERED, state: 'waiting' },
      {
        ...NEVER,
        status: 'expired',
      },
    );
    await send(await make('link failed', { ...ANSWERED, state: 'waiting' }), 'failed');
    await send(await make('link sent', { ...ANSWERED, state: 'waiting' }), 'pending');
    await send(await make('link old', { ...ANSWERED, state: 'waiting' }), 'sent', ago(9));
    const renewed = await make('link renewed', {
      ...ANSWERED,
      state: 'waiting',
      renewedAt: new Date(Date.now() + MINUTE),
    });
    await send(renewed, 'sent');
    await make('filling in', { ...ANSWERED, state: 'paying' });
    await make(
      'to pay',
      { ...ANSWERED, state: 'ordered' },
      {
        ...NEVER,
        status: 'awaiting_payment',
      },
    );
    await make(
      'returned',
      { ...ANSWERED, state: 'ordered' },
      {
        status: 'canceled',
        paidAt: ago(3).toISOString(),
      },
    );
    await make('expired', { ...ANSWERED, state: 'ordered' }, { ...NEVER, status: 'expired' });
    await make('canceled there', { ...ANSWERED, state: 'canceled' });
    await make('going', { attempts: 1 });
    await make('outside', null);
    await make('odd', { ...ANSWERED, state: 'ordered' }, { ...NEVER, status: 'unheard_of' });
    const lost = await make('lost, refused', { triedAt: new Date() });
    await f.setDeal(lost, { status: 'lost' });
    await sale(lost, { settledVersion: 99, code: null, problem: 'paid_after_loss' });

    const want = {
      refused: 'attention',
      'link expired': 'attention',
      canceling: 'attention',
      'not delivered': 'attention',
      'lost, refused': 'attention',
      'order paid': 'paid',
      'ordered, none here': 'paid',
      'link due': 'link',
      'link due after one expired': 'link',
      'link failed': 'link',
      'link old': 'link',
      'link renewed': 'link',
      'link sent': 'waiting',
      'filling in': 'waiting',
      'to pay': 'waiting',
      returned: 'returned',
      expired: 'canceled',
      'canceled there': 'canceled',
      going: 'sending',
      outside: 'done',
      odd: 'other',
    };
    const first = await read();
    expect({
      ...(await states()),
      ...Object.fromEntries((await read({}, 2)).items.map((i) => [i.deal?.title, i.state])),
    }).toEqual(want);
    for (const state of SALE_STATES) {
      const those = Object.entries(want).filter(([, s]) => s === state);
      expect(await states({ state })).toEqual(Object.fromEntries(those));
      expect(first.counts?.[state]).toBe(those.length);
    }
  });

  it('gives an order alone its own state (3)', async () => {
    await order({ number: 1, stage: 'undelivered' });
    await order({ number: 2 });
    await order({ number: 3, ...NEVER, status: 'awaiting_payment' });
    await order({ number: 4, status: 'canceled', stage: null, paidAt: ago(1).toISOString() });
    await order({ number: 5, ...NEVER, status: 'canceled' });
    await order({ number: 6, ...NEVER, status: 'unheard_of' });
    expect(await states()).toEqual({
      1: 'attention',
      2: 'paid',
      3: 'waiting',
      4: 'returned',
      5: 'canceled',
      6: 'other',
    });
  });

  it('filters by contact, owner, missing contact and text (4)', async () => {
    const other = await f.contact({ name: 'Zeca', phone: '5511988887777' });
    const own = await f.deal(buyer, { title: 'Blue_mug', ownerUserId: f.id.user }, null);
    const theirs = await f.deal(other, { title: 'Hat' });
    await order({ number: 7001, saleId: own });
    await order({ number: 7002, saleId: theirs, contactId: buyer });
    await order({
      number: 7003,
      contactId: null,
      customer: { name: 'Só e-mail', whatsapp: null, email: 'a@b.test' },
    });
    const found = async (filters: Filters) =>
      (await read(filters)).items.map((i) => i.order?.number).sort();
    expect(await found({ contact: buyer })).toEqual([7001, 7002]);
    expect(await found({ contact: other })).toEqual([7002]);
    expect(await found({ ownerId: f.id.user })).toEqual([7001]);
    expect(await found({ state: 'none' })).toEqual([7003]);
    expect(await found({ q: 'marcia' })).toEqual([7001]);
    expect(await found({ q: 'so e-mail' })).toEqual([7003]);
    expect(await found({ q: 'blue_m' })).toEqual([7001]);
    expect(await found({ q: 'e_mug' })).toEqual([7001]);
    expect(await found({ q: '%' })).toEqual([]);
    expect(await found({ q: '(11) 98888' })).toEqual([7002]);
    expect(await found({ q: '#7003' })).toEqual([7003]);
    // the counts are of the other filters
    const { counts, items } = await read({ q: 'zeca', state: 'none' });
    expect(items).toEqual([]);
    expect(counts).toMatchObject({ all: 1, paid: 1, none: 0 });
  });

  it('says where a sale came from (8)', async () => {
    const conversationId = await f.talk(buyer);
    await f.deal(buyer, { title: 'chat', ownerUserId: f.id.user, conversationId }, null);
    const panel = await f.deal(buyer, { title: 'panel' });
    await f.asOwner((tx) =>
      tx.insert(storeRequests).values(
        (['create', 'change'] as const).map((kind) => ({
          workspaceId: f.id.x,
          storeId: f.id.store,
          requestId: crypto.randomUUID(),
          dealId: panel,
          kind,
          requestedBy: kind === 'create' ? 'Rui' : 'Bia',
        })),
      ),
    );
    const { items } = await read();
    const by = (title: string) => items.find((i) => i.deal?.title === title);
    expect(by('chat')).toMatchObject({ owner: 'Ana', inConversation: true, askedBy: null });
    expect(by('panel')).toMatchObject({ owner: null, inConversation: false, askedBy: 'Rui' });
  });
});

describe('the month', () => {
  const month = async (filters?: Filters) => (await read(filters)).month;
  beforeEach(() =>
    f.asOwner((tx) =>
      tx.update(workspaces).set({ timezone: 'America/Sao_Paulo' }).where(eq(workspaces.id, f.id.x)),
    ),
  );

  it('adds what is paid now, the team apart from the site (5)', async () => {
    const now = new Date().toISOString();
    const long = ago(60 * 24 * 40).toISOString();
    await order({ totalCents: 1000, paidAt: now });
    await order({ totalCents: 300, createdAt: now });
    await order({ totalCents: 500, paidAt: now, refund: { state: 'done', cents: 200 } });
    await order({ totalCents: 100, paidAt: now, refund: { state: 'waiting', cents: 900 } });
    await order({ totalCents: null, paidAt: now });
    await order({ totalCents: 7, paidAt: now, withdrawalAskedAt: now });
    // paid before, made before and paid now, given back, not paid
    await order({ totalCents: 9000, paidAt: long });
    await order({ totalCents: 40, createdAt: long, paidAt: now });
    await order({ totalCents: 9000, status: 'canceled', stage: null, paidAt: now });
    await order({ totalCents: 9000, ...NEVER, status: 'awaiting_payment' });
    expect(await month()).toEqual({ team: 0, site: 1000 + 300 + 300 + 0 + 7 + 40 });

    const withOrder = await f.deal(buyer, { valueCents: 9000 });
    await order({ saleId: withOrder, totalCents: 20, paidAt: now });
    await f.deal(buyer, { valueCents: 3 }, null);
    await f.deal(buyer, { valueCents: 9000, closedAt: ago(60 * 24 * 40) }, null);
    const told = await f.deal(buyer);
    await sale(told, { ...ANSWERED, state: 'ordered' });
    await f.setDeal(told, { valueCents: 600 });
    await sale(told, { ...ANSWERED, state: 'ordered' });
    const waiting = await f.deal(buyer, { valueCents: 9000 });
    await sale(waiting, { ...ANSWERED, state: 'waiting' });
    await f.deal(buyer, { valueCents: 9000, status: 'lost' }, null);
    expect((await month({ q: 'nothing like it' }))?.team).toBe(20 + 3 + 600);
  });

  it('leaves out a sale that was never paid in the store of before (129-store-currency 7)', async () => {
    await f.deal(buyer, { valueCents: 2000 });
    const paid = await f.deal(buyer, { valueCents: 30 });
    await sale(paid, { ...ANSWERED, state: 'ordered' });
    await f.setStore({ siteSince: new Date(Date.now() + 1000) });
    expect(await month()).toEqual({ team: 30, site: 0 });
  });

  it('never adds an order in another currency, and says it apart (129-store-currency 7)', async () => {
    const paidAt = new Date().toISOString();
    await order({ totalCents: 10, paidAt });
    await order({ totalCents: 9000, paidAt, currency: 'USD' });
    expect(await month()).toEqual({
      team: 0,
      site: 10,
      others: [{ currency: 'USD', cents: 9000 }],
    });
  });

  it('counts a sale once after the store went to another address (5)', async () => {
    const id = await f.deal(buyer, { valueCents: 50 });
    await order({ saleId: id, totalCents: 50, paidAt: new Date().toISOString() });
    await f.setStore({ siteSince: new Date(Date.now() + 1000) });
    expect(await month()).toEqual({ team: 50, site: 0 });
    // it began again in the store of now, so that order no longer speaks for it
    await f.asOwner((tx) => tx.update(dealSales).set({ startedAt: sql`now() + interval '1 day'` }));
    await sale(id, { ...ANSWERED, state: 'ordered' });
    expect(await month()).toEqual({ team: 50, site: 0 });
  });

  it('follows the day where the workspace is (5)', async () => {
    const [edge] = await f.asOwner((tx) =>
      tx.execute<{ first: string }>(
        sql`select (date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo') as first`,
      ),
    );
    const first = new Date(edge?.first as string);
    await order({ totalCents: 1, paidAt: first.toISOString() });
    await order({ totalCents: 9000, paidAt: new Date(first.getTime() - 1000).toISOString() });
    expect(await month()).toEqual({ team: 0, site: 1 });
  });

  it('knows whether the workspace has a store (8)', async () => {
    expect((await read()).store).toBe(true);
    await f.asOwner((tx) => tx.delete(stores));
    expect((await read()).store).toBe(false);
  });
});
