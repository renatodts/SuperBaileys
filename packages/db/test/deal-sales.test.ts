import type { StoreLimits, StoreProduct, StoreSale } from '@superbaileys/store/contract';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { contextOf } from '../src/bot-ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import { mergeContacts, previewMerge } from '../src/contact-merge.js';
import { createDeal } from '../src/deal-create.js';
import { prepareDealItems, setDealItems } from '../src/deal-items.js';
import {
  applySaleAnswer,
  claimSale,
  dealSale,
  failSale,
  HIDDEN_LINK,
  hideSaleLinks,
  holdStore,
  releaseStore,
  renewSale,
  retrySale,
  retryStoreSales,
  type SaleTicket,
  saleLinkText,
  sendSaleLink,
  storeForSweep,
  storeQueue,
  storesToSend,
} from '../src/deal-sales.js';
import { type DealTerms, setDealTerms } from '../src/deal-terms.js';
import { dealActivity, deleteDeal, getDeal, updateDeal } from '../src/deals.js';
import type { Actor } from '../src/inbox.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import {
  contacts,
  conversations,
  customFields,
  dealSales,
  deals,
  instanceSettings,
  messages,
  storeContacts,
  storePanelUsers,
  stores,
  users,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { claimContact } from '../src/store-contacts.js';
import { saleBackoffMs } from '../src/store-outbox.js';
import {
  allowSending,
  createStore,
  endSending,
  STORE_CIPHER_INFO,
  startSending,
  storeToStart,
  storeToTest,
  turnStoreOff,
  turnStoreOn,
  updateStore,
  updateStoreRules,
} from '../src/stores.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 70-store-sale-link against Postgres with RLS: the outbox a trigger writes, who may set which terms,
// the queue and what the store answers.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
const o = { cipher, simHosts: ['127.0.0.1'] };
const id = { x: '', y: '', user: '', bia: '', cx: '', number: '' };
let admin: AiActor & Actor;
let agent: AiActor & Actor;
let bia: AiActor & Actor;
let stranger: AiActor & Actor;
let storeId = '';
let dealId = '';

const whsec = (fill: number) => `whsec_${Buffer.alloc(32, fill).toString('base64')}`;
const limits: StoreLimits = { maxItems: 5, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 };
const info = { name: 'Example', limits };
const product = (variantId: string, priceCents = 1000): StoreProduct => ({
  variantId,
  name: `Product ${variantId}`,
  variant: 'M',
  priceCents,
  status: 'open',
  available: null,
  description: null,
  imageUrl: null,
  productUrl: null,
});
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await asOwner(async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }])
      .returning();
    const us = await tx
      .insert(users)
      .values([
        { name: 'Ana', email: 'ana@x.test', passwordHash: 'x' },
        { name: 'Bia', email: 'bia@x.test', passwordHash: 'x' },
      ])
      .returning();
    const of = { workspaceId: x?.id as string };
    const [n] = await tx
      .insert(waNumbers)
      .values({ ...of, label: 'N' })
      .returning();
    await tx.insert(customFields).values([
      { ...of, key: 'mail', label: 'Mail', type: 'email' },
      { ...of, key: 'note', label: 'Note', type: 'text' },
    ]);
    Object.assign(id, {
      x: x?.id,
      y: y?.id,
      user: us[0]?.id,
      bia: us[1]?.id,
      number: n?.id,
    });
  });
  const who = (uid: string, name: string, role: 'admin' | 'agent' | null) => ({
    id: uid,
    name,
    roleIn: (c: string) => (c === id.x ? role : null),
  });
  admin = who(id.user, 'Ana', 'admin');
  agent = who(id.user, 'Ana', 'agent');
  bia = who(id.bia, 'Bia', 'agent');
  stranger = who(id.user, 'Ana', null);
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const contact = async (over: Partial<typeof contacts.$inferInsert> = {}) => {
  const [c] = await asOwner((tx) =>
    tx
      .insert(contacts)
      .values({ workspaceId: id.x, name: 'Cx', ...over })
      .returning(),
  );
  return c?.id as string;
};
const startUp = async () => {
  const read = await inX((tx) => storeToStart(tx, admin, cipher, storeId));
  return inX((tx) => startSending(tx, admin, read, info));
};
const newDeal = async (contactId = id.cx) =>
  (await inX((tx) => createDeal(tx, agent, { contactId, title: 'Deal', ownerUserId: null })))
    .dealId as string;

beforeEach(async () => {
  await asOwner(async (tx) => {
    await tx.delete(deals);
    await tx.delete(stores);
    await tx.delete(messages);
    await tx.delete(conversations);
    await tx.delete(contacts);
  });
  id.cx = await contact({ phone: '554899990000' });
  storeId = (
    await inX((tx) =>
      createStore(tx, admin, o, id.x, {
        baseUrl: 'https://store.example/api',
        secrets: { readKey: 'store-read-key-0001', sendSecret: whsec(1) },
      }),
    )
  ).id;
  const read = await inX((tx) => storeToTest(tx, admin, cipher, storeId));
  await inX((tx) => turnStoreOn(tx, admin, read, info.name, limits));
  await startUp();
  dealId = await newDeal();
});

const dealNow = (d = dealId) => inX((tx) => getDeal(tx, agent, d));
async function items(
  next: [variant: string, quantity: number, price?: number][],
  who: Actor = agent,
  d = dealId,
  over?: Partial<DealTerms>,
) {
  const now = (await dealNow(d)).products;
  const base = now.items.map((i) => ({
    variantId: i.variantId,
    quantity: i.quantity,
    priceCents: i.priceCents,
  }));
  const body = {
    base,
    items: next.map(([variantId, quantity, price]) => ({
      variantId,
      quantity,
      seenPriceCents: price ?? 1000,
    })),
    ...(over ? { terms: { base: now.terms, terms: { ...now.terms, ...over } } } : {}),
  };
  const store = await inX((tx) => prepareDealItems(tx, who, cipher, d, body));
  const products = next.map(([v, , price]) => product(v, price));
  const snap = store && { store, limits, products };
  return inX((tx) => setDealItems(tx, who, d, body, snap));
}
const status = (to: 'open' | 'won' | 'lost', d = dealId) =>
  inX((tx) => updateDeal(tx, agent, d, { status: to }));
const terms = async (over: Partial<DealTerms>, who: Actor = agent, d = dealId) => {
  const base = (await dealNow(d)).products.terms;
  return inX((tx) => setDealTerms(tx, who, d, { base, terms: { ...base, ...over } }));
};
const win = async (d = dealId) => {
  await items([['a', 2]], agent, d);
  await status('won', d);
};
const saleRow = async (d = dealId) =>
  (await asOwner((tx) => tx.select().from(dealSales).where(eq(dealSales.dealId, d))))[0];
