import { createHash, randomUUID } from 'node:crypto';
import { waSendSchema } from '@superbaileys/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Access, createSession, loadAccess, resolveSession, roleIn } from '../src/auth.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  type Actor,
  applyMessageUpdate,
  canAct,
  getConversation,
  type InboundMessage,
  ingestInbound,
  listConversations,
  listMessages,
  markRead,
  postMessage,
  previewOf,
  releaseConversation,
  resolveConversation,
  takeConversation,
  transferConversation,
} from '../src/inbox.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import {
  agencies,
  agencyMembers,
  companies,
  companyMembers,
  contacts,
  conversations,
  messages,
  userSessions,
  users,
  waNumbers,
} from '../src/schema.js';
import { specialView } from '../src/special.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = {
  agencyA: '',
  agencyB: '',
  x: '',
  y: '',
  z: '',
  archived: '',
  nx1: '',
  nx2: '',
  ny: '',
  nz: '',
  ana: '',
  bruno: '',
  carla: '',
  mario: '',
  zed: '',
  yara: '',
};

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
    const [x, y, z, arch] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
        { agencyId: b.id, name: 'Z' },
        { agencyId: a.id, name: 'Old', status: 'archived' },
      ])
      .returning();
    if (!x || !y || !z || !arch) throw new Error('seed');
    const u = await tx
      .insert(users)
      .values(
        ['ana', 'bruno', 'carla', 'mario', 'zed', 'yara'].map((n) => ({
          name: n[0]?.toUpperCase() + n.slice(1),
          email: `${n}@x.com`,
          passwordHash: 'x',
        })),
      )
      .returning();
    const [ana, bruno, carla, mario, zed, yara] = u;
    if (!ana || !bruno || !carla || !mario || !zed || !yara) throw new Error('seed');
    await tx.insert(companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: arch.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: carla.id, role: 'admin' },
      { agencyId: b.id, companyId: z.id, userId: zed.id, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: yara.id, role: 'agent' },
    ]);
    await tx.insert(agencyMembers).values({ agencyId: a.id, userId: mario.id });
    const nums = await tx
      .insert(waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'X1' },
        { agencyId: a.id, companyId: x.id, label: 'X2' },
        { agencyId: a.id, companyId: y.id, label: 'Y1' },
        { agencyId: b.id, companyId: z.id, label: 'Z1' },
      ])
      .returning();
    Object.assign(id, {
      agencyA: a.id,
      agencyB: b.id,
      x: x.id,
      y: y.id,
      z: z.id,
      archived: arch.id,
      nx1: nums[0]?.id,
      nx2: nums[1]?.id,
      ny: nums[2]?.id,
      nz: nums[3]?.id,
      ana: ana.id,
      bruno: bruno.id,
      carla: carla.id,
      mario: mario.id,
      zed: zed.id,
      yara: yara.id,
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

let seq = 0;
function inbound(over: Partial<InboundMessage> = {}): InboundMessage {
  seq += 1;
  return {
    agencyId: id.agencyA,
    companyId: id.x,
    numberId: id.nx1,
    waMessageId: `WA${seq}-${randomUUID().slice(0, 8)}`,
    chatJid: '5511999990000@s.whatsapp.net',
    fromMe: false,
    pushName: 'Cliente',
    timestamp: 1_800_000_000 + seq,
    kind: 'text',
    text: `oi ${seq}`,
    ...over,
  };
}

async function accessOf(userId: string): Promise<Access> {
  return loadAccess(app.db, userId, null);
}

async function actorOf(userId: string, name: string): Promise<{ actor: Actor; access: Access }> {
  const access = await accessOf(userId);
  return { access, actor: { id: userId, name, roleIn: (c) => roleIn(access, c) } };
}

async function asUser<T>(userId: string, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
  const access = await accessOf(userId);
  if (!access.ctx) throw new Error('no access');
  return withTenant(app.db, access.ctx, fn);
}

async function conv(conversationId: string) {
  const [c] = await withSystem(owner.db, (tx) =>
    tx.select().from(conversations).where(eq(conversations.id, conversationId)),
  );
  if (!c) throw new Error('no conversation');
  return c;
}

async function msgs(conversationId: string) {
  return withSystem(owner.db, (tx) =>
    tx.select().from(messages).where(eq(messages.conversationId, conversationId)),
  );
}

describe('access (criteria 4, 6)', () => {
  it('passes the rls-coverage check with the inbox tables', async () => {
    expect(await findRlsGaps(owner.sql)).toEqual([]);
  });

  it('lists active companies with roles; masters see every active company as admin', async () => {
    const ana = await accessOf(id.ana);
    expect(ana.companies.map((c) => c.name)).toEqual(['X']); // archived company not listed
    expect(ana.ctx).toEqual({ agencyId: id.agencyA, companyIds: [id.x] });
    const mario = await accessOf(id.mario);
    expect(mario.isMaster).toBe(true);
    expect(mario.companies.map((c) => [c.name, c.role])).toEqual([
      ['X', 'admin'],
      ['Y', 'admin'],
    ]);
    expect(mario.ctx?.companyIds).toEqual([id.x, id.y]); // never '*': archived stays hidden
  });

  it('user_access returns only the given user rows', async () => {
    const rows = await app.db.execute(sql`select * from user_access(${id.zed}::uuid)`);
    expect([...rows].map((r) => r.company_id)).toEqual([id.z]);
  });

  it('drops a blocked agency', async () => {
    await withSystem(owner.db, (tx) =>
      tx.update(agencies).set({ status: 'blocked' }).where(eq(agencies.id, id.agencyB)),
    );
    const zed = await accessOf(id.zed);
    expect(zed.agencies).toEqual([]);
    expect(zed.ctx).toBeNull();
    await withSystem(owner.db, (tx) =>
      tx.update(agencies).set({ status: 'active' }).where(eq(agencies.id, id.agencyB)),
    );
  });

  it('stores only the hash of a session token and refuses an expired one (criterion 1, 3)', async () => {
    const now = new Date('2026-12-20T10:00:00Z');
    const { token } = await createSession(app.db, id.ana, id.agencyA, now);
    const rows = await app.db.select().from(userSessions);
    expect(rows.some((r) => r.tokenHash.toString('utf8').includes(token))).toBe(false);
    expect((await resolveSession(app.db, token, now))?.user.id).toBe(id.ana);
    expect(await resolveSession(app.db, token, new Date('2027-02-01T00:00:00Z'))).toBeNull();
    expect(await resolveSession(app.db, 'nope', now)).toBeNull();
  });
});

describe('inbound (criteria 9-11, 22)', () => {
  it('stores the forwarding score and the timeline says forwarded / many (14-forwarded 4, 5)', async () => {
    const chatJid = '5511900000141@s.whatsapp.net';
    const r = await ingestInbound(app.db, inbound({ chatJid, text: 'plain' }));
    const cid = r?.conversationId ?? '';
    await ingestInbound(app.db, inbound({ chatJid, text: 'one', forwardingScore: 1 }));
    await ingestInbound(app.db, inbound({ chatJid, text: 'four', forwardingScore: 4 }));
    await ingestInbound(
      app.db,
      inbound({ chatJid, text: 'five', forwardingScore: 5, fromMe: true }),
    );
    const rows = await msgs(cid);
    expect(rows.find((m) => m.text === 'one')?.payload).toMatchObject({ forwarded: { score: 1 } });
    expect(rows.find((m) => m.text === 'plain')?.payload).not.toHaveProperty('forwarded');
    const page = await asUser(id.ana, (tx) => listMessages(tx, cid));
    const by = (t: string) => page.items.find((i) => i.text === t)?.forwarded;
    expect(by('plain')).toBeNull();
    expect(by('one')).toEqual({ many: false });
    expect(by('four')).toEqual({ many: false });
    expect(by('five')).toEqual({ many: true });
  });

  it('creates contact, waiting conversation and message once; a repeat changes nothing', async () => {
    const e = inbound({ chatJid: '5511900000001@s.whatsapp.net' });
    const first = await ingestInbound(app.db, e);
    expect(first).not.toBeNull();
    const again = await ingestInbound(app.db, e);
    expect(again).toBeNull();
    const c = await conv(first?.conversationId ?? '');
    expect(c.status).toBe('waiting');
    expect(c.unreadCount).toBe(1);
    expect(c.lastMessagePreview).toBe(e.text);
    expect(await msgs(c.id)).toHaveLength(1);
    const [contact] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string)),
    );
    expect(contact).toMatchObject({ name: 'Cliente', phone: '5511900000001', lid: null });
  });

  it('fills the lid of a contact from chatJidAlt', async () => {
    const pn = '5511900000002@s.whatsapp.net';
    const a = await ingestInbound(app.db, inbound({ chatJid: pn }));
    const b = await ingestInbound(app.db, inbound({ chatJid: '900002@lid', chatJidAlt: pn }));
    expect(b?.conversationId).toBe(a?.conversationId);
    const c = await conv(a?.conversationId ?? '');
    const [contact] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string)),
    );
    expect(contact?.lid).toBe('900002@lid');
  });

  it('a person split in two contacts: the addressed form wins, no backfill, no error', async () => {
    const pn = '5511900000003@s.whatsapp.net';
    const lid = '900003@lid';
    const x = await ingestInbound(app.db, inbound({ chatJid: pn }));
    const y = await ingestInbound(app.db, inbound({ chatJid: lid }));
    expect(y?.conversationId).not.toBe(x?.conversationId);
    const z = await ingestInbound(app.db, inbound({ chatJid: lid, chatJidAlt: pn }));
    expect(z?.conversationId).toBe(y?.conversationId);
    const cx = await conv(x?.conversationId ?? '');
    const [contactX] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, cx.contactId as string)),
    );
    expect(contactX?.lid).toBeNull();
  });

  it('two events racing for a new contact make one contact and one conversation', async () => {
    const chatJid = '5511900000004@s.whatsapp.net';
    const results = await Promise.all([
      ingestInbound(app.db, inbound({ chatJid })).catch(() => 'retry'),
      ingestInbound(app.db, inbound({ chatJid })).catch(() => 'retry'),
    ]);
    // a lost race may fail once and is retried by the queue (criterion 38)
    for (const [i, r] of results.entries()) {
      if (r === 'retry')
        await ingestInbound(app.db, inbound({ chatJid, waMessageId: `race-${i}` }));
    }
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(contacts).where(eq(contacts.jid, chatJid)),
    );
    expect(rows).toHaveLength(1);
    const convs = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(conversations)
        .where(eq(conversations.contactId, rows[0]?.id ?? '')),
    );
    expect(convs).toHaveLength(1);
  });

  it('reopens a resolved conversation as waiting with no owner; keeps an open one', async () => {
    const chatJid = '5511900000005@s.whatsapp.net';
    const r = await ingestInbound(app.db, inbound({ chatJid }));
    const cid = r?.conversationId ?? '';
    const { actor } = await actorOf(id.ana, 'Ana');
    await asUser(id.ana, (tx) => takeConversation(tx, cid, actor));
    await ingestInbound(app.db, inbound({ chatJid }));
    expect((await conv(cid)).status).toBe('open');
    await asUser(id.ana, (tx) => resolveConversation(tx, cid, actor));
    await ingestInbound(app.db, inbound({ chatJid }));
    const c = await conv(cid);
    expect([c.status, c.ownerType, c.ownerUserId]).toEqual(['waiting', 'none', null]);
  });

  it('fromMe: by chatJid only, outbound from the phone, no unread, no alt backfill', async () => {
    const chatJid = '900006@lid';
    const r = await ingestInbound(app.db, inbound({ chatJid }));
    const cid = r?.conversationId ?? '';
    await asUser(id.ana, (tx) => markRead(tx, cid));
    await ingestInbound(
      app.db,
      inbound({ chatJid, fromMe: true, chatJidAlt: '5548000000000@s.whatsapp.net' }),
    );
    const c = await conv(cid);
    expect(c.unreadCount).toBe(0);
    const [contact] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string)),
    );
    expect(contact?.jid).toBeNull();
    const out = (await msgs(cid)).find((m) => m.direction === 'out');
    expect(out).toMatchObject({ authorType: 'phone', status: 'sent' });
  });

  it('labels media in the preview (criterion 15)', () => {
    expect(previewOf({ kind: 'audio', media: { seconds: 12 } })).toBe('[Áudio 0:12]');
    expect(previewOf({ kind: 'document', media: { fileName: 'contrato.pdf' } })).toBe(
      '[Documento] contrato.pdf',
    );
    expect(previewOf({ kind: 'image', caption: 'olha' })).toBe('[Imagem] olha');
    expect(previewOf({ kind: 'other' })).toBe('[Mensagem não suportada]');
  });
});

