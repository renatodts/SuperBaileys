import type { StoreOrder } from '@superbaileys/store/contract';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import { mergeContacts, previewMerge } from '../src/contact-merge.js';
import { contactActivity, deleteContact, getContact } from '../src/contacts.js';
import { getBoard, listDeals } from '../src/deals.js';
import { type Actor, findOrCreateContact } from '../src/inbox.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import {
  agencies,
  companies,
  contacts,
  contactWaIds,
  customFields,
  dealSales,
  deals,
  pipelines,
  stages,
  storeOrders,
  stores,
  users,
} from '../src/schema.js';
import { noteReceived } from '../src/store-events.js';
import {
  linkOrder,
  listOrders,
  noteStoreRefusal,
  ordersStatus,
  receiveOrder,
  storeForCall,
  storeToReceive,
} from '../src/store-orders.js';
import { STORE_CIPHER_INFO, updateStore } from '../src/stores.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 71-store-orders against Postgres with RLS: which version stays (5), whose order it is (10-13), what the
// screens read (15, 20-22) and the filters of won deals (23-26).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
const o = { cipher, simHosts: [] };
const id = { agency: '', x: '', y: '', user: '', store: '', storeY: '', stage: '', pipeline: '' };
let admin: AiActor & Actor;
let agent: AiActor & Actor;
let master: AiActor & Actor;
const GONE = '99999999-9999-4999-8999-999999999999';

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const inBoth = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x, id.y] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await asOwner(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    const [x, y] = await tx
      .insert(companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a?.id as string, name })))
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const of = { agencyId: a?.id as string, companyId: x?.id as string };
    await tx.insert(customFields).values({ ...of, key: 'mail', label: 'Mail', type: 'email' });
    const [p] = await tx
      .insert(pipelines)
      .values({ ...of, name: 'P', isDefault: true })
      .returning();
    const [s] = await tx
      .insert(stages)
      .values({ ...of, pipelineId: p?.id as string, name: 'S', position: 0 })
      .returning();
    Object.assign(id, { agency: a?.id, x: x?.id, y: y?.id, user: u?.id, stage: s?.id });
    id.pipeline = p?.id as string;
  });
  const who = (roleIn: Actor['roleIn'], isMaster = false) => ({
    id: id.user,
    name: 'Ana',
    agencyId: id.agency,
    isMaster,
    roleIn,
  });
  admin = who((c) => (c === id.x ? 'admin' : null));
  agent = who((c) => (c === id.x ? 'agent' : null));
  master = who(() => 'admin', true);
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

beforeEach(async () => {
  await asOwner(async (tx) => {
    await tx.execute(sql`truncate deals, deal_sales, store_orders, stores, merged_records cascade`);
    await tx.delete(contacts);
    const values = [id.x, id.y].map((companyId) => ({
      agencyId: id.agency,
      companyId,
      baseUrl: 'https://store.example/api',
      active: true,
      readKey: Buffer.from('x'),
      emailField: 'mail',
      storeName: 'Example',
      siteSince: new Date(Date.now() - 3600_000),
    }));
    const rows = await tx.insert(stores).values(values).returning();
    id.store = rows.find((r) => r.companyId === id.x)?.id as string;
    id.storeY = rows.find((r) => r.companyId === id.y)?.id as string;
  });
});