const versionOf = async (d = dealId) => (await saleRow(d))?.version;
const sweepStore = async () => {
  const s = await inX((tx) => storeForSweep(tx, cipher, storeId));
  if (!s) throw new Error('the store waits');
  return s;
};
const claim = async () => {
  const s = await sweepStore();
  return inX((tx) => claimSale(tx, s));
};
const taken = async (): Promise<SaleTicket> => {
  const t = await claim();
  if (!t) throw new Error('nothing to send');
  return t;
};
const LINK = 'https://store.example/venda/1#key-of-the-link';
const saleOf = (version: number, over: Partial<StoreSale> = {}): StoreSale => ({
  id: dealId,
  version,
  state: 'waiting',
  pending: false,
  link: LINK,
  order: null,
  received: false,
  itemsCents: 2000,
  discountCents: 0,
  problem: null,
  ...over,
});
const answer = (sent: SaleTicket | null, sale: StoreSale | null, askedAt = new Date()) =>
  inX((tx) => applySaleAnswer(tx, cipher, { dealId: sent?.dealId ?? dealId, sent, sale, askedAt }));
/** Wins the deal and lets the store answer it. */
const sold = async (over: Partial<StoreSale> = {}) => {
  await win();
  const t = await taken();
  await answer(t, saleOf(t.version, over));
};
const view = (who: Actor = agent) => inX((tx) => dealSale(tx, who, cipher, dealId));
const make = (sets: Partial<typeof dealSales.$inferInsert> | Record<string, unknown>) =>
  asOwner((tx) => tx.update(dealSales).set(sets).where(eq(dealSales.dealId, dealId)));

describe('turning sending on (S1)', () => {
  it('needs the store on and the secret, and only an admin does it (1, 4)', async () => {
    await expect(inX((tx) => storeToStart(tx, agent, cipher, storeId))).rejects.toMatchObject({
      status: 403,
    });
    await expect(inX((tx) => storeToStart(tx, stranger, cipher, storeId))).rejects.toMatchObject({
      status: 404,
    });
    await inX((tx) => turnStoreOff(tx, admin, storeId));
    await expect(inX((tx) => storeToStart(tx, admin, cipher, storeId))).rejects.toMatchObject({
      code: 'store_off',
    });
    await asOwner((tx) => tx.update(stores).set({ active: true, sendSecret: null }));
    await expect(inX((tx) => storeToStart(tx, admin, cipher, storeId))).rejects.toMatchObject({
      code: 'store_secret_required',
    });
  });

  it('refuses a read of the connection from before an edit (1)', async () => {
    await inX((tx) => endSending(tx, admin, storeId));
    const read = await inX((tx) => storeToStart(tx, admin, cipher, storeId));
    await inX((tx) =>
      updateStore(tx, admin, o, storeId, { secrets: { readKey: 'another-read-key-1' } }),
    );
    await expect(inX((tx) => startSending(tx, admin, read, info))).rejects.toMatchObject({
      code: 'store_changed',
    });
  });

  it('goes off with the store and with another address, and forgets what never left (2)', async () => {
    await win();
    const told = await newDeal();
    await items([['a', 1]], agent, told);
    await status('won', told);
    await make({ triedAt: new Date(0) });
    const off = await inX((tx) => turnStoreOff(tx, admin, storeId));
    expect(off.sales.sending).toBe(false);
    expect([await versionOf(), await versionOf(told)]).toEqual([1, undefined]);
    const read = await inX((tx) => storeToTest(tx, admin, cipher, storeId));
    const on = await inX((tx) => turnStoreOn(tx, admin, read, 'Example', limits));
    // it was sending, so it sends again (AD-131)
    expect(on.sales).toMatchObject({ sending: true, paused: false, maxDiscountPercent: 50 });
    const moved = await inX((tx) =>
      updateStore(tx, admin, o, storeId, { baseUrl: 'https://store.example/v2' }),
    );
    expect([moved.active, moved.sales.sending]).toEqual([false, false]);
  });

  it('starts with the store, unless an admin chose not to or the secret is missing (AD-131)', async () => {
    const turn = async () => {
      await inX((tx) => turnStoreOff(tx, admin, storeId));
      const read = await inX((tx) => storeToTest(tx, admin, cipher, storeId));
      return (await inX((tx) => turnStoreOn(tx, admin, read, 'Example', limits))).sales;
    };
    await inX((tx) => endSending(tx, admin, storeId));
    expect(await turn()).toMatchObject({ sending: false, paused: true });
    // chosen again while the store is off: it waits for the store
    expect(await inX((tx) => allowSending(tx, admin, storeId))).toBeNull();
    await inX((tx) => turnStoreOff(tx, admin, storeId));
    const kept = await inX((tx) => allowSending(tx, admin, storeId));
    expect(kept?.sales).toMatchObject({ sending: false, paused: false });
    await asOwner((tx) => tx.update(stores).set({ sendSecret: null }));
    expect(await turn()).toMatchObject({ sending: false, paused: false });
    const secrets = { sendSecret: `whsec_${Buffer.alloc(32, 9).toString('base64')}` };
    const signed = await inX((tx) => updateStore(tx, admin, o, storeId, { secrets }));
    expect(signed.sales).toMatchObject({ sending: true, paused: false });
  });

  it('starts a new moment, and a sale the store has catches up (2, 9)', async () => {
    await sold();
    await inX((tx) => endSending(tx, admin, storeId));
    const other = await newDeal();
    await items([['a', 1]], agent, other);
    await status('won', other);
    await terms({ shippingCents: 500 });
    expect((await view())?.status).toBe('off');
    await startUp();
    expect(await saleRow(other)).toBeUndefined();
    // also when its terms change later
    await terms({ shippingCents: 100 }, agent, other);
    expect(await saleRow(other)).toBeUndefined();
    expect(await taken()).toMatchObject({ dealId, version: 2 });
    // reopening and winning it again sends it
    await status('open', other);
    await status('won', other);
    expect(await versionOf(other)).toBe(1);
  });

  it('keeps the rules, checks them and says in the history what changed (4)', async () => {
    const rules = (input: Parameters<typeof updateStoreRules>[3], who = admin) =>
      inX((tx) => updateStoreRules(tx, who, storeId, input));
    await expect(rules({ agentDiscountPercent: 101 })).rejects.toMatchObject({
      detail: { field: 'agentDiscountPercent' },
    });
    for (const emailField of ['note', 'nope']) {
      await expect(rules({ emailField })).rejects.toMatchObject({
        detail: { field: 'emailField' },
      });
    }
    await expect(rules({ agentsMarkReceived: true }, agent)).rejects.toMatchObject({ status: 403 });
    const v = await rules({ agentsMarkReceived: true, emailField: 'mail' });
    expect(v.sales).toMatchObject({
      agentDiscountPercent: 10,
      agentsMarkReceived: true,
      emailField: 'mail',
    });
    expect((await rules({ emailField: null })).sales.emailField).toBeNull();
  });

  it('is covered by RLS', async () => {
    expect(await findRlsGaps(owner.sql)).toEqual([]);
    await win();
    const other = { workspaceIds: [id.y] };
    expect(await withTenant(app.db, other, (tx) => tx.select().from(dealSales))).toEqual([]);
  });
});

