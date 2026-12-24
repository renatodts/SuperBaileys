import type { Currency } from '@superbaileys/bot-engine';
import type { StoreLimits, StoreProduct } from '@superbaileys/store/contract';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import type { Tx } from '../src/client.js';
import { createDb, type DbHandle } from '../src/client.js';
import { getCurrency, setCurrency } from '../src/currency.js';
import { createDeal } from '../src/deal-create.js';
import {
  type DealItemsInput,
  dealStore,
  prepareDealItems,
  type StoreSnapshot,
  setDealItems,
} from '../src/deal-items.js';
import { dealActivity, deleteDeal, getDeal, updateDeal } from '../src/deals.js';
import type { Actor } from '../src/inbox.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import {
  auditLog,
  contacts,
  dealItems,
  deals,
  instanceSettings,
  stores,
  users,
  workspaces,
} from '../src/schema.js';
import {
  activeStore,
  cleanStoreAddress,
  cleanStoreSecret,
  createStore,
  getStore,
  recordStoreCheck,
  STORE_CIPHER_INFO,
  type StoreInput,
  storeToTest,
  turnStoreOff,
  turnStoreOn,
  updateStore,
} from '../src/stores.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 69-store-products against Postgres with RLS: the connection (S2) and the products of a deal (S3).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
const o = { cipher, simHosts: ['127.0.0.1'] };
const id = { x: '', y: '', other: '', z: '', user: '', cx: '', cz: '' };
let admin: AiActor & Actor;
let agent: AiActor & Actor;
let stranger: AiActor & Actor;

const whsec = (fill: number, size = 32) => `whsec_${Buffer.alloc(size, fill).toString('base64')}`;
const KEY = 'store-read-key-0001';
const ADDRESS = 'https://store.example/api/integration';

const inScope = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x, id.y] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await withSystem(owner.db, async (tx) => {
    const [x, y, z] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }, { name: 'Z' }])
      .returning();
    if (!x || !y || !z) throw new Error('seed');
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const [cx, cz] = await tx
      .insert(contacts)
      .values([
        { workspaceId: x.id, name: 'Cx' },
        { workspaceId: z.id, name: 'Cz' },
      ])
      .returning();
    Object.assign(id, {
      x: x.id,
      y: y.id,
      z: z.id,
      user: u?.id,
      cx: cx?.id,
      cz: cz?.id,
    });
  });
  const base = { id: id.user, name: 'Ana' };
  admin = { ...base, roleIn: (c: string) => (c === id.x || c === id.y ? 'admin' : null) };
  agent = { ...base, roleIn: (c: string) => (c === id.x ? 'agent' : null) };
  stranger = { ...base, roleIn: () => null };
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});
beforeEach(async () => {
  await withSystem(owner.db, async (tx) => {
    await tx.delete(deals);
    await tx.delete(stores);
  });
});

const input = (secrets: StoreInput['secrets'] = {}, baseUrl = ADDRESS): StoreInput => ({
  baseUrl,
  secrets: { readKey: KEY, ...secrets },
});
const create = (i: StoreInput = input(), workspace = id.x, who = admin) =>
  inScope((tx) => createStore(tx, who, o, workspace, i));
const update = (sid: string, i: StoreInput, who = admin) =>
  inScope((tx) => updateStore(tx, who, o, sid, i));
const turnOn = async (sid: string) => {
  const read = await inScope((tx) => storeToTest(tx, admin, cipher, sid));
  return inScope((tx) => turnStoreOn(tx, admin, read, 'Example'));
};
const audits = (workspaceId: string) =>
  withSystem(owner.db, (tx) =>
    tx
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.targetType, 'store')))
      // lines of one transaction share their time: the name of the action settles their order
      .orderBy(desc(auditLog.createdAt), desc(auditLog.action)),
  );

