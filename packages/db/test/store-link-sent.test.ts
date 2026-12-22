import type { MessageRequest, StoreSale } from '@superbaileys/store/contract';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applySaleAnswer,
  claimSale,
  dealSale,
  failSale,
  holdStore,
  renewSale,
  saleToRefresh,
  sendSaleLink,
} from '../src/deal-sales.js';
import { applyMessageUpdate } from '../src/inbox.js';
import { conversations, dealSales, messages, waNumbers } from '../src/schema.js';
import { requestMessage } from '../src/store-messages.js';
import { storeToReceive } from '../src/store-orders.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

// 80-store-link-sent against Postgres with RLS: the store learns when the link of a sale left.

const JID = '5548999990000@s.whatsapp.net';
const LINK = 'https://store.example/venda/1#key';
let f: Fixture;
let number = '';
let dealId = '';
let conversationId = '';
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.asOwner((tx) =>
    tx.execute(
      sql`truncate store_messages, messages, conversations, wa_numbers, audit_log cascade`,
    ),
  );
  await f.reset();
  const of = { agencyId: f.id.agency, companyId: f.id.x };
  const who = await f.contact({ jid: JID, phone: '5548999990000' });
  [number, conversationId] = await f.asOwner(async (tx) => {
    const [n] = await tx
      .insert(waNumbers)
      .values({ ...of, label: 'N', desiredState: 'running', status: 'connected' })
      .returning();
    const waNumberId = n?.id as string;
    const [c] = await tx
      .insert(conversations)
      .values({ ...of, waNumberId, contactId: who })
      .returning();
    return [waNumberId, c?.id as string];
  });
  dealId = await f.deal(who);
});

const claim = () =>
  f.inX(async (tx) => {
    const s = await storeToReceive(tx, cipher, f.id.store);
    return s && claimSale(tx, s as unknown as Parameters<typeof claimSale>[1]);
  });
/** The store takes the newest version and answers. */
async function told(over: Partial<StoreSale> = {}) {
  await f.asOwner((tx) => tx.update(dealSales).set({ nextAt: new Date(0) }));
  const sent = await claim();
  if (!sent) throw new Error('nothing to send');
  const sale: StoreSale = {
    id: dealId,
    version: sent.version,
    state: 'waiting',
    pending: false,
    link: LINK,
    order: null,
    received: false,
    itemsCents: 1000,
    discountCents: 0,
    problem: null,
    ...over,
  };
  await f.inX((tx) => applySaleAnswer(tx, cipher, { dealId, sent, sale, askedAt: new Date() }));
  return sent;
}
const view = async () => {
  const v = await f.inX((tx) => dealSale(tx, f.admin, cipher, dealId));
  if (!v) throw new Error('no sale');
  return v;
};
const row = async () => {
  const r = await f.sale(dealId);
  if (!r) throw new Error('no sale');
  return r;
};
const click = () => f.inX((tx) => sendSaleLink(tx, f.admin, cipher, dealId, crypto.randomUUID()));
const update = async (messageId: string, change: 'sent' | 'failed' | 'delivered') => {
  const [m] = await f.asOwner((tx) => tx.select().from(messages).where(eq(messages.id, messageId)));
  return applyMessageUpdate(f.app.db, {
    agencyId: f.id.agency,
    companyId: f.id.x,
    numberId: number,
    ...(change === 'delivered' ? {} : { clientMessageId: m?.clientMessageId as string }),
    change,
    ...(change === 'failed' ? { reason: 'send_error' } : { waMessageId: `WA-${messageId}` }),
  } as Parameters<typeof applyMessageUpdate>[1]);
};
const asked = (over: Partial<MessageRequest> = {}) =>
  f.inX(async (tx) => {
    const s = await storeToReceive(tx, cipher, f.id.store);
    if (!s) throw new Error('no store');
    const data: MessageRequest = {
      requestId: crypto.randomUUID(),
      requestedBy: 'Bia',
      requestedById: null,
      contact: { id: null, name: 'Cx', whatsapp: '5548999990000' },
      text: `Oi! ${LINK}`,
      purpose: 'sale_link',
      saleId: dealId,
      orderNumber: null,
      ...over,
    };
    const r = await requestMessage(
      tx,
      s,
      { type: 'message.requested', askedAt: new Date(), data },
      { test: false, until: Date.now() + 5000 },
    );
    if (r.kind !== 'done' || !r.send) throw new Error('not written');
    const [m] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.clientMessageId, r.send.clientMessageId));
    return m?.id as string;
  });