describe('ownership (criteria 17, 18, 25-28)', () => {
  it('canAct follows the rules', () => {
    const waiting = { status: 'waiting', ownerType: 'none', ownerUserId: null } as const;
    const anaOpen = { status: 'open', ownerType: 'user', ownerUserId: 'ana' } as const;
    expect(canAct(waiting, 'bruno', 'agent')).toEqual({
      take: true,
      reply: true,
      transfer: false,
      release: false,
      resolve: true,
      queue: true,
    });
    expect(canAct(anaOpen, 'bruno', 'agent')).toEqual({
      take: false,
      reply: false,
      transfer: false,
      release: false,
      resolve: false,
      queue: false,
    });
    expect(canAct(anaOpen, 'carla', 'admin')).toMatchObject({
      take: false,
      transfer: true,
      release: true,
      resolve: true,
      queue: true,
    });
    expect(
      canAct({ status: 'open', ownerType: 'bot', ownerUserId: null }, 'ana', 'agent').take,
    ).toBe(true);
  });

  it('two agents take the same conversation at once: exactly one wins', async () => {
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511900000010@s.whatsapp.net' }));
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const bruno = await actorOf(id.bruno, 'Bruno');
    const results = await Promise.allSettled([
      asUser(id.ana, (tx) => takeConversation(tx, cid, ana.actor)),
      asUser(id.bruno, (tx) => takeConversation(tx, cid, bruno.actor)),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 409, code: 'already_owned' });
  });

  it('transfer, release, resolve with permissions and history lines', async () => {
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511900000011@s.whatsapp.net' }));
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const bruno = await actorOf(id.bruno, 'Bruno');
    const carla = await actorOf(id.carla, 'Carla');
    await expect(
      asUser(id.ana, (tx) => transferConversation(tx, cid, ana.actor, id.bruno)),
    ).rejects.toMatchObject({ status: 409, code: 'not_open' });
    await asUser(id.ana, (tx) => takeConversation(tx, cid, ana.actor));
    await expect(
      asUser(id.bruno, (tx) => transferConversation(tx, cid, bruno.actor, id.bruno)),
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    await expect(
      asUser(id.ana, (tx) => transferConversation(tx, cid, ana.actor, id.yara)),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_assignee' });
    await asUser(id.ana, (tx) => transferConversation(tx, cid, ana.actor, id.mario));
    expect((await conv(cid)).ownerUserId).toBe(id.mario);
    await expect(
      asUser(id.bruno, (tx) => releaseConversation(tx, cid, bruno.actor)),
    ).rejects.toMatchObject({ status: 403 });
    await asUser(id.carla, (tx) => releaseConversation(tx, cid, carla.actor));
    expect((await conv(cid)).status).toBe('waiting');
    await asUser(id.bruno, (tx) => resolveConversation(tx, cid, bruno.actor)); // waiting: any member
    await expect(
      asUser(id.bruno, (tx) => resolveConversation(tx, cid, bruno.actor)),
    ).rejects.toMatchObject({ status: 409, code: 'already_resolved' });
    const events = (await msgs(cid))
      .filter((m) => m.kind === 'event')
      .map((m) => (m.payload as { event: string }).event);
    expect(events).toEqual(['take', 'transfer', 'release', 'resolve']);
  });

  it('another company or agency is not found (criterion 5)', async () => {
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511900000012@s.whatsapp.net' }));
    const yara = await actorOf(id.yara, 'Yara');
    await expect(
      asUser(id.yara, (tx) => takeConversation(tx, r?.conversationId ?? '', yara.actor)),
    ).rejects.toMatchObject({ status: 404 });
    const zed = await actorOf(id.zed, 'Zed');
    await expect(
      asUser(id.zed, (tx) => getConversation(tx, r?.conversationId ?? '', zed.actor)),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('replies and notes (criteria 16-19, 23, 31)', () => {
  it('reply takes a waiting conversation, goes out on the conversation number, repeats once', async () => {
    const r = await ingestInbound(
      app.db,
      inbound({ numberId: id.nx2, chatJid: '5511900000020@s.whatsapp.net' }),
    );
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const clientMessageId = randomUUID();
    const first = await asUser(id.ana, (tx) =>
      postMessage(tx, cid, ana.actor, { text: 'olá', clientMessageId }),
    );
    expect(first.send).toMatchObject({
      numberId: id.nx2,
      to: '5511900000020@s.whatsapp.net',
      text: 'olá',
      clientMessageId,
    });
    const c = await conv(cid);
    expect([c.status, c.ownerUserId]).toEqual(['open', id.ana]);
    const again = await asUser(id.ana, (tx) =>
      postMessage(tx, cid, ana.actor, { text: 'olá', clientMessageId }),
    );
    expect(again.messageId).toBe(first.messageId);
    expect(again.send?.clientMessageId).toBe(clientMessageId); // still pending: re-queue
    await applyMessageUpdate(app.db, {
      agencyId: id.agencyA,
      companyId: id.x,
      numberId: id.nx2,
      change: 'sent',
      clientMessageId,
      waMessageId: 'OUT1',
    });
    const third = await asUser(id.ana, (tx) =>
      postMessage(tx, cid, ana.actor, { text: 'olá', clientMessageId }),
    );
    expect(third.send).toBeNull();
    expect((await msgs(cid)).filter((m) => m.direction === 'out')).toHaveLength(1);
  });

  it('sends a poll as a poll, also on a repeat, and refuses a bad one (62-special-messages 13)', async () => {
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511900000622@s.whatsapp.net' }));
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const clientMessageId = randomUUID();
    const poll = { question: ' Dia? ', options: ['Seg', 'Ter'], multiple: false };
    const post = (over: object) =>
      asUser(id.ana, (tx) =>
        postMessage(tx, cid, ana.actor, { text: '', clientMessageId, poll, ...over }),
      );
    for (const bad of [
      { text: 'oi' },
      { note: true },
      { mentionAll: true },
      { poll: null },
      { poll: { ...poll, options: ['Seg', 'Seg '] } },
      { poll: { ...poll, options: ['Seg'] } },
      { poll: { ...poll, question: ' ' } },
    ]) {
      await expect(post(bad)).rejects.toMatchObject({ status: 400, code: 'invalid_poll' });
    }
    const first = await post({});
    const clean = { ...poll, question: 'Dia?' };
    expect(first.send).toMatchObject({ poll: clean, clientMessageId });
    expect(first.send).not.toHaveProperty('text');
    const again = await post({});
    expect(again.messageId).toBe(first.messageId);
    expect(again.send).toMatchObject({ poll: clean });
    expect(again.send).not.toHaveProperty('text');
    await expect(post({ poll: undefined, text: 'oi' })).rejects.toMatchObject({ status: 409 });
    // the other way round, and a conversation somebody else answers
    const textId = randomUUID();
    await post({ poll: undefined, text: 'oi', clientMessageId: textId });
    await expect(post({ clientMessageId: textId })).rejects.toMatchObject({ status: 409 });
    const bruno = await actorOf(id.bruno, 'Bruno');
    await expect(
      asUser(id.bruno, (tx) =>
        postMessage(tx, cid, bruno.actor, { text: '', clientMessageId: randomUUID(), poll }),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'not_owner' });
    await post({ clientMessageId: randomUUID() });
    expect(await conv(cid)).toMatchObject({
      ownerUserId: id.ana,
      lastMessagePreview: 'Enquete: Dia?\n- Seg\n- Ter',
    });
    const [item] = (await asUser(id.ana, (tx) => listMessages(tx, cid))).items.filter(
      (m) => m.direction === 'out' && m.special,
    );
    expect(item).toMatchObject({ kind: 'text', special: { ...clean, votes: [0, 0] } });
  });

  it('refuses a reply on a conversation another user owns; a note is fine', async () => {
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511900000021@s.whatsapp.net' }));
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const bruno = await actorOf(id.bruno, 'Bruno');
    await asUser(id.ana, (tx) => takeConversation(tx, cid, ana.actor));
    await expect(
      asUser(id.bruno, (tx) =>
        postMessage(tx, cid, bruno.actor, { text: 'eu', clientMessageId: randomUUID() }),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'not_owner', detail: { ownerName: 'Ana' } });
    const note = await asUser(id.bruno, (tx) =>
      postMessage(tx, cid, bruno.actor, {
        text: 'nota',
        clientMessageId: randomUUID(),
        note: true,
      }),
    );
    expect(note.send).toBeNull();
    const rows = await msgs(cid);
    expect(rows.filter((m) => m.direction === 'out')).toHaveLength(0);
    expect(rows.find((m) => m.kind === 'note')).toMatchObject({
      direction: 'internal',
      text: 'nota',
    });
    expect((await conv(cid)).ownerUserId).toBe(id.ana);
  });

  it('rejects empty and too long text, and a contact with no address', async () => {
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511900000022@s.whatsapp.net' }));
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    for (const text of ['  ', 'x'.repeat(4097)]) {
      await expect(
        asUser(id.ana, (tx) =>
          postMessage(tx, cid, ana.actor, { text, clientMessageId: randomUUID() }),
        ),
      ).rejects.toMatchObject({ status: 400 });
    }
    const c = await conv(cid);
    await withSystem(owner.db, (tx) =>
      tx
        .update(contacts)
        .set({ jid: null, lid: null })
        .where(eq(contacts.id, c.contactId as string)),
    );
    await expect(
      asUser(id.ana, (tx) =>
        postMessage(tx, cid, ana.actor, { text: 'a', clientMessageId: randomUUID() }),
      ),
    ).rejects.toMatchObject({ status: 422, code: 'no_recipient' });
    expect((await conv(cid)).status).toBe('waiting'); // refused before taking
  });

  it('a master does not see an archived company conversations (review finding 2)', async () => {
    const r = await ingestInbound(app.db, {
      ...inbound({ chatJid: '5511900000099@s.whatsapp.net' }),
      companyId: id.archived,
      numberId: await withSystem(owner.db, async (tx) => {
        const [n] = await tx
          .insert(waNumbers)
          .values({ agencyId: id.agencyA, companyId: id.archived, label: 'Old' })
          .returning();
        return n?.id as string;
      }),
    });
    const list = await asUser(id.mario, (tx) =>
      listConversations(tx, { view: 'all', userId: id.mario }),
    );
    expect(list.items.some((i) => i.id === r?.conversationId)).toBe(false);
    await expect(
      asUser(id.mario, (tx) => listMessages(tx, r?.conversationId ?? '')),
    ).rejects.toMatchObject({
      status: 404,
    });
  });

  it('a quote of a very long message is cut so the send is accepted (review finding 1)', async () => {
    const r = await ingestInbound(
      app.db,
      inbound({
        chatJid: '5511900000024@s.whatsapp.net',
        waMessageId: 'Q-LONG',
        text: 'a'.repeat(5000),
      }),
    );
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const [q] = (await msgs(cid)).filter((m) => m.waMessageId === 'Q-LONG');
    const res = await asUser(id.ana, (tx) =>
      postMessage(tx, cid, ana.actor, {
        text: 'ok',
        clientMessageId: randomUUID(),
        quotedMessageId: q?.id,
      }),
    );
    expect(res.send?.quoted?.text).toHaveLength(1000);
    expect(
      waSendSchema.safeParse({
        type: 'wa.message.send',
        numberId: id.nx1,
        agencyId: id.agencyA,
        companyId: id.x,
        at: new Date().toISOString(),
        clientMessageId: randomUUID(),
        to: '5511900000024',
        text: 'ok',
        quoted: res.send?.quoted,
        expiresAt: new Date().toISOString(),
      }).success,
    ).toBe(true);
  });

  it('quotes carry the quoted text and whether it was ours', async () => {
    const r = await ingestInbound(
      app.db,
      inbound({ chatJid: '5511900000023@s.whatsapp.net', waMessageId: 'Q-IN', text: 'pergunta' }),
    );
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const [quotedRow] = (await msgs(cid)).filter((m) => m.waMessageId === 'Q-IN');
    const res = await asUser(id.ana, (tx) =>
      postMessage(tx, cid, ana.actor, {
        text: 'resposta',
        clientMessageId: randomUUID(),
        quotedMessageId: quotedRow?.id,
      }),
    );
    expect(res.send?.quoted).toEqual({ id: 'Q-IN', fromMe: false, text: 'pergunta' });
  });
});

describe('updates (criteria 20, 21)', () => {
  async function outbound() {
    const r = await ingestInbound(
      app.db,
      inbound({ chatJid: `55119${Date.now() % 1e7}0@s.whatsapp.net` }),
    );
    const cid = r?.conversationId ?? '';
    const ana = await actorOf(id.ana, 'Ana');
    const clientMessageId = randomUUID();
    await asUser(id.ana, (tx) => postMessage(tx, cid, ana.actor, { text: 'x', clientMessageId }));
    return { cid, clientMessageId };
  }
  const base = { agencyId: '', companyId: '', numberId: '' };
  beforeAll(() => Object.assign(base, { agencyId: id.agencyA, companyId: id.x, numberId: id.nx1 }));

  async function statusOf(cid: string) {
    return (await msgs(cid)).find((m) => m.direction === 'out')?.status;
  }

  it('never moves a status backwards; a late sent still records the WhatsApp id', async () => {
    const { cid, clientMessageId } = await outbound();
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'sent',
      clientMessageId,
      waMessageId: `S-${clientMessageId}`,
    });
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'read',
      waMessageId: `S-${clientMessageId}`,
    });
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'delivered',
      waMessageId: `S-${clientMessageId}`,
    });
    expect(await statusOf(cid)).toBe('read');
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'failed',
      reason: 'expired',
      clientMessageId,
    });
    expect(await statusOf(cid)).toBe('read');
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'sent',
      clientMessageId,
      waMessageId: 'OTHER',
    });
    expect((await msgs(cid)).find((m) => m.direction === 'out')?.waMessageId).toBe(
      `S-${clientMessageId}`,
    );
  });

  it('fails only a pending message', async () => {
    const { cid, clientMessageId } = await outbound();
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'failed',
      reason: 'expired',
      clientMessageId,
    });
    const out = (await msgs(cid)).find((m) => m.direction === 'out');
    expect([out?.status, out?.failureReason]).toEqual(['failed', 'expired']);
  });

  it('edits, deletes and reactions; unknown message is reported missing', async () => {
    const e = inbound({
      chatJid: '5511900000030@s.whatsapp.net',
      waMessageId: 'EDIT-1',
      text: 'antes',
    });
    expect(
      await applyMessageUpdate(app.db, { ...base, change: 'deleted', waMessageId: 'EDIT-1' }),
    ).toBe('missing');
    const r = await ingestInbound(app.db, e);
    const cid = r?.conversationId ?? '';
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'edited',
      waMessageId: 'EDIT-1',
      text: 'depois',
    });
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'reaction',
      waMessageId: 'EDIT-1',
      emoji: '👍',
      reactorJid: 'a@lid',
    });
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'reaction',
      waMessageId: 'EDIT-1',
      emoji: '👍',
      reactorJid: 'b@lid',
    });
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'reaction',
      waMessageId: 'EDIT-1',
      emoji: '❤️',
      reactorJid: 'c@lid',
    });
    await applyMessageUpdate(app.db, {
      ...base,
      change: 'reaction',
      waMessageId: 'EDIT-1',
      emoji: '',
      reactorJid: 'c@lid',
    });
    let page = await asUser(id.ana, (tx) => listMessages(tx, cid));
    let m = page.items.find((i) => i.kind === 'text');
    expect(m?.text).toBe('depois');
    expect(m?.editedAt).not.toBeNull();
    expect(m?.reactions).toEqual([{ emoji: '👍', count: 2 }]);
    expect((await conv(cid)).lastMessagePreview).toBe('depois');
    await applyMessageUpdate(app.db, { ...base, change: 'deleted', waMessageId: 'EDIT-1' });
    page = await asUser(id.ana, (tx) => listMessages(tx, cid));
    m = page.items.find((i) => i.kind === 'text');
    expect([m?.text, m?.deletedAt !== null]).toEqual([null, true]);
    expect((await conv(cid)).lastMessagePreview).toBe('Mensagem apagada');
  });

  it('a receipt for an inbound message is not missing', async () => {
    await ingestInbound(
      app.db,
      inbound({ chatJid: '5511900000031@s.whatsapp.net', waMessageId: 'RCPT-IN' }),
    );
    expect(
      await applyMessageUpdate(app.db, { ...base, change: 'read', waMessageId: 'RCPT-IN' }),
    ).toBeNull();
  });
});

