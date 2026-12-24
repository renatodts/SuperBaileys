import type { StoreProduct } from '@superbaileys/store/contract';
import {
  readRequest,
  type StoreLossRequest,
  type StoreSaleRequest,
} from '@superbaileys/store/contract';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { titleOfItems } from '../src/deal-create.js';
import {
  applySaleAnswer,
  claimSale,
  dealSale,
  renewSale,
  retrySale,
  stopWaiting,
} from '../src/deal-sales.js';
import { dealActivity, updateDeal } from '../src/deals.js';
import {
  auditLog,
  contacts,
  conversations,
  dealItems,
  dealSales,
  deals,
  messages,
  storeRequests,
  stores,
  workspaceMembers,
} from '../src/schema.js';
import { storeToReceive } from '../src/store-orders.js';
import { linkStorePerson } from '../src/store-panel-users.js';
import { applyLoss, applySale, planSale } from '../src/store-sales.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

// 79-store-sales against Postgres with RLS: what a click in the store's panel does to a sale here.

let f: Fixture;
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.asOwner((tx) => tx.execute(sql`truncate store_requests, audit_log`));
});

const PHONE = '5548999990000';
const product = (variantId: string, over: Partial<StoreProduct> = {}): StoreProduct => ({
  variantId,
  name: `Candle ${variantId}`,
  variant: 'M',
  priceCents: 5000,
  status: 'open',
  available: null,
  description: null,
  imageUrl: null,
  productUrl: null,
  ...over,
});
let products: StoreProduct[] = [];
beforeEach(() => {
  products = [product('a'), product('b', { priceCents: 3000 })];
});
const limits = { maxItems: 3, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 };

const person = { id: null, name: 'Olga Nery', whatsapp: PHONE, email: 'olga@x.test' };
const data = (over: Record<string, unknown> = {}) => ({
  requestId: crypto.randomUUID(),
  saleId: null,
  saleVersion: null,
  contact: person,
  items: [{ variantId: 'a', quantity: 2 }],
  discountCents: 1000,
  shippingCents: 3000,
  received: false,
  receivedCents: null,
  requestedBy: 'Bia',
  requestedById: 'op_17',
  ...over,
});
type Data = ReturnType<typeof data>;
const read = (type: string, d: unknown) => {
  const r = readRequest({ type, timestamp: new Date().toISOString(), data: d });
  if (!r.ok || !r.request) throw new Error(`not read: ${JSON.stringify(r)}`);
  return r.request;
};
const seen = () =>
  f.inX(async (tx) => {
    const s = await storeToReceive(tx, cipher, f.id.store);
    if (!s) throw new Error('no store');
    return s;
  });
/** As the api does it, with a store that answers `products`. */
async function ask(d: Data, o: { until?: number } = {}) {
  const request = read('sale.requested', d) as StoreSaleRequest;
  const s = await seen();
  const until = o.until ?? Date.now() + 5000;
  const plan = await f.inX((tx) => planSale(tx, cipher, s, request, { until: Date.now() + 5000 }));
  if (plan.kind === 'done') return plan;
  const snap = { store: plan.store, limits, products };
  return f.inX((tx) => applySale(tx, s, request, snap, { until }));
}
async function done(d: Data) {
  const r = await ask(d);
  if (r.kind !== 'done') throw new Error(r.code);
  return r;
}
const lose = async (saleId: string, over: Record<string, unknown> = {}) => {
  const request = read('sale.loss_requested', {
    requestId: crypto.randomUUID(),
    saleId,
    requestedBy: 'Bia',
    ...over,
  }) as StoreLossRequest;
  const s = await seen();
  return f.inX((tx) => applyLoss(tx, s, request, { until: Date.now() + 5000 }));
};
const change = (saleId: string, saleVersion: number, over: Record<string, unknown> = {}) =>
  data({ saleId, saleVersion, ...over });
const code = (c: string, field?: string) => ({
  code: c,
  ...(field ? { detail: expect.objectContaining({ field }) } : {}),
});
const all = () =>
  f.asOwner(async (tx) => ({
    deals: await tx.select().from(deals),
    contacts: await tx.select().from(contacts),
    requests: await tx.select().from(storeRequests),
    items: await tx.select().from(dealItems).orderBy(dealItems.position),
  }));