describe('the currency of the platform (103-platform-currency)', () => {
  const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(owner.db, fn);
  const set = (c: Currency) => sys((tx) => setCurrency(tx, { id: null, name: 'Sara' }, c));
  afterEach(async () => {
    await sys((tx) => tx.update(instanceSettings).set({ currency: 'BRL' }));
  });

  it('is reais until changed, with one audit row and none for the same (1, 3)', async () => {
    expect(await getCurrency(app.db)).toBe('BRL');
    await set('USD');
    await set('USD');
    expect(await getCurrency(app.db)).toBe('USD');
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'instance.currency_changed'));
    expect(rows.map((r) => r.detail)).toEqual([{ from: 'BRL', to: 'USD' }]);
  });

  it('stays while a store is on, which goes on in any of them (129-store-currency 3)', async () => {
    const s = await create();
    await turnOn(s.id);
    await expect(set('USD')).rejects.toMatchObject({ code: 'currency_store' });
    await inScope((tx) => turnStoreOff(tx, admin, s.id));
    await set('USD');
    await turnOn(s.id);
    await expect(set('BRL')).rejects.toMatchObject({ code: 'currency_store' });
  });

  it('refuses a store read before it changed (129-store-currency 4)', async () => {
    const s = await create();
    const read = await inScope((tx) => storeToTest(tx, admin, cipher, s.id));
    expect(read.currency).toBe('BRL');
    await set('USD');
    await expect(inScope((tx) => turnStoreOn(tx, admin, read, 'Example'))).rejects.toMatchObject({
      code: 'store_changed',
    });
  });

  it('of a change and a store read before it turned on at once, one is refused (129-store-currency 4)', async () => {
    const s = await create();
    const read = await inScope((tx) => storeToTest(tx, admin, cipher, s.id));
    const both = await Promise.allSettled([
      set('USD'),
      inScope((tx) => turnStoreOn(tx, admin, read, 'Example')),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});

describe('the values of a connection', () => {
  it('takes an https address with a path and drops the last slash (4)', () => {
    expect(cleanStoreAddress(` ${ADDRESS}/ `, [])).toBe(ADDRESS);
    for (const bad of [
      'http://store.example',
      'store.example',
      'https://u:p@store.example',
      'https://store.example/?a=1',
      'https://store.example/#x',
      'https://127.0.0.1/',
      'https://10.0.0.8',
      'https://localhost',
      `https://store.example/${'a'.repeat(300)}`,
      '',
    ]) {
      expect(() => cleanStoreAddress(bad, []), bad).toThrow('invalid_store');
    }
    expect(cleanStoreAddress('http://127.0.0.1:3900/', ['127.0.0.1'])).toBe(
      'http://127.0.0.1:3900',
    );
  });

  it('knows a signing secret from a key (3)', () => {
    expect(cleanStoreSecret('sendSecret', ` ${whsec(1)} `)).toBe(whsec(1));
    // the padding may be left out; what is kept is always the same text
    expect(cleanStoreSecret('receiveSecret', whsec(1).replace(/=+$/, ''))).toBe(whsec(1));
    for (const bad of [KEY, whsec(1, 23), whsec(1, 65), 'whsec_', 'whsec_não', `${whsec(1)}A`]) {
      expect(() => cleanStoreSecret('sendSecret', bad), bad).toThrow('invalid_store');
    }
    expect(cleanStoreSecret('readKey', 'k'.repeat(16))).toBe('k'.repeat(16));
    for (const bad of [
      'k'.repeat(15),
      'k'.repeat(501),
      'with a space here',
      'acentuação-longa-1',
    ]) {
      expect(() => cleanStoreSecret('feedKey', bad), bad).toThrow('invalid_store');
    }
  });
});

describe('the connection of a workspace', () => {
  it('saves with only the read key, sealed, and says what is filled in (2, 3, 10)', async () => {
    const s = await create(input({ sendSecret: whsec(1) }));
    expect(s).toEqual({
      id: s.id,
      baseUrl: ADDRESS,
      active: false,
      secrets: { sendSecret: true, receiveSecret: false, readKey: true, feedKey: false },
      check: null,
      messages: { defaultNumberId: null, testNumbers: [], tellMessages: false },
      sales: {
        sending: false,
        paused: false,
        agentDiscountPercent: 10,
        agentsMarkReceived: false,
        emailField: null,
        maxDiscountPercent: null,
      },
    });
    const [row] = await withSystem(owner.db, (tx) => tx.select().from(stores));
    expect(row?.readKey.toString('latin1')).not.toContain(KEY);
    // sealed for its own column
    expect(() => cipher.decrypt(row?.readKey as Buffer, `stores:${s.id}:send_secret`)).toThrow();
    expect(await inScope((tx) => getStore(tx, admin, id.x))).toEqual(s);
    await expect(create({ baseUrl: ADDRESS }, id.y)).rejects.toMatchObject({
      code: 'store_key_required',
    });
  });

  it('is only for who manages the workspace, and never seen by another (2)', async () => {
    const s = await create();
    await expect(inScope((tx) => getStore(tx, agent, id.x))).rejects.toMatchObject({
      status: 403,
    });
    await expect(inScope((tx) => getStore(tx, stranger, id.x))).rejects.toMatchObject({
      status: 404,
    });
    await expect(update(s.id, input(), agent)).rejects.toMatchObject({ status: 403 });
    await expect(
      withTenant(app.db, { workspaceIds: [id.z] }, (tx) =>
        updateStore(tx, { ...admin, roleIn: () => 'admin' }, o, s.id, input()),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(await findRlsGaps(owner.sql)).toEqual([]);
  });

  it('takes one connection per workspace, also when two saves race (6)', async () => {
    const both = await Promise.allSettled([create(), create()]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(create()).rejects.toMatchObject({ code: 'store_exists' });
    await create(input(), id.y);
  });

  it('refuses the same secret twice, typed or already stored (3)', async () => {
    await expect(create(input({ feedKey: KEY }))).rejects.toMatchObject({
      detail: { field: 'readKey', reason: 'repeated' },
    });
    const s = await create(input({ sendSecret: whsec(1) }));
    await expect(
      update(s.id, { baseUrl: ADDRESS, secrets: { receiveSecret: whsec(1) } }),
    ).rejects.toMatchObject({ detail: { field: 'receiveSecret', reason: 'repeated' } });
    // the old value of a secret typed again does not count
    await update(s.id, {
      baseUrl: ADDRESS,
      secrets: { sendSecret: whsec(2), receiveSecret: whsec(1) },
    });
  });

  it('keeps a blank secret, and never takes the old ones to another store (4, 5)', async () => {
    const s = await create(
      input({ sendSecret: whsec(1), receiveSecret: whsec(2), feedKey: 'our-read-key-00001' }),
    );
    await turnOn(s.id);
    // another path of the same store: secrets stay, but the check does not and it turns off
    const path = await update(s.id, { baseUrl: 'https://store.example/v2', secrets: {} });
    expect(path).toMatchObject({
      active: false,
      check: null,
      secrets: { sendSecret: true, receiveSecret: true, readKey: true, feedKey: true },
    });
    // a page opened before the change sends only what was typed in it
    const secretOnly = await update(s.id, { secrets: { feedKey: 'our-read-key-00002' } });
    expect(secretOnly.baseUrl).toBe('https://store.example/v2');
    const elsewhere = 'https://other.example/v2';
    await expect(update(s.id, { baseUrl: elsewhere })).rejects.toMatchObject({
      code: 'store_key_required',
    });
    const moved = await update(s.id, {
      baseUrl: elsewhere,
      secrets: { readKey: 'another-read-key-1', receiveSecret: whsec(9) },
    });
    expect(moved.secrets).toEqual({
      sendSecret: false,
      receiveSecret: true,
      readKey: true,
      feedKey: false,
    });
    const read = await inScope((tx) => storeToTest(tx, admin, cipher, s.id));
    expect(read).toMatchObject({ baseUrl: elsewhere, readKey: 'another-read-key-1' });
  });

  it('throws away the end of a read that began before a change (5)', async () => {
    const s = await create();
    const old = await inScope((tx) => storeToTest(tx, admin, cipher, s.id));
    await update(s.id, input({ readKey: 'another-read-key-1' }));
    await expect(inScope((tx) => turnStoreOn(tx, admin, old, 'Example'))).rejects.toMatchObject({
      code: 'store_changed',
    });
    const after = await inScope((tx) =>
      recordStoreCheck(tx, admin, old, { ok: true, name: 'Example' }),
    );
    expect(after.check).toBeNull();
    const now = await inScope((tx) => storeToTest(tx, admin, cipher, s.id));
    const kept = await inScope((tx) =>
      recordStoreCheck(tx, admin, now, { ok: false, code: 'timeout' }),
    );
    expect(kept.check).toMatchObject({ code: 'timeout', name: null });
  });

  it('turns on and off, and the history says it all without a secret (7, 10)', async () => {
    const s = await create(input({ sendSecret: whsec(1) }));
    expect(await turnOn(s.id)).toMatchObject({ active: true, check: { name: 'Example' } });
    await turnOn(s.id); // again: no second line
    await update(s.id, input({ readKey: 'another-read-key-1' }, `${ADDRESS}/v2`));
    await turnOn(s.id);
    expect((await inScope((tx) => turnStoreOff(tx, admin, s.id))).active).toBe(false);
    await inScope((tx) => turnStoreOff(tx, admin, s.id));
    const rows = await audits(id.x);
    const mine = rows.filter((r) => r.targetId === s.id);
    expect(mine.map((r) => r.action)).toEqual([
      'store.off',
      'store.sending_on',
      'store.on',
      'store.update',
      'store.sending_on',
      'store.on',
      'store.create',
    ]);
    expect(mine[3]?.detail).toEqual({
      changed: ['baseUrl', 'readKey'],
      address: `${ADDRESS}/v2`,
      turnedOff: true,
    });
    expect(JSON.stringify(rows)).not.toMatch(/whsec_|read-key/);
  });

  it('reads nothing with a key that no longer opens', async () => {
    const s = await create();
    const other = createSecretCipher('z'.repeat(40), STORE_CIPHER_INFO);
    const read = await inScope((tx) => storeToTest(tx, admin, other, s.id));
    expect(read.readKey).toBeNull();
  });
});

// ------------------------------------------------------------------ products on a deal

const limits: StoreLimits = { maxItems: 3, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 };
const product = (variantId: string, over: Partial<StoreProduct> = {}): StoreProduct => ({
  variantId,
  name: `Product ${variantId}`,
  variant: 'M',
  priceCents: 1000,
  status: 'open',
  available: null,
  description: null,
  imageUrl: null,
  productUrl: null,
  ...over,
});

let storeId = '';
let dealId = '';
const ready = async () => {
  storeId = (await create()).id;
  await turnOn(storeId);
  dealId = (
    await inScope((tx) =>
      createDeal(tx, agent, { contactId: id.cx, title: 'Deal', ownerUserId: null }),
    )
  ).dealId as string;
};
const shown = async () => (await inScope((tx) => getDeal(tx, agent, dealId))).products;
const baseOf = async (): Promise<DealItemsInput['base']> =>
  (await shown()).items.map(({ variantId, quantity, priceCents }) => ({
    variantId,
    quantity,
    priceCents,
  }));

/** A save as the api makes it: prepare, read the store when asked, write. */
async function save(
  items: DealItemsInput['items'],
  products: StoreProduct[],
  over: Partial<DealItemsInput> = {},
  meanwhile?: () => Promise<unknown>,
) {
  const body = { base: over.base ?? (await baseOf()), items, refresh: over.refresh };
  const store = await inScope((tx) => prepareDealItems(tx, agent, cipher, dealId, body));
  await meanwhile?.();
  const snap: StoreSnapshot | null = store && { store, limits, products };
  return inScope((tx) => setDealItems(tx, agent, dealId, body, snap));
}
const item = (variantId: string, quantity = 1, seenPriceCents?: number) => ({
  variantId,
  quantity,
  ...(seenPriceCents === undefined ? {} : { seenPriceCents }),
});

describe('products on a deal', () => {
  beforeEach(ready);

  it('takes name and price from the store and makes the value their sum (14, 17, 19)', async () => {
    await inScope((tx) => updateDeal(tx, agent, dealId, { valueCents: 50 }));
    await save(
      [item('a', 2, 1000), item('b', 1, 250)],
      [product('a'), product('b', { priceCents: 250, variant: '' })],
    );
    const d = await inScope((tx) => getDeal(tx, agent, dealId));
    expect(d.valueCents).toBe(2250);
    expect(d.products).toMatchObject({
      store: { name: 'Example' },
      items: [
        { variantId: 'a', name: 'Product a', variant: 'M', priceCents: 1000, quantity: 2 },
        { variantId: 'b', quantity: 1, priceCents: 250 },
      ],
    });
    const log = await inScope((tx) => dealActivity(tx, agent, dealId));
    expect(log.items[0]).toMatchObject({
      action: 'deal.items',
      detail: {
        products: [
          { name: 'Product a (M)', from: null, to: { quantity: 2, priceCents: 1000 } },
          { name: 'Product b', from: null, to: { quantity: 1, priceCents: 250 } },
        ],
        valueCents: { from: 50, to: 2250 },
      },
    });
    // criterion 18
    await expect(
      inScope((tx) => updateDeal(tx, agent, dealId, { valueCents: 1 })),
    ).rejects.toMatchObject({ status: 409, code: 'value_from_products' });
    // the same again changes nothing and writes no line
    expect(await save([item('a', 2), item('b', 1)], [])).toBeNull();
  });

  it('never reprices what did not change, and compares the price seen (14)', async () => {
    await save([item('a', 1, 1000), item('b', 2, 1000)], [product('a'), product('b')]);
    const dearer = [product('a', { priceCents: 1500 }), product('b', { priceCents: 1500 })];
    // b grows: it takes the price of now; a keeps the old one
    await expect(save([item('a', 1), item('b', 3, 1000)], dearer)).rejects.toMatchObject({
      status: 422,
      detail: { reason: 'price_changed', name: 'Product b (M)' },
    });
    await save([item('a', 1), item('b', 3, 1500)], dearer);
    expect((await baseOf()).map((b) => b.priceCents)).toEqual([1000, 1500]);
    // fewer units keep the price stored
    await save([item('a', 1), item('b', 1)], []);
    expect((await baseOf()).map((b) => b.priceCents)).toEqual([1000, 1500]);
    // "Update prices": every one still sold, and only with the price that was shown
    await expect(
      save([item('a', 1), item('b', 1, 1500)], dearer, { refresh: true }),
    ).rejects.toMatchObject({ detail: { reason: 'price_changed' } });
    await save([item('a', 1, 1500), item('b', 1, 1500)], dearer, { refresh: true });
    expect((await baseOf()).map((b) => b.priceCents)).toEqual([1500, 1500]);
  });

  it('holds the store limits and stock for what is added (15)', async () => {
    const reason = (over: Partial<StoreProduct>, quantity = 1) =>
      save([item('a', quantity, 1000)], [product('a', over)]).then(
        () => null,
        (e) => e.detail,
      );
    expect(await reason({}, 11)).toEqual({
      reason: 'too_many_units',
      name: 'Product a (M)',
      max: 10,
    });
    expect(await reason({ status: 'off' })).toMatchObject({ reason: 'not_for_sale' });
    expect(await reason({ status: 'sold_out' })).toMatchObject({ reason: 'sold_out' });
    expect(await reason({ available: 0 })).toMatchObject({ reason: 'sold_out' });
    expect(await reason({ available: 2 }, 3)).toMatchObject({ reason: 'short_stock', max: 2 });
    await expect(save([item('gone', 1, 1000)], [])).rejects.toMatchObject({
      detail: { reason: 'not_for_sale' },
    });
    const four = ['a', 'b', 'c', 'd'];
    await expect(
      save(
        four.map((v) => item(v, 1, 1000)),
        four.map((v) => product(v)),
      ),
    ).rejects.toMatchObject({ detail: { reason: 'too_many_products', max: 3 } });
    await expect(
      save([item('a', 1, 1000), item('a', 2, 1000)], [product('a')]),
    ).rejects.toMatchObject({ detail: { reason: 'duplicate' } });
    const priced = product('a', { priceCents: 99_999_999_999 });
    await expect(save([item('a', 2, priced.priceCents)], [priced])).rejects.toMatchObject({
      detail: { reason: 'value_too_high' },
    });
  });

  it('keeps one already there that sold out or left the store (15, 20)', async () => {
    await save([item('a', 2, 1000), item('b', 2, 1000)], [product('a'), product('b')]);
    const now = [product('a', { status: 'sold_out', available: 0 }), product('c')];
    await save([item('a', 1), item('b', 2), item('c', 1, 1000)], now);
    await expect(save([item('a', 2, 1000), item('b', 2), item('c', 1)], now)).rejects.toMatchObject(
      { detail: { reason: 'sold_out' } },
    );
    // updating prices leaves the last one of a product that is gone
    const dearer = [product('a', { status: 'sold_out', priceCents: 1100 }), product('c')];
    await save([item('a', 1, 1100), item('b', 2), item('c', 1, 1000)], dearer, { refresh: true });
    expect((await baseOf()).map((b) => b.priceCents)).toEqual([1100, 1000, 1000]);
  });

  it('refuses a save over products another person changed (16)', async () => {
    await save([item('a', 1, 1000)], [product('a')]);
    await expect(save([item('b', 1, 1000)], [product('b')], { base: [] })).rejects.toMatchObject({
      status: 409,
      code: 'items_changed',
    });
    // also when it changed while the store was being read
    const base = await baseOf();
    await expect(
      save([item('a', 2, 1000)], [product('a')], { base }, () => save([], [])),
    ).rejects.toMatchObject({ code: 'items_changed' });
  });

  it('takes products out with the store off, and none left is no value (17)', async () => {
    await save([item('a', 2, 1000), item('b', 1, 1000)], [product('a'), product('b')]);
    await inScope((tx) => turnStoreOff(tx, admin, storeId));
    await expect(save([item('a', 3, 1000), item('b', 1)], [])).rejects.toMatchObject({
      code: 'store_off',
    });
    await save([item('a', 1)], []);
    expect(await shown()).toMatchObject({ store: null, items: [{ quantity: 1 }] });
    await save([], []);
    const d = await inScope((tx) => getDeal(tx, agent, dealId));
    expect([d.valueCents, d.products]).toMatchObject([null, { store: null, items: [] }]);
    await inScope((tx) => updateDeal(tx, agent, dealId, { valueCents: 70 }));
  });

  it('refuses the prices of a store edited or turned off during the read (5)', async () => {
    const items = [item('a', 1, 1000)];
    await expect(
      save(items, [product('a')], {}, () =>
        update(storeId, input({ readKey: 'new-read-key-0001' })),
      ),
    ).rejects.toMatchObject({ code: 'store_changed' });
    await expect(
      save(items, [product('a')], {}, () => inScope((tx) => turnStoreOff(tx, admin, storeId))),
    ).rejects.toMatchObject({ code: 'store_off' });
  });

  it('changes only an open deal, for a member of the workspace (12, 13, 19)', async () => {
    const one = { base: [], items: [item('a', 1, 1000)] };
    await expect(
      inScope((tx) => prepareDealItems(tx, stranger, cipher, dealId, one)),
    ).rejects.toMatchObject({ status: 404 });
    await expect(inScope((tx) => dealStore(tx, stranger, cipher, dealId))).rejects.toMatchObject({
      status: 404,
    });
    expect(await inScope((tx) => dealStore(tx, agent, cipher, dealId))).toMatchObject({
      id: storeId,
      readKey: KEY,
    });
    await save([item('a', 1, 1000)], [product('a')]);
    await inScope((tx) => updateDeal(tx, agent, dealId, { status: 'won' }));
    await expect(save([], [])).rejects.toMatchObject({ status: 409, code: 'deal_closed' });
    expect((await shown()).items).toHaveLength(1);
    // the deal goes with its products
    await inScope((tx) => deleteDeal(tx, admin, dealId));
    expect(await withSystem(owner.db, (tx) => tx.select().from(dealItems))).toEqual([]);
  });

  it('is isolated by tenant keys', async () => {
    await save([item('a', 1, 1000)], [product('a')]);
    const row = {
      workspaceId: id.z,
      dealId,
      storeId,
      variantId: 'x',
      name: 'X',
      priceCents: 1,
      quantity: 1,
      position: 0,
      pricedAt: new Date(),
    };
    await expect(withSystem(owner.db, (tx) => tx.insert(dealItems).values(row))).rejects.toThrow();
    const other = await withTenant(app.db, { workspaceIds: [id.z] }, (tx) =>
      Promise.all([tx.select().from(dealItems), activeStore(tx, cipher, id.x)]),
    );
    expect(other).toEqual([[], null]);
  });
});
