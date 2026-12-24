import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { customerName } from '../src/contact-names.js';
import { claimSale, holdStore, retryStoreSales, storesToSend } from '../src/deal-sales.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import { contacts, storeContacts, storeOrders, stores } from '../src/schema.js';
import {
  type ContactTicket,
  claimContact,
  contactsOfStore,
  failContact,
  holdContacts,
  releaseContacts,
  settleContact,
} from '../src/store-contacts.js';
import { linkOrder } from '../src/store-orders.js';
import {
  endSending,
  type StoreToRead,
  startSending,
  updateStore,
  updateStoreRules,
} from '../src/stores.js';
import { withTenant } from '../src/tenant.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

// 72-store-contacts against Postgres with RLS: who is told to the store, what makes a version, and how one
// is taken, sent and settled.

let f: Fixture;
let cx = '';
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  cx = await f.contact({ phone: '554899990000', customFields: { mail: 'cx@example.com' } });
});

const store = async (): Promise<StoreToRead> => {
  const [s] = await f.asOwner((tx) => tx.select().from(stores).where(eq(stores.id, f.id.store)));
  if (!s) throw new Error('no store');
  return {
    id: s.id,
    workspaceId: s.workspaceId,
    revision: s.revision,
    baseUrl: s.baseUrl,
    readKey: '',
    currency: 'BRL',
  };
};
const claim = async () => {
  const s = await store();
  return f.inX((tx) => claimContact(tx, s));
};
const taken = async (): Promise<ContactTicket> => {
  const t = await claim();
  if (!t || t === 'busy') throw new Error(`no contact: ${t}`);
  return t;
};
/** Sends everything due; what was sent. */
const sendAll = async () => {
  const sent: ContactTicket['event'][] = [];
  for (let t = await claim(); t; t = await claim()) {
    if (t === 'busy') throw new Error('busy');
    const ticket = t;
    await f.inX((tx) => settleContact(tx, ticket));
    sent.push(t.event);
  }
  return sent;
};
const page = () => f.inX((tx) => contactsOfStore(tx, f.id.store));
const due = () =>
  f.asOwner((tx) => tx.update(storeContacts).set({ nextAt: sql`now() - interval '1 second'` }));