const PHONE = '5548999990000';
const order = (over: Partial<StoreOrder> = {}): StoreOrder => ({
  number: 1042,
  version: 1,
  test: true,
  status: 'paid',
  createdAt: '2026-12-22T12:00:00Z',
  saleId: null,
  contactId: null,
  stage: 'paid',
  paidAt: '2026-12-22T12:01:00Z',
  customer: { name: 'Marina', whatsapp: PHONE, email: 'Marina@Example.com' },
  items: [{ name: 'Mug', variant: '300 ml', quantity: 2, priceCents: 4250 }],
  itemsCents: 8500,
  discountCents: 0,
  shippingCents: 1500,
  totalCents: 10_000,
  payment: 'pix',
  delivery: 'carrier',
  tracking: null,
  withdrawalAskedAt: null,
  refund: null,
  panelUrl: 'https://store.example/orders/1042',
  ...over,
});
const receive = (over: Partial<StoreOrder> = {}, storeId = id.store) => {
  const companyIds = [storeId === id.store ? id.x : id.y];
  return withTenant(app.db, { agencyId: id.agency, companyIds }, async (tx) => {
    const s = await storeToReceive(tx, cipher, storeId);
    if (!s) throw new Error('no store');
    return receiveOrder(tx, s, order(over));
  });
};
const rowOf = async (number = 1042) =>
  (await asOwner((tx) => tx.select().from(storeOrders).where(eq(storeOrders.number, number))))[0];
const contact = async (over: Partial<typeof contacts.$inferInsert> = {}) => {
  const values = { agencyId: id.agency, companyId: id.x, ...over };
  const [c] = await asOwner((tx) => tx.insert(contacts).values(values).returning());
  if (!c) throw new Error('no contact');
  return c;
};
const countContacts = async () => (await asOwner((tx) => tx.select().from(contacts))).length;
const deal = async (
  contactId: string,
  over: Partial<typeof deals.$inferInsert> = {},
  sale: Partial<typeof dealSales.$inferInsert> | null = {},
) =>
  asOwner(async (tx) => {
    const of = { agencyId: id.agency, companyId: id.x };
    const [d] = await tx
      .insert(deals)
      .values({
        ...of,
        contactId,
        pipelineId: id.pipeline,
        stageId: id.stage,
        title: 'D',
        status: 'won',
        closedAt: new Date(),
        ...over,
      })
      .returning();
    if (!d) throw new Error('no deal');
    if (sale) {
      await tx.insert(dealSales).values({
        ...of,
        dealId: d.id,
        storeId: id.store,
        // what the trigger makes of a deal without products, so it leaves the row alone
        shape: 'lost',
        won: true,
        startedAt: new Date(Date.now() - 60_000),
        ...sale,
      });
    }
    return d.id;
  });
const merge = async (keep: string, other: string) =>
  inX(async (tx) => {
    const p = await previewMerge(tx, admin, keep, other);
    return mergeContacts(tx, admin, keep, other, (p as { version: string }).version);
  });

