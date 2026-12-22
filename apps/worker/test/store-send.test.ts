import { randomBytes, randomUUID } from 'node:crypto';
import {
  createDb,
  createSecretCipher,
  createStore,
  type DbHandle,
  dealSale,
  endSending,
  listStoreEvents,
  STORE_CIPHER_INFO,
  schema,
  startSending,
  storeToStart,
  storeToTest,
  turnStoreOn,
  updateDeal,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { hintStoreSend, type RealtimeEvent, STORE_SEND_QUEUE } from '@superbaileys/shared';
import {
  SIM_READ_KEY,
  SIM_SEND_SECRET,
  type SimStore,
  simProducts,
  startSimStore,
} from '@superbaileys/store/sim';
import { Queue, UnrecoverableError, type Worker } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  processStoreSend,
  type StoreSendOptions,
  startStoreSendWorker,
} from '../src/store-send.js';

// 70-store-sale-link S3 from the database to the simulated store and back.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
const [SHIRT] = simProducts();
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let sim: SimStore;
let other: SimStore;
let worker: Worker | undefined;
const id = { agency: '', x: '', y: '', stage: {} as Record<string, [string, string, string]> };
const holds: string[] = [];
const seen: RealtimeEvent[] = [];
const options: StoreSendOptions = {
  redis,
  prefix,
  cipher,
  realtime: async (e) => {
    seen.push(e);
  },
  store: { mode: 'test', simHosts: ['127.0.0.1'], timeoutMs: 300 },
  onHold: (_id, code) => holds.push(code),
  onError: (_id, err) => {
    throw err;
  },
};
const admin = {
  id: '',
  name: 'Ana',
  agencyId: '',
  isMaster: false,
  roleIn: () => 'admin' as const,
};
const inAgency = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x, id.y] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const sweep = (over: Partial<StoreSendOptions> = {}) =>
  processStoreSend(app.db, { type: 'store.send' }, { ...options, ...over });

beforeAll(async () => {
  [sim, other] = await Promise.all([startSimStore(), startSimStore()]);
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 8 });
  await asOwner(async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
      ])
      .returning();
    const [ana] = await tx
      .insert(schema.users)
      .values({ name: 'Ana', email: 'ana@x.com', passwordHash: 'x' })
      .returning();
    if (!x || !y || !ana) throw new Error('seed');
    for (const c of [x, y]) {
      const of = { agencyId: a.id, companyId: c.id };
      const [p] = await tx
        .insert(schema.pipelines)
        .values({ ...of, name: 'P', isDefault: true })
        .returning();
      const [s] = await tx
        .insert(schema.stages)
        .values({ ...of, pipelineId: p?.id as string, name: 'S', position: 0 })
        .returning();
      const [k] = await tx
        .insert(schema.contacts)
        .values({ ...of, name: 'Maria', phone: '5548999990000' })
        .returning();
      id.stage[c.id] = [p?.id as string, s?.id as string, k?.id as string];
    }
    Object.assign(id, { agency: a.id, x: x.id, y: y.id });
    Object.assign(admin, { id: ana.id, agencyId: a.id });
  });
});
afterAll(async () => {
  await worker?.close();
  const q = new Queue(STORE_SEND_QUEUE, { connection: redis, prefix });
  await q.obliterate({ force: true });
  await q.close();
  redis.disconnect();
  await Promise.all([sim.close(), other.close()]);
  await app.close();
  await owner.close();
  await tdb.drop();
});

async function connect(companyId: string, to: SimStore): Promise<string> {
  const o = { cipher, simHosts: ['127.0.0.1'] };
  const s = await inAgency((tx) =>
    createStore(tx, admin, o, companyId, {
      baseUrl: to.baseUrl,
      secrets: { readKey: SIM_READ_KEY, sendSecret: SIM_SEND_SECRET },
    }),
  );
  const { info } = to.state;
  const read = await inAgency((tx) => storeToTest(tx, admin, cipher, s.id));
  await inAgency((tx) => turnStoreOn(tx, admin, read, info.name, info.limits));
  const start = await inAgency((tx) => storeToStart(tx, admin, cipher, s.id));
  await inAgency((tx) => startSending(tx, admin, start, info));
  return s.id;
}