describe('when the link leaves', () => {
  it('grows the version and changes linkSentAt, never renewedAt nor what a click must have seen (1, 2)', async () => {
    await told();
    const { messageId } = await click();
    expect(await row()).toMatchObject({ version: 1, linkSentAt: null });
    await update(messageId, 'sent');
    const r = await row();
    expect(r).toMatchObject({ version: 2, changedVersion: 1, renewedAt: null });
    expect(r.linkSentAt).toBeInstanceOf(Date);
    // delivered later is the same send
    await update(messageId, 'delivered');
    expect((await row()).version).toBe(2);
    expect((await told()).event).toMatchObject({
      type: 'sale.won',
      data: { version: 2, renewedAt: null, linkSentAt: r.linkSentAt?.toISOString() },
    });
    const again = await click();
    await update(again.messageId, 'sent');
    const last = await row();
    expect(last.version).toBe(3);
    expect(last.linkSentAt?.getTime()).toBeGreaterThan(r.linkSentAt?.getTime() ?? 0);
  });

  it('says nothing of one that failed, until WhatsApp says that it left (1)', async () => {
    await told();
    const { messageId } = await click();
    expect((await view()).sent).toMatchObject({ by: 'Ana', store: false });
    await update(messageId, 'failed');
    expect(await row()).toMatchObject({ version: 1, linkSentAt: null });
    expect((await view()).sent).toBeNull();
    await update(messageId, 'sent');
    expect(await row()).toMatchObject({ version: 2, linkSentAt: expect.any(Date) });
  });

  it('keeps a renewal that did not leave yet (2)', async () => {
    await told({ problem: 'link_expired' });
    // the link of a sale that expired is not offered here, but the store may send it
    const messageId = await asked();
    await f.inX((tx) => renewSale(tx, f.admin, dealId));
    const { renewedAt } = await row();
    await update(messageId, 'sent');
    // the renewal is news for the store: what it said before is no longer of this sale
    expect(await row()).toMatchObject({ version: 3, quietVersion: null, renewedAt });
    expect((await view()).link).toBeNull();
    expect((await told()).event).toMatchObject({
      data: {
        version: 3,
        renewedAt: renewedAt?.toISOString(),
        linkSentAt: expect.any(String),
      },
    });
  });

  it('counts a message of the store with the link, and only that (1, 5)', async () => {
    await told();
    for (const over of [
      { purpose: 'pickup' as const },
      { saleId: 'abc' },
      { saleId: null },
      { saleId: crypto.randomUUID() },
    ]) {
      const id = await asked(over);
      await update(id, 'sent');
      const [m] = await f.asOwner((tx) => tx.select().from(messages).where(eq(messages.id, id)));
      expect(m?.status).toBe('sent');
    }
    expect((await row()).version).toBe(1);
    await click();
    const id = await asked();
    await update(id, 'sent');
    expect(await row()).toMatchObject({ version: 2, linkSentAt: expect.any(Date) });
    expect((await view()).sent).toMatchObject({ by: 'Bia', store: true, conversationId });
  });

  it('changes nothing of a sale that is lost, of another company or of another store (1)', async () => {
    await told();
    const ids = [await asked(), await asked(), await asked()];
    const away = (set: Partial<typeof dealSales.$inferInsert>) =>
      f.asOwner((tx) => tx.update(dealSales).set(set));
    await away({ companyId: f.id.y, storeId: f.id.storeY });
    await update(ids[0] as string, 'sent');
    await away({ companyId: f.id.x, storeId: f.id.store, startedAt: new Date(0) });
    await update(ids[1] as string, 'sent');
    await away({ startedAt: new Date() });
    await f.setDeal(dealId, { status: 'lost' });
    await update(ids[2] as string, 'sent');
    expect(await row()).toMatchObject({ version: 2, won: false, linkSentAt: null });
  });

  it('is forgotten when the sale starts over in another store', async () => {
    await told();
    await update(await asked(), 'sent');
    await f.setStore({ siteSince: new Date() });
    await f.setDeal(dealId, { discountCents: 1 });
    expect(await row()).toMatchObject({ version: 3, linkSentAt: null, quietVersion: null });
  });
});