describe('receiving', () => {
  it('finds the tenant of a store only while it is active (3)', async () => {
    expect(await storeForCall(app.db, id.store)).toEqual({ agencyId: id.agency, companyId: id.x });
    expect(await storeForCall(app.db, GONE)).toBeNull();
    expect(await storeForCall(app.db, "x' or 1=1")).toBeNull();
    await asOwner((tx) =>
      tx.update(companies).set({ status: 'archived' }).where(eq(companies.id, id.x)),
    );
    expect(await storeForCall(app.db, id.store)).toBeNull();
    await asOwner((tx) =>
      tx.update(companies).set({ status: 'active' }).where(eq(companies.id, id.x)),
    );
  });

  it('keeps the greatest version, in any order and at the same time (5)', async () => {
    expect(await receive({ version: 4, status: 'awaiting_payment' })).not.toBeNull();
    expect(await receive({ version: 5 })).not.toBeNull();
    expect(await receive({ version: 5, status: 'expired' })).toBeNull();
    expect(await receive({ version: 4, status: 'expired' })).toBeNull();
    expect(await rowOf()).toMatchObject({ version: 5, status: 'paid' });
    const twice = await Promise.all([6, 6, 7, 6].map((version) => receive({ version })));
    expect(await rowOf()).toMatchObject({ version: 7 });
    expect(twice.filter(Boolean).length).toBeGreaterThan(0);
    expect(await receive({ version: 9_007_199_254_740_991 })).not.toBeNull();
  });

  it('counts numbers within the address of the store', async () => {
    await receive({ version: 981 });
    await inX((tx) =>
      updateStore(tx, admin, o, id.store, {
        baseUrl: 'https://other.example/api',
        secrets: { readKey: 'another-read-key-123' },
      }),
    );
    // off since it moved: nothing is taken until somebody turns it on
    await expect(receive({ version: 3 })).rejects.toMatchObject({ status: 503 });
    await asOwner((tx) => tx.update(stores).set({ active: true }).where(eq(stores.id, id.store)));
    // another store, whose order of the same number was made at another moment
    expect(await receive({ version: 3, createdAt: '2026-12-22T13:00:00Z' })).not.toBeNull();
    const rows = () =>
      asOwner((tx) => tx.select().from(storeOrders).orderBy(storeOrders.orderedAt));
    expect((await rows()).map((r) => r.version)).toEqual([981, 3]);
  });

  it('keeps its orders when the store moves to another address', async () => {
    await receive({ version: 5 });
    await inX((tx) =>
      updateStore(tx, admin, o, id.store, {
        baseUrl: 'https://moved.example/api',
        secrets: { readKey: 'another-read-key-123' },
      }),
    );
    await asOwner((tx) => tx.update(stores).set({ active: true }).where(eq(stores.id, id.store)));
    expect(await receive({ version: 5 })).toBeNull();
    expect(await receive({ version: 6, status: 'canceled' })).not.toBeNull();
    const rows = await asOwner((tx) => tx.select().from(storeOrders));
    expect(rows).toMatchObject([
      { version: 6, status: 'canceled', wasPaid: true, origin: 'https://moved.example' },
    ]);
  });

  it('asks again when the connection changed since the check (3)', async () => {
    const seen = await inX((tx) => storeToReceive(tx, cipher, id.store));
    if (!seen) throw new Error('no store');
    await asOwner((tx) => tx.update(stores).set({ revision: 9 }).where(eq(stores.id, id.store)));
    await expect(inX((tx) => receiveOrder(tx, seen, order()))).rejects.toMatchObject({
      code: 'store_changed',
    });
    expect(await rowOf()).toBeUndefined();
  });

  it('changes no deal and no version of a sale (9)', async () => {
    const c = await contact({ phone: PHONE });
    const dealId = await deal(c.id, { valueCents: 77 }, { version: 3, state: 'waiting' });
    const read = () =>
      asOwner(async (tx) => ({
        deals: await tx.select().from(deals),
        sales: await tx.select().from(dealSales),
      }));
    const before = await read();
    expect(await receive({ saleId: dealId, status: 'canceled' })).toMatchObject({
      dealId,
      contactId: c.id,
    });
    expect(await read()).toEqual(before);
  });

  it('says what the store page shows (6)', async () => {
    const status = (a = admin) => inX((tx) => ordersStatus(tx, a, id.x));
    expect(await status()).toEqual({ receivedAt: null, refused: null });
    await inX((tx) => noteStoreRefusal(tx, id.store, 'bad_signature'));
    expect((await status())?.refused?.code).toBe('bad_signature');
    // an order that a check brought does not say that the messages work (73-store-check 8)
    await receive();
    expect(await status()).toMatchObject({ receivedAt: null, refused: { code: 'bad_signature' } });
    const of = { agencyId: id.agency, companyId: id.x, storeId: id.store };
    await inX((tx) => noteReceived(tx, of, 'evt', { result: 'done' }));
    expect(await status()).toMatchObject({ receivedAt: expect.any(String), refused: null });
    await expect(status(agent)).rejects.toMatchObject({ status: 403 });
  });

  it('is closed by RLS', async () => {
    expect(await findRlsGaps(owner.sql)).toEqual([]);
    await receive();
    const other = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
      tx.select().from(storeOrders),
    );
    expect(other).toEqual([]);
  });
});