let storeId = '';
beforeEach(async () => {
  sim.reset();
  other.reset();
  holds.length = 0;
  seen.length = 0;
  await asOwner(async (tx) => {
    await tx.delete(schema.deals);
    await tx.delete(schema.stores);
    await tx.delete(schema.storeContacts);
  });
  storeId = await connect(id.x, sim);
});

/** A won deal with two shirts, whose contact the store already has: most tests are about the sale. */
async function wonDeal(companyId = id.x, store = storeId): Promise<string> {
  const dealId = await boughtBy(id.stage[companyId]?.[2] as string, companyId, store);
  await asOwner((tx) =>
    tx.update(schema.storeContacts).set({ settledVersion: schema.storeContacts.version }),
  );
  return dealId;
}
/** The same, for a contact the store never heard of. */
async function boughtBy(contactId: string, companyId = id.x, store = storeId): Promise<string> {
  const [pipelineId, stageId] = id.stage[companyId] as [string, string, string];
  const of = { agencyId: id.agency, companyId };
  return inAgency(async (tx) => {
    const [d] = await tx
      .insert(schema.deals)
      .values({ ...of, pipelineId, stageId, contactId, title: 'D', valueCents: 13_000 })
      .returning();
    const dealId = d?.id as string;
    await tx.insert(schema.dealItems).values({
      ...of,
      dealId,
      storeId: store,
      variantId: SHIRT?.variantId as string,
      name: 'Shirt',
      priceCents: 6500,
      quantity: 2,
      position: 0,
      pricedAt: new Date(),
    });
    await updateDeal(tx, admin, dealId, { status: 'won' });
    return dealId;
  });
}
const view = (dealId: string) => inAgency((tx) => dealSale(tx, admin, cipher, dealId));
const due = () => asOwner((tx) => tx.update(schema.dealSales).set({ nextAt: new Date(0) }));
const free = () => asOwner((tx) => tx.update(schema.stores).set({ holdUntil: new Date(0) }));
const storeRow = async (s = storeId) =>
  (await asOwner((tx) => tx.select().from(schema.stores).where(eq(schema.stores.id, s))))[0];

