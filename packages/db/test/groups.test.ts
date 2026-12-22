import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAccess, roleIn } from '../src/auth.js';
import { botOnInbound } from '../src/bot.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  applyGroupUpdate,
  type GroupUpdate,
  groupPanel,
  phoneLabel,
  requestMediaFetch,
} from '../src/groups.js';
import {
  type Actor,
  collectReadReceipts,
  getConversation,
  groupWakes,
  type InboundMessage,
  InboxError,
  ingestInbound,
  listConversations,
  listMessages,
  postMessage,
  resolveConversation,
  setConversationBot,
  takeConversation,
} from '../src/inbox.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import {
  agencies,
  botAgents,
  companies,
  companyMembers,
  contacts,
  conversations,
  messages,
  users,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 24-wa-groups: groups in the inbox (AD-043).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', agencyB: '', x: '', z: '', nx: '', nz: '', ana: '', zed: '' };

const G1 = '120363000000000001@g.us';
const ANA_LID = '111111111111111@lid';
const ANA_PN = '5511911111111@s.whatsapp.net';
const BIA_LID = '222222222222222@lid';
const CAIO_LID = '333333333333333@lid';

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: b.id, name: 'Z' },
      ])
      .returning();
    if (!x || !z) throw new Error('seed');
    const [ana, zed] = await tx
      .insert(users)
      .values([
        { name: 'Ana', email: 'ana@x.com', passwordHash: 'x' },
        { name: 'Zed', email: 'zed@x.com', passwordHash: 'x' },
      ])
      .returning();
    if (!ana || !zed) throw new Error('seed');
    await tx.insert(companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: b.id, companyId: z.id, userId: zed.id, role: 'agent' },
    ]);
    const [nx, nz] = await tx
      .insert(waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'X1', status: 'connected' },
        { agencyId: b.id, companyId: z.id, label: 'Z1' },
      ])
      .returning();
    if (!nx || !nz) throw new Error('seed');
    Object.assign(id, {
      agency: a.id,
      agencyB: b.id,
      x: x.id,
      z: z.id,
      nx: nx.id,
      nz: nz.id,
      ana: ana.id,
      zed: zed.id,
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

let seq = 0;
function groupMsg(over: Partial<InboundMessage> = {}): InboundMessage {
  seq += 1;
  return {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    waMessageId: `G${seq}-${randomUUID().slice(0, 8)}`,
    chatJid: G1,
    fromMe: false,
    pushName: 'Ana do grupo',
    timestamp: 1_800_000_000 + seq,
    kind: 'text',
    text: `oi ${seq}`,
    sender: { jid: ANA_LID, altJid: ANA_PN, pushName: 'Ana do grupo' },
    ...over,
  };
}

function update(over: Partial<GroupUpdate>): GroupUpdate {
  return {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    at: new Date().toISOString(),
    kind: 'snapshot',
    groupJid: G1,
    ...over,
  };
}

async function actor(): Promise<Actor> {
  const access = await loadAccess(app.db, id.ana, null);
  return { id: id.ana, name: 'Ana', roleIn: (c) => roleIn(access, c) };
}

async function asAna<T>(fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
  const access = await loadAccess(app.db, id.ana, null);
  if (!access.ctx) throw new Error('no access');
  return withTenant(app.db, access.ctx, fn);
}

async function asZed<T>(fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
  const access = await loadAccess(app.db, id.zed, null);
  if (!access.ctx) throw new Error('no access');
  return withTenant(app.db, access.ctx, fn);
}

const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

async function conv(cid: string) {
  const [c] = await sys((tx) => tx.select().from(conversations).where(eq(conversations.id, cid)));
  if (!c) throw new Error('no conversation');
  return c;
}

async function setConv(cid: string, set: Partial<typeof conversations.$inferInsert>) {
  await sys((tx) => tx.update(conversations).set(set).where(eq(conversations.id, cid)));
}

async function countContacts() {
  const [r] = await sys((tx) => tx.select({ n: sql<number>`count(*)::int` }).from(contacts));
  return r?.n ?? 0;
}

async function setGroup(set: Partial<typeof waGroups.$inferInsert>, jid = G1) {
  await sys((tx) => tx.update(waGroups).set(set).where(eq(waGroups.jid, jid)));
}

describe('tables (criterion 1)', () => {
  it('has forced RLS on the group tables', async () => {
    expect(await findRlsGaps(owner.sql)).toEqual([]);
  });

  it('refuses a conversation with both a contact and a group, or neither', async () => {
    await expect(
      sys((tx) =>
        tx.execute(
          sql`insert into conversations (agency_id, company_id, wa_number_id) values (${id.agency}, ${id.x}, ${id.nx})`,
        ),
      ),
    ).rejects.toSatisfy((err: Error & { cause?: { message?: string } }) =>
      /conversations_one_counterpart/.test(`${err.message} ${err.cause?.message ?? ''}`),
    );
  });
});

describe('a group message reaches the inbox (criteria 3-8, 35)', () => {
  let cid = '';

  it('joins one group conversation, never a contact, and records the sender', async () => {
    const before = await countContacts();
    const r1 = await ingestInbound(app.db, groupMsg({ mentionsMe: true, text: '@5511 oi' }));
    const r2 = await ingestInbound(app.db, groupMsg({ sender: { jid: BIA_LID, pushName: 'Bia' } }));
    cid = r1?.conversationId ?? '';
    expect(r2?.conversationId).toBe(cid);
    expect(await countContacts()).toBe(before);
    const c = await conv(cid);
    expect(c.contactId).toBeNull();
    expect(c.groupId).not.toBeNull();
    const parts = await sys((tx) =>
      tx
        .select()
        .from(waGroupParticipants)
        .where(eq(waGroupParticipants.groupId, c.groupId ?? '')),
    );
    expect(parts.map((p) => [p.jid, p.altJid, p.name]).sort()).toEqual([
      [ANA_LID, ANA_PN, 'Ana do grupo'],
      [BIA_LID, null, 'Bia'],
    ]);
    const [m] = await sys((tx) =>
      tx.select().from(messages).where(eq(messages.conversationId, cid)).limit(1),
    );
    expect((m!.payload as { sender?: unknown }).sender).toMatchObject({ jid: ANA_LID });
  });

  it('keeps a one-to-one chat of the same person apart', async () => {
    const r = await ingestInbound(app.db, {
      ...groupMsg(),
      chatJid: ANA_PN,
      sender: undefined,
      pushName: 'Ana',
    });
    expect(r?.conversationId).not.toBe(cid);
    expect((await conv(r?.conversationId ?? '')).contactId).not.toBeNull();
  });

  it('never writes a group push name into a matching CRM contact (criterion 35)', async () => {
    const [before] = await sys((tx) => tx.select().from(contacts).where(eq(contacts.jid, ANA_PN)));
    await ingestInbound(
      app.db,
      groupMsg({
        pushName: 'Outro nome',
        sender: { jid: ANA_LID, altJid: ANA_PN, pushName: 'Outro nome' },
      }),
    );
    const [after] = await sys((tx) => tx.select().from(contacts).where(eq(contacts.jid, ANA_PN)));
    expect(after).toEqual(before);
  });

  it('starts waiting when the first message calls the business, else resolved (criterion 7)', async () => {
    const quiet = await ingestInbound(app.db, groupMsg({ chatJid: '120363000000000002@g.us' }));
    expect((await conv(quiet?.conversationId ?? '')).status).toBe('resolved');
    const called = await ingestInbound(
      app.db,
      groupMsg({ chatJid: '120363000000000003@g.us', repliesToMe: true }),
    );
    expect((await conv(called?.conversationId ?? '')).status).toBe('waiting');
    const mine = await ingestInbound(
      app.db,
      groupMsg({ chatJid: '120363000000000004@g.us', fromMe: true, mentionAll: true }),
    );
    expect((await conv(mine?.conversationId ?? '')).status).toBe('resolved');
  });

  it('reopens a resolved group only when called; chatter only counts (criteria 8, 37)', async () => {
    await setConv(cid, {
      status: 'resolved',
      ownerType: 'none',
      ownerUserId: null,
      unreadCount: 0,
    });
    await ingestInbound(app.db, groupMsg({ text: 'bom dia' }));
    let c = await conv(cid);
    expect([c.status, c.unreadCount]).toEqual(['resolved', 1]);
    const waiting = await asAna((tx) => listConversations(tx, { view: 'waiting', userId: id.ana }));
    expect(waiting.items.some((i) => i.id === cid)).toBe(false);
    await ingestInbound(app.db, groupMsg({ fromMe: true, mentionsMe: true }));
    expect((await conv(cid)).status).toBe('resolved');
    await ingestInbound(app.db, groupMsg({ mentionAll: true }));
    c = await conv(cid);
    expect(c.status).toBe('waiting');
    await setConv(cid, { status: 'open', ownerType: 'user', ownerUserId: id.ana });
    await ingestInbound(app.db, groupMsg({ text: 'mais conversa' }));
    expect((await conv(cid)).status).toBe('open');
  });

  it('tells which messages call for the business', () => {
    expect(groupWakes({ fromMe: false })).toBe(false);
    expect(groupWakes({ fromMe: false, mentionsMe: true })).toBe(true);
    expect(groupWakes({ fromMe: false, repliesToMe: true })).toBe(true);
    expect(groupWakes({ fromMe: false, mentionAll: true })).toBe(true);
    expect(groupWakes({ fromMe: true, mentionAll: true })).toBe(false);
  });

  it('lists the group with its subject, the sender in the preview and the groups view (5, 22)', async () => {
    const all = await asAna((tx) => listConversations(tx, { view: 'groups', userId: id.ana }));
    expect(all.items.length).toBeGreaterThanOrEqual(4);
    expect(all.items.every((i) => i.group && !i.contact)).toBe(true);
    const item = all.items.find((i) => i.id === cid);
    expect(item?.group?.subject).toBeNull();
    // the CRM contact of the same person (made by the 1:1 chat above) names her (criterion 6)
    expect(item?.preview).toBe('Ana: mais conversa');
    await applyGroupUpdate(app.db, update({ subject: 'Fornecedores', participants: [] }));
    const one = await asAna(async (tx) => getConversation(tx, cid, await actor()));
    expect(one.group?.subject).toBe('Fornecedores');
  });
});

describe('metadata and participants (criteria 12, 13, 31-33)', () => {
  const G = '120363000000000010@g.us';
  let gid = '';
  let cid = '';

  it('replaces the participant set on a snapshot, keeping names', async () => {
    const r = await ingestInbound(app.db, groupMsg({ chatJid: G, mentionsMe: true }));
    cid = r?.conversationId ?? '';
    gid = (await conv(cid)).groupId ?? '';
    const snap = update({
      groupJid: G,
      subject: 'Clientes VIP',
      description: 'Regras do grupo',
      announce: false,
      size: 2,
      selfAdmin: true,
      participants: [
        { jid: ANA_LID, altJid: ANA_PN, admin: 'admin' },
        { jid: CAIO_LID, admin: 'member' },
      ],
    });
    await applyGroupUpdate(app.db, snap);
    await applyGroupUpdate(app.db, snap); // the same job twice
    const panel = await asAna((tx) => groupPanel(tx, cid));
    expect(panel?.subject).toBe('Clientes VIP');
    expect(panel?.participants.map((p) => [p.jid, p.name, p.admin])).toEqual([
      [ANA_LID, 'Ana', 'admin'],
      [CAIO_LID, 'Participante', 'member'],
    ]);
  });

  it('links a participant that is a CRM contact (criterion 13)', async () => {
    await sys((tx) =>
      tx
        .insert(contacts)
        .values({ agencyId: id.agency, companyId: id.x, name: 'Caio CRM', lid: CAIO_LID })
        .onConflictDoNothing(),
    );
    const panel = await asAna((tx) => groupPanel(tx, cid));
    const caio = panel?.participants.find((p) => p.jid === CAIO_LID);
    expect(caio?.name).toBe('Caio CRM');
    expect(caio?.contactId).not.toBeNull();
  });

  it('ignores an older snapshot and applies patches and participant changes', async () => {
    await applyGroupUpdate(
      app.db,
      update({ groupJid: G, subject: 'Velho', at: '2000-01-01T00:00:00.000Z', participants: [] }),
    );
    expect((await asAna((tx) => groupPanel(tx, cid)))?.subject).toBe('Clientes VIP');
    await applyGroupUpdate(app.db, update({ groupJid: G, kind: 'patch', subject: 'Novo nome' }));
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'add',
        participants: [{ jid: BIA_LID }],
      }),
    );
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'promote',
        participants: [{ jid: BIA_LID }],
      }),
    );
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'remove',
        participants: [{ jid: CAIO_LID }],
      }),
    );
    const panel = await asAna((tx) => groupPanel(tx, cid));
    expect(panel?.subject).toBe('Novo nome');
    expect(panel?.participants.map((p) => [p.jid, p.admin]).sort()).toEqual([
      [ANA_LID, 'admin'],
      [BIA_LID, 'admin'],
    ]);
    expect(panel?.size).toBe(2);
  });

  it('tracks the number leaving, coming back and being demoted; older jobs lose (31, 33)', async () => {
    const t0 = Date.now();
    const at = (s: number) => new Date(t0 + s * 1000).toISOString();
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'remove',
        self: 'removed',
        participants: [{ jid: 'me@lid' }],
        at: at(10),
      }),
    );
    let [g] = await sys((tx) => tx.select().from(waGroups).where(eq(waGroups.id, gid)));
    expect(g?.leftAt).not.toBeNull();
    // an older job retried after the removal does not undo it
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'add',
        self: 'added',
        participants: [{ jid: 'me@lid' }],
        at: at(5),
      }),
    );
    [g] = await sys((tx) => tx.select().from(waGroups).where(eq(waGroups.id, gid)));
    expect(g?.leftAt).not.toBeNull();
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'add',
        self: 'added',
        participants: [{ jid: 'me@lid' }],
        at: at(20),
      }),
    );
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        kind: 'participants',
        action: 'demote',
        self: 'demoted',
        participants: [{ jid: 'me@lid' }],
        at: at(30),
      }),
    );
    [g] = await sys((tx) => tx.select().from(waGroups).where(eq(waGroups.id, gid)));
    expect(g?.leftAt).toBeNull();
    expect(g?.selfAdmin).toBe(false);
  });

  it('marks groups missing from the session-open list as left (criterion 32)', async () => {
    const at = new Date(Date.now() + 60_000).toISOString();
    await applyGroupUpdate(
      app.db,
      update({ kind: 'all', groupJid: undefined, groupJids: [G1], at }),
    );
    const rows = await sys((tx) =>
      tx.select().from(waGroups).where(eq(waGroups.waNumberId, id.nx)),
    );
    for (const g of rows) expect(!!g.leftAt).toBe(g.jid !== G1);
  });

  it("hides another company's group (criterion 24)", async () => {
    expect(await asZed((tx) => groupPanel(tx, cid))).toBeNull();
    await expect(asZed(async (tx) => getConversation(tx, cid, await actor()))).rejects.toThrow(
      InboxError,
    );
  });

  it('formats phone JIDs and refuses a 1:1 conversation', async () => {
    expect(phoneLabel('5511987654321@s.whatsapp.net')).toBe('+55 11 98765-4321');
    expect(phoneLabel('14155550100@s.whatsapp.net')).toBe('+14155550100');
    expect(phoneLabel(ANA_LID)).toBeNull();
  });
});

