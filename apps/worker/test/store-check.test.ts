import { randomBytes } from 'node:crypto';
import {
  askTeam,
  checkStatus,
  claimTeam,
  createDb,
  createSecretCipher,
  createStore,
  type DbHandle,
  deleteContact,
  listStoreEvents,
  requestOrdersCheck,
  STORE_CIPHER_INFO,
  schema,
  storeToTest,
  turnStoreOff,
  turnStoreOn,
  updateStore,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { hintStoreCheck, type RealtimeEvent, STORE_CHECK_QUEUE } from '@superbaileys/shared';
import { SIM_READ_KEY, type SimStore, startSimStore } from '@superbaileys/store/sim';
import { Queue, UnrecoverableError, type Worker } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  processStoreCheck,
  type StoreCheckOptions,
  startStoreCheckWorker,
} from '../src/store-check.js';

// 73-store-check S1, from the simulated store to the database.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let sim: SimStore;
let other: SimStore;
let worker: Worker | undefined;
const id = { x: '', store: '' };
const seen: RealtimeEvent[] = [];
const errors: unknown[] = [];
const options: StoreCheckOptions = {
  redis,
  prefix,
  cipher,
  realtime: async (e) => {
    seen.push(e);
  },
  store: { mode: 'test', simHosts: ['127.0.0.1'], timeoutMs: 1000 },
  onError: (_id, err) => errors.push(err),
};
const admin = {
  id: '',
  name: 'Ana',
  roleIn: () => 'admin' as const,
};
const o = { cipher, simHosts: ['127.0.0.1'] };
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const sweep = (over: Partial<StoreCheckOptions> = {}) =>
  processStoreCheck(app.db, { type: 'store.check' }, { ...options, ...over });
const store = async () => {
  const [s] = await asOwner((tx) => tx.select().from(schema.stores));
  if (!s) throw new Error('no store');
  return s;
};
const setStore = (set: Partial<typeof schema.stores.$inferInsert>) =>
  asOwner((tx) => tx.update(schema.stores).set(set));
const due = () => setStore({ ordersDueAt: new Date(0) });
const orders = () =>
  asOwner((tx) => tx.select().from(schema.storeOrders).orderBy(schema.storeOrders.number));
const people = () => asOwner((tx) => tx.select().from(schema.contacts));
const status = () => inX((tx) => checkStatus(tx, id.store));
const events = async () => (await inX((tx) => listStoreEvents(tx, admin, id.x))).items;
const turnOn = async () => {
  const read = await inX((tx) => storeToTest(tx, admin, cipher, id.store));
  await inX((tx) => turnStoreOn(tx, admin, read, 'Loja', sim.state.info.limits));
};
/** Orders of different buyers. */
const site = (number: number, over: object = {}) =>
  sim.order({
    number,
    createdAt: `2026-12-01T10:00:${String(number % 60).padStart(2, '0')}Z`,
    customer: { name: `B${number}`, whatsapp: `55119${80000000 + number}`, email: null },
    ...over,
  });

beforeAll(async () => {
  [sim, other] = await Promise.all([startSimStore(), startSimStore()]);
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 8 });
  await asOwner(async (tx) => {
    const [x] = await tx.insert(schema.workspaces).values({ name: 'X' }).returning();
    const [ana] = await tx
      .insert(schema.users)
      .values({ name: 'Ana', email: 'ana@x.com', passwordHash: 'x' })
      .returning();
    Object.assign(id, { x: x?.id });
    Object.assign(admin, { id: ana?.id });
  });
});
afterAll(async () => {
  await worker?.close();
  const q = new Queue(STORE_CHECK_QUEUE, { connection: redis, prefix });
  await q.obliterate({ force: true });
  await q.close();
  redis.disconnect();
  await Promise.all([sim.close(), other.close()]);
  await app.close();
  await owner.close();
  await tdb.drop();
});
beforeEach(async () => {
  sim.reset();
  other.reset();
  seen.length = 0;
  errors.length = 0;
  await asOwner(async (tx) => {
    await tx.execute(sql`truncate stores, store_orders, store_events, store_contacts cascade`);
    await tx.delete(schema.contacts);
  });
  const secrets = { readKey: SIM_READ_KEY };
  const s = await inX((tx) => createStore(tx, admin, o, id.x, { baseUrl: sim.baseUrl, secrets }));
  id.store = s.id;
  await turnOn();
});

