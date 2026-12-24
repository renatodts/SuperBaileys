import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { claimSale } from '../src/deal-sales.js';
import { conversations, stores } from '../src/schema.js';
import { applyPanel, claimContact, hearPanel, settleContact } from '../src/store-contacts.js';
import { readChanges } from '../src/store-feed.js';
import { type Fixture, startFixture } from './store-fixture.js';

// 77-store-conversation-link against Postgres with RLS: the address the store gets with a contact, and
// when it makes a new version.

const PANEL = 'https://panel.example';
let f: Fixture;
let cx = '';
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.setStore({ panelHeard: PANEL, panelOrigin: PANEL });
  cx = await f.contact({ phone: '5548999990000' });
});

const store = async () => {
  const [s] = await f.asOwner((tx) => tx.select().from(stores).where(eq(stores.id, f.id.store)));
  if (!s) throw new Error('no store');
  return { ...s, readKey: '', currency: 'BRL' as const };
};
/** Sends what is due; what was sent of the contacts. */
const sendAll = async () => {
  const s = await store();
  const sent: unknown[] = [];
  for (;;) {
    const t = await f.inX((tx) => claimContact(tx, s));
    if (!t) return sent;
    if (t === 'busy') throw new Error('busy');
    await f.inX((tx) => settleContact(tx, t));
    sent.push(t.event);
  }
};
const told = (id: string, version: number, conversationUrl: string | null) =>
  expect.objectContaining({
    type: 'contact.changed',
    data: expect.objectContaining({ id, version, conversationUrl }),
  });

it('is null without a conversation; the first one makes one version of the contact only (1, 2)', async () => {
  const d = await f.deal(cx);
  expect(await sendAll()).toEqual([told(cx, 1, null)]);
  const first = await f.talk(cx);
  const url = `${PANEL}/c/${cx}`;
  expect(await sendAll()).toEqual([told(cx, 2, url)]);
  const second = await f.talk(cx);
  await f.asOwner((tx) => tx.update(conversations).set({ lastMessageAt: new Date() }));
  expect(await sendAll()).toEqual([]);
  expect((await f.sale(d))?.version).toBe(1);

  const s = await store();
  const sale = await f.inX((tx) => claimSale(tx, s));
  expect(sale?.event).toMatchObject({
    type: 'sale.won',
    data: { contact: { conversationUrl: url } },
  });
  const { changes } = await readChanges(f.app.db, f.ctx, f.id.store, undefined);
  expect(changes.map((c) => JSON.stringify(c).includes(url))).toEqual([true, true]);

  await f.asOwner((tx) => tx.delete(conversations).where(eq(conversations.id, first)));
  expect(await sendAll()).toEqual([]);
  await f.asOwner((tx) => tx.delete(conversations).where(eq(conversations.id, second)));
  expect(await sendAll()).toEqual([told(cx, 3, null)]);
});

it('goes with the one that stays when two are joined (6)', async () => {
  const other = await f.contact({ name: 'Other', phone: '5548999991111' });
  await f.deal(cx);
  await f.talk(other);
  expect(await sendAll()).toEqual([told(cx, 1, null)]);
  await f.merge(cx, other);
  expect(await sendAll()).toEqual([told(cx, 2, `${PANEL}/c/${cx}`)]);
});

it('tells nothing again until the domain is known, then only who has a conversation (3, 4)', async () => {
  await f.setStore({ panelHeard: null, panelOrigin: null });
  const quiet = await f.contact({ name: 'Quiet', phone: '5548999992222' });
  await f.deal(cx);
  await f.deal(quiet);
  await f.talk(cx);
  // as the version before this one left them
  await f.asOwner((tx) =>
    tx.execute(sql`update store_contacts t set shape = md5(store_contact_view(c, 'mail')::text)
      from contacts c where c.id = t.contact_id`),
  );
  expect(await sendAll()).toHaveLength(2);
  await f.setContact(cx, { name: 'Cx' });
  expect(await sendAll()).toEqual([]);

  const hear = (origin: string, by: 'message' | 'reading') =>
    f.inX((tx) => hearPanel(tx, f.id.store, origin, by));
  await hear('https://read.example', 'reading');
  await hear(PANEL, 'message');
  await hear('https://read.example', 'reading');
  expect(await store()).toMatchObject({ panelHeard: PANEL, panelOrigin: null });
  const apply = () => f.inX((tx) => applyPanel(tx, f.id.store, f.id.x));
  expect(await apply()).toBe(true);
  expect(await apply()).toBe(true);
  expect(await sendAll()).toEqual([told(cx, 2, `${PANEL}/c/${cx}`)]);
});

it('waits for the next sweep while many contacts are being changed', async () => {
  await f.setStore({ panelOrigin: null });
  await f.asOwner(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${f.id.x}`}))`);
    expect(await f.inX((t) => applyPanel(t, f.id.store, f.id.x))).toBe(false);
  });
  expect((await store()).panelOrigin).toBeNull();
  // and a call never waits for who holds the store
  await f.asOwner(async (tx) => {
    await tx.select().from(stores).for('update');
    await f.inX((t) => hearPanel(t, f.id.store, 'https://new.example', 'message'));
  });
  expect((await store()).panelHeard).toBe(PANEL);
});
