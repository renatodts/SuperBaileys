import type { StoreChange } from '@superbaileys/store/contract';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimSale } from '../src/deal-sales.js';
import { contacts, dealSales, storeContacts, stores } from '../src/schema.js';
import { claimContact } from '../src/store-contacts.js';
import { FEED_PAGE, readChanges } from '../src/store-feed.js';
import { type Fixture, startFixture } from './store-fixture.js';

// 72-store-contacts S4 against Postgres with RLS: what the store reads again, in which order, and that
// nothing is skipped.

let f: Fixture;
let cx = '';
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  cx = await f.contact({ phone: '554899990000' });
});

const read = (after?: string) => readChanges(f.app.db, f.ctx, f.id.store, after);
const keys = (changes: StoreChange[]) => changes.map((c) => [c.type, c.data.id, c.data.version]);
const storeRow = async () =>
  (await f.asOwner((tx) => tx.select().from(stores).where(eq(stores.id, f.id.store))))[0];
/** Holds a transaction open after `fn` until `commit`. */
const openTx = async (fn: Parameters<Fixture['asOwner']>[0]) => {
  let release = () => {};
  const wait = new Promise<void>((r) => {
    release = r;
  });
  let ready = () => {};
  const done = new Promise<void>((r) => {
    ready = r;
  });
  const end = f.asOwner(async (tx) => {
    await fn(tx);
    ready();
    await wait;
  });
  await done;
  return async () => {
    release();
    await end;
  };
};

describe('what is listed (13)', () => {
  it('gives each record as its message, the oldest change first', async () => {
    const d = await f.deal(cx, { discountCents: 100, shippingCents: 0 });
    const { changes, next } = await read();
    const row = await f.row(cx);
    expect(changes).toHaveLength(2);
    const [sale] = changes.filter((c) => c.type === 'sale.won');
    const [person] = changes.filter((c) => c.type === 'contact.changed');
    expect(person).toEqual({
      type: 'contact.changed',
      timestamp: row?.changedAt.toISOString(),
      data: {
        id: cx,
        version: 1,
        name: 'Cx',
        whatsapp: '5548999990000',
        email: null,
        conversationUrl: null,
      },
    });
    const s = await f.asOwner((tx) => tx.select().from(dealSales));
    expect(sale).toMatchObject({
      timestamp: s[0]?.changedAt.toISOString(),
      data: { id: d, version: 1, contact: { id: cx, name: 'Cx' }, discountCents: 100 },
    });
    expect(Object.keys(sale ?? {}).sort()).toEqual(['data', 'timestamp', 'type']);
    expect(changes.map((c) => c.timestamp)).toEqual(changes.map((c) => c.timestamp).sort());
    expect(await read(next)).toEqual({ changes: [], next });
  });

  it('gives one entry for a record that changed many times, at its last change', async () => {
    await f.deal(cx);
    const { next } = await read();
    await f.setContact(cx, { name: 'B' });
    await f.setContact(cx, { name: 'C' });
    const later = await read(next);
    expect(later.changes).toMatchObject([{ data: { id: cx, version: 3, name: 'C' } }]);
    expect(keys((await read()).changes)).toHaveLength(2);
  });

  it('gives a person who bought before sending was on, and never that sale', async () => {
    await f.setStore({ sending: false, sendingSince: null });
    const old = await f.deal(cx);
    await f.setStore({ sending: true, sendingSince: new Date() });
    expect(keys((await read()).changes)).toEqual([['contact.changed', cx, 1]]);
    await f.setDeal(old, { discountCents: 7 });
    await f.setContact(cx, { name: 'New' });
    expect(keys((await read()).changes)).toEqual([['contact.changed', cx, 2]]);
  });

  it('leaves out what was lost or deleted before it left, and tells it afterwards (13, 18)', async () => {
    const d = await f.deal(cx);
    await f.setDeal(d, { status: 'lost' });
    expect((await read()).changes).toEqual([]);
    await f.setDeal(d, { status: 'won' });
    const { next } = await read();
    expect((await f.sale(d))?.triedAt).not.toBeNull();
    await f.asOwner((tx) => tx.execute(sql`delete from deals where id = ${d}`));
    await f.removeContact(cx);
    expect(keys((await read(next)).changes).sort()).toEqual([
      ['contact.deleted', cx, 2],
      ['sale.lost', d, 4],
    ]);
  });

  it('leaves out the store of the address before (4)', async () => {
    await f.deal(cx);
    const { next } = await read();
    await f.setStore({ siteSince: new Date(Date.now() + 1) });
    await new Promise((r) => setTimeout(r, 5));
    expect((await read()).changes).toEqual([]);
    await f.deal(cx);
    expect(keys((await read(next)).changes).map((k) => k[0])).toEqual(
      expect.arrayContaining(['contact.changed', 'sale.won']),
    );
  });

  it('settles nothing: both messages still go (18)', async () => {
    const d = await f.deal(cx);
    await read();
    expect(await f.sale(d)).toMatchObject({ settledVersion: 0 });
    expect(await f.row(cx)).toMatchObject({ settledVersion: 0 });
    const s = (await storeRow()) as NonNullable<Awaited<ReturnType<typeof storeRow>>>;
    const at = { ...s, readKey: 'k' };
    expect(await f.inX((tx) => claimSale(tx, at))).toMatchObject({ dealId: d });
    expect(await f.inX((tx) => claimContact(tx, at))).toMatchObject({ contactId: cx });
  });
});

