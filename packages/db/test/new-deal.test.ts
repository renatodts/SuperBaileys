import { randomUUID } from 'node:crypto';
import type { StoreLimits, StoreProduct } from '@superbaileys/store/contract';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import { createField, listFields, updateField } from '../src/contacts.js';
import { createDeal, dealForm, type NewDeal, prepareDeal } from '../src/deal-create.js';
import { setDealTerms } from '../src/deal-terms.js';
import { dealActivity, getDeal, updateDeal } from '../src/deals.js';
import type { Actor } from '../src/inbox.js';
import { createPipeline } from '../src/pipelines.js';
import {
  agencies,
  auditLog,
  companies,
  companyMembers,
  contacts,
  dealFields,
  dealItems,
  dealSales,
  deals,
  stores,
  users,
} from '../src/schema.js';
import {
  createStore,
  endSending,
  STORE_CIPHER_INFO,
  startSending,
  storeToStart,
  storeToTest,
  turnStoreOff,
  turnStoreOn,
  updateStoreRules,
} from '../src/stores.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 84-new-deal-form S1 against Postgres with RLS: a deal with its products, terms, fields and result
// in one save, once for each form.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
const id = { agency: '', x: '', y: '', ana: '', cx: '', cy: '' };
let admin: AiActor & Actor;
let agent: AiActor & Actor;
let yuri: Actor;
let storeId = '';

const limits: StoreLimits = { maxItems: 3, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 };
const info = { name: 'Example', limits };
const product = (variantId: string, over: Partial<StoreProduct> = {}): StoreProduct => ({
  variantId,
  name: `Product ${variantId}`,
  variant: 'M',
  priceCents: 1000,
  status: 'open',
  available: null,
  ...over,
});
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const inY = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string; detail?: Record<string, unknown> }) =>
      e.code ? { code: e.code, ...e.detail } : String(e),
  );

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await asOwner(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    const agencyId = a?.id as string;
    const [x, y] = await tx
      .insert(companies)
      .values([
        { agencyId, name: 'X' },
        { agencyId, name: 'Y' },
      ])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const [cx, cy] = await tx
      .insert(contacts)
      .values([
        { agencyId, companyId: x?.id as string, name: 'Cx' },
        { agencyId, companyId: y?.id as string, name: 'Cy' },
      ])
      .returning();
    await tx.insert(companyMembers).values([
      { agencyId, companyId: x?.id as string, userId: u?.id as string, role: 'admin' },
      { agencyId, companyId: y?.id as string, userId: u?.id as string, role: 'agent' },
    ]);
    Object.assign(id, { agency: agencyId, x: x?.id, y: y?.id, ana: u?.id, cx: cx?.id, cy: cy?.id });
  });
  const who = (company: () => string, role: 'admin' | 'agent') => ({
    id: id.ana,
    name: 'Ana',
    agencyId: id.agency,
    isMaster: false,
    roleIn: (c: string) => (c === company() ? role : null),
  });
  admin = who(() => id.x, 'admin');
  agent = who(() => id.x, 'agent');
  yuri = who(() => id.y, 'agent');
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

beforeEach(async () => {
  await asOwner(async (tx) => {
    await tx.delete(deals);
    await tx.delete(stores);
    await tx.delete(dealFields);
    await tx.delete(auditLog);
  });
  storeId = (
    await inX((tx) =>
      createStore(tx, admin, { cipher, simHosts: ['127.0.0.1'] }, id.x, {
        baseUrl: 'https://store.example/api',
        secrets: {
          readKey: 'store-read-key-0001',
          sendSecret: `whsec_${Buffer.alloc(32, 1).toString('base64')}`,
        },
      }),
    )
  ).id;
  const read = await inX((tx) => storeToTest(tx, admin, cipher, storeId));
  await inX((tx) => turnStoreOn(tx, admin, read, info.name, limits));
  await inX((tx) => endSending(tx, admin, storeId));
});
const startUp = async () => {
  const read = await inX((tx) => storeToStart(tx, admin, cipher, storeId));
  await inX((tx) => startSending(tx, admin, read, info));
};

const item = (variantId: string, quantity = 1, seenPriceCents = 1000) => ({
  variantId,
  quantity,
  seenPriceCents,
});
const terms = { discountCents: 0, shippingCents: null, receivedCents: null };
/** A save as the api makes it: prepare, read the store when asked, write. */
async function create(
  over: Partial<NewDeal> = {},
  o: {
    who?: Actor;
    products?: StoreProduct[];
    limits?: StoreLimits;
    meanwhile?: () => unknown;
  } = {},
) {
  const input: NewDeal = { contactId: id.cx, title: 'Order', ...over };
  const who = o.who ?? agent;
  const store = await inX((tx) => prepareDeal(tx, who, cipher, input));
  await o.meanwhile?.();
  const snap = store && {
    store,
    limits: o.limits ?? limits,
    products: o.products ?? [product('a'), product('b', { priceCents: 250 })],
  };
  return (await inX((tx) => createDeal(tx, who, input, snap))).dealId;
}
const count = async () => (await asOwner((tx) => tx.select().from(deals))).length;
const sales = (dealId: string) =>
  asOwner((tx) => tx.select().from(dealSales).where(eq(dealSales.dealId, dealId)));

