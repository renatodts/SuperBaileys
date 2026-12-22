import type { MessageRequest } from '@superbaileys/store/contract';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hideSaleLinks, storeForSweep, storesToSend } from '../src/deal-sales.js';
import { applyMessageUpdate } from '../src/inbox.js';
import { contacts, conversations, messages, storeMessages, waNumbers } from '../src/schema.js';
import {
  answeredMessage,
  claimStoreMessage,
  expireStoreMessages,
  type RequestOptions,
  requestMessage,
  settleStoreMessage,
} from '../src/store-messages.js';
import { storeToReceive } from '../src/store-orders.js';
import { updateStoreMessageRules } from '../src/stores.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

// 78-store-messages against Postgres with RLS: who a message goes to, by which number, once, and what
// the store hears of it later.

const PHONE = '5548999990000';
const JID = `${PHONE}@s.whatsapp.net`;
let f: Fixture;
let number = '';
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.asOwner((tx) =>
    tx.execute(sql`truncate store_messages, messages, conversations, wa_numbers cascade`),
  );
  await f.reset();
  number = await addNumber();
  await f.setStore({ panelHeard: 'https://panel.example', defaultNumberId: number });
});

async function addNumber(over: Partial<typeof waNumbers.$inferInsert> = {}, companyId = f.id.x) {
  const [n] = await f.asOwner((tx) =>
    tx
      .insert(waNumbers)
      .values({
        agencyId: f.id.agency,
        companyId,
        label: 'N',
        desiredState: 'running',
        status: 'connected',
        ...over,
      })
      .returning(),
  );
  return n?.id as string;
}
const talk = async (contactId: string, waNumberId = number, over = {}) => {
  const [c] = await f.asOwner((tx) =>
    tx
      .insert(conversations)
      .values({ agencyId: f.id.agency, companyId: f.id.x, contactId, waNumberId, ...over })
      .returning(),
  );
  return c?.id as string;
};
const data = (over: Partial<MessageRequest> = {}): MessageRequest => ({
  requestId: crypto.randomUUID(),
  requestedBy: 'Bia',
  requestedById: 'user_1',
  contact: { id: null, name: 'Marina', whatsapp: PHONE },
  text: '  Oi!\nSeu link: https://store.example/v/abc?k=1. ',
  purpose: 'sale_link',
  saleId: 'sale-1',
  orderNumber: 1042,
  ...over,
});
const ask = (d: MessageRequest, o: Partial<RequestOptions> & { askedAt?: Date } = {}) =>
  f.inX(async (tx) => {
    const s = await storeToReceive(tx, cipher, f.id.store);
    if (!s) throw new Error('no store');
    const { askedAt = new Date(), ...rest } = o;
    return requestMessage(
      tx,
      s,
      { type: 'message.requested', askedAt, data: d },
      { test: false, until: Date.now() + 5000, ...rest },
    );
  });
/** As the api does it: asks "WhatsApp" when it has to. */
const send = async (
  d: MessageRequest,
  o: Partial<RequestOptions> & { askedAt?: Date } = {},
  found: { jid: string | null; lid: string | null } = { jid: JID, lid: null },
) => {
  let r = await ask(d, o);
  if (r.kind === 'ask') r = await ask(d, { ...o, answer: { ...r, found } });
  if (r.kind !== 'done') throw new Error('asked twice');
  return r;
};
const all = async () => ({
  messages: await f.asOwner((tx) => tx.select().from(messages)),
  asked: await f.asOwner((tx) => tx.select().from(storeMessages)),
  contacts: await f.asOwner((tx) => tx.select().from(contacts)),
  conversations: await f.asOwner((tx) => tx.select().from(conversations)),
});
const update = async (change: 'sent' | 'failed', reason?: string) => {
  const [m] = (await all()).messages;
  return applyMessageUpdate(f.app.db, {
    agencyId: f.id.agency,
    companyId: f.id.x,
    numberId: m?.waNumberId as string,
    clientMessageId: m?.clientMessageId as string,
    change,
    ...(reason ? { reason } : {}),
    ...(change === 'sent' ? { waMessageId: 'WA1' } : {}),
  } as Parameters<typeof applyMessageUpdate>[1]);
};

