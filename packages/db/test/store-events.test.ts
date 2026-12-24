import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { claimSale, failSale, holdStore, retryStoreSales } from '../src/deal-sales.js';
import { storeEvents, stores } from '../src/schema.js';
import { claimContact, failContact, holdContacts } from '../src/store-contacts.js';
import {
  cleanField,
  listStoreEvents,
  noteReceived,
  noteSent,
  noteStranger,
  purgeStoreEvents,
  retryStoreEvent,
  type StoreEventInput,
  writeEvent,
} from '../src/store-events.js';
import { type Fixture, startFixture } from './store-fixture.js';

// 73-store-check S2 and S3 against Postgres with RLS: one row for each message (9-13), who reads them
// and what can be tried again (14, 15).

let f: Fixture;
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.asOwner((tx) => tx.execute(sql`truncate store_events`));
});

const of = () => ({ workspaceId: f.id.x, storeId: f.id.store });
const store = () => ({
  id: f.id.store,
  workspaceId: f.id.x,
  revision: 1,
  baseUrl: 'https://store.example/api',
  readKey: null,
  currency: 'BRL' as const,
});
const list = (q: Parameters<typeof listStoreEvents>[3] = {}, a: AiActor = f.admin) =>
  f.inX((tx) => listStoreEvents(tx, a, f.id.x, q));
const items = async (q = {}) => (await list(q)).items;
const write = (e: Partial<StoreEventInput>) =>
  f.inX((tx) =>
    writeEvent(tx, of(), {
      direction: 'out',
      key: randomUUID(),
      type: 'sale.won',
      result: 'done',
      ...e,
    }),
  );
const retry = (id: string, a: AiActor = f.admin) => f.inX((tx) => retryStoreEvent(tx, a, id));
const claim = async () => {
  const t = await f.inX((tx) => claimSale(tx, store()));
  if (!t) throw new Error('nothing due');
  return t;
};
const sent = (t: Awaited<ReturnType<typeof claim>>) => ({
  type: t.event.type,
  recordId: t.dealId,
  version: t.version,
  messageId: t.messageId,
});
const failOnce = async (code = 'timeout') => {
  const t = await claim();
  await f.inX(async (tx) => {
    await failSale(tx, t, { refused: false, code });
    await noteSent(tx, of(), sent(t), { ok: false, refused: false, code });
  });
  return t;
};