describe('list (criteria 12, 29)', () => {
  it('filters by view and company, newest first, paginates by cursor', async () => {
    const a = await actorOf(id.mario, 'Mario');
    const all = await asUser(id.mario, (tx) =>
      listConversations(tx, { view: 'all', userId: id.mario }),
    );
    const times = all.items.map((i) => i.lastMessageAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect(all.items.every((i) => i.status !== 'resolved')).toBe(true);
    const yConv = await ingestInbound(
      app.db,
      inbound({ companyId: id.y, numberId: id.ny, chatJid: '5511900000040@s.whatsapp.net' }),
    );
    const onlyY = await asUser(id.mario, (tx) =>
      listConversations(tx, { view: 'all', userId: id.mario, companyId: id.y }),
    );
    expect(onlyY.items.map((i) => i.id)).toEqual([yConv?.conversationId]);
    expect(onlyY.items[0]?.company.name).toBe('Y');
    const anaList = await asUser(id.ana, (tx) =>
      listConversations(tx, { view: 'all', userId: id.ana }),
    );
    expect(anaList.items.some((i) => i.company.id === id.y)).toBe(false);
    await asUser(id.mario, (tx) => takeConversation(tx, yConv?.conversationId ?? '', a.actor));
    const mine = await asUser(id.mario, (tx) =>
      listConversations(tx, { view: 'mine', userId: id.mario }),
    );
    expect(mine.items.map((i) => i.id)).toContain(yConv?.conversationId);
    expect(mine.items.every((i) => i.owner.id === id.mario)).toBe(true);

    // 55 more conversations: two pages, no overlap, nothing lost
    for (let i = 0; i < 55; i++) {
      await ingestInbound(
        app.db,
        inbound({
          chatJid: `55118${String(i).padStart(7, '0')}@s.whatsapp.net`,
          timestamp: 1_800_000_000,
        }),
      );
    }
    const p1 = await asUser(id.ana, (tx) =>
      listConversations(tx, { view: 'waiting', userId: id.ana }),
    );
    expect(p1.items).toHaveLength(50);
    const p2 = await asUser(id.ana, (tx) =>
      listConversations(tx, { view: 'waiting', userId: id.ana, cursor: p1.nextCursor ?? '' }),
    );
    const ids = [...p1.items, ...p2.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    const total = await withSystem(owner.db, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(conversations)
        .where(sql`${conversations.companyId} = ${id.x} and ${conversations.status} = 'waiting'`),
    );
    expect(ids.length).toBe(total[0]?.n);
  });
});

describe('phone-only contacts from the CRM (08-crm criteria 45, 45a, 46)', () => {
  async function seedContact(phone: string, over: Partial<typeof contacts.$inferInsert> = {}) {
    const [c] = await withSystem(owner.db, (tx) =>
      tx
        .insert(contacts)
        .values({ agencyId: id.agencyA, companyId: id.x, phone, ...over })
        .returning(),
    );
    if (!c) throw new Error('seed');
    return c;
  }
  async function contactOf(conversationId: string | undefined) {
    const c = await conv(conversationId ?? '');
    const [row] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string)),
    );
    return row;
  }

  it('the first message from an imported phone (other 9-digit form) lands on it and keeps its data', async () => {
    const imported = await seedContact('5511987650001', {
      name: 'Importada',
      customFields: { plano: 'Ouro' },
    });
    const r = await ingestInbound(
      app.db,
      inbound({ chatJid: '551187650001@s.whatsapp.net', chatJidAlt: '987650001@lid' }),
    );
    const c = await contactOf(r?.conversationId);
    expect(c).toMatchObject({
      id: imported.id,
      name: 'Importada',
      phone: '5511987650001',
      jid: '551187650001@s.whatsapp.net',
      lid: '987650001@lid',
      customFields: { plano: 'Ouro' },
    });
  });

  it('a contact that already has a WhatsApp id is not taken over', async () => {
    const other = await seedContact('5511987650002', { jid: '5511987650099@s.whatsapp.net' });
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511987650002@s.whatsapp.net' }));
    const c = await contactOf(r?.conversationId);
    expect(c?.id).not.toBe(other.id);
    expect(c?.phone).toBe('5511987650002');
  });

  it('with two phone-only matches the oldest wins and the message is stored', async () => {
    const older = await seedContact('5511987650003', { createdAt: new Date('2026-01-01') });
    await seedContact('551187650003', { createdAt: new Date('2026-02-01') });
    const r = await ingestInbound(app.db, inbound({ chatJid: '5511987650003@s.whatsapp.net' }));
    expect((await contactOf(r?.conversationId))?.id).toBe(older.id);
    expect(await msgs(r?.conversationId ?? '')).toHaveLength(1);
  });

  it('a LID-first person and an imported phone never fail the message (45a)', async () => {
    const lidFirst = await ingestInbound(app.db, inbound({ chatJid: '987650004@lid' }));
    await seedContact('5511987650004', { name: 'Importada 4' });
    const r = await ingestInbound(
      app.db,
      inbound({ chatJid: '987650004@lid', chatJidAlt: '5511987650004@s.whatsapp.net' }),
    );
    expect(r?.conversationId).toBe(lidFirst?.conversationId);
    const c = await contactOf(r?.conversationId);
    expect(c?.jid).toBe('5511987650004@s.whatsapp.net');
  });
});