describe('who it goes to and by which number', () => {
  it('makes contact and closed conversation of a new customer, with the text as it came (1, 3)', async () => {
    const d = data();
    expect(await ask(d)).toEqual({ kind: 'ask', numberId: number, phone: PHONE });
    expect((await all()).contacts).toEqual([]);
    const r = await send(d);
    const now = await all();
    expect(now.contacts).toMatchObject([
      { name: 'Marina', phone: PHONE, jid: JID, source: 'store' },
    ]);
    expect(now.conversations).toMatchObject([
      { status: 'resolved', ownerType: 'none', unreadCount: 0, botHold: false, waNumberId: number },
    ]);
    expect(now.messages).toMatchObject([
      { text: d.text, authorType: 'system', status: 'pending', payload: { store: { by: 'Bia' } } },
    ]);
    expect(now.asked).toMatchObject([
      { requestId: d.requestId, saleId: 'sale-1', orderNumber: 1042, requestedById: 'user_1' },
    ]);
    expect(r).toMatchObject({
      known: false,
      createdContact: true,
      message: {
        status: 'queued',
        conversationUrl: `https://panel.example/c/${now.contacts[0]?.id}`,
      },
      send: { numberId: number, to: JID, text: d.text },
    });
  });

  it('uses the latest conversation and leaves its owner, status and bot alone (3)', async () => {
    const other = await addNumber();
    const c = await f.contact({
      phone: '554899990000',
      jid: '554899990000@s.whatsapp.net',
      name: null,
    });
    await talk(c, number, { lastMessageAt: new Date(Date.now() - 60_000) });
    const owned = { status: 'open', ownerType: 'user', ownerUserId: f.id.user, botHold: true };
    const last = await talk(c, other, { ...owned, lastMessageAt: new Date(), unreadCount: 2 });
    // the ninth digit differs, and the name was missing
    const r = await send(data());
    expect(r.send).toMatchObject({ numberId: other, to: '554899990000@s.whatsapp.net' });
    const now = await all();
    expect(now.conversations.find((x) => x.id === last)).toMatchObject({
      ...owned,
      unreadCount: 2,
    });
    expect(now.contacts).toMatchObject([{ id: c, name: 'Marina', phone: '554899990000' }]);
  });

  it('prefers the contact and its number to what came, also after a merge (3)', async () => {
    const jid = '5511988887777@s.whatsapp.net';
    const c = await f.contact({ phone: '5511988887777', jid });
    const old = await f.contact({ phone: '5511988887777' });
    await f.merge(c, old);
    await f.contact({ phone: PHONE, jid: JID, name: 'Other' });
    const r = await send(data({ contact: { id: old, name: 'X', whatsapp: PHONE } }));
    expect(r).toMatchObject({
      createdContact: false,
      send: { to: jid },
      message: { contactId: c },
    });
    expect((await all()).contacts.find((x) => x.id === c)?.name).toBe('Cx');
  });

  it('goes to whoever has the account WhatsApp gave (break 6)', async () => {
    const holder = await f.contact({ phone: null, jid: null, lid: '77@lid' });
    const r = await send(data(), {}, { jid: JID, lid: '77@lid' });
    expect(r.message.contactId).toBe(holder);
    expect((await all()).contacts).toHaveLength(1);
  });

  it('refuses without writing anything (1, 3-5)', async () => {
    const late = { askedAt: new Date(Date.now() - 601_000) };
    await expect(send(data(), late)).rejects.toMatchObject({ status: 422, code: 'expired' });
    const nobody = data({ contact: { id: null, name: 'M', whatsapp: null } });
    await expect(send(nobody)).rejects.toMatchObject({ status: 422, code: 'no_whatsapp' });
    await expect(send(data(), {}, { jid: null, lid: null })).rejects.toMatchObject({
      code: 'not_on_whatsapp',
    });
    const off = { status: 503, code: 'whatsapp_disconnected' };
    await f.setStore({ defaultNumberId: null });
    await expect(send(data())).rejects.toMatchObject(off);
    // the number of the conversation is off, and another one is not used
    const c = await f.contact({ phone: PHONE, jid: JID });
    await talk(c, await addNumber({ status: 'disconnected' } as object));
    await f.setStore({ defaultNumberId: number });
    await expect(send(data())).rejects.toMatchObject(off);
    const now = await all();
    expect([now.messages, now.asked]).toEqual([[], []]);
    expect(now.contacts).toHaveLength(1);
  });

  it('with a test store reaches only the numbers of the list (6)', async () => {
    const refused = { status: 422, code: 'test_number_only' };
    await expect(send(data(), { test: true })).rejects.toMatchObject(refused);
    await f.setStore({ testNumbers: ['554899990000'] });
    expect((await send(data(), { test: true })).send?.to).toBe(JID);
    // the phone is in the list, and the account it goes to is hidden or another
    for (const over of [{ lid: '9@lid' }, { jid: '5511900000000@s.whatsapp.net' }]) {
      await f.asOwner((tx) => tx.delete(contacts));
      const c = await f.contact({ phone: PHONE, ...over });
      const d = data({ contact: { id: c, name: null, whatsapp: PHONE } });
      await expect(send(d, { test: true })).rejects.toMatchObject(refused);
    }
    await f.asOwner((tx) => tx.delete(contacts));
    const moved = { jid: '5511900000000@s.whatsapp.net', lid: null };
    await expect(send(data(), { test: true }, moved)).rejects.toMatchObject(refused);
  });
});