describe('who is told (S1)', () => {
  it('is whoever has a won deal with a product, or an order (1)', async () => {
    await f.deal(cx);
    await f.order();
    const buyer = (await f.asOwner((tx) => tx.select().from(storeOrders)))[0]?.contactId as string;
    expect(buyer).toBe(cx);
    await f.order({
      number: 7,
      customer: { name: 'New', whatsapp: '5548988880000', email: null },
    });
    const sent = await sendAll();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({
      type: 'contact.changed',
      data: {
        id: cx,
        version: 1,
        name: 'Cx',
        whatsapp: '5548999990000',
        email: 'cx@example.com',
        conversationUrl: null,
      },
    });
    expect(sent[1]).toMatchObject({ data: { name: 'New', version: 1 } });
    expect(await page()).toMatchObject({ told: 2, waiting: 0 });
  });

  it('is nobody else (2)', async () => {
    await f.deal(cx, { status: 'open', closedAt: null });
    await f.deal(cx, { status: 'lost' });
    await f.deal(cx, {}, null);
    await f.setContact(cx, { name: 'Other' });
    expect(await f.row(cx)).toBeUndefined();
    expect(await storesToSend(f.app.db)).toEqual([]);
  });

  it('is told once sending is on, also who bought while it was off, and never old sales (3)', async () => {
    await f.setStore({ sending: false, sendingSince: null });
    const old = await f.deal(cx);
    await f.setContact(cx, { name: 'Renamed while off' });
    expect(await storesToSend(f.app.db)).toEqual([]);
    expect(await claim()).toBeNull();
    expect(await page()).toMatchObject({ told: 0, waiting: 1 });
    const s = { ...(await store()), readKey: 'k' };
    await f.inX((tx) => startSending(tx, f.admin, s, { name: 'Example', limits: LIMITS }));
    expect(await storesToSend(f.app.db)).toHaveLength(1);
    expect(await sendAll()).toMatchObject([{ data: { name: 'Renamed while off' } }]);
    // the deal won before is no sale of the store, even when it changes
    await f.setDeal(old, { discountCents: 5 });
    await f.setContact(cx, { name: 'Again' });
    expect(await sendAll()).toHaveLength(1);
  });

  it('forgets who stopped fitting before anything left (1)', async () => {
    await f.setStore({ sending: false });
    const d = await f.deal(cx);
    await f.setDeal(d, { status: 'lost' });
    await f.setStore({ sending: true, sendingSince: new Date() });
    expect(await storesToSend(f.app.db)).toEqual([]);
    expect(await claim()).toBeNull();
    expect(await page()).toMatchObject({ told: 0, waiting: 0 });
    // won again, it counts again
    await f.setDeal(d, { status: 'won' });
    expect(await sendAll()).toHaveLength(1);
  });

  it('tells only the second contact of an order that moved before anything left (1)', async () => {
    await f.setStore({ sending: false });
    const other = await f.contact({ name: 'Second' });
    await f.order();
    const [r] = await f.asOwner((tx) => tx.select().from(storeOrders));
    expect(r?.contactId).toBe(cx);
    await f.inX((tx) => linkOrder(tx, f.admin, r?.id as string, other));
    await f.setStore({ sending: true });
    expect(await sendAll()).toMatchObject([{ data: { id: other } }]);
  });

  it('keeps who was told current after the deal is lost (5)', async () => {
    const d = await f.deal(cx);
    await sendAll();
    await f.setDeal(d, { status: 'lost' });
    await f.setContact(cx, { name: 'Later' });
    expect(await sendAll()).toMatchObject([{ data: { version: 2, name: 'Later' } }]);
  });

  it('counts only what was bought in the store of this address (4)', async () => {
    await f.deal(cx);
    await sendAll();
    await f.setStore({ siteSince: new Date(Date.now() + 1) });
    await new Promise((r) => setTimeout(r, 5));
    await f.setContact(cx, { name: 'Not for the new one' });
    expect(await sendAll()).toEqual([]);
    expect(await page()).toMatchObject({ told: 0, waiting: 0 });
    // a purchase in the new one starts over, above the version there was
    await f.deal(cx);
    expect(await page()).toMatchObject({ told: 0, waiting: 1 });
    expect(await sendAll()).toMatchObject([{ data: { version: 2 } }]);
  });

  it('makes a version of a name, phone or chosen e-mail, and of nothing else (5)', async () => {
    await f.deal(cx);
    const version = async () => (await f.row(cx))?.version;
    await f.setContact(cx, { updatedAt: new Date() });
    await f.setContact(cx, { customFields: { mail: 'cx@example.com', work: 'w@example.com' } });
    expect(await version()).toBe(1);
    await f.setContact(cx, { name: 'B' });
    await f.setContact(cx, { phone: '5511988887777' });
    await f.setContact(cx, { customFields: { mail: 'new@example.com', work: 'w@example.com' } });
    expect(await version()).toBe(4);
    await f.inX((tx) => updateStoreRules(tx, f.admin, f.id.store, { emailField: 'work' }));
    expect(await version()).toBe(5);
    expect(await sendAll()).toMatchObject([{ data: { version: 5, email: 'w@example.com' } }]);
    const none = await f.contact();
    await f.deal(none);
    await f.inX((tx) => updateStoreRules(tx, f.admin, f.id.store, { emailField: null }));
    expect([await version(), (await f.row(none))?.version]).toEqual([6, 1]);
  });

  it('gives the name a customer may see, like `customerName` (6)', async () => {
    const cases = [
      { name: 'Typed', savedName: 'Private', pushName: 'Push' },
      { name: 'Private', savedName: 'Private', pushName: 'Push' },
      { name: 'Private', savedName: 'Private', pushName: null },
      { name: null, savedName: null, pushName: 'Push' },
      { name: 'Same', savedName: '', pushName: 'Push' },
    ];
    for (const c of cases) {
      const who = await f.contact(c);
      await f.deal(who);
      expect((await taken()).event.data).toMatchObject({ id: who, name: customerName(c) });
    }
  });

  it('sends the same person alone and inside the sale (6)', async () => {
    await f.setContact(cx, { phone: null, jid: '554899990000@s.whatsapp.net', customFields: {} });
    await f.deal(cx);
    const s = await store();
    const sale = await f.inX((tx) => claimSale(tx, s));
    const { version, ...data } = (await taken()).event.data;
    expect(version).toBe(1);
    expect(sale?.event).toMatchObject({ data: { contact: data } });
    expect(data).toEqual({
      id: cx,
      name: 'Cx',
      whatsapp: '5548999990000',
      email: null,
      conversationUrl: null,
    });
  });

  it('hears of an order once, whatever it repeats (7)', async () => {
    await f.order();
    await f.order();
    await f.order({ version: 2, stage: 'sent' });
    expect((await f.row(cx))?.version).toBe(1);
    await sendAll();
    await f.order({ version: 3, stage: 'delivered' });
    expect(await claim()).toBeNull();
  });
});