describe('the deal page after a send (3)', () => {
  it('keeps the link and the words while the store does not answer, and says when it fails', async () => {
    await told();
    for (let n = 2; n < 4; n++) {
      await update((await click()).messageId, 'sent');
      expect(await row()).toMatchObject({ version: n, quietVersion: n });
      expect(await view()).toMatchObject({ status: 'settled', link: LINK, can: { refresh: true } });
    }
    expect(await f.inX((tx) => saleToRefresh(tx, f.admin, cipher, dealId))).not.toBeNull();
    const t = await claim();
    if (!t) throw new Error('nothing to send');
    await f.inX((tx) => failSale(tx, t, { refused: false, code: 'timeout' }));
    expect(await view()).toMatchObject({ status: 'waiting', code: 'timeout', link: LINK });
  });

  it('stands while the store is on hold, and after an answer to the version before', async () => {
    await told();
    await f.setDeal(dealId, { discountCents: 1 });
    const t = await claim();
    if (!t) throw new Error('nothing to send');
    const { messageId } = await click().catch(() => ({ messageId: null }));
    // a sale on its way offers no link; the store may still send its own
    expect(messageId).toBeNull();
    await update(await asked(), 'sent');
    const sale = { id: dealId, version: 2, state: 'waiting', pending: false, link: LINK } as const;
    await f.inX((tx) =>
      applySaleAnswer(tx, cipher, {
        dealId,
        sent: t,
        sale: {
          ...sale,
          order: null,
          received: false,
          itemsCents: 1000,
          discountCents: 1,
          problem: null,
        },
        askedAt: new Date(),
      }),
    );
    expect(await row()).toMatchObject({ version: 3, settledVersion: 1, acceptedVersion: 2 });
    await told();
    await update((await click()).messageId, 'sent');
    await f.inX(async (tx) => {
      const s = await storeToReceive(tx, cipher, f.id.store);
      await holdStore(tx, s as unknown as Parameters<typeof holdStore>[1], 'timeout');
    });
    expect(await view()).toMatchObject({ status: 'waiting', code: 'timeout', link: LINK });
  });

  it('names the good send when a later one failed (5)', async () => {
    await told();
    await update(await asked(), 'sent');
    await update((await click()).messageId, 'failed');
    expect((await view()).sent).toMatchObject({ by: 'Bia', store: true });
  });

  it('does not bring back the link of a sale the store refused', async () => {
    await told();
    const [first, second] = [await click(), await click()];
    await update(first.messageId, 'sent');
    const t = await claim();
    if (!t) throw new Error('nothing to send');
    await f.inX((tx) => failSale(tx, t, { refused: true, code: 'invalid', field: 'data.items' }));
    expect(await view()).toMatchObject({ status: 'refused', link: null });
    await update(second.messageId, 'sent');
    expect(await view()).toMatchObject({ status: 'sending', link: null });
  });

  it('keeps "Renew link" of one that expired', async () => {
    await told({ problem: 'link_expired' });
    await update(await asked(), 'sent');
    expect(await view()).toMatchObject({ link: null, can: { renew: true } });
    await f.inX((tx) => renewSale(tx, f.admin, dealId));
    expect(await view()).toMatchObject({ status: 'sending', can: { renew: false } });
  });
});