describe('whose order it is', () => {
  it('takes the named contact, also after a merge, before any other match (10)', async () => {
    const ana = await contact({ name: 'Ana' });
    const phone = await contact({ name: 'Same phone', phone: PHONE });
    await receive({ contactId: ana.id });
    expect(await rowOf()).toMatchObject({ contactId: ana.id, contactVia: 'contact' });
    const bia = await contact({ name: 'Bia', phone: '5548911112222' });
    await merge(bia.id, ana.id);
    expect((await rowOf())?.contactId).toBe(bia.id);
    await receive({ number: 2, contactId: ana.id });
    expect(await rowOf(2)).toMatchObject({ contactId: bia.id, contactVia: 'contact' });
    expect(phone.id).not.toBe(bia.id);
  });

  it('no longer says that it made the contact, once that one was merged into another (18)', async () => {
    await receive();
    const made = await rowOf();
    expect(made?.contactVia).toBe('created');
    const bia = await contact({ name: 'Bia', phone: '5548911112222' });
    await merge(bia.id, made?.contactId as string);
    expect(await rowOf()).toMatchObject({ contactId: bia.id, contactVia: 'contact' });
  });

  it('takes the contact of the deal when the named one is not ours', async () => {
    const ana = await contact({ name: 'Ana' });
    const saleId = await deal(ana.id);
    await receive({ contactId: 'ct_1', saleId: saleId.toUpperCase() });
    expect(await rowOf()).toMatchObject({ contactId: ana.id, contactVia: 'sale' });
    await receive({ number: 2, contactId: 'ct_1', saleId: 'deal_88' });
    expect(await rowOf(2)).toMatchObject({ contactId: null, contactVia: null });
  });

  it('matches the phone with or without the ninth digit, one on WhatsApp first', async () => {
    const old = await contact({ phone: '554899990000', createdAt: new Date(0) });
    await receive();
    expect(await rowOf()).toMatchObject({ contactId: old.id, contactVia: 'phone' });
    const wa = await contact({ jid: '554899990000@s.whatsapp.net' });
    await receive({ number: 2 });
    expect((await rowOf(2))?.contactId).toBe(wa.id);
    expect(await countContacts()).toBe(2);
  });

  it('finds the second number of a merged contact', async () => {
    const ana = await contact({ phone: '5548911112222', jid: '5548911112222@s.whatsapp.net' });
    await asOwner((tx) =>
      tx.insert(contactWaIds).values({
        agencyId: id.agency,
        companyId: id.x,
        contactId: ana.id,
        waId: '554899990000@s.whatsapp.net',
        seen: true,
      }),
    );
    await receive();
    expect((await rowOf())?.contactId).toBe(ana.id);
  });

  it('reads a foreign number as foreign', async () => {
    await contact({ phone: '5514155552671' });
    await receive({ customer: { name: 'Joe', whatsapp: '14155552671', email: null } });
    const row = await rowOf();
    expect(row?.contactVia).toBe('created');
    const c = await inX((tx) => getContact(tx, row?.contactId as string, agent));
    expect(c.phone).toBe('14155552671');
  });

  it('matches the e-mail in any case, only when one person has it', async () => {
    const customer = { name: 'M', whatsapp: null, email: 'MARINA@example.com' };
    const ana = await contact({ customFields: { mail: 'marina@example.com' } });
    await receive({ customer });
    expect(await rowOf()).toMatchObject({ contactId: ana.id, contactVia: 'email' });
    await contact({ customFields: { mail: 'marina@example.com' } });
    await receive({ number: 2, customer });
    expect(await rowOf(2)).toMatchObject({ contactId: null, contactVia: null });
  });

  it('changes nothing of a contact that exists (11)', async () => {
    const ana = await contact({ phone: PHONE });
    await receive();
    const [after] = await asOwner((tx) => tx.select().from(contacts));
    expect(after).toEqual(ana);
  });

  it('makes one contact of a buyer nobody knew, for a first message to find (11)', async () => {
    const made = await Promise.all([1, 2, 3].map((number) => receive({ number })));
    expect(made.filter((m) => m?.created)).toHaveLength(1);
    const contactId = (await rowOf(1))?.contactId as string;
    expect(new Set(made.map((m) => m?.contactId))).toEqual(new Set([contactId]));
    const c = await inX((tx) => getContact(tx, contactId, agent));
    expect(c).toMatchObject({
      name: 'Marina',
      phone: PHONE,
      source: 'store',
      fields: { mail: 'marina@example.com' },
    });
    const activity = await inX((tx) => contactActivity(tx, contactId, agent));
    expect(activity.items[0]).toMatchObject({ action: 'contact.create', actorName: 'Example' });
    const wrote = await inX((tx) =>
      findOrCreateContact(tx, {
        agencyId: id.agency,
        companyId: id.x,
        chatJid: '554899990000@s.whatsapp.net',
        fromMe: false,
        pushName: 'Mari',
      }),
    );
    expect(wrote?.id).toBe(contactId);
  });

  it('makes a contact without a name or a good e-mail, and none without a phone (11)', async () => {
    await receive({ customer: { name: null, whatsapp: PHONE, email: 'nope' } });
    const [c] = await asOwner((tx) => tx.select().from(contacts));
    expect(c).toMatchObject({ name: null, phone: PHONE, customFields: {} });
    const poor = { name: 'Zé', whatsapp: '123', email: null };
    await receive({ number: 2, customer: poor });
    expect(await rowOf(2)).toMatchObject({ contactId: null, contactVia: null });
    const landline = { name: 'Lia', whatsapp: '554833334444', email: null };
    expect(await receive({ number: 3, customer: landline })).toMatchObject({ created: true });
    await receive({ number: 4, customer: { ...landline, whatsapp: null } });
    expect(await rowOf(4)).toMatchObject({ contactId: null, contactVia: null });
    // tried again at each new version (12)
    await receive({ number: 2, version: 2 });
    expect(await rowOf(2)).toMatchObject({ contactId: c?.id, contactVia: 'phone' });
  });

  it('never brings back a deleted contact (12)', async () => {
    await receive();
    const contactId = (await rowOf())?.contactId as string;
    await inX((tx) => deleteContact(tx, contactId, admin));
    expect(await rowOf()).toMatchObject({ contactId: null, contactVia: 'created' });
    await receive({ version: 2 });
    expect(await rowOf()).toMatchObject({ version: 2, contactId: null });
    await receive({ number: 2, contactId });
    expect((await rowOf(2))?.contactId).toBeNull();
    expect(await countContacts()).toBe(0);
    // somebody else with the phone is another matter
    const ana = await contact({ phone: PHONE });
    await receive({ version: 3 });
    expect(await rowOf()).toMatchObject({ contactId: ana.id, contactVia: 'phone' });
  });

  it('keeps the choice of a person, even of a contact deleted since (13)', async () => {
    const ana = await contact({ phone: PHONE });
    const bia = await contact({ name: 'Bia' });
    const inY = await contact({ companyId: id.y });
    await receive();
    const orderId = (await rowOf())?.id as string;
    const link = (contactId: string, a: Actor = agent) =>
      inBoth((tx) => linkOrder(tx, a, orderId, contactId));
    await expect(link(inY.id, master)).rejects.toMatchObject({ status: 404 });
    await expect(link(GONE)).rejects.toMatchObject({ status: 404 });
    expect(await link(bia.id)).toMatchObject({ before: ana.id, contactId: bia.id });
    const activity = await inX((tx) => contactActivity(tx, bia.id, agent));
    expect(activity.items[0]).toMatchObject({
      action: 'store_order.link',
      detail: { number: 1042 },
    });
    await receive({ version: 2 });
    expect(await rowOf()).toMatchObject({ contactId: bia.id, contactVia: 'person' });
    await inX((tx) => deleteContact(tx, bia.id, admin));
    await receive({ version: 3 });
    expect(await rowOf()).toMatchObject({ version: 3, contactId: null, contactVia: 'person' });
  });
});