describe('signed messages (57-inbox-replies criterion 14)', () => {
  it('an edit made on the phone keeps the signature out of the stored text', async () => {
    const [m] = await withSystem(owner.db, async (tx) => {
      const [c] = await tx
        .insert(contacts)
        .values({ agencyId: id.agencyA, companyId: id.x, phone: '5511900005757' })
        .returning();
      const [conv] = await tx
        .insert(conversations)
        .values({
          agencyId: id.agencyA,
          companyId: id.x,
          waNumberId: id.nx1,
          contactId: c?.id as string,
        })
        .returning();
      return tx
        .insert(messages)
        .values({
          agencyId: id.agencyA,
          companyId: id.x,
          waNumberId: id.nx1,
          conversationId: conv?.id as string,
          waMessageId: 'SIGNED-1',
          direction: 'out',
          authorType: 'user',
          kind: 'text',
          text: 'antes',
          payload: { signature: 'Ana' },
          status: 'sent',
        })
        .returning();
    });
    await applyMessageUpdate(app.db, {
      agencyId: id.agencyA,
      companyId: id.x,
      numberId: id.nx1,
      change: 'edited',
      waMessageId: 'SIGNED-1',
      text: '*Ana:*\ndepois',
    });
    const [after] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(messages)
        .where(eq(messages.id, m?.id as string)),
    );
    expect(after?.text).toBe('depois');
  });
});