describe('discount, shipping and money received (S2)', () => {
  beforeEach(() => items([['a', 10]]));

  it('makes the value products - discount + shipping, 0 apart from none (5)', async () => {
    await terms({ discountCents: 1000, shippingCents: 1500 });
    expect((await dealNow()).valueCents).toBe(10_500);
    await terms({ shippingCents: 0 });
    expect((await dealNow()).products.terms).toEqual({
      discountCents: 1000,
      shippingCents: 0,
      receivedCents: null,
    });
    await terms({ shippingCents: null });
    const d = await dealNow();
    expect([d.valueCents, d.products.terms.shippingCents]).toEqual([9000, null]);
    const log = await inX((tx) => dealActivity(tx, agent, dealId));
    expect(log.items[0]).toMatchObject({
      action: 'deal.terms',
      detail: {
        changes: { shippingCents: { from: 0, to: null } },
        valueCents: { from: 9000, to: 9000 },
      },
    });
  });

  it('holds the discount to the lower of the two limits (5)', async () => {
    await expect(terms({ discountCents: 1001 })).rejects.toMatchObject({
      status: 422,
      code: 'invalid_terms',
      detail: { reason: 'discount_too_high', max: 1000 },
    });
    await terms({ discountCents: 5000 }, admin);
    await expect(terms({ discountCents: 5001 }, admin)).rejects.toMatchObject({
      detail: { max: 5000 },
    });
    // one already above the limit stays while something else changes
    await terms({ shippingCents: 100 });
    await inX((tx) => updateStoreRules(tx, admin, storeId, { agentDiscountPercent: 80 }));
    expect((await dealNow()).products.can).toEqual({ discountPercent: 50, receive: false });
    await expect(terms({ shippingCents: -1 })).rejects.toMatchObject({
      detail: { reason: 'amount' },
    });
  });

  it('locks the sale of a received amount for who may not mark it (6)', async () => {
    const locked = { status: 403, code: 'received_locked' };
    await expect(terms({ receivedCents: 10_000 })).rejects.toMatchObject(locked);
    // another amount is kept: only the store decides, and the page warns
    await terms({ receivedCents: 1 }, admin);
    await expect(terms({ shippingCents: 5 })).rejects.toMatchObject(locked);
    await expect(terms({ receivedCents: null })).rejects.toMatchObject(locked);
    await expect(items([['a', 1]])).rejects.toMatchObject(locked);
    await inX((tx) => updateStoreRules(tx, admin, storeId, { agentsMarkReceived: true }));
    await items([['a', 9]]);
    await terms({ receivedCents: null });
  });

  it('takes the mark off a lost deal that is reopened, not off a won one (6)', async () => {
    await terms({ receivedCents: 10_000 }, admin);
    await status('won');
    await status('open');
    expect((await dealNow()).products.terms.receivedCents).toBe(10_000);
    await status('lost');
    await status('open');
    expect((await dealNow()).products.terms.receivedCents).toBeNull();
    const log = await inX((tx) => dealActivity(tx, agent, dealId));
    expect(log.items.map((l) => l.action)).toContain('deal.terms');
  });

  it('refuses a stale save, a lost deal and one without products (7)', async () => {
    const base = (await dealNow()).products.terms;
    await terms({ shippingCents: 5 });
    await expect(
      inX((tx) => setDealTerms(tx, agent, dealId, { base, terms: { ...base, shippingCents: 6 } })),
    ).rejects.toMatchObject({ code: 'terms_changed' });
    await status('lost');
    await expect(terms({ shippingCents: 7 })).rejects.toMatchObject({ code: 'deal_closed' });
    const empty = await newDeal();
    await expect(terms({ shippingCents: 7 }, agent, empty)).rejects.toMatchObject({
      code: 'no_products',
    });
    await expect(terms({ shippingCents: 7 }, stranger)).rejects.toMatchObject({ status: 404 });
  });

  it('never lets fewer products make the discount pass the limit (7)', async () => {
    await terms({ discountCents: 1000 });
    await expect(items([['a', 9]])).rejects.toMatchObject({
      status: 422,
      detail: { reason: 'discount_too_high', max: 900 },
    });
    await terms({ discountCents: 3000 }, admin);
    // the share gets smaller: an agent may add products to what an admin gave
    await items([
      ['a', 10],
      ['b', 1],
    ]);
    await items([['a', 6]], admin);
    expect((await dealNow()).valueCents).toBe(3000);
    await items([]);
    const d = await dealNow();
    expect([d.valueCents, d.products.terms.discountCents]).toEqual([null, 0]);
  });
});

describe('products and terms in one save (85-deal-page 1, 2)', () => {
  const both = (
    next: [string, number, number?][],
    over: Partial<DealTerms>,
    who: Actor = agent,
    d = dealId,
  ) => items(next, who, d, over);

  it('is one version of a won sale and one line of history', async () => {
    await win();
    const before = (await versionOf()) as number;
    const lines = async () => (await inX((tx) => dealActivity(tx, agent, dealId))).items;
    const had = (await lines()).length;
    await both([['a', 5]], { discountCents: 500, shippingCents: 300 });
    expect(await versionOf()).toBe(before + 1);
    const d = await dealNow();
    expect([d.valueCents, d.products.terms.discountCents]).toEqual([4800, 500]);
    const now = await lines();
    expect(now).toHaveLength(had + 1);
    expect(now[0]).toMatchObject({
      action: 'deal.items',
      detail: { terms: { discountCents: { from: 0, to: 500 }, shippingCents: { to: 300 } } },
    });
  });

  it('checks the discount against the new sum, and writes nothing when it is refused', async () => {
    await items([['a', 5]]);
    // 10% of 5000 is the agent's; of 1000 it is 100
    await expect(both([['a', 1]], { discountCents: 500 })).rejects.toMatchObject({
      code: 'invalid_terms',
      detail: { reason: 'discount_too_high', max: 100 },
    });
    await both([['a', 5]], { discountCents: 500 });
    // one nobody touched follows the rule of the products
    await expect(both([['a', 1]], { shippingCents: 5 })).rejects.toMatchObject({
      code: 'invalid_items',
      detail: { reason: 'discount_too_high' },
    });
    await expect(both([['a', 6]], { receivedCents: 5500 })).rejects.toMatchObject({
      code: 'received_locked',
    });
    expect((await dealNow()).products.items[0]?.quantity).toBe(5);
    await both([['a', 1]], { discountCents: 100 });
    expect((await dealNow()).valueCents).toBe(900);
  });

  it('refuses terms that somebody changed, and terms of no product', async () => {
    await items([['a', 2]]);
    const base = (await dealNow()).products;
    await terms({ shippingCents: 5 });
    const body = {
      base: base.items.map(({ variantId, quantity, priceCents }) => ({
        variantId,
        quantity,
        priceCents,
      })),
      items: [{ variantId: 'a', quantity: 1 }],
      terms: { base: base.terms, terms: { ...base.terms, shippingCents: 9 as number | null } },
    };
    const save = (b: typeof body) => inX((tx) => setDealItems(tx, agent, dealId, b, null));
    await expect(save(body)).rejects.toMatchObject({ code: 'terms_changed' });
    const now = (await dealNow()).products.terms;
    await expect(
      save({ ...body, items: [], terms: { base: now, terms: now } }),
    ).rejects.toMatchObject({ code: 'no_products' });
    expect((await dealNow()).products.items[0]?.quantity).toBe(2);
  });

  it('with the same products is a save of the terms, also where products no longer change', async () => {
    await items([['a', 2]]);
    await asOwner((tx) => tx.update(stores).set({ sending: false }).where(eq(stores.id, storeId)));
    await status('won');
    await expect(both([['a', 1]], { shippingCents: 7 })).rejects.toMatchObject({
      code: 'deal_closed',
    });
    await both([['a', 2]], { shippingCents: 7 });
    expect((await dealNow()).valueCents).toBe(2007);
  });
});