describe('a deal with everything it has (3)', () => {
  it('takes the store prices and names, the terms and the fields', async () => {
    const field = { companyId: id.x, key: 'size', label: 'Size', type: 'text' as const };
    await inX((tx) => createField(tx, admin, field, 'deal'));
    const dealId = await create({
      items: [item('a', 2), item('b', 1, 250)],
      terms: { discountCents: 100, shippingCents: 500, receivedCents: null },
      fields: { size: ' G ' },
    });
    const d = await inX((tx) => getDeal(tx, agent, dealId));
    expect(d).toMatchObject({ status: 'open', valueCents: 2650, fields: { size: 'G' } });
    expect(d.products.items.map((i) => [i.name, i.quantity, i.priceCents])).toEqual([
      ['Product a', 2, 1000],
      ['Product b', 1, 250],
    ]);
    expect(d.products.terms).toMatchObject({ discountCents: 100, shippingCents: 500 });
    const { items: rows } = await inX((tx) => dealActivity(tx, agent, dealId));
    expect(rows.map((r) => r.action)).toEqual(['deal.create']);
    expect(rows[0]?.detail).toMatchObject({
      valueCents: 2650,
      fields: ['Size'],
      terms: { discountCents: { from: 0, to: 100 }, shippingCents: { from: null, to: 500 } },
    });
    expect(rows[0]?.detail.products).toHaveLength(2);
  });

  it('is written whole or not at all', async () => {
    const all = { items: [item('a')], won: true };
    expect(await code(create({ ...all, fields: { ghost: 'x' } }))).toEqual({
      code: 'invalid_field',
      key: 'ghost',
    });
    expect(await code(create({ ...all, ownerUserId: randomUUID() }))).toEqual({
      code: 'invalid_owner',
    });
    expect(await code(create({ ...all, stageId: randomUUID() }))).not.toBe('ok');
    expect(await count()).toBe(0);
    expect(await asOwner((tx) => tx.select().from(dealItems))).toEqual([]);
    expect(await asOwner((tx) => tx.select().from(dealSales))).toEqual([]);
  });

  it('has a value of its own or products, and terms only with products', async () => {
    expect(await code(create({ items: [item('a')], valueCents: 5 }))).toEqual({
      code: 'value_from_products',
    });
    expect(await code(create({ valueCents: 5, terms }))).toEqual({ code: 'no_products' });
    const dealId = await create({ valueCents: 5, items: [] });
    expect((await inX((tx) => getDeal(tx, agent, dealId))).valueCents).toBe(5);
  });
});

describe('what the store and the company allow (4, 5)', () => {
  it('refuses what the store would not sell at the price seen', async () => {
    const products = [
      product('a'),
      product('sold', { status: 'sold_out' }),
      product('few', { available: 1 }),
    ];
    const why = (items: ReturnType<typeof item>[]) => code(create({ items }, { products }));
    expect(await why([item('a', 1, 900)])).toMatchObject({ reason: 'price_changed' });
    expect(await why([item('sold')])).toMatchObject({ reason: 'sold_out' });
    expect(await why([item('few', 2)])).toMatchObject({ reason: 'short_stock', max: 1 });
    expect(await why([item('a', 11)])).toMatchObject({ reason: 'too_many_units' });
    expect(await why([item('gone')])).toMatchObject({ code: 'invalid_items' });
    expect(await why([item('a'), item('a')])).toMatchObject({ code: 'invalid_items' });
    expect(await count()).toBe(0);
  });

  it('refuses a read of a store that was turned off meanwhile', async () => {
    const off = () => inX((tx) => turnStoreOff(tx, admin, storeId));
    expect(await code(create({ items: [item('a')] }, { meanwhile: off }))).toEqual({
      code: 'store_off',
    });
    expect(await code(create({ items: [item('a')] }))).toEqual({ code: 'store_off' });
    expect(await create()).toBeTruthy();
  });

  it("keeps to the person's discount, the store's of now, and the lock on money", async () => {
    await inX((tx) =>
      updateStoreRules(tx, admin, storeId, { agentDiscountPercent: 10, agentsMarkReceived: false }),
    );
    const items = [item('a')];
    const off = (discountCents: number) => ({ items, terms: { ...terms, discountCents } });
    expect(await code(create(off(101)))).toMatchObject({ reason: 'discount_too_high', max: 100 });
    expect(await create(off(100))).toBeTruthy();
    expect(await create(off(500), { who: admin })).toBeTruthy();
    const tight = { ...limits, maxDiscountPercent: 5 };
    expect(await code(create(off(100), { who: admin, limits: tight }))).toMatchObject({ max: 50 });
    const paid = { items, terms: { ...terms, receivedCents: 1000 } };
    expect(await code(create(paid))).toEqual({ code: 'received_locked' });
    expect(await create(paid, { who: admin })).toBeTruthy();
  });
});