describe('processStoreSend', () => {
  it('refuses a job it does not know', async () => {
    await expect(processStoreSend(app.db, { type: 'x' }, options)).rejects.toThrow(
      UnrecoverableError,
    );
  });

  it('takes a won deal to the store and brings the link, once (11, 13, 18)', async () => {
    const d = await wonDeal();
    expect(await sweep()).toEqual({ sent: 1, refused: 0, failed: 0 });
    // who the store is comes before what it is told
    expect(sim.requests.map((r) => r.split('/').pop())).toEqual(['info', 'events']);
    expect(await view(d)).toMatchObject({ status: 'settled', state: 'waiting' });
    expect((await view(d))?.link).toContain(`/venda/${d}#`);
    expect(seen).toEqual([expect.objectContaining({ kind: 'deal', dealId: d, companyId: id.x })]);
    expect(await sweep()).toEqual({ sent: 0, refused: 0, failed: 0 });
    await inAgency((tx) => updateDeal(tx, admin, d, { status: 'open' }));
    await sweep();
    expect(sim.events.map((e) => [e.type, e.data.version])).toEqual([
      ['sale.won', 1],
      ['sale.lost', 2],
    ]);
  });

  it('a worker killed after the store answered ends in the same state (16)', async () => {
    const d = await wonDeal();
    await expect(
      processStoreSend(
        app.db,
        { type: 'store.send' },
        {
          ...options,
          // the answer arrives and nothing of it is written
          cipher: {
            ...cipher,
            encrypt: () => {
              throw new Error('killed');
            },
          },
          onError: () => undefined,
        },
      ),
    ).resolves.toMatchObject({ failed: 1 });
    expect(await view(d)).toMatchObject({ status: 'sending', link: null });
    await due();
    await sweep();
    expect(await view(d)).toMatchObject({ status: 'settled', state: 'waiting' });
    expect(new Set(sim.events.map((e) => e.messageId)).size).toBe(1);
    expect(sim.sales.size).toBe(1);
  });

  it('two workers send each sale once (16)', async () => {
    for (let i = 0; i < 6; i++) await wonDeal();
    await Promise.all([sweep(), sweep()]);
    expect(sim.events).toHaveLength(6);
    expect(sim.sales.size).toBe(6);
  });

  it('tells nothing to a store of the other environment (13)', async () => {
    const d = await wonDeal();
    sim.state.info.test = false;
    await sweep();
    expect(sim.events).toEqual([]);
    expect(holds).toEqual(['other_environment']);
    expect(await view(d)).toMatchObject({ status: 'waiting', code: 'other_environment' });
    // it waits, and the reason goes away when the store is right again
    await sweep();
    expect(sim.requests).toHaveLength(1);
    sim.state.info.test = true;
    await free();
    await sweep();
    expect(await view(d)).toMatchObject({ status: 'settled', code: null });
    expect(await storeRow()).toMatchObject({ holdCount: 0, holdUntil: null, holdCode: null });
  });

  it('a refused sale does not stop the others (15)', async () => {
    const bad = await wonDeal();
    const good = await wonDeal();
    sim.state.saleFaults = { [bad]: 400 };
    expect(await sweep()).toEqual({ sent: 1, refused: 1, failed: 0 });
    expect([(await view(bad))?.status, (await view(good))?.status]).toEqual(['refused', 'settled']);
    await sweep();
    expect(sim.events).toHaveLength(2);
  });

  it('one sale that fails waits alone, two make the store wait (14)', async () => {
    const deals = [await wonDeal(), await wonDeal(), await wonDeal(), await wonDeal()];
    const [first = '', second = ''] = deals;
    sim.state.saleFaults = { [first]: 500 };
    expect(await sweep()).toEqual({ sent: 3, refused: 0, failed: 1 });
    expect(holds).toEqual([]);
    expect(await view(first)).toMatchObject({ status: 'waiting', code: 'busy' });
    sim.state.saleFaults = { [first]: 500, [second]: 'silent' };
    await asOwner((tx) =>
      tx.update(schema.dealSales).set({ settledVersion: 0, nextAt: new Date(0) }),
    );
    await sweep();
    expect(holds).toHaveLength(1);
  });

  it.each([
    [429, 'rate_limited'],
    [401, 'bad_signature'],
  ] as const)('a %s stops the whole store at the first sale (14)', async (fault, code) => {
    const [a, b] = [await wonDeal(), await wonDeal()];
    sim.state.saleFaults = { [a]: fault, [b]: fault };
    await sweep();
    expect(sim.events).toHaveLength(1);
    expect(holds).toEqual([code]);
    for (const d of [a, b]) expect(await view(d)).toMatchObject({ status: 'waiting', code });
  });

  it('a slow store does not hold the others, and has its time (14a)', async () => {
    const slow = await wonDeal();
    await wonDeal();
    const y = await connect(id.y, other);
    const quick = await wonDeal(id.y, y);
    sim.state.delayMs = 150;
    const long = { store: { ...options.store, timeoutMs: 2000 }, turnMs: 100 };
    const both = sweep(long);
    await expect.poll(() => view(quick), { timeout: 280 }).toMatchObject({ status: 'settled' });
    await both;
    // its turn ended after the first sale; the other goes in the next sweep
    expect(sim.events).toHaveLength(1);
    sim.state.delayMs = 0;
    await sweep();
    expect(sim.events).toHaveLength(2);
    expect((await view(slow))?.status).toBe('settled');
  });

  it('sends nothing of a store that stopped sending or whose secret is unreadable (2)', async () => {
    await wonDeal();
    const lost = { ...options, cipher: createSecretCipher('z'.repeat(40), STORE_CIPHER_INFO) };
    await processStoreSend(app.db, { type: 'store.send' }, lost);
    expect(holds).toEqual(['key_unreadable']);
    await free();
    await inAgency((tx) => endSending(tx, admin, storeId));
    await sweep();
    expect(sim.requests).toEqual([]);
  });

  it('keeps the limits the store gives (4)', async () => {
    await wonDeal();
    sim.state.info.limits.maxDiscountPercent = 20;
    await sweep();
    expect((await storeRow())?.limits).toMatchObject({ maxDiscountPercent: 20 });
  });
});

