import { randomUUID } from 'node:crypto';
import type { WaHistoryBatch, WaInbound } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { requestMediaFetch } from '../src/groups.js';
import {
  HISTORY_EXHAUSTED_MS,
  HISTORY_REQUEST_STALE_MS,
  historyStateOf,
  ingestHistoryBatch,
  pickHistoryConversations,
  requestHistory,
} from '../src/history.js';
import {
  collectReadReceipts,
  InboxError,
  ingestInbound,
  listMessages,
  whatsappUnreadFor,
} from '../src/inbox.js';
import { applyMediaResult } from '../src/media.js';
import {
  agencies,
  companies,
  companyMembers,
  contacts,
  conversations,
  messages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 26-history-sync: storing synced history quietly, and the on-demand request state (AD-045).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', nx: '', ana: '' };
const NOW = new Date('2026-12-21T12:00:00Z');
const S = (msAgo: number) => Math.floor((NOW.getTime() - msAgo) / 1000);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x] = await tx.insert(companies).values({ agencyId: a.id, name: 'X' }).returning();
    if (!x) throw new Error('seed');
    const [ana] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.com', passwordHash: 'x', markReadOnWhatsapp: true })
      .returning();
    if (!ana) throw new Error('seed');
    await tx
      .insert(companyMembers)
      .values({ agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' });
    const [nx] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'X1', status: 'connected' })
      .returning();
    if (!nx) throw new Error('seed');
    Object.assign(id, { agency: a.id, x: x.id, nx: nx.id, ana: ana.id });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

let seq = 0;
const jidSeq = () => `55119${String(10_000_000 + Math.floor(Math.random() * 89_999_999))}`;

function m(chatJid: string, over: Partial<WaInbound> = {}): WaInbound {
  seq += 1;
  return {
    type: 'wa.message.inbound',
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    at: NOW.toISOString(),
    waMessageId: `H${seq}-${randomUUID().slice(0, 8)}`,
    chatJid,
    fromMe: false,
    timestamp: S(10 * DAY),
    kind: 'text',
    text: `oi ${seq}`,
    offline: true,
    ...over,
  };
}

function batch(chatJid: string, msgs: WaInbound[], over: Partial<WaHistoryBatch> = {}) {
  return {
    type: 'wa.history.batch' as const,
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    at: NOW.toISOString(),
    chatJid,
    messages: msgs,
    ...over,
  };
}

const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const tenant = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

async function conv(conversationId: string) {
  const [c] = await sys((tx) =>
    tx.select().from(conversations).where(eq(conversations.id, conversationId)),
  );
  if (!c) throw new Error('no conversation');
  return c;
}