const LIMITS = { maxItems: 5, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 };

describe('changes at the same time (8)', () => {
  it('waits for one being saved when the contact is taken', async () => {
    let release = () => {};
    const open = new Promise<void>((r) => {
      release = r;
    });
    let changed = () => {};
    const written = new Promise<void>((r) => {
      changed = r;
    });
    const rename = f.asOwner(async (tx) => {
      await tx.update(contacts).set({ name: 'Newest' }).where(eq(contacts.id, cx));
      changed();
      await open;
    });
    await written;
    await f.deal(cx);
    expect(await claim()).toBe('busy');
    release();
    await rename;
    await due();
    expect((await taken()).event.data).toMatchObject({ name: 'Newest' });
  });

  it('tells an e-mail saved while another field is being chosen', async () => {
    await f.deal(cx);
    await sendAll();
    let saved: Promise<unknown> = Promise.resolve();
    await f.inX(async (tx) => {
      await updateStoreRules(tx, f.admin, f.id.store, { emailField: 'work' });
      saved = f.setContact(cx, { customFields: { work: 'new@example.com' } });
      // long enough for it to reach its commit
      await new Promise((r) => setTimeout(r, 100));
    });
    await saved;
    const sent = await sendAll();
    expect(sent.at(-1)).toMatchObject({ data: { email: 'new@example.com' } });
  });

  it('writes nothing when the change is undone', async () => {
    await f.deal(cx);
    await expect(
      f.asOwner(async (tx) => {
        await tx.update(contacts).set({ name: 'Undone' }).where(eq(contacts.id, cx));
        throw new Error('undo');
      }),
    ).rejects.toThrow('undo');
    expect((await f.row(cx))?.version).toBe(1);
  });

  it('keeps a newer version when an older one is settled', async () => {
    await f.deal(cx);
    const t = await taken();
    await f.setContact(cx, { name: 'Newer' });
    await f.inX((tx) => settleContact(tx, t));
    expect(await sendAll()).toMatchObject([{ data: { version: 2, name: 'Newer' } }]);
  });
});

describe('joined and deleted (S2)', () => {
  it('tells both sides of a merge (9)', async () => {
    await f.deal(cx);
    await sendAll();
    const kept = await f.contact({ name: 'Kept' });
    await f.merge(kept, cx);
    const sent = await sendAll();
    expect(sent).toHaveLength(2);
    expect(sent).toContainEqual({ type: 'contact.deleted', data: { id: cx, version: 2 } });
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: 'contact.changed',
        data: expect.objectContaining({ id: kept }),
      }),
    );
  });

  it('keeps the person whose deal was lost, also when joined while sending is off (9)', async () => {
    const d = await f.deal(cx);
    await sendAll();
    await f.setDeal(d, { status: 'lost' });
    await f.setStore({ sending: false });
    const kept = await f.contact({ name: 'Kept' });
    await f.merge(kept, cx);
    await f.setStore({ sending: true });
    const sent = await sendAll();
    expect(sent.map((e) => [e.type, e.data.id]).sort()).toEqual([
      ['contact.changed', kept],
      ['contact.deleted', cx],
    ]);
  });

  it('tells a deletion with a greater version, and nothing of who never left (10)', async () => {
    const d = await f.deal(cx);
    await sendAll();
    await f.asOwner((tx) => tx.execute(sql`delete from deals where id = ${d}`));
    await f.removeContact(cx);
    expect(await sendAll()).toEqual([{ type: 'contact.deleted', data: { id: cx, version: 2 } }]);
    const quiet = await f.contact();
    const q = await f.deal(quiet);
    await f.asOwner((tx) => tx.execute(sql`delete from deals where id = ${q}`));
    await f.removeContact(quiet);
    expect(await sendAll()).toEqual([]);
    expect(await page()).toMatchObject({ told: 0, waiting: 0 });
  });

  it('counts a contact that left only inside a sale as known (10a)', async () => {
    const d = await f.deal(cx);
    const s = await store();
    expect(await f.inX((tx) => claimSale(tx, s))).toMatchObject({ dealId: d });
    await f.asOwner((tx) => tx.execute(sql`delete from deals where id = ${d}`));
    await f.removeContact(cx);
    expect(await sendAll()).toMatchObject([{ type: 'contact.deleted' }]);
  });

  it('holds a sale back while its contact cannot be marked (10a)', async () => {
    await f.deal(cx);
    const s = await store();
    await f.asOwner(async (tx) => {
      await tx.select().from(storeContacts).where(eq(storeContacts.contactId, cx)).for('update');
      expect(await f.inX((other) => claimSale(other, s))).toBeNull();
    });
    expect(await f.inX((tx) => claimSale(tx, s))).not.toBeNull();
  });
});