describe('the contacts who bought (72-store-contacts S3)', () => {
  const person = async (name = 'Rita') => {
    const values = { agencyId: id.agency, companyId: id.x, name, phone: null };
    const [c] = await asOwner((tx) => tx.insert(schema.contacts).values(values).returning());
    return c?.id as string;
  };
  const buyers = async (n: number) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const c = await person(`P${i}`);
      await boughtBy(c);
      out.push(c);
    }
    return out;
  };
  /** The sales are done; only contacts are left. */
  const onlyContacts = () =>
    asOwner((tx) =>
      tx.update(schema.dealSales).set({ settledVersion: schema.dealSales.version, won: true }),
    );
  const contactRow = async (c: string) =>
    (
      await asOwner((tx) =>
        tx.select().from(schema.storeContacts).where(eq(schema.storeContacts.contactId, c)),
      )
    )[0];

  it('go after the sales, signed, and the page hears once (11)', async () => {
    const [a = '', b = ''] = await buyers(2);
    expect(await sweep()).toEqual({ sent: 4, refused: 0, failed: 0 });
    expect(sim.events.map((e) => e.type)).toEqual([
      'sale.won',
      'sale.won',
      'contact.changed',
      'contact.changed',
    ]);
    expect(sim.contacts.get(a)).toMatchObject({ version: 1, name: 'P0', deleted: false });
    expect(sim.contacts.has(b)).toBe(true);
    expect(seen.filter((e) => e.kind === 'deal' && !e.dealId)).toHaveLength(1);
    expect(await sweep()).toEqual({ sent: 0, refused: 0, failed: 0 });
  });

  it('let a sale won meanwhile pass, at most twenty a sweep (11)', async () => {
    await buyers(21);
    await onlyContacts();
    const first = sweep({
      realtime: async () => undefined,
      store: { ...options.store, timeoutMs: 2000 },
    });
    await expect.poll(() => sim.events.length, { interval: 1 }).toBeGreaterThan(0);
    const late = await boughtBy(await person('Late'));
    await first;
    const kinds = sim.events.map((e) => e.type);
    expect(kinds.filter((k) => k === 'contact.changed').length).toBe(20);
    expect(sim.sales.has(late)).toBe(true);
    expect(kinds.indexOf('sale.won')).toBeLessThan(kinds.length - 1);
    await sweep();
    expect(sim.contacts.size).toBe(22);
  });

  it('one refused or failing holds nobody (11)', async () => {
    const [bad = '', down = '', good = ''] = await buyers(3);
    await onlyContacts();
    sim.state.saleFaults = { [bad]: 400, [down]: 500 };
    expect(await sweep()).toEqual({ sent: 1, refused: 1, failed: 1 });
    expect(holds).toEqual([]);
    expect(sim.contacts.has(good)).toBe(true);
    expect(await contactRow(bad)).toMatchObject({ settledVersion: 1, code: 'invalid' });
    expect(await contactRow(down)).toMatchObject({ settledVersion: 0, code: 'busy', attempts: 1 });
  });

  it.each([
    [429, 'rate_limited', 1],
    [500, 'busy', 2],
  ] as const)('answered with %s they wait alone (11)', async (fault, code, tries) => {
    const all = await buyers(4);
    await onlyContacts();
    sim.state.saleFaults = Object.fromEntries(all.map((c) => [c, fault]));
    await sweep();
    expect(sim.events).toHaveLength(tries);
    expect(holds).toEqual([code]);
    expect(await storeRow()).toMatchObject({ holdUntil: null, contactsHoldCode: code });
    const failing = await asOwner((tx) => tx.select().from(schema.storeContacts));
    expect(failing.filter((c) => c.failingSince && c.code === code)).toHaveLength(tries);
    // a sale still goes at once, and brings no contact with it
    const d = await wonDeal();
    await sweep();
    expect((await view(d))?.status).toBe('settled');
    expect(sim.events).toHaveLength(tries + 1);
    sim.state.saleFaults = {};
    await asOwner(async (tx) => {
      await tx.update(schema.stores).set({ contactsHoldUntil: new Date(0) });
      await tx.update(schema.storeContacts).set({ settledVersion: 0, nextAt: new Date(0) });
    });
    await sweep();
    expect(await storeRow()).toMatchObject({ contactsHoldUntil: null, contactsHoldCount: 0 });
  });

  it('a 401 is the whole store (11)', async () => {
    const [a = ''] = await buyers(2);
    await onlyContacts();
    sim.state.saleFaults = { [a]: 401 };
    await sweep();
    expect(holds).toEqual(['bad_signature']);
    expect((await storeRow())?.holdUntil).not.toBeNull();
    expect(await contactRow(a)).toMatchObject({ code: null, attempts: 0 });
  });

  it('the one that found the store refusing all is in the page of events (73 criteria 9, 12)', async () => {
    const [a = ''] = await buyers(1);
    await onlyContacts();
    sim.state.saleFaults = { [a]: 401 };
    const page = async () =>
      (await inAgency((tx) => listStoreEvents(tx, admin, id.x))).items.filter(
        (e) => e.record?.id === a,
      );
    for (const count of [1, 2]) {
      await asOwner((tx) => tx.update(schema.stores).set({ holdUntil: null }));
      await sweep();
      expect(sim.events).toHaveLength(count);
      expect(await page()).toMatchObject([
        { type: 'contact.changed', result: 'failed', code: 'bad_signature', count, canRetry: true },
      ]);
    }
    sim.state.saleFaults = {};
    await asOwner((tx) => tx.update(schema.stores).set({ holdUntil: null }));
    await sweep();
    expect(await page()).toMatchObject([{ result: 'done', code: null, count: 3 }]);
  });

  it('are told gone after the sale that named them (10)', async () => {
    const c = await person();
    const d = await boughtBy(c);
    await sweep();
    await asOwner(async (tx) => {
      await tx.delete(schema.deals).where(eq(schema.deals.id, d));
      await tx.delete(schema.contacts).where(eq(schema.contacts.id, c));
    });
    await sweep();
    expect(sim.contacts.get(c)).toMatchObject({ deleted: true, version: 2, name: null });
  });
});