describe('storing a history batch (criteria 5-10)', () => {
  it('creates a resolved conversation with no unread, marks messages history, and stores nothing twice', async () => {
    const jid = `${jidSeq()}@s.whatsapp.net`;
    const msgs = [m(jid, { timestamp: S(3 * DAY) }), m(jid, { timestamp: S(2 * DAY) })];
    const [changed] = await ingestHistoryBatch(app.db, batch(jid, msgs), { now: NOW });
    if (!changed) throw new Error('nothing changed');
    const c = await conv(changed.conversationId);
    expect(c.status).toBe('resolved');
    expect(c.unreadCount).toBe(0);
    expect(c.lastMessageAt.getTime()).toBe(S(2 * DAY) * 1000);
    const rows = await sys((tx) =>
      tx.select().from(messages).where(eq(messages.conversationId, changed.conversationId)),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => (r.payload as { history?: boolean }).history === true)).toBe(true);
    // a repeat stores nothing (criterion 9)
    expect(await ingestHistoryBatch(app.db, batch(jid, msgs), { now: NOW })).toHaveLength(0);
  });

  it('wakes on a customer message under 24 h newer than what is stored; not at 30 h; not after the business answered (criterion 6)', async () => {
    const recent = `${jidSeq()}@s.whatsapp.net`;
    const [r] = await ingestHistoryBatch(
      app.db,
      batch(recent, [m(recent, { timestamp: S(3 * HOUR) })]),
      { now: NOW },
    );
    expect((await conv(r?.conversationId ?? '')).status).toBe('waiting');
    expect((await conv(r?.conversationId ?? '')).unreadCount).toBe(1);

    const old = `${jidSeq()}@s.whatsapp.net`;
    const [o] = await ingestHistoryBatch(
      app.db,
      batch(old, [m(old, { timestamp: S(30 * HOUR) })]),
      {
        now: NOW,
      },
    );
    expect((await conv(o?.conversationId ?? '')).status).toBe('resolved');

    const answered = `${jidSeq()}@s.whatsapp.net`;
    const [a] = await ingestHistoryBatch(
      app.db,
      batch(answered, [
        m(answered, { timestamp: S(3 * HOUR) }),
        m(answered, { timestamp: S(2 * HOUR), fromMe: true }),
      ]),
      { now: NOW },
    );
    expect((await conv(a?.conversationId ?? '')).status).toBe('resolved');
    expect((await conv(a?.conversationId ?? '')).unreadCount).toBe(0);
  });

  it('an older synced message changes nothing on an open conversation (criterion 5)', async () => {
    const jid = `${jidSeq()}@s.whatsapp.net`;
    const live = await ingestInbound(app.db, { ...m(jid, { timestamp: S(HOUR) }) });
    if (!live) throw new Error('live');
    const before = await conv(live.conversationId);
    await ingestHistoryBatch(app.db, batch(jid, [m(jid, { timestamp: S(2 * HOUR) })]), {
      now: NOW,
    });
    const after = await conv(live.conversationId);
    expect(after.status).toBe(before.status);
    expect(after.unreadCount).toBe(before.unreadCount);
    expect(after.lastMessagePreview).toBe(before.lastMessagePreview);
  });

  it('one contact for a lid chat whose phone form a CSV contact holds, also on own messages (criterion 4)', async () => {
    const pn = `${jidSeq()}@s.whatsapp.net`;
    const lid = `${Math.floor(Math.random() * 1e12)}@lid`;
    const [csv] = await sys((tx) =>
      tx
        .insert(contacts)
        .values({ agencyId: id.agency, companyId: id.x, name: 'CSV', phone: pn.split('@')[0] })
        .returning(),
    );
    await ingestHistoryBatch(
      app.db,
      batch(lid, [m(lid, { fromMe: true, chatJidAlt: pn, timestamp: S(5 * DAY) })]),
      { now: NOW },
    );
    const rows = await sys((tx) => tx.select().from(contacts).where(eq(contacts.companyId, id.x)));
    const mine = rows.filter((c) => c.lid === lid || c.jid === pn || c.id === csv?.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.id).toBe(csv?.id);
    expect(mine[0]?.lid).toBe(lid);
  });

  it('synced messages never reach read receipts or the WhatsApp-unread count (criterion 8)', async () => {
    const jid = `${jidSeq()}@s.whatsapp.net`;
    const [c] = await ingestHistoryBatch(app.db, batch(jid, [m(jid, { timestamp: S(3 * HOUR) })]), {
      now: NOW,
    });
    const cid = c?.conversationId ?? '';
    await sys((tx) =>
      tx
        .update(conversations)
        .set({ status: 'open', ownerType: 'user', ownerUserId: id.ana })
        .where(eq(conversations.id, cid)),
    );
    expect(await tenant((tx) => collectReadReceipts(tx, cid, id.ana))).toBeNull();
    expect(await tenant((tx) => whatsappUnreadFor(tx, cid, id.ana))).toBe(0);
    // a live message in the same conversation still counts
    await ingestInbound(app.db, { ...m(jid, { timestamp: S(HOUR) }) });
    expect(await tenant((tx) => whatsappUnreadFor(tx, cid, id.ana))).toBe(1);
  });

  it('a synced file starts on_demand in a one-to-one chat, and "Download" queues it to the contact (criterion 10)', async () => {
    const jid = `${jidSeq()}@s.whatsapp.net`;
    const file = m(jid, {
      kind: 'image',
      text: undefined,
      media: { mimetype: 'image/jpeg', fileLength: 100, directPath: '/d', mediaKey: 'a2V5' },
    });
    const [c] = await ingestHistoryBatch(app.db, batch(jid, [file]), { now: NOW });
    const [row] = await sys((tx) =>
      tx
        .select()
        .from(messages)
        .where(eq(messages.conversationId, c?.conversationId ?? '')),
    );
    expect((row?.payload as { media?: { status?: string } } | undefined)?.media?.status).toBe(
      'on_demand',
    );
    const f = await tenant((tx) => requestMediaFetch(tx, row?.id ?? ''));
    expect(f.chatJid).toBe(jid);
    expect(f.fromMe).toBe(false);
  });
});