describe('sending (S3)', () => {
  it('takes one contact once, and again after the lease', async () => {
    await f.deal(cx);
    const first = await taken();
    expect(await claim()).toBeNull();
    await due();
    expect((await taken()).messageId).toBe(first.messageId);
  });

  it('repeats a failure later, stops after three days, and "Try again" brings it back (11)', async () => {
    await f.deal(cx);
    const t = await taken();
    await f.inX((tx) => failContact(tx, t, { refused: false, code: 'busy' }));
    expect(await f.row(cx)).toMatchObject({ attempts: 1, code: 'busy', settledVersion: 0 });
    expect(await claim()).toBeNull();
    await f.asOwner((tx) =>
      tx.update(storeContacts).set({ failingSince: sql`now() - interval '4 days'` }),
    );
    await f.inX((tx) => failContact(tx, t, { refused: false, code: 'busy' }));
    expect(await page()).toMatchObject({ waiting: 0, givenUp: 1 });
    await f.inX((tx) => retryStoreSales(tx, f.admin, f.id.store));
    expect(await page()).toMatchObject({ waiting: 1, givenUp: 0 });
    expect(await sendAll()).toHaveLength(1);
  });

  it('never repeats a refused version, and names who it was (11, 12)', async () => {
    await f.deal(cx);
    const t = await taken();
    await f.inX((tx) => failContact(tx, t, { refused: true, code: 'invalid', field: 'data.name' }));
    expect(await claim()).toBeNull();
    expect(await page()).toMatchObject({
      told: 0,
      refused: 1,
      refusedContacts: [{ id: cx, name: 'Cx' }],
    });
    await f.setContact(cx, { name: 'Right' });
    expect(await page()).toMatchObject({ told: 0, refused: 0, waiting: 1 });
    expect(await sendAll()).toHaveLength(1);
    expect(await page()).toMatchObject({ refused: 0, told: 1 });
  });

  it('lets the contacts wait alone, and with the whole store (11)', async () => {
    await f.deal(cx);
    const s = await store();
    await f.inX((tx) => holdContacts(tx, s, 'rate_limited'));
    expect(await claim()).toBeNull();
    expect((await page()).hold).toMatchObject({ code: 'rate_limited' });
    // the sale of the same deal still goes
    expect(await storesToSend(f.app.db)).toHaveLength(1);
    expect(await f.inX((tx) => claimSale(tx, s))).not.toBeNull();
    expect(await storesToSend(f.app.db)).toEqual([]);
    await f.inX((tx) => releaseContacts(tx, s.id));
    expect(await storesToSend(f.app.db)).toHaveLength(1);
    await f.inX((tx) => holdStore(tx, s, 'unauthorized'));
    expect(await storesToSend(f.app.db)).toEqual([]);
    expect(await f.row(cx)).toMatchObject({ failingSince: null, code: null });
  });

  it('gives nothing once the store or the sending is off (3)', async () => {
    await f.deal(cx);
    const s = await store();
    await f.inX((tx) => endSending(tx, f.admin, f.id.store));
    expect(await f.inX((tx) => claimContact(tx, s))).toBeNull();
    expect(await page()).toMatchObject({ waiting: 1 });
  });

  it('sends nothing to another address with the data of the one before (4)', async () => {
    await f.deal(cx);
    await f.inX((tx) =>
      updateStore(tx, f.admin, { cipher, simHosts: [] }, f.id.store, {
        baseUrl: 'https://other.example/api',
        secrets: { readKey: 'store-read-key-0002' },
      }),
    );
    await f.setStore({ active: true, sending: true });
    expect(await claim()).toBeNull();
  });
});

it('keeps each workspace to itself', async () => {
  await f.deal(cx);
  const gaps = await findRlsGaps(f.owner.sql);
  expect(gaps).toEqual([]);
  const other = { ...f.ctx, workspaceIds: [f.id.y] };
  expect(await withTenant(f.app.db, other, (tx) => tx.select().from(storeContacts))).toEqual([]);
});