describe('what became of the messages a store asked for (78-store-messages 8)', () => {
  const requestId = '00000000-0000-4000-8000-000000000001';
  /** One that already ended, with nobody told. */
  const ended = (over: Partial<typeof schema.storeMessages.$inferInsert> = {}) =>
    asOwner(async (tx) => {
      await tx.insert(schema.storeMessages).values({
        agencyId: id.agency,
        companyId: id.x,
        storeId,
        requestId,
        chatMessageId: randomUUID(),
        purpose: 'other',
        requestedBy: 'Bia',
        status: 'failed',
        error: 'expired',
        version: 2,
        nextAt: new Date(0),
        expiresAt: new Date(),
        ...over,
      });
    });
  const tell = (since: Date | null) =>
    asOwner((tx) =>
      tx
        .update(schema.stores)
        .set({ tellMessagesSince: since })
        .where(eq(schema.stores.id, storeId)),
    );
  const again = () => asOwner((tx) => tx.update(schema.storeMessages).set({ nextAt: new Date(0) }));

  it('is told once, only with the switch on, also while won deals are not sent', async () => {
    await inAgency((tx) => endSending(tx, admin, storeId));
    await ended();
    expect((await sweep()).sent).toBe(0);
    await tell(new Date(Date.now() - 60_000));
    expect(await sweep()).toEqual({ sent: 1, refused: 0, failed: 0 });
    expect(sim.messages.get(requestId)).toEqual({ status: 'failed', error: 'expired' });
    await again();
    expect((await sweep()).sent).toBe(0);
    const { items } = await inAgency((tx) => listStoreEvents(tx, admin, id.x));
    expect(items[0]).toMatchObject({ type: 'message.changed', direction: 'out', result: 'done' });
  });

  it('is tried again when the store fails, and can be asked for by hand', async () => {
    await tell(new Date(Date.now() - 60_000));
    await ended();
    sim.state.fault = 500;
    await sweep();
    sim.state.fault = 'none';
    await free();
    await again();
    expect((await sweep()).sent).toBe(1);
    expect(sim.messages.size).toBe(1);
  });

  it('too many of them do not make the store wait', async () => {
    await tell(new Date(Date.now() - 60_000));
    await ended();
    sim.state.messageFault = 429;
    expect((await sweep()).failed).toBe(1);
    expect((await storeRow())?.holdUntil).toBeNull();
  });
});

