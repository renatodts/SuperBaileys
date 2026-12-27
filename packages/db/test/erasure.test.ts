// 93-privacy S1 to S3 (AD-113): erasing a person, what the audit log keeps, and that they stay erased.

import { randomUUID } from 'node:crypto';
import type { StoreOrder } from '@superbaileys/store/contract';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { audit } from '../src/accounts.js';
import { workspaceSales } from '../src/closed-sales.js';
import { dismissDuplicate } from '../src/contact-merge.js';
import { applyContactNames } from '../src/contact-names.js';
import { createContact, deleteContact, getContact, updateContact } from '../src/contacts.js';
import { createWonDeal } from '../src/deal-create.js';
import { deleteDeal } from '../src/deals.js';
import { eraseWorkspace } from '../src/erase-account.js';
import {
  claimFiles,
  eraseContact,
  filesDeleted,
  previewErasure,
  workspacesWithFilesDue,
} from '../src/erasure.js';
import { applyGroupUpdate } from '../src/groups.js';
import { ingestHistoryBatch } from '../src/history.js';
import { type Actor, applyMessageUpdate, ingestInbound } from '../src/inbox.js';
import { createPersonKeys } from '../src/person-keys.js';
import {
  auditLog,
  botRuns,
  botWebhookCalls,
  contacts,
  contactWaIds,
  conversations,
  dealSales,
  erasures,
  fileDeletions,
  messages,
  storeOrders,
  waContactNames,
  waGroupParticipants,
  waGroups,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { linkOrder, listOrders, receiveOrder, storeToReceive } from '../src/store-orders.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

const personKeys = createPersonKeys('s'.repeat(40));
const PHONE = '5511987654321';
const SHORT = '551187654321';
const JID = `${PHONE}@s.whatsapp.net`;
const LID = '77788899900011@lid';
const NAME = 'Marivalda Quaresma';
const MAIL = 'marivalda@person.test';
const OTHER = '5511911112222@s.whatsapp.net';
const G1 = '120363000000000001@g.us';
/** Everything that says who the person is, or that they wrote. */
const TRACES = [
  PHONE,
  SHORT,
  '77788899900011',
  '22233344455566',
  'marivalda',
  'quaresma',
  'mari amiga',
  'Oldname',
  'secretword',
  'RASTREIO1',
  '98765-4321',
];

let f: Fixture;
let number = '';
let numberY = '';
let seq = 0;

beforeAll(async () => {
  f = await startFixture();
  await f.asOwner(async (tx) => {
    const rows = await tx
      .insert(waNumbers)
      .values([f.id.x, f.id.y].map((workspaceId) => ({ workspaceId, label: 'N' })))
      .returning();
    number = rows.find((r) => r.workspaceId === f.id.x)?.id as string;
    numberY = rows.find((r) => r.workspaceId === f.id.y)?.id as string;
  });
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.asOwner((tx) =>
    tx.execute(
      sql`truncate erasures, file_deletions, privacy_requests, audit_log, bot_webhook_calls, wa_contact_names, wa_groups, wa_group_participants, conversations, store_events cascade`,
    ),
  );
  await f.reset();
});

const now = () => Math.floor(Date.now() / 1000);
const HOUR = 3600;

type Said = Partial<Parameters<typeof ingestInbound>[1]>;
async function said(
  chatJid: string,
  over: Said = {},
  keys: typeof personKeys | undefined = personKeys,
) {
  seq += 1;
  return ingestInbound(
    f.app.db,
    {
      workspaceId: f.id.x,
      numberId: number,
      waMessageId: `M${seq}`,
      chatJid,
      fromMe: false,
      timestamp: now() - HOUR,
      kind: 'text',
      text: 'hello',
      ...over,
    },
    { personKeys: keys },
  );
}
const inGroup = (jid: string, over: Said = {}) =>
  said(G1, { sender: { jid, pushName: 'Somebody' }, ...over });

const contactOf = async (jid: string) =>
  (
    await f.asOwner((tx) =>
      tx
        .select()
        .from(contacts)
        .where(
          and(eq(contacts.workspaceId, f.id.x), sql`${jid} in (${contacts.jid}, ${contacts.lid})`),
        ),
    )
  )[0];
const erase = async (id: string, actor: Actor = f.admin) => {
  const seen = await f.inX((tx) => previewErasure(tx, actor, id));
  return f.inX((tx) => eraseContact(tx, actor, id, { personKeys, seen }));
};

/** Every text or json column of the database that holds one of these words. */
async function traces(words: string[]): Promise<string[]> {
  return f.asOwner(async (tx) => {
    const columns = await tx.execute<{ t: string; c: string }>(sql`
      select c.table_name as t, c.column_name as c from information_schema.columns c
      join information_schema.tables b on b.table_name = c.table_name and b.table_schema = 'public'
      where c.table_schema = 'public' and b.table_type = 'BASE TABLE'
        and c.data_type in ('text', 'character varying', 'jsonb', 'json', 'ARRAY')
    `);
    const found: string[] = [];
    for (const { t, c } of columns) {
      const [hit] = await tx.execute<{ v: string }>(sql`
        select ${sql.identifier(c)}::text as v from ${sql.identifier(t)}
        where ${sql.identifier(c)}::text ilike any(${sql.param(words.map((w) => `%${w}%`))}::text[]) limit 1
      `);
      if (hit) found.push(`${t}.${c}: ${hit.v.slice(0, 200)}`);
    }
    return found;
  });
}

const order = (over: Partial<StoreOrder> = {}, keys = personKeys) =>
  f.inX(async (tx) => {
    const s = await storeToReceive(tx, cipher, f.id.store);
    if (!s) throw new Error('no store');
    return receiveOrder(
      tx,
      s,
      {
        number: 500,
        version: 1,
        test: true,
        status: 'paid',
        createdAt: new Date(Date.now() - HOUR * 1000).toISOString(),
        saleId: null,
        contactId: null,
        stage: 'sent',
        paidAt: null,
        customer: { name: NAME, whatsapp: `+${PHONE}`, email: MAIL },
        items: [],
        itemsCents: 8500,
        discountCents: 0,
        shippingCents: 0,
        totalCents: 8500,
        payment: 'pix',
        delivery: 'carrier',
        tracking: { carrier: 'C', code: 'RASTREIO1', url: null },
        withdrawalAskedAt: null,
        refund: null,
        panelUrl: null,
        currency: 'BRL',
        ...over,
      },
      { personKeys: keys },
    );
  });
const orderRow = async (n = 500) =>
  (await f.asOwner((tx) => tx.select().from(storeOrders).where(eq(storeOrders.number, n))))[0];

/** The person in every place where the system keeps somebody. */
async function everywhere() {
  const of = { workspaceId: f.id.x };
  await applyContactNames(
    f.app.db,
    {
      type: 'wa.contact.names',
      ...of,
      numberId: number,
      at: new Date().toISOString(),
      entries: [
        { waId: JID, altId: LID, saved: 'Mari amiga' },
        { waId: OTHER, saved: 'Joana' },
      ],
    },
    { personKeys },
  );
  await said(JID, { pushName: NAME, text: 'secretword one' });
  await said(OTHER, { text: 'from another' });
  const c = await contactOf(JID);
  const other = await contactOf(OTHER);
  if (!c || !other) throw new Error('seed');
  const photo = `contacts/${f.id.x}/${c.id}`;
  await f.asOwner((tx) =>
    tx
      .update(contacts)
      .set({ customFields: { mail: MAIL }, photoKey: photo })
      .where(eq(contacts.id, c.id)),
  );
  await f.inX((tx) => updateContact(tx, c.id, f.admin, { name: NAME }));
  await said(JID, {
    kind: 'image',
    text: undefined,
    caption: 'secretword photo',
    media: { mediaKey: 'k', directPath: '/d', mimetype: 'image/jpeg' },
  });
  // groups: theirs, and the ones of others that show them
  await inGroup(LID, {
    waMessageId: 'THEIRS',
    text: 'secretword in the group',
    sender: { jid: LID, altJid: JID, pushName: NAME },
  });
  await inGroup(OTHER, {
    waMessageId: 'ANSWER',
    text: `right, @77788899900011 and @5511911112222`,
    mentions: [LID, OTHER],
    quotedId: 'THEIRS',
    quotedParticipant: LID,
  });
  await applyMessageUpdate(f.app.db, {
    ...of,
    numberId: number,
    waMessageId: 'ANSWER',
    change: 'reaction',
    emoji: 'x',
    reactorJid: LID,
  });
  const [group] = await f.asOwner((tx) => tx.select().from(waGroups));
  const [groupChat] = await f.asOwner((tx) =>
    tx
      .select()
      .from(conversations)
      .where(eq(conversations.groupId, group?.id as string)),
  );
  const groupId = groupChat?.id as string;
  const [chat] = await f.asOwner((tx) =>
    tx.select().from(conversations).where(eq(conversations.contactId, c.id)),
  );
  const chatId = chat?.id as string;
  const pending = randomUUID();
  await f.asOwner(async (tx) => {
    await tx
      .update(waGroups)
      .set({ botParticipants: [LID, OTHER] })
      .where(eq(waGroups.id, group?.id as string));
    const [run] = await tx
      .insert(botRuns)
      .values([
        {
          ...of,
          conversationId: groupId,
          agentName: 'G',
          participant: LID,
          flowVersion: 1,
          state: { stepId: null, vars: { a: 'secretword' }, answers: [], retries: 0 },
        },
        {
          ...of,
          conversationId: chatId,
          agentName: 'G',
          flowVersion: 1,
          state: { stepId: null, vars: { a: 'secretword' }, answers: [], retries: 0 },
        },
      ])
      .returning();
    const base = { ...of, waNumberId: number, direction: 'out', authorType: 'user' } as const;
    await tx.insert(messages).values([
      // an answer of the team that quotes them, and one of the bot for them
      {
        ...base,
        conversationId: groupId,
        kind: 'text',
        text: 'ok',
        payload: { quoted: { id: 'THEIRS', text: 'secretword in the group', participant: LID } },
      },
      {
        ...base,
        authorType: 'bot',
        conversationId: groupId,
        kind: 'text',
        text: `${NAME}, hello`,
        payload: { botRunId: run?.id },
      },
      {
        ...base,
        conversationId: chatId,
        kind: 'video',
        text: null,
        status: 'pending',
        clientMessageId: pending,
        payload: {
          media: { key: 'media/sent', status: 'stored' },
          transcript: { text: 'secretword' },
        },
      },
      {
        ...base,
        direction: 'internal',
        conversationId: chatId,
        kind: 'note',
        text: 'secretword note',
      },
      {
        ...base,
        direction: 'internal',
        conversationId: chatId,
        authorType: 'bot',
        kind: 'note',
        text: 'Resumo do atendimento\nsecretword',
        payload: { aiSummary: true, endedAt: new Date().toISOString() },
      },
    ]);
    await tx
      .insert(contactWaIds)
      .values({ ...of, contactId: c.id, waId: '22233344455566@lid', seen: true });
    await tx.insert(botWebhookCalls).values(
      (['pending', 'started'] as const).map((status) => ({
        ...of,
        waNumberId: number,
        status,
        input: { phone: SHORT, name: NAME, vars: {} },
      })),
    );
  });
  // money: a deal that is there, one that was deleted, and an order of each kind
  // their card, sent by somebody else, beside another one
  await said(OTHER, {
    waMessageId: 'CARDS',
    text: `${NAME}: +55 11 98765-4321\nPaula: +55 11 95555-0000`,
    special: {
      type: 'contacts',
      contacts: [
        { name: NAME, phones: ['+55 11 98765-4321'] },
        { name: 'Paula', phones: ['+55 11 95555-0000'] },
      ],
    },
  });
  const dealId = await f.deal(c.id, { title: `Sale to ${NAME}` });
  await f.asOwner((tx) =>
    tx
      .update(dealSales)
      .set({ state: 'waiting', link: Buffer.from('l'), linkHash: 'hash' })
      .where(eq(dealSales.dealId, dealId)),
  );
  const made = await f.inX((tx) =>
    createWonDeal(tx, { id: null, name: 'Store' }, {
      ...of,
      contactId: c.id,
      title: 'secretword deal',
      items: [],
      terms: { discountCents: 0, shippingCents: 0, receivedCents: 0 },
    } as unknown as Parameters<typeof createWonDeal>[2]),
  );
  await f.inX((tx) => deleteDeal(tx, f.admin, made.dealId));
  await order();
  await order({
    number: 501,
    customer: { name: 'Joana', whatsapp: '+5511911112222', email: null },
    tracking: null,
  });
  // the log as older versions wrote it
  const old = (action: string, targetType: string, targetId: string, detail: object) =>
    f.asOwner((tx) =>
      audit(tx, f.admin, { ...of, action, targetType, targetId, detail: { ...detail } }),
    );
  await old('contact.merge', 'contact', c.id, {
    name: NAME,
    phone: PHONE,
    other: { id: randomUUID(), name: 'Oldname', phone: SHORT },
  });
  await old('conversation.start', 'conversation', chatId, { contact: NAME, number: 'N' });
  await old('deal.delete', 'deal', randomUUID(), { title: `Old sale, ${NAME}` });
  await old('contact.delete', 'contact', randomUUID(), { name: 'Oldname', phone: PHONE });
  await old('contact.update', 'contact', other.id, { changes: [{ field: 'x', from: 1, to: 2 }] });
  await f.inX((tx) => dismissDuplicate(tx, f.admin, c.id, other.id));
  const [talk] = await f.asOwner((tx) =>
    tx.select().from(conversations).where(eq(conversations.contactId, other.id)),
  );
  return {
    id: c.id,
    other: other.id,
    otherChat: talk?.id as string,
    chatId,
    groupId,
    dealId,
    pending,
    photo,
  };
}

describe('erasing a person', () => {
  it('leaves nothing of them in any column of the database, and everything of others (4 to 9)', async () => {
    // the same person in another workspace
    await ingestInbound(f.app.db, {
      workspaceId: f.id.y,
      numberId: numberY,
      waMessageId: 'Y1',
      chatJid: '5511955556666@s.whatsapp.net',
      fromMe: false,
      timestamp: now(),
      kind: 'text',
      text: 'stays in the other workspace',
    });
    const s = await everywhere();
    const before = await traces(TRACES);
    // the test looks where the person is: these places really hold them
    for (const place of [
      'contacts.name',
      'contacts.lid',
      'contact_wa_ids.wa_id',
      'messages.text',
      'messages.payload',
      'conversations.last_message_preview',
      'wa_group_participants.jid',
      'wa_groups.bot_participants',
      'wa_contact_names.saved_name',
      'bot_runs.state',
      'bot_webhook_calls.input',
      'deals.title',
      'store_orders.data',
      'audit_log.detail',
    ]) {
      expect(before.map((b) => b.split(':')[0])).toContain(place);
    }

    const seen = await f.inX((tx) => previewErasure(tx, f.admin, s.id));
    expect(seen).toMatchObject({
      name: NAME,
      counts: {
        conversations: 1,
        deals: 1,
        dealsWon: 1,
        salesOpen: 1,
        groupMessages: 1,
        orders: 1,
        messages: 5,
        files: 2,
      },
    });
    const done = await erase(s.id);
    expect(await traces(TRACES)).toEqual([]);

    // what waits to leave, and the screens that change
    expect(done.sends).toEqual([{ numberId: number, clientMessageId: s.pending }]);
    expect(done.conversations.map((c) => c.conversationId).sort()).toEqual(
      [s.chatId, s.groupId, s.otherChat].sort(),
    );

    // others keep what is theirs
    const rest = await f.asOwner((tx) => tx.select().from(messages));
    const answer = rest.find((m) => m.waMessageId === 'ANSWER');
    expect(answer?.text).toBe('right, @… and @5511911112222');
    expect(answer?.payload).toMatchObject({ mentions: [OTHER], quotedId: 'THEIRS', reactions: {} });
    expect(answer?.payload).not.toHaveProperty('quotedParticipant');
    expect(rest.find((m) => m.waMessageId === 'CARDS')).toMatchObject({
      text: 'Paula: +55 11 95555-0000',
      payload: { special: { contacts: [{ name: 'Paula' }] } },
    });
    expect(rest.map((m) => m.text)).toEqual(
      expect.arrayContaining(['from another', 'ok', 'stays in the other workspace']),
    );
    expect(await f.asOwner((tx) => tx.$count(contacts))).toBe(2);
    const [group] = await f.asOwner((tx) => tx.select().from(waGroups));
    expect(group?.botParticipants).toEqual([OTHER]);
    const members = await f.asOwner((tx) => tx.select().from(waGroupParticipants));
    expect(members.map((m) => m.jid)).toEqual([OTHER]);
    const [chat] = await f.asOwner((tx) =>
      tx.select().from(conversations).where(eq(conversations.id, s.groupId)),
    );
    expect(chat).toMatchObject({ lastMessagePreview: 'ok', ownerType: 'none' });

    // the order stays without them; the store hears that the sale ended
    expect(await orderRow()).toMatchObject({
      contactId: null,
      contactVia: 'erased',
      status: 'paid',
      data: { totalCents: 8500, customer: { name: null, whatsapp: null, email: null } },
    });
    expect(await orderRow(501)).toMatchObject({ contactId: s.other });
    expect(await f.sale(s.dealId)).toMatchObject({ won: false, link: null, linkHash: null });

    // files, with a download under way and the small picture of a video
    const files = (await f.asOwner((tx) => tx.select().from(fileDeletions))).map((r) => r.key);
    expect(files).toEqual(expect.arrayContaining(['media/sent', 'media/sent.thumb', s.photo]));
    // where this version keeps it, and where v0.1.0 did
    expect(files.filter((k) => k.includes('/in/'))).toHaveLength(2);
  });

  it('keeps action, date and who did it in the log, and the rows of others whole (8)', async () => {
    const s = await everywhere();
    const rows = () => f.asOwner((tx) => tx.select().from(auditLog).orderBy(auditLog.id));
    const before = await rows();
    await erase(s.id);
    const after = new Map((await rows()).map((r) => [r.id, r]));
    for (const b of before) {
      const { detail: _, ...kept } = b;
      expect(after.get(b.id)).toMatchObject(kept);
    }
    const changed = before.filter(
      (b) => JSON.stringify(after.get(b.id)?.detail) !== JSON.stringify(b.detail),
    );
    expect(changed.map((c) => c.action).sort()).toEqual(
      [
        'contact.delete',
        'contact.merge',
        'contact.not_duplicate',
        'contact.update',
        'conversation.start',
        'deal.create',
        'deal.delete',
        'deal.delete',
      ].sort(),
    );
    for (const c of changed.filter((r) => r.action !== 'contact.not_duplicate')) {
      expect(after.get(c.id)?.detail).toEqual({ erased: true });
    }
    // the other side of "not the same person" is still a contact
    const pair = changed.find((r) => r.action === 'contact.not_duplicate');
    expect(JSON.stringify(after.get(pair?.id as string)?.detail)).toMatch(/erased/);
    expect(JSON.stringify(after.get(pair?.id as string))).toContain(s.other);
    const own = [...after.values()].find((r) => r.action === 'contact.erase');
    expect(own).toMatchObject({ targetId: s.id, actorName: 'Ana', detail: { conversations: 1 } });
  });

  it('refuses an attendant, another workspace and a contact that changed (1, 2)', async () => {
    const id = await f.contact({ name: 'A', phone: PHONE });
    const agent = { ...f.admin, roleIn: () => 'agent' as const };
    await expect(f.inX((tx) => previewErasure(tx, agent, id))).rejects.toMatchObject({
      status: 403,
    });
    const erased = (seen: { name: string; phone: string | null }, who: Actor = f.admin) =>
      f.inX((tx) => eraseContact(tx, who, id, { personKeys, seen }));
    await expect(erased({ name: 'A', phone: PHONE }, agent)).rejects.toMatchObject({ status: 403 });
    await expect(erased({ name: 'B', phone: PHONE })).rejects.toMatchObject({
      code: 'contact_changed',
    });
    const y = await f.contact({ workspaceId: f.id.y });
    await expect(f.inX((tx) => previewErasure(tx, f.admin, y))).rejects.toMatchObject({
      status: 404,
    });
    expect(await f.asOwner((tx) => tx.$count(erasures))).toBe(0);
  });

  it('writes no key and takes nothing that a living contact also has (5, 12)', async () => {
    const id = await f.contact({ name: 'A', phone: PHONE, customFields: { mail: MAIL } });
    const twin = await f.contact({
      name: 'B',
      phone: PHONE,
      customFields: { mail: MAIL.toUpperCase() },
    });
    await erase(id);
    const [row] = await f.asOwner((tx) => tx.select().from(erasures));
    expect(row?.personKeys).toEqual([]);
    await said(JID, { text: 'mine' });
    await order();
    expect((await orderRow())?.contactId).toBe(twin);
  });
});

describe('beside other work', () => {
  const update = (over: Partial<Parameters<typeof applyMessageUpdate>[1]>) =>
    applyMessageUpdate(
      f.app.db,
      {
        workspaceId: f.id.x,
        numberId: number,
        waMessageId: 'B1',
        change: 'reaction',
        emoji: 'x',
        reactorJid: LID,
        at: new Date(Date.now() - HOUR * 1000).toISOString(),
        ...over,
      },
      { personKeys },
    );
  const b1 = async () =>
    (await f.asOwner((tx) => tx.select().from(messages).where(eq(messages.waMessageId, 'B1'))))[0]
      ?.payload as { media?: object; reactions?: object };

  it('keeps the file of another person that is stored meanwhile (5)', async () => {
    await said(JID, { chatJidAlt: LID, pushName: NAME });
    const id = (await contactOf(JID))?.id as string;
    await inGroup(OTHER, {
      waMessageId: 'B1',
      kind: 'image',
      text: undefined,
      caption: '@77788899900011',
      mentions: [LID],
      media: { mediaKey: 'k', directPath: '/d', mimetype: 'image/jpeg' },
    });
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let started = () => {};
    const ready = new Promise<void>((r) => {
      started = r;
    });
    const storing = f.inX(async (tx) => {
      await tx
        .update(messages)
        .set({ payload: sql`jsonb_set(${messages.payload}, '{media}', '{"key":"theirs"}')` })
        .where(eq(messages.waMessageId, 'B1'));
      started();
      await held;
    });
    await ready;
    const erasing = erase(id);
    await new Promise((r) => setTimeout(r, 300));
    release();
    await Promise.all([storing, erasing]);
    expect((await b1()).media).toEqual({ key: 'theirs' });
    expect(await traces(['77788899900011'])).toEqual([]);
  });

  it('takes a reaction and a vote that arrive late for nothing, and new ones for good (10)', async () => {
    await said(JID, { chatJidAlt: LID, pushName: NAME });
    await inGroup(OTHER, { waMessageId: 'B1' });
    await erase((await contactOf(JID))?.id as string);
    expect(await update({})).toBeNull();
    expect((await b1()).reactions).toBeUndefined();
    await update({ reactorJid: OTHER });
    await update({ at: new Date(Date.now() + 5000).toISOString() });
    expect(Object.keys((await b1()).reactions ?? {}).sort()).toEqual([OTHER, LID].sort());
  });

  it('offers the erasure when an order without a contact has their phone (1)', async () => {
    const id = await f.contact({ name: 'A', phone: PHONE });
    expect(await f.inX((tx) => getContact(tx, id, f.admin))).toMatchObject({
      canDelete: true,
      canErase: false,
    });
    await order();
    await f.asOwner((tx) => tx.update(storeOrders).set({ contactId: null, contactVia: null }));
    expect(await f.inX((tx) => getContact(tx, id, f.admin))).toMatchObject({ canErase: true });
  });
});

describe('the audit log function', () => {
  const deleted = (title: string) =>
    f.asOwner((tx) =>
      audit(tx, f.admin, {
        workspaceId: f.id.x,
        action: 'deal.delete',
        targetType: 'deal',
        targetId: randomUUID(),
        detail: { title },
      }),
    );
  const titles = async () =>
    (await f.asOwner((tx) => tx.select().from(auditLog)))
      .filter((r) => r.action === 'deal.delete')
      .map((r) => (r.detail as { title?: string }).title);

  it('does not hide an old deal behind a contact named after it later (9)', async () => {
    await deleted('Town hall contract');
    const { contactId: id } = await f.inX((tx) =>
      createContact(tx, f.admin, { workspaceId: f.id.x, name: 'Town hall contract', phone: PHONE }),
    );
    await f.inX((tx) => deleteContact(tx, id, f.admin));
    const other = await f.contact({ name: 'Zed' });
    await f.inX((tx) => updateContact(tx, other, f.admin, { name: 'Town hall contract' }));
    await erase(other);
    expect(await titles()).toEqual(['Town hall contract']);
  });

  it('leaves the old deal of a living person with the same name (5, 8)', async () => {
    await f.contact({ name: 'maria souza' });
    const id = await f.contact({ name: 'Maria Souza' });
    await deleted('Maria Souza');
    await erase(id);
    expect(await titles()).toEqual(['Maria Souza']);
  });

  const run = (workspace: string, contact: string, deal: string[] = []) =>
    f.inX((tx) =>
      tx.execute(sql`select anonymize_audit(${workspace}::uuid, array[${contact}]::uuid[],
        ${sql.param(deal)}::uuid[], '{}', '{}', '{}')`),
    );
  const refused = { cause: { code: '42501' } };

  it('refuses who exists, who was not erased and another workspace (9)', async () => {
    const id = await f.contact();
    await expect(run(f.id.x, randomUUID())).rejects.toMatchObject(refused);
    const of = { erasedByName: 'A', kind: 'delete' };
    await f.asOwner((tx) =>
      tx.insert(erasures).values([
        { ...of, workspaceId: f.id.x, contactId: id },
        { ...of, workspaceId: f.id.y, contactId: id },
      ]),
    );
    await expect(run(f.id.x, id)).rejects.toMatchObject(refused);
    await expect(run(f.id.y, id)).rejects.toMatchObject(refused);
    const dealId = await f.deal(await f.contact());
    await f.removeContact(id);
    await expect(run(f.id.x, id, [dealId])).rejects.toMatchObject(refused);
    await expect(run(f.id.x, id)).resolves.toBeDefined();
  });

  it('is the only way: the runtime changes neither the log nor an erasure (9)', async () => {
    for (const stmt of [
      sql`update audit_log set detail = '{}'`,
      sql`delete from audit_log`,
      sql`update erasures set contact_id = gen_random_uuid()`,
      sql`delete from erasures`,
    ]) {
      await expect(f.inX((tx) => tx.execute(stmt))).rejects.toMatchObject(refused);
    }
  });

  it('leaves no name or phone when a contact who never wrote is deleted (9)', async () => {
    const id = await f.contact({ name: NAME, phone: PHONE });
    await f.inX((tx) => updateContact(tx, id, f.admin, { name: `${NAME} Silva` }));
    await f.inX((tx) => deleteContact(tx, id, f.admin));
    expect(await traces(TRACES)).toEqual([]);
    const [row] = await f.asOwner((tx) => tx.select().from(erasures));
    expect(row).toMatchObject({ kind: 'delete', personKeys: [] });
    // nobody asked to be erased: whoever writes now is stored as always
    expect(await said(JID)).not.toBeNull();
  });
});

describe('it stays erased', () => {
  async function gone() {
    await said(JID, { chatJidAlt: LID, pushName: NAME });
    const c = await contactOf(JID);
    await erase(c?.id as string);
  }

  it('drops what is from before, on every path, and takes what comes later (10)', async () => {
    await gone();
    expect(await said(JID)).toBeNull();
    expect(await said(LID)).toBeNull();
    expect(await said(JID, { fromMe: true })).toBeNull();
    expect(await inGroup(LID)).toBeNull();
    const batch = {
      type: 'wa.history.batch',
      workspaceId: f.id.x,
      numberId: number,
      at: new Date().toISOString(),
      messages: [JID, OTHER].map((chatJid, i) => ({
        type: 'wa.message.inbound',
        workspaceId: f.id.x,
        numberId: number,
        at: new Date().toISOString(),
        waMessageId: `H${i}`,
        chatJid,
        fromMe: false,
        timestamp: now() - 2 * HOUR,
        kind: 'text',
        text: 'old',
      })),
    } as unknown as Parameters<typeof ingestHistoryBatch>[1];
    expect(await ingestHistoryBatch(f.app.db, batch, { personKeys })).toHaveLength(1);
    expect(await contactOf(JID)).toBeUndefined();

    expect(await said(JID, { timestamp: now() + 5, pushName: NAME })).not.toBeNull();
    expect(await contactOf(JID)).toMatchObject({ name: NAME });
    // the history of before still does not come back
    expect(await said(JID)).toBeNull();
  });

  it('takes them out of old group messages of others (10)', async () => {
    await gone();
    await inGroup(OTHER, {
      waMessageId: 'G9',
      text: '@77788899900011 look',
      mentions: [LID],
      quotedParticipant: LID,
    });
    const [m] = await f.asOwner((tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, 'G9')),
    );
    expect(m?.text).toBe('@… look');
    expect(JSON.stringify(m?.payload)).not.toContain('77788899900011');
  });

  it('stores nothing when it cannot tell who was erased (10)', async () => {
    await gone();
    await expect(
      ingestInbound(f.app.db, {
        workspaceId: f.id.x,
        numberId: number,
        waMessageId: 'NOKEY',
        chatJid: JID,
        fromMe: false,
        timestamp: now(),
        kind: 'text',
      }),
    ).rejects.toThrow(/person keys/);
  });

  it('keeps their name and their place in groups away until they are back (11)', async () => {
    await gone();
    const names = () =>
      applyContactNames(
        f.app.db,
        {
          type: 'wa.contact.names',
          workspaceId: f.id.x,
          numberId: number,
          at: new Date().toISOString(),
          entries: [{ waId: JID, saved: 'Mari amiga' }],
        },
        { personKeys },
      );
    const group = () =>
      applyGroupUpdate(
        f.app.db,
        {
          workspaceId: f.id.x,
          numberId: number,
          at: new Date().toISOString(),
          kind: 'snapshot',
          groupJid: G1,
          participants: [{ jid: LID, altJid: JID }, { jid: OTHER }],
        },
        { personKeys },
      );
    const count = async () => ({
      names: await f.asOwner((tx) => tx.$count(waContactNames)),
      members: await f.asOwner((tx) => tx.$count(waGroupParticipants)),
    });
    await names();
    await group();
    expect(await count()).toEqual({ names: 0, members: 1 });
    await inGroup(LID, { timestamp: now() + 5 });
    await said(JID, { timestamp: now() + 5 });
    await names();
    await group();
    expect(await count()).toEqual({ names: 1, members: 2 });
  });

  it('keeps orders of before without the buyer, later versions too, and takes new ones (7, 12)', async () => {
    await gone();
    await order();
    await order({ version: 2, status: 'sent' });
    expect(await orderRow()).toMatchObject({
      contactId: null,
      contactVia: 'erased',
      status: 'sent',
      data: { customer: { name: null }, tracking: null },
    });
    const list = await f.inX((tx) =>
      listOrders(tx, f.admin, { workspaceId: f.id.x, unlinked: true }),
    );
    expect(list).toMatchObject({ total: 0, unlinked: 0 });
    const sales = await f.inX((tx) => workspaceSales(tx, f.admin, f.id.x));
    expect(sales.counts).toMatchObject({ all: 1, none: 0 });
    const id = await f.contact();
    await expect(
      f.inX(async (tx) => linkOrder(tx, f.admin, (await orderRow())?.id as string, id)),
    ).rejects.toMatchObject({ code: 'order_erased' });
    await order({ number: 502, createdAt: new Date(Date.now() + 5000).toISOString() });
    expect(await orderRow(502)).toMatchObject({ contactVia: 'created' });
  });

  it('lets a message being stored end first, and then takes it (10)', async () => {
    await said(JID, { pushName: NAME });
    const id = (await contactOf(JID))?.id as string;
    await Promise.all([
      ...Array.from({ length: 5 }, (_, i) => said(JID, { text: `secretword ${i}` })),
      erase(id),
    ]);
    expect(await traces(['secretword', PHONE])).toEqual([]);
  });
});