describe('one row for each message', () => {
  it('counts its attempts and keeps the last result, which ends when it is done (9)', async () => {
    const m = { type: 'sale.won' as const, recordId: randomUUID(), version: 3, messageId: 'm' };
    const note = (r: Parameters<typeof noteSent>[3]) => f.inX((tx) => noteSent(tx, of(), m, r));
    await note({ ok: false, refused: false, code: 'timeout' });
    await note({ ok: false, refused: false, code: 'busy' });
    expect(await items()).toMatchObject([
      { result: 'failed', code: 'busy', count: 2, version: 3, type: 'sale.won' },
    ]);
    await note({ ok: true, applied: true });
    const [done] = await items();
    expect(done).toMatchObject({ result: 'done', code: null, count: 3, now: null });
    await note({ ok: false, refused: false, code: 'timeout' });
    expect((await items())[0]).toEqual(done);
    await f.inX((tx) =>
      noteSent(tx, of(), { ...m, version: 4, messageId: 'n' }, { ok: true, applied: false }),
    );
    expect((await items()).map((e) => [e.version, e.result])).toEqual([
      [4, 'known'],
      [3, 'done'],
    ]);
  });

  it('keeps the place of a problem, and no text of the store (10)', async () => {
    expect(cleanField('data.items.0.variantId')).toBe('data.items.0.variantId');
    for (const bad of ['Bia', 'data.items.12345', 'a b', 'a@b.c', '5511999990000', 'a..b', '']) {
      expect(cleanField(bad)).toBe(bad === 'Bia' ? 'Bia' : null);
    }
    expect(cleanField(null)).toBeNull();
    expect(cleanField('a'.repeat(101))).toBeNull();
    await write({ result: 'refused', code: 'invalid', field: 'phone 5511999990000' });
    expect((await items())[0]?.field).toBeNull();
  });

  it('has a message of the store once, and counts strangers by reason and hour (11)', async () => {
    const got = (id: string, result: 'done' | 'known' | 'failed') =>
      f.inX((tx) => noteReceived(tx, of(), id, { result, number: 7, version: 2 }));
    await got('evt_bia@example.com', 'failed');
    const heard = async () =>
      (await f.asOwner((tx) => tx.select().from(stores).where(eq(stores.id, f.id.store))))[0]
        ?.heardAt;
    expect(await heard()).toBeNull();
    await got('evt_bia@example.com', 'done');
    await got('evt_bia@example.com', 'known');
    expect(await heard()).not.toBeNull();
    expect(await items()).toMatchObject([
      { direction: 'in', type: 'order.changed', number: 7, result: 'done', count: 2, record: null },
    ]);
    const rows = await f.asOwner((tx) => tx.select().from(storeEvents));
    expect(JSON.stringify(rows)).not.toContain('bia');
    for (let i = 0; i < 5; i++) {
      await f.inX((tx) => noteStranger(tx, of(), 'message.refused', 'bad_signature'));
    }
    await f.inX((tx) => noteStranger(tx, of(), 'changes.refused', 'bad_key'));
    const strangers = (await items({ failed: true })).map((e) => [e.type, e.code]);
    expect(new Set(strangers.map(String))).toEqual(
      new Set(['message.refused,bad_signature', 'changes.refused,bad_key']),
    );
    expect(strangers.length).toBeLessThanOrEqual(3);
  });

  it('says of each message that was due why it did not go when the store failed (9)', async () => {
    const c = await f.contact({ phone: '5511999990000' });
    const deal = await f.deal(c);
    const later = await f.deal(await f.contact());
    await f.asOwner((tx) =>
      tx.execute(sql`update deal_sales set next_at = now() + interval '1 hour'
        where deal_id = ${later}::uuid`),
    );
    await f.inX((tx) => holdStore(tx, store(), 'unreachable'));
    const list1 = await items();
    expect(list1.filter((e) => e.type === 'sale.won')).toMatchObject([
      { record: { kind: 'deal', id: deal }, code: 'unreachable', now: 'waiting', canRetry: true },
    ]);
    expect(list1.filter((e) => e.type === 'contact.changed').map((e) => e.record?.id)).toContain(c);
    // it waits for the store, not only for itself
    expect(Date.parse(list1[0]?.nextAt as string)).toBeGreaterThan(Date.now() + 30_000);
    await f.inX((tx) => holdStore(tx, store(), 'timeout'));
    expect((await items()).find((e) => e.record?.id === deal)).toMatchObject({
      code: 'timeout',
      count: 2,
    });
  });

  it('says it of the contacts alone when only they wait (9)', async () => {
    await f.deal(await f.contact());
    await f.inX((tx) => holdContacts(tx, store(), 'rate_limited'));
    expect((await items()).map((e) => [e.type, e.code])).toEqual([
      ['contact.changed', 'rate_limited'],
    ]);
  });

  it('is deleted 30 days after its last attempt, and not shown past them (13)', async () => {
    await write({ key: 'old' });
    await write({ key: 'new' });
    const age = (key: string, days: number) =>
      f.asOwner((tx) =>
        tx.execute(sql`update store_events set at = now() - ${days} * interval '1 day'
          where key = ${key}`),
      );
    await age('old', 31);
    await age('new', 29);
    expect(await items()).toHaveLength(1);
    expect(await purgeStoreEvents(f.app.db)).toBe(1);
    const left = await f.asOwner((tx) => tx.select().from(storeEvents));
    expect(left.map((e) => e.key)).toEqual(['new']);
  });
});