const nothing = async () => {
  const now = await all();
  expect([now.deals, now.contacts, now.requests]).toEqual([[], [], []]);
};
const claim = () =>
  f.inX(async (tx) => {
    const [s] = await tx.select().from(stores).where(eq(stores.id, f.id.store));
    if (!s) throw new Error('no store');
    return claimSale(tx, {
      id: s.id,
      workspaceId: s.workspaceId,
      revision: s.revision,
      baseUrl: s.baseUrl,
      readKey: null,
      currency: 'BRL' as const,
    });
  });

describe('a new sale', () => {
  it('is born won, with nobody as its owner, and is answered as `sale.won` tells it (3)', async () => {
    const d = data();
    const r = await done(d);
    const now = await all();
    const [deal] = now.deals;
    expect(deal).toMatchObject({
      status: 'won',
      ownerUserId: null,
      createdBy: null,
      conversationId: null,
      stageId: f.id.stage,
      title: 'Candle a (M)',
      valueCents: 12_000,
      discountCents: 1000,
      shippingCents: 3000,
      receivedCents: null,
    });
    expect(now.contacts).toMatchObject([
      { name: 'Olga Nery', phone: PHONE, source: 'store', customFields: { mail: 'olga@x.test' } },
    ]);
    expect(now.requests).toMatchObject([
      { requestId: d.requestId, kind: 'create', requestedBy: 'Bia', requestedById: 'op_17' },
    ]);
    expect(r).toMatchObject({ known: false, createdContact: true });
    expect(r.sale).toEqual({
      id: deal?.id,
      version: 1,
      requestId: d.requestId,
      contact: {
        id: now.contacts[0]?.id,
        name: 'Olga Nery',
        whatsapp: PHONE,
        email: 'olga@x.test',
        conversationUrl: null,
      },
      items: d.items,
      discountCents: 1000,
      shippingCents: 3000,
      received: false,
      renewedAt: null,
      linkSentAt: null,
    });
    expect((await claim())?.event).toEqual({ type: 'sale.won', data: r.sale });
    const inbox = await f.asOwner(async (tx) => [
      ...(await tx.select().from(conversations)),
      ...(await tx.select().from(messages)),
    ]);
    expect(inbox).toEqual([]);
  });

  it('is of the user that its seller is here (122: 3)', async () => {
    await f.asOwner((tx) =>
      tx
        .insert(workspaceMembers)
        .values({ workspaceId: f.id.x, userId: f.id.user, role: 'admin' })
        .onConflictDoNothing(),
    );
    await done(data());
    const to = { personId: 'op_17', userId: f.id.user };
    expect((await f.inX((tx) => linkStorePerson(tx, f.admin, f.id.store, to))).sales).toBe(1);
    await done(data());
    await done(data({ requestedById: 'op_18' }));
    await done(data({ requestedById: null }));
    const owners = (await all()).deals.map((d) => d.ownerUserId);
    expect(owners.filter((o) => o === f.id.user)).toHaveLength(2);
    expect(owners.filter((o) => o === null)).toHaveLength(2);
    // they left: the next one is of nobody
    await f.asOwner((tx) => tx.delete(workspaceMembers));
    const { dealId } = await done(data());
    expect((await all()).deals.find((d) => d.id === dealId)?.ownerUserId).toBeNull();
  });

  it('is one, asked twice or by two at once (2)', async () => {
    const d = data();
    const both = await Promise.all([ask(d), ask(d), ask(d)]);
    const again = await done(d);
    expect((await all()).deals).toHaveLength(1);
    expect(both.filter((r) => r.kind === 'done' && !r.known)).toHaveLength(1);
    for (const r of both) expect(r).toMatchObject({ kind: 'done', sale: again.sale });
    expect(again.known).toBe(true);
  });

  it('answers a repeat as the sale is now, and refuses it when it is no longer won (2)', async () => {
    const d = data();
    const first = await done(d);
    await done(change(first.dealId, 1, { discountCents: 0 }));
    expect((await done(d)).sale).toMatchObject({ version: 2, discountCents: 0 });
    await f.inX((tx) => updateDeal(tx, f.admin, first.dealId, { status: 'open' }));
    await expect(ask(d)).rejects.toMatchObject(code('sale_not_won'));
    await f.asOwner((tx) => tx.delete(deals));
    await expect(ask(d)).rejects.toMatchObject(code('sale_not_won'));
    expect((await all()).deals).toEqual([]);
    const lost = crypto.randomUUID();
    const other = await done(data());
    await lose(other.dealId, { requestId: lost });
    await expect(ask(data({ requestId: lost }))).rejects.toMatchObject(
      code('invalid', 'data.requestId'),
    );
  });

  it('finds who it is by id, WhatsApp without the ninth digit and e-mail, and fills only blanks (3)', async () => {
    const id = await f.contact({ name: 'Olga', phone: '554899990000', customFields: {} });
    expect((await done(data())).sale.contact).toMatchObject({
      id,
      name: 'Olga',
      email: 'olga@x.test',
    });
    const other = await f.contact({ name: null, phone: null });
    const named = { ...person, id: other, name: 'Ana', whatsapp: '5548999991111', email: null };
    expect((await done(data({ contact: named }))).sale.contact).toMatchObject({
      id: other,
      name: 'Ana',
      whatsapp: '5548999991111',
    });
    // somebody else has that phone: it stays with them
    const third = await f.contact({ name: 'T', phone: null });
    const taken = { ...person, id: third };
    expect((await done(data({ contact: taken }))).sale.contact.whatsapp).toBeNull();
    const mail = { id: null, name: null, whatsapp: null, email: 'OLGA@x.test' };
    await f.setContact(third, { customFields: {} });
    expect((await done(data({ contact: mail }))).sale.contact.id).toBe(id);
    expect((await all()).contacts).toHaveLength(3);
  });

  it('asks for more when it cannot know who it is (3)', async () => {
    const of = (over: object) =>
      data({ contact: { id: null, name: null, whatsapp: null, email: null, ...over } });
    await expect(ask(of({}))).rejects.toMatchObject(code('invalid', 'data.contact'));
    await expect(ask(of({ whatsapp: '12' }))).rejects.toMatchObject(
      code('invalid', 'data.contact.whatsapp'),
    );
    await expect(ask(of({ name: 'At the counter' }))).rejects.toMatchObject(
      code('invalid', 'data.contact'),
    );
    await expect(ask(of({ email: 'not one' }))).rejects.toMatchObject(
      code('invalid', 'data.contact.email'),
    );
    await nothing();
    await f.contact({ customFields: { mail: 'a@x.test' } });
    await f.contact({ customFields: { mail: 'a@x.test' } });
    await expect(ask(of({ email: 'a@x.test' }))).rejects.toMatchObject(code('ambiguous_contact'));
    // a phone nobody has says that it is a third one
    expect(await done(of({ email: 'a@x.test', whatsapp: PHONE }))).toMatchObject({
      createdContact: true,
    });
  });

  it('sells to somebody with only an e-mail when no field was chosen (93-store-email-buyer)', async () => {
    await f.setStore({ emailField: null });
    const of = (email: string, name: string | null = null) =>
      data({ contact: { id: null, name, whatsapp: '', email }, shippingCents: null });
    const chosen = () =>
      f.asOwner(
        async (tx) => (await tx.select().from(stores)).find((s) => s.id === f.id.store)?.emailField,
      );
    // two at once make one field and one contact
    const [a, b] = await Promise.all([done(of('Olga@x.test')), done(of('olga@x.test', 'Olga'))]);
    expect([a.createdContact, b.createdContact].sort()).toEqual([false, true]);
    expect(b.sale.contact.id).toBe(a.sale.contact.id);
    expect(a.sale.contact).toMatchObject({ whatsapp: null, email: expect.stringMatching(/olga/i) });
    expect(await chosen()).toBe('store_email');
    // somebody whose address is in another field of the workspace is found, also after that
    const old = await f.contact({ name: 'Ana', customFields: { mail: 'ana@x.test' } });
    const sold = await done(of('ana@x.test'));
    expect(sold.sale.contact).toMatchObject({ id: old, name: 'Ana', email: 'ana@x.test' });
    // switched off again: the same field serves the next one, also one the store names by id
    await f.setStore({ emailField: null });
    const byId = { ...of('olga@x.test').contact, id: a.sale.contact.id };
    const again = await done(data({ contact: byId }));
    expect(again.sale.contact).toMatchObject({
      id: a.sale.contact.id,
      email: expect.stringMatching(/olga/i),
    });
    expect(await chosen()).toBe('store_email');
    // changed and given up as any other
    const { dealId, sale } = again;
    const { contact, shippingCents } = of('olga@x.test');
    const next = change(dealId, sale.version, { contact, shippingCents, discountCents: 0 });
    expect((await done(next)).sale).toMatchObject({
      version: sale.version + 1,
      contact: { whatsapp: null },
    });
    expect(await lose(dealId)).toMatchObject({ known: false });
    expect((await all()).contacts).toHaveLength(2);
  });

  it('refuses what is not for sale only while nothing was paid (4)', async () => {
    const paid = { received: true, receivedCents: 7777 };
    products = [
      product('a', { status: 'sold_out', available: 0 }),
      product('b', { status: 'off' }),
    ];
    await expect(ask(data())).rejects.toMatchObject({
      ...code('sold_out', 'data.items.0.quantity'),
      detail: { product: 'Candle a (M)' },
    });
    await expect(ask(data({ items: [{ variantId: 'b', quantity: 1 }] }))).rejects.toMatchObject(
      code('not_for_sale'),
    );
    products = [product('a', { available: 1 })];
    await expect(ask(data())).rejects.toMatchObject(code('sold_out'));
    await expect(
      ask(data({ items: [{ variantId: 'z', quantity: 1 }], ...paid })),
    ).rejects.toMatchObject(code('unknown_variant', 'data.items.0.variantId'));
    await nothing();
    expect((await done(data(paid))).sale).toMatchObject({ received: true, receivedCents: 7777 });
    products = [product('a', { available: null })];
    await done(data());
  });

  it('keeps the limits of the store, and not those of an agent (1, 3)', async () => {
    await f.setStore({ agentDiscountPercent: 0, agentsMarkReceived: false });
    const of = (over: object) => data({ shippingCents: null, ...over });
    expect((await done(of({ discountCents: 5000 }))).sale).not.toHaveProperty('shippingCents');
    await expect(ask(of({ discountCents: 5001 }))).rejects.toMatchObject(
      code('discount_too_high', 'data.discountCents'),
    );
    await expect(ask(of({ items: [{ variantId: 'a', quantity: 11 }] }))).rejects.toMatchObject(
      code('invalid', 'data.items.0.quantity'),
    );
    const many = ['a', 'b', 'c', 'd'].map((variantId) => ({ variantId, quantity: 1 }));
    await expect(ask(of({ items: many }))).rejects.toMatchObject(code('invalid', 'data.items'));
    expect((await all()).deals).toHaveLength(1);
  });

  it('waits for nobody after its time, and needs the sending on (1)', async () => {
    await expect(ask(data(), { until: 0 })).rejects.toMatchObject({ status: 503, code: 'busy' });
    await f.setStore({ sending: false });
    await expect(ask(data())).rejects.toMatchObject({ status: 503, code: 'store_off' });
    await nothing();
  });

  it('is of its own workspace (1)', async () => {
    const theirs = await f.asOwner(async (tx) => {
      const of = { workspaceId: f.id.y };
      const [c] = await tx
        .insert(contacts)
        .values({ ...of, name: 'Y' })
        .returning();
      const [d] = await tx
        .insert(deals)
        .values({
          ...of,
          contactId: c?.id as string,
          pipelineId: f.id.pipelineY,
          stageId: f.id.stageY,
          title: 'Y',
          status: 'won',
          closedAt: new Date(),
        })
        .returning();
      return { contact: c?.id as string, deal: d?.id as string };
    });
    const r = await done(data({ contact: { ...person, id: theirs.contact } }));
    expect(r.sale.contact.id).not.toBe(theirs.contact);
    await expect(ask(change(theirs.deal, 1))).rejects.toMatchObject(code('sale_not_found'));
    await expect(lose(theirs.deal)).rejects.toMatchObject(code('sale_not_found'));
  });
});