describe('files (13)', () => {
  it('go twice, an hour apart, and one that failed comes back', async () => {
    await f.asOwner((tx) =>
      tx.insert(fileDeletions).values(['a', 'b'].map((key) => ({ key, workspaceId: f.id.x }))),
    );
    const due = (interval: string) =>
      f.asOwner((tx) =>
        tx.execute(sql`update file_deletions set due_at = due_at - ${interval}::interval`),
      );
    expect(await workspacesWithFilesDue(f.app.db)).toEqual([{ workspaceId: f.id.x }]);
    expect((await f.inX((tx) => claimFiles(tx, f.id.x))).sort()).toEqual(['a', 'b']);
    expect(await f.inX((tx) => claimFiles(tx, f.id.x))).toEqual([]);
    await f.inX((tx) => filesDeleted(tx, ['a']));
    await due('6 minutes');
    expect(await f.inX((tx) => claimFiles(tx, f.id.x))).toEqual(['b']);
    await due('2 hours');
    expect((await f.inX((tx) => claimFiles(tx, f.id.x))).sort()).toEqual(['a', 'b']);
    await f.inX((tx) => filesDeleted(tx, ['a', 'b']));
    expect((await f.asOwner((tx) => tx.select().from(fileDeletions))).map((r) => r.key)).toEqual([
      'b',
    ]);
  });
});