describe('the point (14, 15)', () => {
  it('is always one that can be given back', async () => {
    expect(await read()).toEqual({ changes: [], next: '0' });
    expect(await read('0')).toEqual({ changes: [], next: '0' });
    expect(await read('')).toEqual({ changes: [], next: '0' });
    await f.setStore({ sending: false });
    await f.deal(cx);
    expect(await read()).toEqual({ changes: [], next: '0' });
    expect(await read('0')).toEqual({ changes: [], next: '0' });
    expect((await storeRow())?.feedReadAt).not.toBeNull();
    await f.setStore({ sending: true });
    expect((await read('0')).changes).toHaveLength(1);
  });

  it('refuses one that is not ours', async () => {
    for (const bad of ['x', '-1', '1.5', '1e3', ' 1', '9'.repeat(16), '1000001']) {
      await expect(read(bad)).rejects.toMatchObject({ status: 400, code: 'invalid_after' });
    }
  });

  it('gives every change once in pages of a hundred', async () => {
    const people = await f.asOwner((tx) =>
      tx
        .insert(contacts)
        .values(
          Array.from({ length: 130 }, (_, n) => ({
            agencyId: f.id.agency,
            companyId: f.id.x,
            name: `P${n}`,
          })),
        )
        .returning({ id: contacts.id }),
    );
    for (const p of people) await f.deal(p.id);
    const seen: string[] = [];
    let after: string | undefined;
    const sizes: number[] = [];
    for (;;) {
      const page = await read(after);
      after = page.next;
      sizes.push(page.changes.length);
      if (page.changes.length === 0) break;
      seen.push(...page.changes.map((c) => c.data.id));
    }
    expect(sizes).toEqual([FEED_PAGE, FEED_PAGE, 60, 0]);
    expect(new Set(seen).size).toBe(260);
  });

  it('never passes a change that was still being saved, nor waits for it (14)', async () => {
    const early = await f.contact({ name: 'Early' });
    await f.deal(early);
    await f.deal(cx);
    const start = (await read()).next;
    const commit = await openTx((tx) =>
      tx.update(contacts).set({ name: 'Slow' }).where(eq(contacts.id, early)),
    );
    await f.setContact(cx, { name: 'Fast' });
    const first = await read(start);
    expect(keys(first.changes)).toEqual([['contact.changed', cx, 2]]);
    await commit();
    const second = await read(first.next);
    expect(second.changes).toMatchObject([{ data: { id: early, name: 'Slow' } }]);
  });

  it('waits with a contact somebody is changing for the first time (8, 14)', async () => {
    const commit = await openTx((tx) =>
      tx.update(contacts).set({ name: 'Newest' }).where(eq(contacts.id, cx)),
    );
    await f.deal(cx);
    const first = await read();
    // its sale has the person inside, so it waits too
    expect(first.changes).toEqual([]);
    await commit();
    const { changes } = await read(first.next);
    expect(changes).toHaveLength(2);
    expect(JSON.stringify(changes)).not.toContain('"Cx"');
  });

  it('gives two readings at once a right page each', async () => {
    for (let n = 0; n < 5; n++) await f.deal(await f.contact({ name: `P${n}` }));
    const pages = await Promise.all([read(), read(), read()]);
    for (const p of pages) {
      expect(new Set(p.changes.map((c) => c.data.id)).size).toBe(10);
      expect(p.next).toBe('10');
    }
  });

  it('lists everything again above a point from before a restored backup (15)', async () => {
    await f.deal(cx);
    await read();
    const id = (await f.row(cx))?.messageId;
    const again = await read('5000');
    // a new version is a new message
    expect((await f.row(cx))?.messageId).not.toBe(id);
    expect(again.changes).toHaveLength(2);
    expect(Number(again.next)).toBe(5002);
    expect(again.changes.find((c) => c.type === 'contact.changed')?.data.version).toBe(100_001);
    expect(again.changes.find((c) => c.type === 'sale.won')?.data.version).toBe(1);
    expect(await read(again.next)).toEqual({ changes: [], next: '5002' });
  });
});

it('keeps the shape of what it gave, so the same data makes no new version', async () => {
  await f.deal(cx);
  await read();
  await f.setContact(cx, { name: 'Cx', updatedAt: new Date() });
  const [r] = await f.asOwner((tx) => tx.select().from(storeContacts));
  expect(r?.version).toBe(1);
});