describe('replies, mentions and notes in a group (criteria 9, 17, 18, 20, 30, 34, 36)', () => {
  const G = '120363000000000020@g.us';
  let cid = '';

  beforeAll(async () => {
    const r = await ingestInbound(app.db, groupMsg({ chatJid: G, mentionsMe: true }));
    cid = r?.conversationId ?? '';
    await applyGroupUpdate(
      app.db,
      update({
        groupJid: G,
        subject: 'Equipe',
        participants: [{ jid: ANA_LID, altJid: ANA_PN }, { jid: BIA_LID }],
      }),
    );
  });

  it('sends to the group JID with picked mentions, and a repeat keeps them', async () => {
    const a = await actor();
    const clientMessageId = randomUUID();
    const input = { text: '@111111111111111 confere?', clientMessageId, mentions: [ANA_LID] };
    const first = await asAna((tx) => postMessage(tx, cid, a, input));
    expect(first.send).toMatchObject({ to: G, mentions: [ANA_LID] });
    const again = await asAna((tx) => postMessage(tx, cid, a, { text: 'x', clientMessageId }));
    expect(again.send?.mentions).toEqual([ANA_LID]);
  });

  it('expands "Todos" to every participant', async () => {
    const r = await asAna(async (tx) =>
      postMessage(tx, cid, await actor(), {
        text: '@todos reunião',
        clientMessageId: randomUUID(),
        mentionAll: true,
      }),
    );
    expect(r.send?.mentions?.sort()).toEqual([ANA_LID, BIA_LID].sort());
  });

  it('refuses a mention of someone outside the group, or any mention on a 1:1 chat', async () => {
    await expect(
      asAna(async (tx) =>
        postMessage(tx, cid, await actor(), {
          text: 'oi',
          clientMessageId: randomUUID(),
          mentions: ['999@lid'],
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_mentions', status: 400 });
    const one = await ingestInbound(app.db, {
      ...groupMsg(),
      chatJid: '5511922222222@s.whatsapp.net',
      sender: undefined,
    });
    await expect(
      asAna(async (tx) =>
        postMessage(tx, one?.conversationId ?? '', await actor(), {
          text: 'oi',
          clientMessageId: randomUUID(),
          mentionAll: true,
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_mentions' });
  });

  it('quotes a participant with their JID (criterion 18)', async () => {
    const page = await asAna((tx) => listMessages(tx, cid));
    const theirs = page.items.find((m) => m.direction === 'in');
    expect(theirs?.sender?.jid).toBe(ANA_LID);
    const r = await asAna(async (tx) =>
      postMessage(tx, cid, await actor(), {
        text: 'respondendo',
        clientMessageId: randomUUID(),
        quotedMessageId: theirs?.id,
      }),
    );
    expect(r.send?.quoted?.participant).toBe(ANA_LID);
  });

  it('blocks replies in a group the number left or where only admins write; notes stay (20, 34, 36)', async () => {
    const a = await actor();
    const pending = randomUUID();
    await asAna((tx) => postMessage(tx, cid, a, { text: 'pendente', clientMessageId: pending }));
    await setGroup({ leftAt: new Date() }, G);
    await expect(
      asAna((tx) => postMessage(tx, cid, a, { text: 'oi', clientMessageId: randomUUID() })),
    ).rejects.toMatchObject({ code: 'not_in_group', status: 422 });
    // the repeat of a pending reply is refused too
    await expect(
      asAna((tx) => postMessage(tx, cid, a, { text: 'pendente', clientMessageId: pending })),
    ).rejects.toMatchObject({ code: 'not_in_group' });
    const note = await asAna((tx) =>
      postMessage(tx, cid, a, { text: 'nota', clientMessageId: randomUUID(), note: true }),
    );
    expect(note.send).toBeNull();
    await setGroup({ leftAt: null, announce: true, selfAdmin: false }, G);
    await expect(
      asAna((tx) => postMessage(tx, cid, a, { text: 'oi', clientMessageId: randomUUID() })),
    ).rejects.toMatchObject({ code: 'admins_only' });
    await setGroup({ announce: false }, G);
  });

  it('shows sender names and mention chips in the timeline (criteria 6, 16)', async () => {
    await ingestInbound(
      app.db,
      groupMsg({
        chatJid: G,
        text: '@222222222222222 olha',
        mentions: [BIA_LID],
        sender: { jid: BIA_LID },
        pushName: undefined,
      }),
    );
    const page = await asAna((tx) => listMessages(tx, cid));
    const last = page.items.filter((m) => m.direction === 'in').at(-1);
    expect(last?.sender?.name).toBe('Participante');
    expect(last?.mentions).toEqual([
      { jid: BIA_LID, user: '222222222222222', name: 'Participante' },
    ]);
    expect(last?.callsBusiness).toBe(false);
  });
});

describe('bots, read receipts and media in groups (criteria 14, 21, 29, 38)', () => {
  const G = '120363000000000030@g.us';
  let cid = '';

  it('never starts a bot run in a group, even with a flow agent linked (14, 15)', async () => {
    await sys(async (tx) => {
      const [agent] = await tx
        .insert(botAgents)
        .values({
          agencyId: id.agency,
          companyId: id.x,
          name: 'Bot',
          active: true,
          flow: { version: 1, start: 's', steps: [{ id: 's', type: 'message', text: 'oi' }] },
        } as typeof botAgents.$inferInsert)
        .returning();
      await tx
        .update(waNumbers)
        .set({ botAgentId: agent?.id, botLinkedAt: new Date(0) })
        .where(eq(waNumbers.id, id.nx));
    });
    const e = groupMsg({ chatJid: G, mentionsMe: true });
    const r = await ingestInbound(app.db, e);
    cid = r?.conversationId ?? '';
    const out = await botOnInbound(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      numberId: id.nx,
      waMessageId: e.waMessageId,
      offline: false,
    });
    expect(out.sends).toEqual([]);
    expect(out.changed).toBeNull();
    await expect(
      asAna(async (tx) => setConversationBot(tx, cid, await actor(), true)),
    ).rejects.toMatchObject({ code: 'group_conversation', status: 422 });
    await sys((tx) =>
      tx.update(waNumbers).set({ botAgentId: null }).where(eq(waNumbers.id, id.nx)),
    );
  });

  it('puts the author in each read receipt key (criterion 21)', async () => {
    await asAna(async (tx) => takeConversation(tx, cid, await actor()));
    await sys((tx) =>
      tx.update(users).set({ markReadOnWhatsapp: true }).where(eq(users.id, id.ana)),
    );
    const r = await asAna((tx) => collectReadReceipts(tx, cid, id.ana));
    expect(r?.keys.length).toBeGreaterThan(0);
    expect(r?.keys.every((k) => k.chatJid === G && k.participant === ANA_LID)).toBe(true);
  });

  it('downloads group images and stickers at once, like a one-to-one chat (AD-043)', async () => {
    for (const kind of ['image', 'sticker']) {
      const e = groupMsg({
        chatJid: G,
        kind,
        text: undefined,
        media: { mimetype: 'image/webp', directPath: '/s', mediaKey: 'a2V5', fileLength: 10 },
      });
      await ingestInbound(app.db, e);
      const [m] = await sys((tx) =>
        tx
          .select()
          .from(messages)
          .where(and(eq(messages.waNumberId, id.nx), eq(messages.waMessageId, e.waMessageId))),
      );
      expect((m!.payload as { media: { status: string } }).media.status).toBe('pending');
    }
  });

  it('keeps other group files on demand and fetches them when asked (29, 38)', async () => {
    const e = groupMsg({
      chatJid: G,
      kind: 'document',
      text: undefined,
      media: { mimetype: 'application/pdf', directPath: '/p', mediaKey: 'a2V5', fileLength: 10 },
    });
    await ingestInbound(app.db, e);
    const [m] = await sys((tx) =>
      tx
        .select()
        .from(messages)
        .where(and(eq(messages.waNumberId, id.nx), eq(messages.waMessageId, e.waMessageId))),
    );
    expect((m!.payload as { media: { status: string } }).media.status).toBe('on_demand');
    const page = await asAna((tx) => listMessages(tx, cid));
    expect(page.items.find((i) => i.id === m?.id)?.media?.status).toBe('on_demand');
    const f = await asAna((tx) => requestMediaFetch(tx, m?.id ?? ''));
    expect(f).toMatchObject({
      chatJid: G,
      participant: ANA_LID,
      kind: 'document',
      directPath: '/p',
    });
    await expect(asAna((tx) => requestMediaFetch(tx, m?.id ?? ''))).rejects.toMatchObject({
      code: 'not_on_demand',
      status: 409,
    });
    // a failed fetch may be tried again
    await sys((tx) =>
      tx
        .update(messages)
        .set({
          payload: sql`jsonb_set(${messages.payload}, '{media}', ${messages.payload}->'media' || '{"status":"failed","reason":"expired"}'::jsonb)`,
        })
        .where(eq(messages.id, m?.id ?? '')),
    );
    await expect(asAna((tx) => requestMediaFetch(tx, m?.id ?? ''))).resolves.toMatchObject({
      kind: 'document',
    });
    await expect(asZed((tx) => requestMediaFetch(tx, m?.id ?? ''))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('resolves a group like any conversation', async () => {
    const r = await asAna(async (tx) => resolveConversation(tx, cid, await actor()));
    expect(r.conversationId).toBe(cid);
  });
});

describe('names come only from the group company (review F1, criteria 6, 13)', () => {
  it('a contact of another company the user also sees never names a participant', async () => {
    const LID = '444444444444444@lid';
    const ids = await withSystem(owner.db, async (tx) => {
      const [a] = await tx
        .insert(agencies)
        .values({ name: 'F1', slug: `f1-${randomUUID()}` })
        .returning();
      if (!a) throw new Error('seed');
      const [x, y] = await tx
        .insert(companies)
        .values([
          { agencyId: a.id, name: 'X' },
          { agencyId: a.id, name: 'Y' },
        ])
        .returning();
      const [u] = await tx
        .insert(users)
        .values({ name: 'U', email: `u-${randomUUID()}@x.com`, passwordHash: 'x' })
        .returning();
      if (!x || !y || !u) throw new Error('seed');
      await tx.insert(companyMembers).values([
        { agencyId: a.id, companyId: x.id, userId: u.id, role: 'agent' },
        { agencyId: a.id, companyId: y.id, userId: u.id, role: 'agent' },
      ]);
      const [n] = await tx
        .insert(waNumbers)
        .values({ agencyId: a.id, companyId: x.id, label: 'X1' })
        .returning();
      await tx
        .insert(contacts)
        .values({ agencyId: a.id, companyId: y.id, name: 'Contato da empresa Y', lid: LID });
      if (!n) throw new Error('seed');
      return { a: a.id, x: x.id, u: u.id, n: n.id };
    });
    const changed = await ingestInbound(app.db, {
      agencyId: ids.a,
      companyId: ids.x,
      numberId: ids.n,
      waMessageId: `F1-${randomUUID()}`,
      chatJid: '120363000000000099@g.us',
      fromMe: false,
      timestamp: 1_800_000_000,
      kind: 'text',
      text: 'oi',
      sender: { jid: LID, pushName: 'Ana do grupo' },
    });
    const cid = changed?.conversationId as string;
    const access = await loadAccess(app.db, ids.u, null);
    if (!access.ctx) throw new Error('access');
    const out = await withTenant(app.db, access.ctx, async (tx) => ({
      panel: await groupPanel(tx, cid),
      page: await listMessages(tx, cid),
    }));
    expect(out.panel?.participants[0]).toMatchObject({ name: 'Ana do grupo', contactId: null });
    expect(out.page.items[0]?.sender?.name).toBe('Ana do grupo');
  });
});