describe('one click, one message', () => {
  it('does not leave on a repeat when the list changed (6)', async () => {
    const d = data();
    await f.setStore({ testNumbers: [PHONE] });
    expect((await send(d, { test: true })).send).not.toBeNull();
    await f.setStore({ testNumbers: [] });
    expect(await send(d, { test: true })).toMatchObject({ known: true, send: null });
  });

  it('gives up at the deadline, whoever holds the contacts (1)', async () => {
    const start = Date.now();
    await f.asOwner(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${f.id.x}`}))`);
      await expect(ask(data(), { until: Date.now() + 300 })).rejects.toMatchObject({
        cause: { code: '55P03' },
      });
    });
    expect(Date.now() - start).toBeLessThan(2000);
    await expect(ask(data(), { until: 0 })).rejects.toMatchObject({ status: 503, code: 'busy' });
  });

  it('twice, two at once and after the deadline (2)', async () => {
    const d = data();
    await f.contact({ phone: PHONE, jid: JID });
    const [a, b] = await Promise.all([send(d), send(d)]);
    expect([a.known, b.known].sort()).toEqual([false, true]);
    expect((await all()).messages).toHaveLength(1);
    expect(b.send?.clientMessageId).toBe(a.send?.clientMessageId);
    const late = await send(d, { now: new Date(Date.now() + 601_000) });
    expect(late).toMatchObject({ known: true, send: null, message: { status: 'queued' } });
    await update('sent');
    expect(await send(d)).toMatchObject({ send: null, message: { status: 'sent', error: null } });
  });

  it('is not seen by another company', async () => {
    await send(data());
    const ctx = { agencyId: f.id.agency, companyIds: [f.id.y] };
    const { withTenant } = await import('../src/tenant.js');
    expect(await withTenant(f.app.db, ctx, (tx) => tx.select().from(storeMessages))).toEqual([]);
  });
});