describe('special messages (62-special-messages)', () => {
  const poll = {
    type: 'poll' as const,
    question: 'Dia?',
    options: ['Seg', 'Ter'],
    multiple: false,
  };
  const text = 'Enquete: Dia?\n- Seg\n- Ter';
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  let chat = 0;
  const newChat = () => `55118${String(++chat).padStart(8, '0')}@s.whatsapp.net`;
  const nowS = () => Math.floor(Date.now() / 1000);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const base = () => ({ agencyId: id.agencyA, companyId: id.x, numberId: id.nx1 });

  async function store(over: Partial<InboundMessage>) {
    const e = inbound({ chatJid: newChat(), timestamp: nowS() - 3600, ...over });
    const r = await ingestInbound(app.db, e);
    return { e, cid: r?.conversationId ?? '' };
  }
  const item = async (cid: string, i = 0) =>
    (await asUser(id.ana, (tx) => listMessages(tx, cid))).items[i];
  const vote = (
    waMessageId: string,
    options: string[],
    at: string,
    voter: { voter: string; voterAlt?: string } = { voter: 'contact' },
  ) =>
    applyMessageUpdate(app.db, {
      ...base(),
      waMessageId,
      change: 'poll_vote',
      vote: { ...voter, hashes: options.map(hash), at },
    });
  /** The business's poll in a resolved conversation nobody has unread. */
  async function sentPoll() {
    const { e, cid } = await store({ fromMe: true, kind: 'text', text, special: poll });
    await withSystem(owner.db, (tx) =>
      tx
        .update(conversations)
        .set({ status: 'resolved', unreadCount: 0 })
        .where(eq(conversations.id, cid)),
    );
    return { id: e.waMessageId, cid };
  }

  it('stores a menu as a text with its structure, and removes both on deletion (1, 10)', async () => {
    const special = {
      type: 'menu' as const,
      body: 'Oi 😀',
      actions: [{ type: 'reply' as const, text: 'Sim' }],
    };
    const { e, cid } = await store({ text: 'Oi 😀\n- Sim', special });
    expect(await item(cid)).toMatchObject({ kind: 'text', text: 'Oi 😀\n- Sim', special });
    await applyMessageUpdate(app.db, {
      ...base(),
      waMessageId: e.waMessageId,
      change: 'deleted',
    });
    expect(await item(cid)).toMatchObject({ text: null, special: null });
    expect((await msgs(cid))[0]?.payload).not.toHaveProperty('special');
  });

  it('previews a place, a contact and what only the phone shows (5, 6)', () => {
    expect(previewOf({ kind: 'location', text: 'Loja' })).toBe('[Localização] Loja');
    expect(previewOf({ kind: 'contact', text: 'Ana: +55' })).toBe('[Contato] Ana: +55');
    expect(previewOf({ kind: 'other', special: { type: 'phone_only' } })).toBe('[Veja no celular]');
  });

  it('an edit replaces the structure, or the caption of a menu with a picture (11)', async () => {
    const menu = { type: 'menu' as const, body: 'a' };
    const { e, cid } = await store({ kind: 'image', text: undefined, caption: 'a', special: menu });
    const edit = (over: object) =>
      applyMessageUpdate(app.db, {
        ...base(),
        waMessageId: e.waMessageId,
        change: 'edited',
        ...over,
      });
    // no file stored for this one: give it one
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({ payload: { caption: 'a', special: menu, media: { mimetype: 'image/png' } } })
        .where(eq(messages.waMessageId, e.waMessageId)),
    );
    await edit({ text: 'b', special: { type: 'menu', body: 'b' } });
    expect(await item(cid)).toMatchObject({
      text: null,
      caption: 'b',
      special: { type: 'menu', body: 'b' },
    });
    await edit({ text: 'c' });
    expect(await item(cid)).toMatchObject({ caption: 'c', special: null });
  });

  it('counts one vote per voter, newest first, whatever the order they arrive in (15)', async () => {
    const { e, cid } = await store({ text, special: poll });
    const votes = async () =>
      ((await item(cid))?.special as { votes?: number[] } | undefined)?.votes;
    expect(await votes()).toEqual([0, 0]);
    const first = ago(5);
    expect(await vote(e.waMessageId, ['Ter'], first)).toMatchObject({ conversationId: cid });
    expect(await vote(e.waMessageId, ['Seg'], ago(9))).toBeNull(); // older, retried late
    expect(await vote(e.waMessageId, ['Ter'], first)).toBeNull(); // the same one again
    expect(await votes()).toEqual([0, 1]);
    await vote(e.waMessageId, ['Seg'], ago(5), { voter: 'me' });
    await vote(e.waMessageId, ['Seg', 'Outra'], ago(4), { voter: '1@lid', voterAlt: '55@s' });
    await vote(e.waMessageId, ['Ter'], ago(3), { voter: '55@s' }); // known by its other id
    await vote(e.waMessageId, ['Ter'], ago(2), { voter: '55@s', voterAlt: '1@lid' });
    expect(await votes()).toEqual([1, 2]);
    await vote(e.waMessageId, [], ago(1));
    await vote(e.waMessageId, ['Ter'], ago(2)); // cannot bring a removed vote back
    expect(await votes()).toEqual([1, 1]);
    expect((await conv(cid)).unreadCount).toBe(1); // only the message itself
    expect(await vote('unknown', ['Ter'], ago(1))).toBe('missing');
  });

  it("the customer's first recent vote is news; a change is not (16)", async () => {
    const p = await sentPoll();
    await vote(p.id, ['Seg'], ago(5), { voter: 'me' });
    expect(await conv(p.cid)).toMatchObject({ status: 'resolved', unreadCount: 0 });
    await vote(p.id, ['Ter'], ago(4));
    expect(await conv(p.cid)).toMatchObject({
      status: 'waiting',
      unreadCount: 1,
      lastMessagePreview: 'Votou: Ter',
    });
    await vote(p.id, ['Seg'], ago(3));
    expect(await conv(p.cid)).toMatchObject({ unreadCount: 1, lastMessagePreview: 'Votou: Seg' });
    await vote(p.id, [], ago(2));
    expect(await conv(p.cid)).toMatchObject({ unreadCount: 1, lastMessagePreview: text });
  });

  it('an old vote counts but wakes nothing (16)', async () => {
    const p = await sentPoll();
    await vote(p.id, ['Ter'], ago(25 * 60));
    expect(await conv(p.cid)).toMatchObject({ status: 'resolved', unreadCount: 0 });
    expect((await item(p.cid))?.special).toMatchObject({ votes: [0, 1] });
  });

  it('a vote for an unknown option is ignored: the first real one is still news (15, 16)', async () => {
    const p = await sentPoll();
    expect(await vote(p.id, ['Nova'], ago(5))).toBeNull();
    await vote(p.id, ['Ter'], ago(4));
    expect(await conv(p.cid)).toMatchObject({ unreadCount: 1, lastMessagePreview: 'Votou: Ter' });
  });

  it('a deleted poll keeps no votes, and a late edit brings nothing back (10)', async () => {
    const { e, cid } = await store({ text, special: poll });
    await vote(e.waMessageId, ['Ter'], ago(5));
    const change = (over: object) =>
      applyMessageUpdate(app.db, { ...base(), waMessageId: e.waMessageId, ...over } as never);
    await change({ change: 'deleted' });
    expect(await change({ change: 'edited', text: 'de volta', special: poll })).toBeNull();
    const [m] = await withSystem(owner.db, (tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, e.waMessageId)),
    );
    expect(m?.payload).not.toHaveProperty('special');
    expect(m?.payload).not.toHaveProperty('votes');
    expect((await conv(cid)).lastMessagePreview).toBe('Mensagem apagada');
  });

  it('a poll of the synced history shows no count until a vote arrives (15)', () => {
    expect(specialView({ special: poll, history: true }, false)).toEqual(poll);
    expect(specialView({ special: poll, history: true, votes: {} }, false)).toMatchObject({
      votes: [0, 0],
    });
  });
});