describe('erasing a workspace (31)', () => {
  it('leaves no row of it in any table, and the other workspaces whole', async () => {
    await everywhere();
    const rowsOf = (workspaceId: string) =>
      f.asOwner(async (tx) => {
        const rows = await tx.execute<{ name: string }>(
          sql`select c.table_name as name from information_schema.columns c
              join information_schema.tables t using (table_schema, table_name)
              where c.table_schema = 'public' and c.column_name = 'workspace_id'
                and t.table_type = 'BASE TABLE' order by 1`,
        );
        const counts: Record<string, number> = {};
        for (const { name } of rows) {
          const n = await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from ${sql.identifier(name)} where workspace_id = ${workspaceId}`,
          );
          if (n[0]?.n) counts[name] = n[0].n;
        }
        return counts;
      });
    const before = await rowsOf(f.id.x);
    expect(Object.keys(before)).toEqual(
      expect.arrayContaining(['contacts', 'deals', 'messages', 'audit_log', 'bot_runs']),
    );
    const other = await rowsOf(f.id.y);
    const [x] = await f.asOwner((tx) =>
      tx
        .update(workspaces)
        .set({ status: 'archived' })
        .where(eq(workspaces.id, f.id.x))
        .returning(),
    );
    await f.asOwner((tx) =>
      eraseWorkspace(tx, { id: null, name: 'Operator' }, f.id.x, x?.name as string),
    );
    expect(await rowsOf(f.id.x)).toEqual({});
    expect(await rowsOf(f.id.y)).toEqual(other);
    expect(await traces(['secretword', PHONE])).toEqual([]);
  });
});