describe('what the store hears later', () => {
  const tell = () => f.setStore({ tellMessagesSince: new Date(Date.now() - 1000) });
  const due = () =>
    f.asOwner((tx) => tx.update(storeMessages).set({ nextAt: new Date(Date.now() - 1000) }));
  const claim = () =>
    f.inX(async (tx) => {
      const s = await storeForSweep(tx, cipher, f.id.store);
      return s && claimStoreMessage(tx, s);
    });

  it('a failure, then that it left after all; never the other way round (8)', async () => {
    await tell();
    await f.setStore({ sending: false });
    const d = data();
    await send(d);
    await due();
    expect(await storesToSend(f.app.db)).toEqual([]);
    await update('failed', 'send_interrupted');
    // the answer of the request has its 15 seconds
    expect(await claim()).toBeNull();
    await due();
    expect(await storesToSend(f.app.db)).toHaveLength(1);
    const failed = await claim();
    expect(failed?.event).toEqual({
      type: 'message.changed',
      data: { requestId: d.requestId, status: 'failed', error: 'unknown' },
    });
    await update('sent');
    if (failed) await f.inX((tx) => settleStoreMessage(tx, failed));
    await due();
    const sent = await claim();
    expect(sent?.event.data).toEqual({ requestId: d.requestId, status: 'sent' });
    expect(sent?.messageId).not.toBe(failed?.messageId);
    if (sent) await f.inX((tx) => settleStoreMessage(tx, sent));
    await update('failed', 'expired');
    await due();
    expect(await claim()).toBeNull();
  });

  it('nothing that the answer said, nor of before the switch, nor with it off (8)', async () => {
    await send(data());
    await update('sent');
    await due();
    expect(await claim()).toBeNull();
    await f.setStore({ tellMessagesSince: new Date() });
    expect(await claim()).toBeNull();
    await tell();
    const [row] = (await all()).asked;
    await f.inX((tx) => answeredMessage(tx, row?.id as string, 1));
    expect(await claim()).not.toBeNull();
    await due();
    await f.inX((tx) => answeredMessage(tx, row?.id as string, row?.version as number));
    expect(await claim()).toBeNull();
  });

  it('one whose send was lost ends as expired, two minutes after its time (4)', async () => {
    await send(data());
    const over = (ms: number) =>
      f.asOwner((tx) => tx.update(storeMessages).set({ expiresAt: new Date(Date.now() - ms) }));
    await over(60_000);
    expect(await expireStoreMessages(f.app.db)).toEqual([]);
    await over(130_000);
    expect(await expireStoreMessages(f.app.db)).toHaveLength(1);
    expect((await all()).asked).toMatchObject([{ status: 'failed', error: 'expired', version: 2 }]);
    expect(await expireStoreMessages(f.app.db)).toEqual([]);
  });

  it('says that the number was disconnected when it was logged out (4)', async () => {
    await send(data());
    await update('failed', 'logged_out');
    expect((await all()).asked).toMatchObject([{ error: 'whatsapp_disconnected' }]);
  });

  it('hides its links from a model, wherever they are quoted, and nothing else (9)', async () => {
    await send(
      data({
        text: 'Veja (https://store.example/v/abc?k=1), e/ou https://Shop.example?c=9 em 10/12.',
      }),
    );
    const hide = (v: string) => f.inX((tx) => hideSaleLinks(tx, f.id.x, v));
    expect(await hide('é store.example/v/abc?k=1?')).toBe('é [link de compra]?');
    expect(await hide('HTTPS://SHOP.EXAMPLE?c=9 não abre')).toBe('[link de compra] não abre');
    const glued = 'loja.com?https://store.example/v/abc?k=1,https://shop.example?c=9';
    expect(await hide(glued)).toBe('loja.com?[link de compra],[link de compra]');
    const plain = 'e/ou 10/12 https://store.example/other https://store.example';
    expect(await hide(plain)).toBe(plain);
  });
});

it('keeps the rules of the page (7, 8)', async () => {
  const set = (input: Parameters<typeof updateStoreMessageRules>[4]) =>
    f.inX((tx) => updateStoreMessageRules(tx, f.admin, cipher, f.id.store, input));
  const v = await set({
    testNumbers: ['(48) 99999-0000', '+351 912 345 678'],
    defaultNumberId: null,
  });
  expect(v.messages).toEqual({
    defaultNumberId: null,
    testNumbers: [PHONE, '351912345678'],
    tellMessages: false,
  });
  const foreign = await addNumber({}, f.id.y);
  for (const [input, field] of [
    [{ defaultNumberId: foreign }, 'defaultNumberId'],
    [{ testNumbers: ['12'] }, 'testNumbers'],
  ] as const) {
    await expect(set(input as object)).rejects.toMatchObject({ status: 400, detail: { field } });
  }
  // the fixture's secret cannot be opened
  await expect(set({ tellMessages: true })).rejects.toMatchObject({
    code: 'store_secret_required',
  });
  const rows = await f.asOwner((tx) =>
    tx.execute<{ detail: unknown }>(
      sql`select detail from audit_log where action = 'store.messages'`,
    ),
  );
  expect(JSON.stringify([...rows])).not.toContain('99999');
  await f.asOwner((tx) => tx.delete(waNumbers).where(eq(waNumbers.id, number)));
});