describe('59-inbox-media-v2: asking WhatsApp for a file again (criteria 1-3, 5)', () => {
  const FILE = { mimetype: 'image/jpeg', fileLength: 100, directPath: '/d', mediaKey: 'a2V5' };
  const received = async (media: Record<string, unknown> = FILE, set?: Record<string, unknown>) => {
    const jid = `${jidSeq()}@lid`;
    const e = m(jid, { kind: 'image', text: undefined, media });
    const r = await ingestInbound(app.db, e);
    const cid = r?.conversationId ?? '';
    const [row] = await sys((tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, e.waMessageId)),
    );
    if (!row) throw new Error('not stored');
    if (set) {
      const old = row.payload as { media: Record<string, unknown> };
      const media = { ...old.media, ...set };
      for (const k of Object.keys(media)) if (media[k] === undefined) delete media[k];
      await sys((tx) =>
        tx
          .update(messages)
          .set({ payload: { ...old, media } })
          .where(eq(messages.id, row.id)),
      );
    }
    const view = async () =>
      (await tenant((tx) => listMessages(tx, cid))).items.find((i) => i.id === row.id)?.media;
    return { id: row.id, jid, waMessageId: e.waMessageId, view };
  };

  it('a failed file of a one-to-one chat goes back to pending, at the address it came on', async () => {
    const f = await received(FILE, { status: 'failed', reason: 'expired' });
    expect(await f.view()).toMatchObject({ status: 'failed', canFetch: true });
    expect(JSON.stringify(await f.view())).not.toMatch(/a2V5|directPath/);
    // the contact also has a phone jid by now; the phone keeps the chat under the LID
    await sys((tx) =>
      tx
        .update(contacts)
        .set({ jid: `${jidSeq()}@s.whatsapp.net` })
        .where(eq(contacts.lid, f.jid)),
    );
    const job = await tenant((tx) => requestMediaFetch(tx, f.id));
    expect(job).toMatchObject({ chatJid: f.jid, directPath: '/d', kind: 'image' });
    expect(await f.view()).toMatchObject({ status: 'pending', canFetch: false });
    await expect(tenant((tx) => requestMediaFetch(tx, f.id))).rejects.toMatchObject({
      status: 409,
      code: 'not_on_demand',
    });
  });

  it('a file the business sent from its phone is asked for in the chat it was sent to', async () => {
    const lid = `${jidSeq()}@lid`;
    await ingestInbound(app.db, m(lid, { chatJidAlt: `${jidSeq()}@s.whatsapp.net` }));
    const e = m(lid, { kind: 'image', text: undefined, media: FILE, fromMe: true });
    await ingestInbound(app.db, e);
    const [row] = await sys((tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, e.waMessageId)),
    );
    const p = row?.payload as { media: object; chatJid?: string };
    expect(p.chatJid).toBeUndefined();
    await sys((tx) =>
      tx
        .update(messages)
        .set({ payload: { ...p, media: { ...p.media, status: 'failed', reason: 'expired' } } })
        .where(eq(messages.id, row?.id ?? '')),
    );
    const job = await tenant((tx) => requestMediaFetch(tx, row?.id ?? ''));
    expect(job).toMatchObject({ chatJid: lid, fromMe: true });
  });

  it('a file stored before the media feature (no status) can be asked for; without keys it cannot', async () => {
    const old = await received(FILE, { status: undefined });
    expect(await old.view()).toMatchObject({ status: 'unavailable', canFetch: true });
    await expect(tenant((tx) => requestMediaFetch(tx, old.id))).resolves.toBeTruthy();
    const bare = await received({ mimetype: 'image/jpeg' });
    expect(await bare.view()).toMatchObject({ status: 'unavailable', canFetch: false });
    await expect(tenant((tx) => requestMediaFetch(tx, bare.id))).rejects.toMatchObject({
      code: 'not_on_demand',
    });
  });

  it('too large, stored and deleted files are refused', async () => {
    for (const set of [
      { status: 'failed', reason: 'too_large' },
      { status: 'too_large' },
      { status: 'stored', key: 'k' },
    ]) {
      const f = await received(FILE, set);
      expect((await f.view())?.canFetch).toBe(false);
      await expect(tenant((tx) => requestMediaFetch(tx, f.id))).rejects.toMatchObject({
        code: 'not_on_demand',
      });
    }
    const gone = await received(FILE, { status: 'failed', reason: 'expired' });
    await sys((tx) =>
      tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, gone.id)),
    );
    await expect(tenant((tx) => requestMediaFetch(tx, gone.id))).rejects.toMatchObject({
      code: 'not_on_demand',
    });
  });

  it('a disconnected number refuses and leaves the file as it was', async () => {
    const f = await received(FILE, { status: 'failed', reason: 'expired' });
    const status = (s: 'connected' | 'idle') =>
      sys((tx) => tx.update(waNumbers).set({ status: s }).where(eq(waNumbers.id, id.nx)));
    await status('idle');
    await expect(tenant((tx) => requestMediaFetch(tx, f.id))).rejects.toMatchObject({
      status: 409,
      code: 'not_connected',
    });
    await status('connected');
    expect((await f.view())?.status).toBe('failed');
  });

  it('the expiry of an earlier request leaves a later one pending (criterion 5)', async () => {
    const f = await received(FILE, { status: 'failed', reason: 'expired' });
    const before = new Date(Date.now() - 60_000).toISOString();
    await tenant((tx) => requestMediaFetch(tx, f.id));
    const expire = (requestedBy: string) =>
      applyMediaResult(app.db, {
        agencyId: id.agency,
        companyId: id.x,
        numberId: id.nx,
        waMessageId: f.waMessageId,
        status: 'failed',
        reason: 'expired',
        requestedBy,
      });
    expect(await expire(before)).toBeNull();
    expect((await f.view())?.status).toBe('pending');
    expect(await expire(new Date(Date.now() + 1000).toISOString())).toBeTruthy();
    expect(await f.view()).toMatchObject({ status: 'failed', canFetch: true });
  });
});