describe('the page', () => {
  it('goes by the newest, a page at a time, without losing or repeating one (14)', async () => {
    for (let i = 0; i < 7; i++) await write({ key: `k${i}`, result: i % 2 ? 'failed' : 'done' });
    // two at the same instant are told apart by id
    await f.asOwner((tx) =>
      tx.execute(sql`update store_events set at = (select max(at) from store_events)
        where key in ('k3', 'k4', 'k5')`),
    );
    const all = (await items()).map((e) => e.id);
    expect(all).toHaveLength(7);
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await list({ limit: 2, cursor });
      paged.push(...p.items.map((e) => e.id));
      cursor = p.nextCursor ?? undefined;
    } while (cursor);
    expect(paged).toEqual(all);
    expect((await items({ failed: true })).every((e) => e.result === 'failed')).toBe(true);
    expect(await items({ failed: true })).toHaveLength(3);
    for (const bad of ['x', Buffer.from('2026-13-45 99:00:00+00_x').toString('base64url')]) {
      await expect(list({ cursor: bad })).rejects.toMatchObject({ status: 400 });
    }
  });

  it('is of the admins of the workspace alone (14)', async () => {
    await write({ result: 'failed', code: 'timeout' });
    const [e] = await items();
    const as = (roleIn: AiActor['roleIn']) => ({ ...f.admin, roleIn });
    const agent = as((c) => (c === f.id.x ? 'agent' : null));
    const stranger = as((c) => (c === f.id.y ? 'admin' : null));
    await expect(list({}, agent)).rejects.toMatchObject({ status: 403 });
    await expect(list({}, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(retry(e?.id as string, agent)).rejects.toMatchObject({ status: 403 });
    await expect(retry(e?.id as string, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(retry(randomUUID())).rejects.toMatchObject({ status: 404 });
  });

  it('opens what still exists (14)', async () => {
    const c = await f.contact();
    await write({ type: 'contact.changed', recordId: c });
    await write({ type: 'contact.changed', recordId: randomUUID() });
    expect((await items()).map((e) => e.record?.exists)).toEqual([false, true]);
  });
});

describe('"Try again" (15)', () => {
  const event = async (dealId: string) => {
    const e = (await items()).find((x) => x.record?.id === dealId);
    if (!e) throw new Error('no event');
    return e;
  };

  it('makes that one due now, and ends the wait of the store', async () => {
    const deal = await f.deal(await f.contact());
    await failOnce();
    await f.inX((tx) => holdStore(tx, store(), 'timeout'));
    await retry((await event(deal)).id);
    expect(await f.sale(deal)).toMatchObject({ attempts: 0, code: null });
    expect((await claim()).dealId).toBe(deal);
    const [s] = await f.asOwner((tx) => tx.select().from(stores).where(eq(stores.id, f.id.store)));
    expect(s?.holdUntil).toBeNull();
  });

  it('works on one that was given up, also of a contact', async () => {
    const c = await f.contact();
    const deal = await f.deal(c);
    await failOnce();
    const t = await f.inX((tx) => claimContact(tx, store()));
    if (!t || t === 'busy') throw new Error('no contact');
    await f.inX(async (tx) => {
      await failContact(tx, t, { refused: false, code: 'busy' });
      const m = { type: t.event.type, recordId: c, version: t.version, messageId: t.messageId };
      await noteSent(tx, of(), m, { ok: false, refused: false, code: 'busy' });
    });
    await f.asOwner(async (tx) => {
      await tx.execute(sql`update deal_sales set next_at = null`);
      await tx.execute(sql`update store_contacts set next_at = null`);
    });
    expect(await event(deal)).toMatchObject({ now: 'given_up', nextAt: null, canRetry: true });
    await retry((await event(deal)).id);
    await retry((await event(c)).id);
    expect((await f.sale(deal))?.nextAt).not.toBeNull();
    expect((await f.row(c))?.nextAt).not.toBeNull();
  });

  it('is refused for one that a newer version replaced, or that is done or refused', async () => {
    const deal = await f.deal(await f.contact());
    await failOnce();
    const e = await event(deal);
    await f.setDeal(deal, { status: 'lost' });
    expect(await event(deal)).toMatchObject({ id: e.id, now: 'replaced', canRetry: false });
    await expect(retry(e.id)).rejects.toMatchObject({ status: 409, code: 'cannot_retry' });
    for (const result of ['done', 'refused'] as const) {
      await write({ key: result, recordId: deal, result });
      const [last] = await items();
      expect(last).toMatchObject({ result, now: null, canRetry: false });
      await expect(retry(last?.id as string)).rejects.toMatchObject({ code: 'cannot_retry' });
    }
  });

  it('needs sending on, and leaves the other workspace alone', async () => {
    const deal = await f.deal(await f.contact());
    await failOnce();
    const e = await event(deal);
    await f.setStore({ sending: false });
    expect(await event(deal)).toMatchObject({ now: 'off', canRetry: false });
    await expect(retry(e.id)).rejects.toMatchObject({ status: 409, code: 'store_off' });
    await f.setStore({ sending: true });
    await f.inX((tx) => retryStoreSales(tx, f.admin, f.id.store));
    expect((await event(deal)).canRetry).toBe(true);
  });
});
