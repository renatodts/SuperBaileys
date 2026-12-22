import type { StoreOrder } from '@superbaileys/store/contract';
import { eq, sql } from 'drizzle-orm';
import type { AiActor } from '../src/ai.js';
import { createDb } from '../src/client.js';
import { mergeContacts, previewMerge } from '../src/contact-merge.js';
import type { Actor } from '../src/inbox.js';
import {
  agencies,
  companies,
  contacts,
  conversations,
  customFields,
  dealItems,
  dealSales,
  deals,
  pipelines,
  stages,
  storeContacts,
  stores,
  users,
  waNumbers,
} from '../src/schema.js';
import { receiveOrder, storeToReceive } from '../src/store-orders.js';
import { STORE_CIPHER_INFO } from '../src/stores.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase } from './helpers.js';

// Two companies, each with a store that sends, for the tests of what a store hears of who bought
// (72-store-contacts).

export const cipher = createSecretCipher('x'.repeat(40), STORE_CIPHER_INFO);
const PHONE = '5548999990000';

export async function startFixture() {
  const tdb = await createTestDatabase();
  const owner = createDb(tdb.ownerUrl, { max: 3 });
  const app = createDb(tdb.appUrl, { max: 8 });
  const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
  const id = {
    agency: '',
    x: '',
    y: '',
    store: '',
    storeY: '',
    stage: '',
    pipeline: '',
    stageY: '',
    pipelineY: '',
    user: '',
  };
  await asOwner(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    const agencyId = a?.id as string;
    const [x, y] = await tx
      .insert(companies)
      .values(['X', 'Y'].map((name) => ({ agencyId, name })))
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    Object.assign(id, { agency: agencyId, x: x?.id, y: y?.id, user: u?.id });
    for (const [companyId, pipe, stage] of [
      [id.x, 'pipeline', 'stage'],
      [id.y, 'pipelineY', 'stageY'],
    ] as const) {
      const of = { agencyId, companyId };
      await tx.insert(customFields).values([
        { ...of, key: 'mail', label: 'Mail', type: 'email' },
        { ...of, key: 'work', label: 'Work', type: 'email' },
      ]);
      const [p] = await tx
        .insert(pipelines)
        .values({ ...of, name: 'P', isDefault: true })
        .returning();
      id[pipe] = p?.id as string;
      const [s] = await tx
        .insert(stages)
        .values({ ...of, pipelineId: id[pipe], name: 'S', position: 0 })
        .returning();
      id[stage] = s?.id as string;
    }
  });
  const admin: AiActor & Actor = {
    id: id.user,
    name: 'Ana',
    agencyId: id.agency,
    isMaster: false,
    roleIn: (c) => (c === id.x ? 'admin' : null),
  };
  const ctx = { agencyId: id.agency, companyIds: [id.x] };
  const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app.db, ctx, fn);

  const contact = async (over: Partial<typeof contacts.$inferInsert> = {}) => {
    const values = { agencyId: id.agency, companyId: id.x, name: 'Cx', ...over };
    const [c] = await asOwner((tx) => tx.insert(contacts).values(values).returning());
    return c?.id as string;
  };
  const f = {
    app,
    owner,
    id,
    admin,
    ctx,
    asOwner,
    inX,
    contact,
    /** Both stores on and sending for an hour, and nothing else. */
    async reset() {
      await asOwner(async (tx) => {
        await tx.execute(
          sql`truncate deals, deal_sales, store_orders, stores, merged_records cascade`,
        );
        await tx.delete(contacts);
        await tx.execute(sql`truncate store_contacts`);
        const before = new Date(Date.now() - 3600_000);
        const rows = await tx
          .insert(stores)
          .values(
            [id.x, id.y].map((companyId) => ({
              agencyId: id.agency,
              companyId,
              baseUrl: 'https://store.example/api',
              active: true,
              sending: true,
              sendingSince: before,
              siteSince: before,
              readKey: Buffer.from('x'),
              sendSecret: Buffer.from('x'),
              emailField: 'mail',
              storeName: 'Example',
            })),
          )
          .returning();
        id.store = rows.find((r) => r.companyId === id.x)?.id as string;
        id.storeY = rows.find((r) => r.companyId === id.y)?.id as string;
      });
    },
    /** A deal won now with a product of the store, unless told otherwise. */
    async deal(
      contactId: string,
      over: Partial<typeof deals.$inferInsert> = {},
      item: Partial<typeof dealItems.$inferInsert> | null = {},
    ) {
      const of = { agencyId: id.agency, companyId: id.x };
      return asOwner(async (tx) => {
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
        const dealId = d?.id as string;
        if (item) {
          await tx.insert(dealItems).values({
            ...of,
            dealId,
            storeId: id.store,
            variantId: 'a',
            name: 'Mug',
            priceCents: 1000,
            quantity: 1,
            position: 0,
            pricedAt: new Date(),
            ...item,
          });
        }
        return dealId;
      });
    },
    setDeal: (dealId: string, set: Partial<typeof deals.$inferInsert>) =>
      asOwner((tx) => tx.update(deals).set(set).where(eq(deals.id, dealId))),
    setContact: (contactId: string, set: Partial<typeof contacts.$inferInsert>) =>
      asOwner((tx) => tx.update(contacts).set(set).where(eq(contacts.id, contactId))),
    setStore: (set: Partial<typeof stores.$inferInsert>) =>
      asOwner((tx) => tx.update(stores).set(set).where(eq(stores.id, id.store))),
    /** A conversation of the contact, on a number of its own. */
    talk: (contactId: string) =>
      asOwner(async (tx) => {
        const of = { agencyId: id.agency, companyId: id.x };
        const [n] = await tx
          .insert(waNumbers)
          .values({ ...of, label: 'N' })
          .returning();
        const [c] = await tx
          .insert(conversations)
          .values({ ...of, waNumberId: n?.id as string, contactId })
          .returning();
        return c?.id as string;
      }),
    removeContact: (contactId: string) =>
      asOwner((tx) => tx.delete(contacts).where(eq(contacts.id, contactId))),
    row: async (contactId: string) =>
      (
        await asOwner((tx) =>
          tx.select().from(storeContacts).where(eq(storeContacts.contactId, contactId)),
        )
      )[0],
    sale: async (dealId: string) =>
      (await asOwner((tx) => tx.select().from(dealSales).where(eq(dealSales.dealId, dealId))))[0],
    order: (over: Partial<StoreOrder> = {}) =>
      inX(async (tx) => {
        const s = await storeToReceive(tx, cipher, id.store);
        if (!s) throw new Error('no store');
        return receiveOrder(tx, s, { ...ORDER, ...over });
      }),
    merge: (keep: string, other: string) =>
      inX(async (tx) => {
        const p = await previewMerge(tx, admin, keep, other);
        return mergeContacts(tx, admin, keep, other, (p as { version: string }).version);
      }),
    async stop() {
      await app.close();
      await owner.close();
      await tdb.drop();
    },
  };
  return f;
}
export type Fixture = Awaited<ReturnType<typeof startFixture>>;

const ORDER: StoreOrder = {
  number: 1042,
  version: 1,
  test: true,
  status: 'paid',
  createdAt: '2026-12-22T12:00:00Z',
  saleId: null,
  contactId: null,
  stage: 'paid',
  paidAt: null,
  customer: { name: 'Marina', whatsapp: PHONE, email: null },
  items: [],
  itemsCents: 8500,
  discountCents: 0,
  shippingCents: 0,
  totalCents: 8500,
  payment: 'pix',
  delivery: 'carrier',
  tracking: null,
  withdrawalAskedAt: null,
  refund: null,
  panelUrl: null,
};