describe('the request state (criteria 14-20)', () => {
  let cid = '';
  let jid = '';
  let oldestId = '';
  beforeEach(async () => {
    jid = `${jidSeq()}@s.whatsapp.net`;
    const first = m(jid, { timestamp: S(5 * DAY) });
    oldestId = first.waMessageId;
    const [c] = await ingestHistoryBatch(
      app.db,
      batch(jid, [first, m(jid, { timestamp: S(4 * DAY), fromMe: true })]),
      { now: NOW },
    );
    cid = c?.conversationId ?? '';
  });

  it('requests with the oldest stored message as anchor, then answers 202 with no second job (criteria 14, 19)', async () => {
    const r = await tenant((tx) => requestHistory(tx, cid, 'attendant', NOW));
    expect(r.history.state).toBe('requested');
    expect(r.fetch?.anchor).toEqual({
      waMessageId: oldestId,
      fromMe: false,
      timestampMs: S(5 * DAY) * 1000,
    });
    expect(r.fetch?.chatJid).toBe(jid);
    const again = await tenant((tx) => requestHistory(tx, cid, 'attendant', NOW));
    expect(again.fetch).toBeNull();
    expect(again.history.state).toBe('requested');
  });

  it('moves the state on each outcome and keeps the oldest raw anchor (criteria 15, 16, 18)', async () => {
    await tenant((tx) => requestHistory(tx, cid, 'attendant', NOW));
    await ingestHistoryBatch(app.db, batch(jid, [], { conversationId: cid, outcome: 'timeout' }), {
      now: NOW,
    });
    expect((await conv(cid)).historyState).toBe('failed');
    await tenant((tx) => requestHistory(tx, cid, 'attendant', NOW));
    const stubAnchor = { waMessageId: 'STUB', fromMe: false, timestampMs: S(9 * DAY) * 1000 };
    await ingestHistoryBatch(
      app.db,
      batch(jid, [], { conversationId: cid, outcome: 'received', oldest: stubAnchor }),
      { now: NOW },
    );
    const c = await conv(cid);
    expect(c.historyState).toBe('idle');
    expect(c.historyAnchor).toEqual(stubAnchor);
    // the next request starts from the stub, older than every stored message
    const r = await tenant((tx) => requestHistory(tx, cid, 'attendant', NOW));
    expect(r.fetch?.anchor.waMessageId).toBe('STUB');
    await ingestHistoryBatch(app.db, batch(jid, [], { conversationId: cid, outcome: 'empty' }), {
      now: NOW,
    });
    expect((await conv(cid)).historyState).toBe('exhausted');
    await expect(tenant((tx) => requestHistory(tx, cid, 'attendant', NOW))).rejects.toMatchObject({
      status: 409,
      code: 'history_exhausted',
    });
  });

  it('a late timeout does not undo a received answer', async () => {
    await tenant((tx) => requestHistory(tx, cid, 'attendant', NOW));
    await ingestHistoryBatch(app.db, batch(jid, [], { conversationId: cid, outcome: 'received' }), {
      now: NOW,
    });
    await ingestHistoryBatch(app.db, batch(jid, [], { conversationId: cid, outcome: 'timeout' }), {
      now: NOW,
    });
    expect((await conv(cid)).historyState).toBe('idle');
  });

  it('reads a stale request as failed and an old exhausted as idle (criterion 20)', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms);
    expect(historyStateOf({ historyState: 'requested', historyAt: at(10 * 60_000) }, NOW)).toBe(
      'requested',
    );
    expect(
      historyStateOf(
        { historyState: 'requested', historyAt: at(HISTORY_REQUEST_STALE_MS + 1) },
        NOW,
      ),
    ).toBe('failed');
    expect(
      historyStateOf({ historyState: 'exhausted', historyAt: at(HISTORY_EXHAUSTED_MS - 1) }, NOW),
    ).toBe('exhausted');
    expect(
      historyStateOf({ historyState: 'exhausted', historyAt: at(HISTORY_EXHAUSTED_MS + 1) }, NOW),
    ).toBe('idle');
  });

  it('refuses without a connected number (criterion 19)', async () => {
    await sys((tx) =>
      tx.update(waNumbers).set({ status: 'disconnected' }).where(eq(waNumbers.id, id.nx)),
    );
    try {
      await expect(
        tenant((tx) => requestHistory(tx, cid, 'attendant', NOW)),
      ).rejects.toBeInstanceOf(InboxError);
    } finally {
      await sys((tx) =>
        tx.update(waNumbers).set({ status: 'connected' }).where(eq(waNumbers.id, id.nx)),
      );
    }
  });

  it('404 for a conversation the caller cannot see', async () => {
    await expect(
      tenant((tx) => requestHistory(tx, randomUUID(), 'attendant', NOW)),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('the admin button (criterion 24)', () => {
  it('picks recent conversations newest first, skipping exhausted and history already past the period', async () => {
    // an isolated number so other tests' conversations do not count
    const [n] = await sys((tx) =>
      tx
        .insert(waNumbers)
        .values({ agencyId: id.agency, companyId: id.x, label: 'X2', status: 'connected' })
        .returning(),
    );
    const numberId = n?.id ?? '';
    const make = async (ages: number[]) => {
      const jid = `${jidSeq()}@s.whatsapp.net`;
      const [c] = await ingestHistoryBatch(
        app.db,
        {
          ...batch(
            jid,
            ages.map((a) => ({ ...m(jid, { timestamp: S(a) }), numberId })),
          ),
          numberId,
        },
        { now: NOW },
      );
      return c?.conversationId ?? '';
    };
    const fresh = await make([2 * DAY, DAY]);
    const exhausted = await make([3 * DAY]);
    const past = await make([40 * DAY, 2 * HOUR + DAY]);
    const newer = await make([5 * DAY, 2 * HOUR]);
    await sys((tx) =>
      tx
        .update(conversations)
        .set({ historyState: 'exhausted', historyAt: NOW })
        .where(eq(conversations.id, exhausted)),
    );
    const picked = await tenant((tx) => pickHistoryConversations(tx, numberId, 30, 10, NOW));
    expect(picked.map((p) => p.conversationId)).toEqual([newer, fresh]);
    expect(picked.every((p) => p.source === 'admin')).toBe(true);
    expect(past).not.toBe('');
    const limited = await tenant((tx) => pickHistoryConversations(tx, numberId, 30, 1, NOW));
    // both are now requested, so nothing is picked again
    expect(limited).toHaveLength(0);
  });
});