describe('what the screens read', () => {
  it('lists the orders of a contact, newest first, with how many go on (15, 16)', async () => {
    const ana = await contact({ phone: PHONE });
    for (let n = 1; n <= 21; n++) {
      await receive({
        number: n,
        createdAt: `2026-12-${String(n).padStart(2, '0')}T12:00:00Z`,
        ...(n % 2 ? { stage: 'delivered' } : {}),
        ...(n === 2 ? { status: 'awaiting_payment', stage: null } : {}),
        ...(n === 4 ? { status: 'canceled', stage: null } : {}),
        ...(n === 6 ? { status: 'expired', stage: null } : {}),
      });
    }
    const read = (page?: number) => inX((tx) => listOrders(tx, agent, { contactId: ana.id }, page));
    const first = await read();
    expect(first).toMatchObject({ total: 21, active: 8, unlinked: 0, store: { name: 'Example' } });
    expect(first.items.map((i) => i.number)).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i));
    expect((await read(2)).items.map((i) => i.number)).toEqual([1]);
    expect(first.items[1]).toMatchObject({
      status: 'paid',
      stage: 'paid',
      canceling: false,
      via: 'phone',
      contact: { id: ana.id },
      buyer: { name: 'Marina' },
      dealId: null,
      items: [{ name: 'Mug', variant: '300 ml', quantity: 2 }],
    });
  });

  it('marks a paid order that is being canceled, until it goes on (17)', async () => {
    const state = async () =>
      (await inX((tx) => listOrders(tx, agent, { companyId: id.x }))).items[0]?.canceling;
    await receive({ withdrawalAskedAt: '2026-12-22T13:00:00Z' });
    expect(await state()).toBe(true);
    await receive({ version: 2 });
    expect(await state()).toBe(false);
    await receive({ version: 3, status: 'canceled', withdrawalAskedAt: '2026-12-22T13:00:00Z' });
    expect(await state()).toBe(false);
  });

  it('lists the ones without contact, for members only (20)', async () => {
    await receive();
    await receive({ number: 2, customer: { name: 'Zé', whatsapp: null, email: null } });
    const read = (unlinked: boolean, a: Actor = agent) =>
      inX((tx) => listOrders(tx, a, { companyId: id.x, unlinked }));
    expect(await read(false)).toMatchObject({ total: 2, unlinked: 1 });
    expect((await read(true)).items.map((i) => i.number)).toEqual([2]);
    const stranger = { ...agent, roleIn: () => null };
    await expect(read(false, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(inX((tx) => listOrders(tx, agent, { contactId: GONE }))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('shows the order that speaks for a sale (21)', async () => {
    const ana = await contact();
    const dealId = await deal(ana.id);
    const shown = async () =>
      (await inX((tx) => listOrders(tx, agent, { dealId }))).items.map((i) => i.number);
    expect(await shown()).toEqual([]);
    const day = (n: number) => ({
      number: n,
      createdAt: `2026-12-1${n}T12:00:00Z`,
      saleId: dealId,
    });
    const never = { paidAt: null, stage: null };
    await receive({ ...day(5), ...never, status: 'expired' });
    expect(await shown()).toEqual([5]);
    await receive({ ...day(1), stage: null, status: 'canceled' });
    expect(await shown()).toEqual([1]);
    await receive({ ...day(2), ...never, status: 'awaiting_payment' });
    expect(await shown()).toEqual([2]);
    await receive(day(3));
    expect(await shown()).toEqual([3]);
  });

  it("never shows another company's order on a deal", async () => {
    const ana = await contact();
    const dealId = await deal(ana.id);
    const got = await receive({ saleId: dealId }, id.storeY);
    expect(got).not.toHaveProperty('dealId');
    const r = await inBoth(async (tx) => ({
      sale: await listOrders(tx, master, { dealId }),
      all: await listOrders(tx, master, { companyId: id.y }),
      paid: await getBoard(tx, master, id.x, { status: 'won', payment: 'unpaid' }),
    }));
    expect(r.sale.items).toEqual([]);
    expect(r.all.items[0]?.dealId).toBeNull();
    expect(r.paid.stages[0]?.count).toBe(1);
  });
});

describe('won and not paid', () => {
  const filtered = async (payment: 'unpaid' | 'canceled') => {
    const b = await inX((tx) => getBoard(tx, agent, id.x, { status: 'won', payment }));
    const page = await inX((tx) =>
      listDeals(tx, agent, { stageId: id.stage, status: 'won', payment }),
    );
    expect(b.store).toBe(true);
    expect(page.items.map((d) => d.title).sort()).toEqual(
      b.stages[0]?.items.map((d) => d.title).sort(),
    );
    expect(b.stages[0]?.count).toBe(page.total);
    return page.items.map((d) => d.title).sort();
  };
  const never = { paidAt: null, stage: null };

  it('separates not paid yet from paid and canceled later (24, 25)', async () => {
    const { id: c } = await contact();
    let number = 0;
    const make = async (
      title: string,
      o: Partial<StoreOrder>[],
      over: Partial<typeof deals.$inferInsert> = {},
      sale: Partial<typeof dealSales.$inferInsert> | null = {},
    ) => {
      const saleId = await deal(c, { title, ...over }, sale);
      for (const x of o) await receive({ number: ++number, saleId, ...x });
    };
    await make('u waiting to be sent', []);
    await make('u refused', [], {}, { settledVersion: 1, code: 'invalid' });
    await make('u given up', [], {}, { nextAt: null, code: 'timeout' });
    await make('u expired', [{ ...never, status: 'expired' }]);
    await make('u waiting', [{ ...never, status: 'awaiting_payment' }]);
    await make('u canceled unpaid', [{ ...never, status: 'canceled' }]);
    await make('paid', [{ ...never, status: 'expired' }, {}]);
    await make('paid, canceling', [{ withdrawalAskedAt: '2026-12-22T13:00:00Z' }]);
    await make('paid, order not here yet', [], {}, { state: 'ordered' });
    await make('received', [], { receivedCents: 10 });
    await make('not of the store', [], {}, null);
    await make('open', [], { status: 'open', closedAt: null });
    await make('c canceled', [{ status: 'canceled' }], {}, { state: 'ordered' });
    await make('c received', [{ ...never, status: 'canceled', payment: 'outside' }], {
      receivedCents: 10,
    });
    await make('c refunded', [
      { ...never, status: 'canceled', refund: { state: 'done', cents: 1 } },
    ]);
    await make('c without a date', []);
    const [last] = await asOwner((tx) =>
      tx.select({ id: deals.id }).from(deals).where(eq(deals.title, 'c without a date')),
    );
    await receive({ number: 90, saleId: last?.id as string, paidAt: null });
    await receive({
      number: 90,
      version: 2,
      saleId: last?.id as string,
      ...never,
      status: 'canceled',
    });

    expect(await filtered('unpaid')).toEqual([
      'u canceled unpaid',
      'u expired',
      'u given up',
      'u refused',
      'u waiting',
      'u waiting to be sent',
    ]);
    expect(await filtered('canceled')).toEqual([
      'c canceled',
      'c received',
      'c refunded',
      'c without a date',
    ]);
  });

  it('forgets the orders of the store before, for a sale that began again (21, 24)', async () => {
    const { id: c } = await contact();
    const dealId = await deal(c, { title: 'again' });
    await receive({ saleId: dealId });
    expect(await filtered('unpaid')).toEqual([]);
    await asOwner((tx) => tx.update(dealSales).set({ startedAt: sql`clock_timestamp()` }));
    expect(await filtered('unpaid')).toEqual(['again']);
    expect((await inX((tx) => listOrders(tx, agent, { dealId }))).items).toEqual([]);
  });

  it('a company without a store has no filter (26)', async () => {
    await asOwner((tx) => tx.delete(stores).where(eq(stores.id, id.store)));
    expect((await inX((tx) => getBoard(tx, agent, id.x, {}))).store).toBe(false);
  });
});