describe('the check', () => {
  it('reads the team when it is turned on, every hour, and when it says so (122: 10, 15)', async () => {
    const names = async () => {
      const r = await asOwner((tx) => tx.select().from(schema.storePanelUsers));
      return r.map((p) => p.name).sort();
    };
    const asked = () => sim.requests.filter((p) => p.endsWith('/team')).length;
    const teamDue = () => asOwner((tx) => tx.update(schema.stores).set({ teamDueAt: new Date(0) }));
    // a store that does not answer it well fails nothing, and is asked again in an hour
    sim.state.team = null;
    expect(await sweep()).toMatchObject({ ended: 1, failed: 0 });
    expect([await names(), asked()]).toEqual([[], 1]);
    const next = (await store()).teamDueAt.getTime() - Date.now();
    expect(Math.abs(next - 3600_000)).toBeLessThan(60_000);

    sim.reset();
    await sweep();
    expect(asked()).toBe(0);
    await teamDue();
    seen.length = 0;
    // the orders are not due: the team is read alone
    expect(await sweep()).toMatchObject({ ended: 0, failed: 0 });
    expect([await names(), asked()]).toEqual([['Bia', 'Caio Prado', 'Dora Lins'], 1]);
    expect(seen).toEqual([{ workspaceId: id.x, kind: 'deal' }]);
    // the same list again moves no screen
    await teamDue();
    seen.length = 0;
    await sweep();
    expect([asked(), seen]).toEqual([2, []]);

    // said while the store was being read: that answer may be from before, so it is read again (16)
    await teamDue();
    expect(await inX((tx) => claimTeam(tx, cipher, id.store))).not.toBeNull();
    expect(await inX((tx) => claimTeam(tx, cipher, id.store))).toBeNull();
    expect(await inX((tx) => askTeam(tx, id.store))).toBe(true);
    expect(await inX((tx) => askTeam(tx, id.store))).toBe(false);
    await sweep();
    expect(asked()).toBe(3);

    await inX(async (tx) => turnStoreOff(tx, admin, id.store));
    await teamDue();
    await sweep();
    expect(asked()).toBe(3);
    await turnOn();
    await sweep();
    expect(asked()).toBe(4);
  });

  it('brings what is missing, with its buyers, and corrects what is old (1, 2)', async () => {
    for (let i = 1; i <= 120; i++) site(i);
    expect(await sweep()).toEqual({ ended: 1, failed: 0, corrected: 120 });
    expect(await orders()).toHaveLength(120);
    expect(await people()).toHaveLength(120);
    expect(await status()).toMatchObject({ found: 120, running: false, code: null });
    // nothing is due until tomorrow
    const next = (await store()).ordersDueAt.getTime() - Date.now();
    expect(Math.abs(next - 24 * 3600_000)).toBeLessThan(60_000);
    expect(await sweep()).toEqual({ ended: 0, failed: 0, corrected: 0 });

    site(5, { status: 'canceled' });
    await due();
    sim.requests.length = 0;
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 1 });
    expect((await orders()).find((r) => r.number === 5)).toMatchObject({
      status: 'canceled',
      version: 2,
    });
    // from the last point: one page with it and one that is empty
    expect(sim.requests.filter((p) => p.endsWith('/orders'))).toHaveLength(2);
    expect(await people()).toHaveLength(120);
  });

  it('never puts an older order over a newer one (2)', async () => {
    site(1);
    await sweep();
    await asOwner((tx) => tx.update(schema.storeOrders).set({ version: 9, status: 'paid' }));
    site(1, { status: 'canceled' });
    await due();
    expect(await sweep()).toMatchObject({ corrected: 0 });
    expect((await orders())[0]).toMatchObject({ version: 9, status: 'paid' });
  });

  it('does not bring back somebody whose contact was deleted (2a)', async () => {
    const buyer = { name: 'Bia', whatsapp: '5511987654321', email: null };
    site(10, { customer: buyer });
    await sweep();
    const [bia] = await people();
    await inX((tx) => deleteContact(tx, bia?.id as string, admin));
    // the same phone without the ninth digit, in an order this side had never seen
    site(3, { customer: { ...buyer, whatsapp: '551187654321' } });
    // one that names a contact that is gone, and another of that buyer
    site(20, { customer: { ...buyer, whatsapp: '5511911112222' }, contactId: bia?.id });
    site(21, { customer: { ...buyer, whatsapp: '5511911112222' } });
    // by e-mail
    site(30, {
      customer: { name: 'C', whatsapp: '5511933334444', email: 'C@x.com' },
      contactId: bia?.id,
    });
    site(31, { customer: { name: 'C', whatsapp: '5511955556666', email: 'c@X.com' } });
    // somebody else still gets one
    site(40);
    await due();
    expect(await sweep()).toMatchObject({ corrected: 6 });
    expect((await people()).map((c) => c.name)).toEqual(['B40']);
  });

  it('starts from the beginning once a week, and finds what the point passed (3a)', async () => {
    site(1);
    site(2);
    await sweep();
    // the store restored a backup: its next changes are behind our point
    sim.changed.clear();
    site(3);
    await due();
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 0 });
    await setStore({
      ordersDueAt: new Date(0),
      ordersFullAt: new Date(Date.now() - 8 * 86_400_000),
    });
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 1 });
    expect((await store()).ordersFullAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('goes on where it was cut (3, 7)', async () => {
    for (let i = 1; i <= 250; i++) site(i);
    expect(await sweep({ turnMs: 0 })).toEqual({ ended: 0, failed: 0, corrected: 100 });
    expect(await status()).toMatchObject({ running: true, at: null });
    expect(await sweep({ turnMs: 0 })).toMatchObject({ corrected: 100 });
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 50 });
    expect(await status()).toMatchObject({ running: false, found: 250 });
    const checks = (await events()).filter((e) => e.type === 'orders.check');
    expect(checks).toMatchObject([{ result: 'done', count: 250 }]);
  });

  it('is done once when two sweeps meet (3)', async () => {
    for (let i = 1; i <= 30; i++) site(i);
    const both = await Promise.all([sweep(), sweep()]);
    expect(both.map((r) => r.corrected).sort()).toEqual([0, 30]);
    expect(both.map((r) => r.ended).sort()).toEqual([0, 1]);
  });

  it('keeps nothing of a connection that changed meanwhile (4)', async () => {
    site(1);
    sim.state.delayMs = 150;
    const running = sweep();
    await new Promise((r) => setTimeout(r, 200));
    await inX((tx) => turnStoreOff(tx, admin, id.store));
    expect(await running).toEqual({ ended: 0, failed: 0, corrected: 0 });
    expect(await orders()).toHaveLength(0);
    sim.state.delayMs = 0;
    expect(await sweep()).toEqual({ ended: 0, failed: 0, corrected: 0 });
    // due at once when it is on again
    await turnOn();
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 1 });
  });

  it('reads another address from the beginning, and its buyers still count (4)', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    site(1, { createdAt: at });
    await sweep();
    const before = (await orders())[0];
    await inX((tx) =>
      updateStore(tx, admin, o, id.store, {
        baseUrl: other.baseUrl,
        secrets: { readKey: SIM_READ_KEY },
      }),
    );
    other.order({ ...(sim.orders.get(1) as object), number: 1, version: 1 });
    await turnOn();
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 0 });
    const [after, ...more] = await orders();
    expect(more).toEqual([]);
    expect(after).toMatchObject({ id: before?.id, origin: new URL(other.baseUrl).origin });
    const [fits] = await asOwner((tx) =>
      tx.execute<{ ok: boolean }>(
        sql`select store_contact_fits(${after?.contactId}::uuid, ${id.store}::uuid) as ok`,
      ),
    );
    expect(fits?.ok).toBe(true);
  });

  it('skips what is no order or of a live store, and shows it (5)', async () => {
    site(1);
    site(2);
    sim.orders.set(2, { number: 2, version: 'x', customer: 'Bia 5511999990000' } as never);
    site(3, { test: false });
    site(4);
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 2 });
    expect((await orders()).map((r) => r.number)).toEqual([1, 4]);
    const refused = (await events()).filter((e) => e.result === 'refused');
    expect(refused).toHaveLength(2);
    expect(refused).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: 2, code: 'invalid_order', field: 'data.version' }),
        expect.objectContaining({ number: 3, code: 'wrong_environment', field: null }),
      ]),
    );
  });

  it('stops before an order it cannot keep now, and brings it later (5)', async () => {
    for (let i = 1; i <= 3; i++) site(i);
    await asOwner((tx) =>
      tx.execute(sql`create function no_two() returns trigger language plpgsql as
        $$ begin if new.number = 2 then raise exception 'no'; end if; return new; end $$`),
    );
    await asOwner((tx) =>
      tx.execute(sql`create trigger no_two before insert on store_orders
        for each row execute function no_two()`),
    );
    try {
      expect(await sweep()).toEqual({ ended: 0, failed: 1, corrected: 1 });
    } finally {
      await asOwner((tx) => tx.execute(sql`drop function no_two cascade`));
    }
    expect(errors).toHaveLength(1);
    expect(await status()).toMatchObject({ code: 'not_saved', running: false });
    expect((await store()).ordersPoint).toBeNull();
    await due();
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 2 });
    expect(await status()).toMatchObject({ code: null, found: 3 });
  });

  it('waits longer after each failure, and never holds what is sent (6)', async () => {
    for (const [fault, code] of [
      [401, 'unauthorized'],
      ['garbage', 'invalid_answer'],
      [404, 'not_found'],
    ] as const) {
      sim.state.fault = fault;
      await due();
      expect(await sweep()).toMatchObject({ failed: 1 });
      expect(await status()).toMatchObject({ code, running: false, at: null });
    }
    const s = await store();
    expect(s.ordersAttempts).toBe(3);
    expect(Math.abs(s.ordersDueAt.getTime() - Date.now() - 4 * 60_000)).toBeLessThan(30_000);
    expect(s.holdUntil).toBeNull();
    expect(s.contactsHoldUntil).toBeNull();
    // one row for the check, with its last reason
    const list = await events();
    expect(list).toMatchObject([
      { type: 'orders.check', result: 'failed', code: 'not_found', now: 'waiting', canRetry: true },
    ]);
    sim.state.fault = 'none';
    await inX((tx) => requestOrdersCheck(tx, admin, id.store));
    expect(await status()).toMatchObject({ running: true });
    expect(await sweep()).toMatchObject({ ended: 1 });
    expect(await events()).toMatchObject([{ type: 'orders.check', result: 'done', code: null }]);
  });

  it('reads nothing but who it is from a store of another kind (1)', async () => {
    site(1);
    sim.state.info.test = false;
    sim.requests.length = 0;
    expect(await sweep()).toMatchObject({ failed: 1 });
    // its team is asked for beside who it is, and not kept
    expect(sim.requests.some((p) => p.includes('/orders'))).toBe(false);
    expect(await asOwner((tx) => tx.select().from(schema.storePanelUsers))).toEqual([]);
    expect(await status()).toMatchObject({ code: 'other_environment' });
  });

  it('begins again when the store does not know the point (6)', async () => {
    site(1);
    await setStore({ ordersPoint: 'of another time', ordersFullAt: new Date() });
    expect(await sweep()).toMatchObject({ ended: 1, corrected: 1 });
    expect((await store()).ordersPoint).toBe('1');
  });

  it('gives up a reading that never ends (7)', async () => {
    site(1);
    await setStore({
      ordersRunId: '99999999-9999-4999-8999-999999999999',
      ordersRunSince: new Date(Date.now() - 7 * 3600_000),
    });
    expect(await sweep()).toMatchObject({ failed: 1 });
    expect(await status()).toMatchObject({ code: 'endless', running: false });
  });

  it('is not made for a suspended workspace, one that is off, or with a key nobody can open (1)', async () => {
    site(1);
    const suspend = (state: 'active' | 'archived') =>
      asOwner((tx) =>
        tx.update(schema.workspaces).set({ status: state }).where(eq(schema.workspaces.id, id.x)),
      );
    await suspend('archived');
    sim.requests.length = 0;
    await sweep();
    expect(sim.requests).toEqual([]);
    await suspend('active');
    await setStore({ readKey: Buffer.from('broken') });
    await sweep();
    expect(await status()).toMatchObject({ code: 'key_unreadable' });
  });

  it('tells the screens of each order, and only once of many (8)', async () => {
    site(1);
    await sweep();
    const [c] = await people();
    const of = { workspaceId: id.x };
    expect(seen).toContainEqual({ ...of, kind: 'order', contactId: c?.id });
    expect(seen).toContainEqual({ ...of, kind: 'contact', contactId: c?.id });
    seen.length = 0;
    for (let i = 2; i <= 12; i++) site(i);
    await due();
    await sweep();
    expect(seen.filter((e) => e.kind === 'order')).toEqual([{ ...of, kind: 'order' }]);
    expect(seen.at(-1)).toEqual({ ...of, kind: 'deal' });
  });

  it('looks when it is asked, by the queue, and refuses another job', async () => {
    await expect(processStoreCheck(app.db, { type: 'x' }, options)).rejects.toThrow(
      UnrecoverableError,
    );
    await sweep();
    worker = await startStoreCheckWorker(app.db, { ...options, everyMs: 3600_000 });
    const w = worker;
    await new Promise((r) => w.once('completed', r));
    site(1);
    await inX((tx) => requestOrdersCheck(tx, admin, id.store));
    const done = new Promise((r) => w.once('completed', (_job, res) => r(res)));
    await hintStoreCheck(redis, { prefix });
    expect(await done).toEqual({ ended: 1, failed: 0, corrected: 1 });
    await worker.close();
    worker = undefined;
  });

  it('writes nothing of a buyer in an event (10)', async () => {
    site(1, {
      customer: { name: 'Bia Souza', whatsapp: '5511987654321', email: 'bia@example.com' },
    });
    await sweep();
    const rows = await asOwner((tx) => tx.select().from(schema.storeEvents));
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/Bia|98765|example|10000|8500/);
  });
});