describe('a change of a sale', () => {
  it('grows the version once and asks for a new link, also when nothing changes (6)', async () => {
    const { dealId } = await done(data());
    const same = change(dealId, 1);
    const first = await done(same);
    expect(first.sale).toMatchObject({ version: 2, requestId: same.requestId });
    expect(first.sale.renewedAt).not.toBeNull();
    // nothing that somebody sees changed at version 2
    const other = change(dealId, 1, { items: [{ variantId: 'b', quantity: 1 }], discountCents: 0 });
    const second = await done(other);
    expect(second.sale).toMatchObject({
      version: 3,
      items: other.items,
      requestId: other.requestId,
    });
    expect(second.sale.renewedAt).not.toBe(first.sale.renewedAt);
    expect(await f.sale(dealId)).toMatchObject({ version: 3, changedVersion: 3, itemsCents: null });
    expect((await all()).deals[0]).toMatchObject({ title: 'Candle a (M)', valueCents: 6000 });
    const history = await f.inX((tx) => dealActivity(tx, f.admin, dealId));
    expect(history.items.map((a) => [a.action, a.actorName]).sort()).toEqual([
      ['deal.create', 'Bia (Example)'],
      ['deal.items', 'Bia (Example)'],
      ['deal.link_renew', 'Bia (Example)'],
      ['deal.terms', 'Bia (Example)'],
    ]);
  });

  it('knows a request it applied before it looks at the version (2, 5)', async () => {
    const { dealId } = await done(data());
    const c = change(dealId, 1, { discountCents: 0 });
    const [x, y] = await Promise.all([ask(c), ask(c)]);
    expect(x).toMatchObject({ kind: 'done', sale: { version: 2 } });
    expect(y).toMatchObject({ kind: 'done', sale: { version: 2 } });
    expect(await done(c)).toMatchObject({ known: true, sale: { version: 2 } });
  });

  it('refuses a screen older than what somebody changed, and nothing changes (5)', async () => {
    const { dealId } = await done(data());
    await f.setDeal(dealId, { discountCents: 0 });
    const before = await f.sale(dealId);
    await expect(ask(change(dealId, 1))).rejects.toMatchObject(code('sale_changed'));
    expect(await f.sale(dealId)).toEqual(before);
    // reopened and won again is a change too
    await f.setDeal(dealId, { status: 'open', closedAt: null });
    await expect(ask(change(dealId, 3))).rejects.toMatchObject(code('sale_not_won'));
    await f.setDeal(dealId, { status: 'won', closedAt: new Date() });
    await expect(ask(change(dealId, 3))).rejects.toMatchObject(code('sale_changed'));
    await done(change(dealId, 4));
  });

  it('does not count another contact nor a new link as a change (5, 6)', async () => {
    const { dealId, sale } = await done(data());
    const keep = await f.contact({ name: 'Keep' });
    await f.merge(keep, sale.contact.id);
    expect(await f.sale(dealId)).toMatchObject({ version: 2, changedVersion: 1, renewedAt: null });
    await f.asOwner((tx) =>
      tx
        .update(dealSales)
        .set({ settledVersion: 2, acceptedVersion: 2, state: 'waiting', problem: 'link_expired' }),
    );
    await f.inX((tx) => renewSale(tx, f.admin, dealId));
    const renewed = await f.sale(dealId);
    expect(renewed).toMatchObject({ version: 3, changedVersion: 1, renewedAt: expect.any(Date) });
    expect((await done(change(dealId, 1))).sale).toMatchObject({
      version: 4,
      contact: { id: keep },
    });
  });

  it('never looks at the stock, and keeps what left the store (5)', async () => {
    const { dealId } = await done(data());
    products = [product('b', { status: 'sold_out', available: 0 })];
    const items = [
      { variantId: 'a', quantity: 3 },
      { variantId: 'b', quantity: 1 },
    ];
    expect((await done(change(dealId, 1, { items }))).sale.items).toEqual(items);
    expect((await all()).items).toMatchObject([
      { variantId: 'a', priceCents: 5000, name: 'Candle a' },
      { variantId: 'b', priceCents: 5000 },
    ]);
    await expect(
      ask(change(dealId, 2, { items: [{ variantId: 'z', quantity: 1 }] })),
    ).rejects.toMatchObject(code('unknown_variant'));
  });

  it('takes the price of now, unless the money came in (5)', async () => {
    const { dealId } = await done(data({ discountCents: 0, shippingCents: null }));
    products = [product('a', { priceCents: 9000 })];
    const to = { discountCents: 0, shippingCents: null };
    await done(change(dealId, 1, { ...to, received: true, receivedCents: 10_000 }));
    expect((await all()).deals[0]).toMatchObject({ valueCents: 10_000, receivedCents: 10_000 });
    await done(change(dealId, 2, to));
    expect((await all()).deals[0]).toMatchObject({ valueCents: 18_000, receivedCents: null });
  });

  it('fills the contact and never changes it, nor writes somebody else on it (5)', async () => {
    const ana = await f.contact({ name: 'Ana', phone: PHONE });
    const bruno = await f.contact({ name: 'Bruno' });
    const { dealId } = await done(data({ contact: { ...person, email: null } }));
    await done(
      change(dealId, 1, { contact: { id: bruno, name: 'B', whatsapp: null, email: 'b@x.test' } }),
    );
    const rows = await all();
    expect(rows.contacts.find((c) => c.id === ana)?.customFields).toEqual({});
    expect(rows.contacts.find((c) => c.id === bruno)?.customFields).toEqual({});
    // a phone that is not hers says the same, with or without a contact that has it
    const other = { id: null, name: 'B', whatsapp: '5548999992222', email: 'b@x.test' };
    await done(change(dealId, 1, { contact: other }));
    expect((await all()).contacts.find((c) => c.id === ana)?.customFields).toEqual({});
    const r = await done(change(dealId, 1, { contact: { ...person, email: 'ana@x.test' } }));
    expect(r.sale.contact).toMatchObject({ id: ana, name: 'Ana', email: 'ana@x.test' });
  });

  it('stops when the order is paid, not while it waits for the payment (5, 7)', async () => {
    products = [product('a', { available: 1 })];
    const one = { items: [{ variantId: 'a', quantity: 1 }], discountCents: 0 };
    const { dealId } = await done(data(one));
    products = [product('a', { status: 'sold_out', available: 0 })];
    await f.order({ saleId: dealId, status: 'awaiting_payment', version: 1 });
    await done(change(dealId, 1, { ...one, discountCents: 500 }));
    await f.order({ saleId: dealId, status: 'paid', version: 2 });
    await expect(ask(change(dealId, 2, one))).rejects.toMatchObject(code('sale_already_paid'));
    await expect(lose(dealId)).rejects.toMatchObject(code('sale_already_paid'));
    // the money went back, whatever the last answer about the sale said
    await f.asOwner((tx) => tx.update(dealSales).set({ state: 'ordered', orderNumber: '1042' }));
    await f.order({
      saleId: dealId,
      status: 'canceled',
      version: 3,
      paidAt: '2026-12-22T12:00:00Z',
    });
    expect((await lose(dealId)).changed).not.toBeNull();
  });

  it('goes above a store that knows more than this database (5)', async () => {
    const { dealId } = await done(data());
    expect(await ask(change(dealId, 12))).toEqual({ kind: 'refused', code: 'sale_changed' });
    expect(await f.sale(dealId)).toMatchObject({
      version: 13,
      changedVersion: 13,
      renewedAt: null,
      linkSentAt: null,
    });
    await done(change(dealId, 13));
    // and when it is an answer that tells
    const t = await claim();
    if (!t) throw new Error('nothing to send');
    const sale = {
      id: dealId,
      version: 40,
      state: 'waiting',
      pending: false,
      link: null,
      order: null,
      received: false,
      itemsCents: 0,
      discountCents: 0,
      problem: null,
    };
    await f.inX((tx) =>
      applySaleAnswer(tx, cipher, { dealId, sent: t, sale, askedAt: new Date() }),
    );
    expect(await f.sale(dealId)).toMatchObject({ version: 41, changedVersion: 41 });
    await expect(ask(change(dealId, 40))).rejects.toMatchObject(code('sale_changed'));
  });

  it('starts over in another store without what the one before asked (6)', async () => {
    const { dealId } = await done(data());
    await done(change(dealId, 1));
    await f.setStore({ siteSince: new Date() });
    await expect(ask(change(dealId, 2))).rejects.toMatchObject(code('sale_not_found'));
    await f.setDeal(dealId, { discountCents: 1 });
    expect(await f.sale(dealId)).toMatchObject({
      requestId: null,
      renewedAt: null,
      linkSentAt: null,
      changedVersion: 3,
    });
  });

  it('can be tried again by a person at the same moment (locks)', async () => {
    const { dealId } = await done(data());
    for (let n = 0; n < 5; n++) {
      await f.asOwner((tx) => tx.update(dealSales).set({ nextAt: null }));
      const version = (await f.sale(dealId))?.version ?? 0;
      const [a, b] = await Promise.allSettled([
        ask(change(dealId, version)),
        f
          .inX((tx) => stopWaiting(tx, f.admin, dealId))
          .then(() => f.inX((tx) => retrySale(tx, f.admin, dealId))),
      ]);
      expect(a.status).toBe('fulfilled');
      if (b.status === 'rejected') expect(b.reason).toMatchObject({ code: 'cannot_retry' });
    }
  });
});