describe('what makes a version (S3)', () => {
  it('starts when a deal with products is won, and one save is one version (8, 9)', async () => {
    await items([['a', 2]]);
    expect(await saleRow()).toBeUndefined();
    await status('won');
    const first = await saleRow();
    expect(first).toMatchObject({ version: 1, won: true, settledVersion: 0, triedAt: null });
    await items([
      ['a', 1],
      ['b', 3],
    ]);
    const second = await saleRow();
    expect(second).toMatchObject({ version: 2, won: true });
    expect(second?.messageId).not.toBe(first?.messageId);
    const plain = await newDeal();
    await status('won', plain);
    expect(await saleRow(plain)).toBeUndefined();
  });

  it('grows with what the store sees and with nothing else (8)', async () => {
    await win();
    const steps: [string, () => Promise<unknown>, number][] = [
      ['title', () => inX((tx) => updateDeal(tx, agent, dealId, { title: 'New' })), 1],
      ['owner', () => inX((tx) => updateDeal(tx, agent, dealId, { ownerUserId: null })), 1],
      ['value', () => asOwner((tx) => tx.update(deals).set({ valueCents: 5 })), 1],
      ['contact name', () => asOwner((tx) => tx.update(contacts).set({ name: 'Other' })), 1],
      ['shipping 0', () => terms({ shippingCents: 0 }), 2],
      ['discount', () => terms({ discountCents: 100 }), 3],
      ['received', () => terms({ receivedCents: 1900 }, admin), 4],
      ['a script', () => asOwner((tx) => tx.update(deals).set({ shippingCents: 1 })), 5],
      [
        'back and forth',
        () =>
          asOwner(async (tx) => {
            await tx.update(deals).set({ shippingCents: 2 });
            await tx.update(deals).set({ shippingCents: 1 });
          }),
        5,
      ],
      ['reopened', () => status('open'), 6],
      ['changed while open', () => terms({ shippingCents: 9 }, admin), 6],
      ['lost', () => status('lost'), 6],
    ];
    for (const [name, step, version] of steps) {
      await step();
      expect([name, await versionOf()]).toEqual([name, version]);
    }
    expect(await saleRow()).toMatchObject({ won: false, shape: 'lost' });
  });

  it('tells of a deal deleted or left without products (8)', async () => {
    await win();
    await items([]);
    expect(await saleRow()).toMatchObject({ version: 2, won: false });
    await items([['a', 1]]);
    expect(await versionOf()).toBe(3);
    await inX((tx) => deleteDeal(tx, admin, dealId));
    expect(await saleRow()).toMatchObject({ version: 4, won: false });
  });

  it('follows the contact of a merge (8)', async () => {
    await win();
    const kept = await contact({ name: 'Kept' });
    const p = await inX((tx) => previewMerge(tx, admin, kept, id.cx));
    await inX((tx) => mergeContacts(tx, admin, kept, id.cx, p.version));
    expect(await versionOf()).toBe(2);
    expect((await taken()).event).toMatchObject({ data: { contact: { id: kept } } });
  });

  it('writes nothing when the change does not reach the commit (8)', async () => {
    await win();
    await expect(
      inX(async (tx) => {
        await updateDeal(tx, agent, dealId, { status: 'open' });
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await versionOf()).toBe(1);
  });

  it('two changes at once are two versions, never the same one (8)', async () => {
    await win();
    await Promise.all([
      inX((tx) => tx.update(deals).set({ shippingCents: 1 }).where(eq(deals.id, dealId))),
      inX((tx) => tx.update(deals).set({ discountCents: 1 }).where(eq(deals.id, dealId))),
    ]);
    expect(await versionOf()).toBe(3);
  });

  it('never sends a sale or a price of another store to this one (3, 10)', async () => {
    await sold();
    const open = await newDeal();
    await items([['a', 1]], agent, open);
    await inX((tx) =>
      updateStore(tx, admin, o, storeId, {
        baseUrl: 'https://other.example/api',
        secrets: { readKey: 'store-read-key-0002', sendSecret: whsec(2) },
      }),
    );
    const read = await inX((tx) => storeToTest(tx, admin, cipher, storeId));
    await inX((tx) => turnStoreOn(tx, admin, read, 'Other', limits));
    await inX((tx) => endSending(tx, admin, storeId));
    // the same id may be something else there (120-product-photos criterion 3)
    const current = async () =>
      (await inX((tx) => getDeal(tx, agent, open))).products.items[0]?.current;
    expect(await current()).toBe(false);
    // the products of before are only a problem when they would be sent
    await status('won', open);
    await status('open', open);
    await startUp();
    await expect(status('won', open)).rejects.toMatchObject({
      status: 409,
      code: 'products_of_other_store',
      detail: { name: 'Product a' },
    });
    await terms({ shippingCents: 5 });
    expect([await claim(), await view()]).toEqual([null, null]);
    await status('open');
    expect(await claim()).toBeNull();
    // priced again and won again, it starts over there
    await items([]);
    await items([['a', 1]]);
    await status('won');
    expect(await saleRow()).toMatchObject({ version: 2, triedAt: null, state: null, link: null });
    expect(await taken()).toMatchObject({ event: { type: 'sale.won' } });
  });
});

describe('a store in another currency (128-store-currency criterion 10)', () => {
  const currency = (c: string) =>
    asOwner((tx) =>
      tx
        .insert(instanceSettings)
        .values({ id: 1, currency: c })
        .onConflictDoUpdate({ target: instanceSettings.id, set: { currency: c } }),
    );
  const offAndOn = async (...currencies: string[]) => {
    await inX((tx) => turnStoreOff(tx, admin, storeId));
    for (const c of currencies) await currency(c);
    const read = await inX((tx) => storeToTest(tx, admin, cipher, storeId));
    await inX((tx) => turnStoreOn(tx, admin, read, info.name, limits));
  };
  const known = async () => {
    const now = sql`(select s.site_since from stores s where s.id = ${storeId})`;
    return asOwner(async (tx) => ({
      contacts: await tx.$count(storeContacts, sql`${storeContacts.startedAt} >= ${now}`),
      people: await tx.$count(storePanelUsers, sql`${storePanelUsers.seenAt} >= ${now}`),
    }));
  };
  afterEach(() => currency('BRL'));

  it('sends no amount of before, and keeps who bought and who sells', async () => {
    await sold();
    await terms({ discountCents: 100 });
    const open = await newDeal();
    await items([['a', 5]], agent, open, { discountCents: 150, shippingCents: 777 });
    await asOwner((tx) =>
      tx.insert(storePanelUsers).values([
        { workspaceId: id.x, storeId, personId: 'p1' },
        { workspaceId: id.x, storeId, personId: 'gone', seenAt: new Date(0) },
      ]),
    );
    expect(await known()).toEqual({ contacts: 1, people: 1 });
    await offAndOn('USD');
    expect(await known()).toEqual({ contacts: 1, people: 1 });
    expect(await claim()).toBeNull();
    await terms({ shippingCents: 5 });
    expect(await claim()).toBeNull();
    await expect(status('won', open)).rejects.toMatchObject({ code: 'products_of_other_store' });
    // the products taken again: only what was typed now is a term of the sale
    await items(
      [
        ['a', 5],
        ['b', 1],
      ],
      agent,
      open,
    );
    await expect(status('won', open)).rejects.toMatchObject({ code: 'products_of_other_store' });
    await items([['b', 2]], agent, open, { shippingCents: 20 });
    await status('won', open);
    const sent = await taken();
    expect(sent).toMatchObject({
      dealId: open,
      event: { data: { discountCents: 0, shippingCents: 20 } },
    });
  });

  it('still tells a buyer who was waiting to be told', async () => {
    await win();
    await offAndOn('USD');
    const s = await sweepStore();
    expect(await inX((tx) => claimContact(tx, s))).toMatchObject({ contactId: id.cx });
  });

  it('goes on as it was when the currency is the same in the end', async () => {
    await sold();
    await terms({ discountCents: 100 });
    await offAndOn('USD', 'BRL');
    expect(await taken()).toMatchObject({ dealId, event: { data: { discountCents: 100 } } });
  });
});

describe('the queue (S3)', () => {
  it('names the stores with work, of active workspaces only (11)', async () => {
    expect(await storesToSend(app.db)).toEqual([]);
    await win();
    const ref = { workspaceId: id.x, storeId };
    expect(await storesToSend(app.db)).toEqual([ref]);
    await asOwner((tx) => tx.update(workspaces).set({ status: 'archived' }));
    expect(await storesToSend(app.db)).toEqual([]);
    await asOwner((tx) => tx.update(workspaces).set({ status: 'active' }));
    await taken();
    // whoever bought is due too (72-store-contacts)
    const s = await sweepStore();
    expect(await inX((tx) => claimContact(tx, s))).toMatchObject({ contactId: id.cx });
    expect(await storesToSend(app.db)).toEqual([]);
  });

  it('sends the whole sale as it is now, with the contact as it may leave (11, 12)', async () => {
    const other = await contact({
      name: 'Private note',
      savedName: 'Private note',
      pushName: 'Lu',
      jid: '5511988887777@s.whatsapp.net',
      customFields: { mail: 'lu@x.test' },
    });
    await asOwner((tx) => tx.update(deals).set({ contactId: other }));
    await items([
      ['b', 1],
      ['a', 2],
    ]);
    await terms({ discountCents: 100, shippingCents: 0 });
    await terms({ receivedCents: 2900 }, admin);
    await status('won');
    const first = await taken();
    expect(first.event).toEqual({
      type: 'sale.won',
      data: {
        id: dealId,
        version: 1,
        contact: {
          id: other,
          name: 'Lu',
          whatsapp: '5511988887777',
          email: null,
          conversationUrl: null,
        },
        items: [
          { variantId: 'b', quantity: 1 },
          { variantId: 'a', quantity: 2 },
        ],
        discountCents: 100,
        shippingCents: 0,
        received: true,
        renewedAt: null,
        linkSentAt: null,
        receivedCents: 2900,
      },
    });
    await inX((tx) => updateStoreRules(tx, admin, storeId, { emailField: 'mail' }));
    await make({ nextAt: new Date(0) });
    const again = await taken();
    expect(again.messageId).toBe(first.messageId);
    expect(again.event).toMatchObject({ data: { contact: { email: 'lu@x.test' } } });
  });

  it('completes the ninth digit of a mobile, and only of one (12)', async () => {
    await win();
    const whatsapp = async (phone: string | null) => {
      await asOwner((tx) => tx.update(contacts).set({ phone, name: null }));
      await make({ nextAt: new Date(0) });
      const { event } = await taken();
      return event.type === 'sale.won' ? event.data.contact.whatsapp : undefined;
    };
    expect(await whatsapp('554899990000')).toBe('5548999990000');
    expect(await whatsapp('5548999990000')).toBe('5548999990000');
    expect(await whatsapp('554832220000')).toBe('554832220000');
    expect(await whatsapp('351912345678')).toBe('351912345678');
    expect(await whatsapp(null)).toBeNull();
  });

  it('leaves out the shipping nobody agreed (5, 11)', async () => {
    await win();
    const { event } = await taken();
    expect(event.data).not.toHaveProperty('shippingCents');
    expect(event.data).not.toHaveProperty('receivedCents');
  });

  it('takes a sale once at a time, two workers together (16)', async () => {
    await win();
    const two = await Promise.all([claim(), claim()]);
    expect(two.filter(Boolean)).toHaveLength(1);
    expect(await claim()).toBeNull();
    // the worker died: after the lease the same message goes again
    await make({ nextAt: new Date(0) });
    expect((await taken()).messageId).toBe(two.find(Boolean)?.messageId);
  });

  it('never tells of a sale that was lost before it left, and tells of one that left (11)', async () => {
    await win();
    await status('open');
    expect(await claim()).toBeNull();
    expect(await saleRow()).toMatchObject({ settledVersion: 2, triedAt: null });
    expect(await view()).toBeNull();
    await status('won');
    await taken();
    await status('open');
    expect((await taken()).event).toEqual({ type: 'sale.lost', data: { id: dealId, version: 4 } });
  });

  it('loses a won deal at once: one message, its own value, and the link it had (111-deal-actions 2, 7)', async () => {
    await sold({ itemsCents: 2600 });
    expect(await dealNow()).toMatchObject({ valueCents: 2600 });
    expect(await view()).toMatchObject({ hadLink: true, returned: false, link: LINK });
    await status('lost');
    expect(await dealNow()).toMatchObject({ status: 'lost', valueCents: 2000 });
    expect(await saleRow()).toMatchObject({ version: 2, won: false, itemsCents: null });
    const t = await taken();
    expect(t.event).toEqual({ type: 'sale.lost', data: { id: dealId, version: 2 } });
    await answer(t, saleOf(2, { state: 'canceled', link: null }));
    expect(await view()).toMatchObject({ hadLink: true, link: null, state: 'canceled' });
    expect(await claim()).toBeNull();
    await expect(status('won')).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('stops with a store turned off or edited in the middle of a sweep (2)', async () => {
    await win();
    const s = await sweepStore();
    await inX((tx) => updateStore(tx, admin, o, storeId, { secrets: { sendSecret: whsec(3) } }));
    expect(await inX((tx) => claimSale(tx, s))).toBeNull();
    await inX((tx) => endSending(tx, admin, storeId));
    expect(await inX((tx) => storeForSweep(tx, cipher, storeId))).toBeNull();
  });

  it('repeats a failure later and later, and stops after three days (14)', async () => {
    expect([1, 2, 3, 6, 7, 40].map((n) => saleBackoffMs(n) / 60_000)).toEqual([
      1, 2, 4, 32, 60, 60,
    ]);
    await win();
    const t = await taken();
    await inX((tx) => failSale(tx, t, { refused: false, code: 'busy' }));
    const r = await saleRow();
    expect(r).toMatchObject({ attempts: 1, code: 'busy', settledVersion: 0 });
    const wait = (r?.nextAt?.getTime() ?? 0) - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThan(61_000);
    expect(await view()).toMatchObject({ status: 'waiting', code: 'busy', link: null });
    await make({ failingSince: sql`now() - interval '73 hours'`, nextAt: new Date(0) });
    await inX(async (tx) =>
      failSale(tx, (await claimSale(tx, await sweepStore())) as SaleTicket, {
        refused: false,
        code: 'busy',
      }),
    );
    expect(await view()).toMatchObject({ status: 'given_up', can: { retry: true } });
    expect(await claim()).toBeNull();
    await inX((tx) => retrySale(tx, agent, dealId));
    expect(await taken()).toMatchObject({ version: 1, messageId: t.messageId });
    await expect(inX((tx) => retrySale(tx, agent, dealId))).rejects.toMatchObject({
      code: 'cannot_retry',
    });
  });

  it('a refusal settles that version and names the product; a change goes again (15)', async () => {
    await items([
      ['a', 1],
      ['b', 1],
    ]);
    await status('won');
    const refusal = { refused: true as const, code: 'invalid', field: 'data.items.1.variantId' };
    const t = await taken();
    await inX((tx) => failSale(tx, t, refusal));
    expect(await view()).toMatchObject({
      status: 'refused',
      code: 'invalid',
      product: 'Product b (M)',
      link: null,
    });
    expect(await claim()).toBeNull();
    await items([['a', 1]]);
    expect(await view()).toMatchObject({ status: 'sending', code: null, product: null });
    // a late refusal of the old version says nothing of the new one
    await inX((tx) => failSale(tx, t, refusal));
    expect(await taken()).toMatchObject({ version: 2 });
  });

  it('holds the whole store, shows why, and lets it go (13, 14, 28)', async () => {
    await win();
    const other = await newDeal();
    await win(other);
    const s = await sweepStore();
    const t = await taken();
    await inX((tx) => holdStore(tx, s, 'bad_signature', t));
    expect(await storesToSend(app.db)).toEqual([]);
    expect(await inX((tx) => storeQueue(tx, storeId))).toMatchObject({
      waiting: 2,
      givenUp: 0,
      hold: { code: 'bad_signature' },
    });
    expect(await saleRow(other)).toMatchObject({ code: 'bad_signature', attempts: 0 });
    const next = Date.parse((await view())?.nextAt ?? '');
    expect(next - Date.now()).toBeGreaterThan(50_000);
    await asOwner((tx) => tx.update(stores).set({ holdUntil: new Date(0) }));
    await asOwner((tx) =>
      tx
        .update(dealSales)
        .set({ failingSince: sql`now() - interval '73 hours'` })
        .where(eq(dealSales.dealId, other)),
    );
    await inX((tx) => holdStore(tx, s, 'unreachable'));
    const [row] = await asOwner((tx) => tx.select().from(stores));
    expect(row).toMatchObject({ holdCount: 2, holdCode: 'unreachable' });
    expect((row?.holdUntil?.getTime() ?? 0) - Date.now()).toBeGreaterThan(110_000);
    await inX((tx) => deleteDeal(tx, admin, other));
    await make({ nextAt: null });
    expect(await inX((tx) => storeQueue(tx, storeId))).toMatchObject({ givenUp: 1 });
    await expect(inX((tx) => retryStoreSales(tx, agent, storeId))).rejects.toMatchObject({
      status: 403,
    });
    await inX((tx) => retryStoreSales(tx, admin, storeId));
    expect(await inX((tx) => storeQueue(tx, storeId))).toMatchObject({ givenUp: 0, hold: null });
    expect(await storesToSend(app.db)).toHaveLength(1);
    await inX((tx) => holdStore(tx, s, 'busy'));
    await inX((tx) => releaseStore(tx, storeId));
    expect(await storesToSend(app.db)).toHaveLength(1);
  });
});

describe('what the store answers (S3, S4)', () => {
  it('gives the link, sealed, and the value the store charges (18, 26)', async () => {
    await win();
    await terms({ discountCents: 100, shippingCents: 50 });
    const t = await taken();
    await answer(t, saleOf(t.version, { itemsCents: 2200 }));
    expect((await dealNow()).valueCents).toBe(2150);
    const log = await inX((tx) => dealActivity(tx, agent, dealId));
    expect(log.items[0]).toMatchObject({
      actorName: 'Example',
      detail: { changes: { valueCents: { from: 1950, to: 2150 } } },
    });
    expect(await view()).toMatchObject({ status: 'settled', link: LINK, itemsCents: 2200 });
    const r = await saleRow();
    expect(r?.link?.toString('latin1')).not.toContain('store.example');
    // the value written with the answer makes no version
    expect([r?.version, r?.settledVersion]).toEqual([t.version, t.version]);
    expect(JSON.stringify([log, await dealNow()])).not.toContain('key-of-the-link');
    await expect(view(stranger)).rejects.toMatchObject({ status: 404 });
    // opened again, it is worth its own products again
    await status('open');
    expect((await dealNow()).valueCents).toBe(1950);
  });

  it('drops an old answer, and keeps the value while something is pending (18)', async () => {
    await win();
    const t = await taken();
    await terms({ shippingCents: 500 });
    await answer(t, saleOf(1, { itemsCents: 9000 }));
    // the version before was answered: the value waits for the newest one
    expect((await dealNow()).valueCents).toBe(2500);
    expect(await view()).toMatchObject({ status: 'sending', link: null });
    const next = await taken();
    await answer(next, saleOf(1, { pending: true, state: 'paying', itemsCents: 9000 }));
    expect((await dealNow()).valueCents).toBe(2500);
    expect(await view()).toMatchObject({ status: 'settled', pending: true, link: null });
    const now = new Date();
    await answer(null, saleOf(2, { state: 'ordered', order: '1042' }), now);
    await answer(null, saleOf(2), new Date(now.getTime() - 1000));
    expect(await view()).toMatchObject({ state: 'ordered', orderNumber: '1042' });
  });

  it('goes above a version the store has and this database does not (18)', async () => {
    await win();
    const t = await taken();
    await answer(t, saleOf(7));
    expect(await saleRow()).toMatchObject({ version: 8, settledVersion: 0, acceptedVersion: 0 });
    expect((await taken()).version).toBe(8);
  });

  it('a change during the request leaves the new version due (16)', async () => {
    await win();
    const t = await taken();
    await terms({ shippingCents: 5 });
    await answer(t, saleOf(1));
    expect(await saleRow()).toMatchObject({ version: 2, settledVersion: 0, acceptedVersion: 1 });
    expect((await taken()).version).toBe(2);
  });

  it('a lost sale the store says nothing of is canceled (11)', async () => {
    await sold();
    await status('open');
    const t = await taken();
    await answer(t, null);
    expect(await view()).toMatchObject({ won: false, status: 'settled', state: 'canceled' });
  });

  it('takes no change once the order is paid (7, 7a)', async () => {
    await sold({ state: 'ordered', order: '1042' });
    for (const change of [() => terms({ shippingCents: 1 }), () => items([['a', 1]])]) {
      await expect(change()).rejects.toMatchObject({ status: 409, code: 'sale_ordered' });
    }
  });

  it('offers the link only while it can be used (25)', async () => {
    await sold();
    const link = async (sets: Record<string, unknown>) => {
      const before = await saleRow();
      if (Object.keys(sets).length) await make(sets);
      const v = await view();
      await make({ ...before });
      return v?.link;
    };
    expect(await link({})).toBe(LINK);
    expect(await link({ state: 'paying' })).toBe(LINK);
    for (const sets of [
      { state: 'ordered' },
      { state: 'canceled' },
      { state: 'something_new' },
      { problem: 'sold_out' },
      { problem: 'something_new' },
      { pending: true },
      { version: 2 },
      { code: 'invalid' },
    ]) {
      expect(await link(sets), JSON.stringify(sets)).toBeNull();
    }
    await status('open');
    expect((await view())?.link).toBeNull();
  });

  it('renews an expired link that has no order, and nothing else (22)', async () => {
    await sold();
    const renew = () => inX((tx) => renewSale(tx, agent, dealId));
    await expect(renew()).rejects.toMatchObject({ code: 'cannot_renew' });
    await answer(null, saleOf(1, { problem: 'link_expired' }));
    expect(await view()).toMatchObject({ link: null, can: { renew: true } });
    await renew();
    await expect(renew()).rejects.toMatchObject({ code: 'cannot_renew' });
    const t = await taken();
    expect(t.version).toBe(2);
    await answer(t, saleOf(2, { itemsCents: 2400 }));
    expect(await view()).toMatchObject({ link: LINK, problem: null });
    expect((await dealNow()).valueCents).toBe(2400);
  });
});

describe('the link to the customer (S4)', () => {
  const conversation = async (over: Partial<typeof conversations.$inferInsert> = {}) => {
    const [c] = await asOwner((tx) =>
      tx
        .insert(conversations)
        .values({
          workspaceId: id.x,
          waNumberId: id.number,
          contactId: id.cx,
          ...over,
        })
        .returning(),
    );
    return c?.id as string;
  };
  const send = (key = '00000000-0000-4000-8000-000000000001', who: Actor = agent) =>
    inX((tx) => sendSaleLink(tx, who, cipher, dealId, key));
  const sent = () =>
    asOwner((tx) =>
      tx.select().from(messages).where(eq(messages.direction, 'out')).orderBy(asc(messages.id)),
    );

  it('sends one ordinary message, also when it is asked twice (24)', async () => {
    await sold();
    await expect(send()).rejects.toMatchObject({ code: 'no_conversation' });
    expect((await view())?.to.conversationId).toBeNull();
    await asOwner((tx) => tx.update(contacts).set({ jid: '554899990000@s.whatsapp.net' }));
    const c = await conversation();
    const first = await send();
    expect(first).toMatchObject({ conversationId: c, send: { text: saleLinkText(LINK) } });
    expect((await send()).messageId).toBe(first.messageId);
    expect(await sent()).toHaveLength(1);
    expect(await view()).toMatchObject({
      to: { name: 'Cx', conversationId: c },
      sent: { by: 'Ana', conversationId: c, old: false },
    });
    // whoever may not answer there cannot send it, and knows who does (85-deal-page 4)
    expect((await view())?.to.heldBy).toBeNull();
    expect((await view(bia))?.to.heldBy).toBe('Ana');
    // renewed or won again after it was sent, the customer should hear of it
    await make({ renewedAt: new Date(Date.now() + 1000) });
    expect((await view())?.sent?.old).toBe(true);
    await make({ renewedAt: null });
    const log = await inX((tx) => dealActivity(tx, agent, dealId));
    expect(log.items.filter((l) => l.action === 'deal.link_send')).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain('key-of-the-link');
    // somebody else's conversation answers as it does there
    await expect(send('00000000-0000-4000-8000-000000000002', bia)).rejects.toMatchObject({
      code: 'not_owner',
      detail: { ownerName: 'Ana' },
    });
    await answer(null, saleOf(1, { problem: 'sold_out' }));
    await expect(send('00000000-0000-4000-8000-000000000003')).rejects.toMatchObject({
      code: 'no_link',
    });
  });

  it('goes to the contact of now, never to the conversation of another (24)', async () => {
    const c = await conversation();
    await inX((tx) => updateDeal(tx, agent, dealId, { conversationId: c }));
    await sold();
    const other = await contact({ name: 'Other' });
    await asOwner((tx) =>
      tx
        .update(deals)
        .set({ contactId: other })
        .where(and(eq(deals.id, dealId))),
    );
    expect((await view())?.to).toMatchObject({ name: 'Other', conversationId: null });
  });

  it('goes to the conversation on screen, only when it is of the contact (88-chat-sales-panel 13)', async () => {
    await sold();
    await asOwner((tx) => tx.update(contacts).set({ jid: '554899990000@s.whatsapp.net' }));
    const older = await conversation({ lastMessageAt: new Date(Date.now() - 60_000) });
    const [n] = await asOwner((tx) =>
      tx.insert(waNumbers).values({ workspaceId: id.x, label: 'Other' }).returning(),
    );
    const newer = await conversation({ waNumberId: n?.id as string, lastMessageAt: new Date() });
    const besides = (c?: string) => inX((tx) => dealSale(tx, agent, cipher, dealId, c));
    expect((await besides())?.to).toMatchObject({ conversationId: newer, noWhatsapp: false });
    expect((await besides(older))?.to.conversationId).toBe(older);
    const sendTo = (key: string, c: string) =>
      inX((tx) => sendSaleLink(tx, agent, cipher, dealId, key, c));
    const first = await sendTo('00000000-0000-4000-8000-000000000011', older);
    expect(first.conversationId).toBe(older);
    // asked again, whatever is on screen by then, it is the same message
    const again = await sendTo('00000000-0000-4000-8000-000000000011', newer);
    expect(again).toMatchObject({ conversationId: older, messageId: first.messageId });

    const stranger = await conversation({ contactId: await contact({ name: 'Other' }) });
    const refused = { status: 422, code: 'invalid_conversation' };
    await expect(besides(stranger)).rejects.toMatchObject(refused);
    await expect(sendTo('00000000-0000-4000-8000-000000000012', stranger)).rejects.toMatchObject(
      refused,
    );
    expect(await sent()).toHaveLength(1);
  });

  it('says that a contact has no address on WhatsApp (88-chat-sales-panel 13)', async () => {
    await sold();
    await conversation();
    await asOwner((tx) => tx.update(contacts).set({ jid: null, lid: null }));
    expect((await view())?.to.noWhatsapp).toBe(true);
    await asOwner((tx) => tx.update(contacts).set({ lid: '123@lid' }));
    expect((await view())?.to.noWhatsapp).toBe(false);
  });

  it('is hidden from what a model reads, however it was written (27)', async () => {
    await sold();
    const c = await conversation();
    const of = { workspaceId: id.x, conversationId: c, waNumberId: id.number };
    await asOwner((tx) =>
      tx.insert(messages).values([
        { ...of, direction: 'out', authorType: 'user', kind: 'text', text: saleLinkText(LINK) },
        {
          ...of,
          direction: 'in',
          authorType: 'contact',
          kind: 'text',
          text: `(${LINK}). E https://store.example/venda/1 ?`,
        },
      ]),
    );
    const read = JSON.stringify(await inX((tx) => contextOf(tx, c, { startedAt: new Date() })));
    expect(read).not.toContain('key-of-the-link');
    expect(read).toContain(`(${HIDDEN_LINK}). E https://store.example/venda/1 ?`);
    const vars = { a: `*${LINK}*`, n: 3, list: [LINK], none: null };
    expect(await inX((tx) => hideSaleLinks(tx, id.x, vars))).toEqual({
      a: `*${HIDDEN_LINK}*`,
      n: 3,
      list: [HIDDEN_LINK],
      none: null,
    });
  });
});

describe('what the review found', () => {
  it('counts money received by what the store charges, until the products change (6, 18)', async () => {
    await win();
    const t = await taken();
    await answer(t, saleOf(t.version, { itemsCents: 3000 }));
    expect((await dealNow()).products.storeCents).toBe(3000);
    await terms({ receivedCents: 3000 }, admin);
    expect(await dealNow()).toMatchObject({ valueCents: 3000, products: { storeCents: 3000 } });
    // refused: the store's sum is still of the same products
    const next = await taken();
    await inX((tx) =>
      failSale(tx, next, { refused: true, code: 'invalid', field: 'data.receivedCents' }),
    );
    expect((await dealNow()).products.storeCents).toBe(3000);
    await terms({ receivedCents: null }, admin);
    await items([['a', 3]]);
    expect(await dealNow()).toMatchObject({ valueCents: 3000, products: { storeCents: null } });
    // an answer to the version before says nothing of the products of now
    await answer(next, saleOf(next.version, { itemsCents: 9000 }));
    expect((await dealNow()).products.storeCents).toBeNull();
  });

  it('says why a sale waits when it was won with the store already held (19)', async () => {
    await asOwner((tx) =>
      tx.update(stores).set({
        holdCount: 3,
        holdCode: 'busy',
        holdUntil: sql`clock_timestamp() + interval '40 minutes'`,
      }),
    );
    await win();
    const v = await view();
    expect(v).toMatchObject({ status: 'waiting', code: 'busy' });
    expect(Date.parse(v?.nextAt ?? '')).toBeGreaterThan(Date.now() + 30 * 60_000);
    // off: nothing is waited for, and it is not said to be (28)
    await inX((tx) => endSending(tx, admin, storeId));
    expect((await inX((tx) => storeQueue(tx, storeId))).hold).toBeNull();
  });

  it('counts neither the time off as failing nor a stopped sale twice (14, 28)', async () => {
    await win();
    const t = await taken();
    await inX((tx) => failSale(tx, t, { refused: false, code: 'busy' }));
    await make({ failingSince: sql`clock_timestamp() - interval '5 days'`, nextAt: null });
    expect(await inX((tx) => storeQueue(tx, storeId))).toMatchObject({ waiting: 0, givenUp: 1 });
    await inX((tx) => endSending(tx, admin, storeId));
    await startUp();
    const again = await taken();
    await inX((tx) => failSale(tx, again, { refused: false, code: 'busy' }));
    expect(await view()).toMatchObject({ status: 'waiting', code: 'busy' });
  });

  it.each([
    ['right after it', `${LINK},obrigado`, `${HIDDEN_LINK},obrigado`],
    ['without the scheme', `veja ${LINK.replace('https://', '')}`, `veja ${HIDDEN_LINK}`],
    ['in capitals', LINK.replace('https://store', 'HTTPS://Store'), HIDDEN_LINK],
  ])('hides the link written %s (27)', async (_, text, read) => {
    await sold();
    expect(await inX((tx) => hideSaleLinks(tx, id.x, text))).toBe(read);
  });
});