describe('the queue', () => {
  it('a hint sends at once, and one scheduler sweeps (11)', async () => {
    const quiet = { ...options, everyMs: 3_600_000 };
    worker = await startStoreSendWorker(app.db, quiet);
    await worker.waitUntilReady();
    await new Promise((r) => setTimeout(r, 200));
    const d = await wonDeal();
    await hintStoreSend(redis, { prefix });
    await expect.poll(async () => (await view(d))?.status, { timeout: 5000 }).toBe('settled');
    const q = new Queue(STORE_SEND_QUEUE, { connection: redis, prefix });
    expect(await q.getJobSchedulers()).toHaveLength(1);
    await q.close();
    expect(await asOwner((tx) => tx.execute(sql`select 1 from deal_sales`))).toHaveLength(1);
  });
});

it('tells again who has a conversation when the store calls another domain (77 criterion 3)', async () => {
  const [pipelineId, stageId, contactId] = id.stage[id.x] as [string, string, string];
  const of = { agencyId: id.agency, companyId: id.x };
  await asOwner(async (tx) => {
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ ...of, label: 'N' })
      .returning();
    await tx.insert(schema.conversations).values({ ...of, waNumberId: n?.id as string, contactId });
    const [d] = await tx
      .insert(schema.deals)
      .values({
        ...of,
        contactId,
        pipelineId,
        stageId,
        title: 'D',
        status: 'won',
        closedAt: new Date(),
      })
      .returning();
    await tx.insert(schema.dealItems).values({
      ...of,
      dealId: d?.id as string,
      storeId,
      variantId: SHIRT?.variantId as string,
      name: 'Shirt',
      priceCents: 1000,
      quantity: 1,
      position: 0,
      pricedAt: new Date(),
    });
  });
  const urls = () =>
    sim.events
      .filter((e) => e.type === 'contact.changed')
      .map((e) => (e.data as { conversationUrl?: string | null }).conversationUrl);
  await sweep();
  expect(urls()).toEqual([null]);
  await asOwner((tx) => tx.update(schema.stores).set({ panelHeard: 'https://panel.example' }));
  await sweep();
  await sweep();
  expect(urls()).toEqual([null, `https://panel.example/c/${contactId}`]);
});