describe('the end of a sale', () => {
  it('is told once, also when the sale had not left yet (8)', async () => {
    const { dealId } = await done(data());
    const requestId = crypto.randomUUID();
    const [a, b] = await Promise.all([lose(dealId, { requestId }), lose(dealId, { requestId })]);
    expect([a.known, b.known].sort()).toEqual([false, true]);
    expect((await all()).deals[0]).toMatchObject({
      status: 'lost',
      lostReason: 'A loja desistiu da venda, por Bia',
    });
    expect((await lose(dealId)).changed).toBeNull();
    expect(await f.sale(dealId)).toMatchObject({ version: 2, won: false });
    expect((await claim())?.event).toEqual({ type: 'sale.lost', data: { id: dealId, version: 2 } });
    // won again here: the old click does not end it a second time
    await f.setDeal(dealId, { status: 'won', closedAt: new Date(), lostReason: null });
    expect(await lose(dealId, { requestId })).toMatchObject({ known: true });
    expect((await all()).deals[0]?.status).toBe('won');
  });

  it('leaves alone a deal that is open again, and takes one that was deleted (8)', async () => {
    const { dealId } = await done(data());
    await f.setDeal(dealId, { status: 'open', closedAt: null });
    await lose(dealId);
    expect((await all()).deals[0]?.status).toBe('open');
    const [last] = await f.asOwner((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, 'deal.store_loss'))),
    );
    expect(last?.actorName).toBe('Bia (Example)');
    await f.asOwner((tx) => tx.delete(deals));
    expect(await lose(dealId)).toMatchObject({ known: false, changed: null });
    await expect(lose(crypto.randomUUID())).rejects.toMatchObject(code('sale_not_found'));
    await expect(lose('x')).rejects.toMatchObject(code('sale_not_found'));
  });

  it('is of a sale born here too, and says who asked on its page (8, 10)', async () => {
    const who = await f.contact({ name: 'C' });
    const dealId = await f.deal(who);
    expect((await f.inX((tx) => dealSale(tx, f.admin, cipher, dealId)))?.asked).toEqual({
      created: null,
      lost: null,
    });
    await lose(dealId);
    expect(await claim()).toMatchObject({ event: { type: 'sale.lost' } });
    const made = await done(data());
    const page = await f.inX((tx) => dealSale(tx, f.admin, cipher, made.dealId));
    expect(page?.asked).toEqual({ created: 'Bia', lost: null });
    const lost = await f.inX((tx) => dealSale(tx, f.admin, cipher, dealId));
    expect(lost?.asked).toEqual({ created: null, lost: 'Bia' });
    // ended by somebody here, whatever the store asked before or after it
    await f.inX((tx) => updateDeal(tx, f.admin, dealId, { status: 'open' }));
    await lose(dealId);
    await f.inX((tx) => updateDeal(tx, f.admin, dealId, { status: 'lost' }));
    await lose(dealId);
    const ours = await f.inX((tx) => dealSale(tx, f.admin, cipher, dealId));
    expect(ours?.asked).toEqual({ created: null, lost: null });
  });
});

it('names a deal by its first product', () => {
  expect(titleOfItems([{ name: 'Mug', variant: '' }])).toBe('Mug');
  const long = titleOfItems([
    { name: 'x'.repeat(300), variant: 'M' },
    { name: 'b' },
    { name: 'c' },
  ]);
  expect(long).toHaveLength(120);
  expect(long.endsWith(' + 2')).toBe(true);
});