describe('one deal for each form (6)', () => {
  it('answers the deal already made, before anything else is looked at', async () => {
    const requestId = randomUUID();
    const dealId = await create({ requestId, items: [item('a')] });
    const again = { code: 'deal_exists', id: dealId };
    expect(await code(create({ requestId, items: [item('gone')], stageId: randomUUID() }))).toEqual(
      again,
    );
    expect(
      await code(inX((tx) => createDeal(tx, agent, { contactId: id.cx, title: '', requestId }))),
    ).toEqual(again);
    expect(await count()).toBe(1);
  });

  it('makes one of two at once', async () => {
    const requestId = randomUUID();
    const both = await Promise.all([1, 2].map(() => code(create({ requestId, won: true }))));
    const [d] = await asOwner((tx) => tx.select().from(deals));
    expect(both).toContain('ok');
    expect(both).toContainEqual({ code: 'deal_exists', id: d?.id });
    expect(await count()).toBe(1);
  });

  it("never sees nor stops another company's", async () => {
    const requestId = randomUUID();
    await create({ requestId });
    const other = await inY((tx) =>
      createDeal(tx, yuri, { contactId: id.cy, title: 'Other', requestId }),
    );
    expect(other.companyId).toBe(id.y);
    expect(await count()).toBe(2);
  });
});

describe('a deal born won (7)', () => {
  it('is told to the store once, and again only when it changes', async () => {
    await startUp();
    const second = await inX((tx) => createPipeline(tx, admin, { companyId: id.x, name: 'B2B' }));
    const dealId = await create({
      items: [item('a', 2)],
      won: true,
      pipelineId: second.pipelineId as string,
    });
    const d = await inX((tx) => getDeal(tx, agent, dealId));
    expect(d).toMatchObject({ status: 'won', valueCents: 2000, pipeline: { name: 'B2B' } });
    expect(d.closedAt).toBeTruthy();
    expect(await sales(dealId)).toMatchObject([{ version: 1 }]);
    await inX((tx) =>
      setDealTerms(tx, agent, dealId, { base: terms, terms: { ...terms, shippingCents: 100 } }),
    );
    expect(await sales(dealId)).toMatchObject([{ version: 2 }]);
  });

  it('is not told while the store takes no sales, nor when it has no products', async () => {
    expect(await sales(await create({ items: [item('a')], won: true }))).toEqual([]);
    await startUp();
    expect(await sales(await create({ valueCents: 10, won: true }))).toEqual([]);
    const open = await create({ items: [item('a')] });
    expect(await sales(open)).toEqual([]);
    await inX((tx) => updateDeal(tx, agent, open, { status: 'won' }));
    expect(await sales(open)).toMatchObject([{ version: 1 }]);
  });
});

describe('the form (1, 14)', () => {
  it('has the fields that show when creating, in order, and the store', async () => {
    const add = (key: string, showOnCreate?: boolean) =>
      inX((tx) =>
        createField(
          tx,
          admin,
          { companyId: id.x, key, label: key, type: 'text', showOnCreate },
          'deal',
        ),
      );
    const a = await add('aa');
    await add('bb', false);
    await add('cc');
    const form = () => inX((tx) => dealForm(tx, agent, id.x));
    expect(a.showOnCreate).toBe(true);
    expect((await form()).fields.map((f) => f.key)).toEqual(['aa', 'cc']);
    await inX((tx) => updateField(tx, a.id, admin, { showOnCreate: false }, 'deal'));
    expect(await form()).toMatchObject({
      store: { name: 'Example' },
      sending: false,
      can: { discountPercent: expect.any(Number) },
      fields: [{ key: 'cc' }],
    });
    // nothing changed, nothing in the history
    const same = inX((tx) => updateField(tx, a.id, admin, { showOnCreate: false }, 'deal'));
    expect(await same).toBeNull();
    const all = await inX((tx) => listFields(tx, id.x, 'deal'));
    expect(all.map((f) => f.showOnCreate)).toEqual([false, false, true]);
    await inX((tx) => turnStoreOff(tx, admin, storeId));
    expect(await form()).toMatchObject({ store: null, sending: false });
  });

  it('is of a member of the company', async () => {
    expect(await code(inX((tx) => dealForm(tx, yuri, id.x)))).not.toBe('ok');
    expect(
      await code(inX((tx) => prepareDeal(tx, yuri, cipher, { contactId: id.cx, title: 'x' }))),
    ).not.toBe('ok');
  });
});
