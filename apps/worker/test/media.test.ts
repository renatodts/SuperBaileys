import { randomBytes } from 'node:crypto';
import {
  createDb,
  createWaNumber,
  type DbHandle,
  listMessages,
  schema,
  type WaNumber,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  enqueueMediaFetch,
  MEDIA_QUEUES,
  mediaExpiryJobId,
  mediaJobId,
  type RealtimeEvent,
  waMediaQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  processMediaExpiry,
  processWaHistory,
  processWaInbound,
  processWaUpdate,
} from '../src/wa.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let number: WaNumber;
const events: RealtimeEvent[] = [];
const realtime = async (e: RealtimeEvent) => {
  events.push(e);
};
const media = () => ({ connection: redis, prefix, maxMb: 1 });
let mediaQ: Queue;
let expiryQ: Queue;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    return c?.id as string;
  });
  number = (await createWaNumber(owner.db, { companyId, label: 'n' })) as WaNumber;
  mediaQ = new Queue(waMediaQueueName(number.id), { connection: redis, prefix });
  expiryQ = new Queue(MEDIA_QUEUES.expiry, { connection: redis, prefix });
});

afterAll(async () => {
  for (const q of [mediaQ, expiryQ]) {
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
  redis.disconnect();
  await app.close();
  await owner.close();
  await tdb.drop();
});

const tenant = () => ({
  numberId: number.id,
  agencyId: number.agencyId,
  companyId: number.companyId,
});
let seq = 0;
const inbound = (extra: Record<string, unknown> = {}) => ({
  type: 'wa.message.inbound',
  ...tenant(),
  at: new Date().toISOString(),
  waMessageId: `M${++seq}`,
  chatJid: '5511888887777@s.whatsapp.net',
  fromMe: false,
  timestamp: 1_800_000_000 + seq,
  kind: 'image',
  caption: 'nota',
  media: { mimetype: 'image/jpeg', directPath: '/v/p', mediaKey: 'a2V5', fileLength: 100 },
  offline: false,
  ...extra,
});
const mediaOf = async (waMessageId: string) => {
  const [m] = await withSystem(owner.db, (tx) =>
    tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, waMessageId)),
  );
  return (m?.payload as { media?: Record<string, unknown> } | undefined)?.media;
};
const update = (waMessageId: string, m: Record<string, unknown>) => ({
  type: 'wa.message.update',
  ...tenant(),
  at: new Date().toISOString(),
  waMessageId,
  change: 'media',
  media: m,
});

describe('S1: received media start pending and get a fetch job (criteria 1, 4)', () => {
  it('an image with key and path: pending, one fetch job and one 24 h expiry', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    expect((await mediaOf(e.waMessageId))?.status).toBe('pending');
    const job = await mediaQ.getJob(mediaJobId(number.id, e.waMessageId));
    expect(job?.data).toMatchObject({ type: 'wa.media.fetch', kind: 'image', mediaKey: 'a2V5' });
    const exp = await expiryQ.getJob(mediaExpiryJobId(number.id, e.waMessageId));
    expect(exp?.opts.delay).toBe(24 * 3600 * 1000);
  });

  it('a group sticker is fetched at once with its author; a group document waits (24-wa-groups, AD-043)', async () => {
    const group = {
      chatJid: '120363000000000042@g.us',
      sender: { jid: '111111111111111@lid', pushName: 'Ana' },
    };
    const sticker = inbound({ ...group, kind: 'sticker', caption: undefined });
    await processWaInbound(app.db, sticker, realtime, media());
    expect((await mediaOf(sticker.waMessageId))?.status).toBe('pending');
    const job = await mediaQ.getJob(mediaJobId(number.id, sticker.waMessageId));
    expect(job?.data).toMatchObject({ kind: 'sticker', participant: '111111111111111@lid' });
    const doc = inbound({
      ...group,
      kind: 'document',
      caption: undefined,
      media: { mimetype: 'application/pdf', directPath: '/v/d', mediaKey: 'a2V5', fileLength: 100 },
    });
    await processWaInbound(app.db, doc, realtime, media());
    expect((await mediaOf(doc.waMessageId))?.status).toBe('on_demand');
    expect(await mediaQ.getJob(mediaJobId(number.id, doc.waMessageId))).toBeUndefined();
  });

  it('a repeat while pending re-adds a lost job; the same ids never double a live one (break H2)', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    await (await mediaQ.getJob(mediaJobId(number.id, e.waMessageId)))?.remove();
    await processWaInbound(app.db, e, realtime, media());
    await processWaInbound(app.db, e, realtime, media());
    const jobs = (await mediaQ.getJobs(['waiting', 'delayed'])).filter(
      (j) => j.data.waMessageId === e.waMessageId,
    );
    expect(jobs).toHaveLength(1);
  });

  it('a repeat after stored adds nothing', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    await (await mediaQ.getJob(mediaJobId(number.id, e.waMessageId)))?.remove();
    await processWaUpdate(app.db, update(e.waMessageId, { status: 'stored', key: 'k', size: 3 }));
    await processWaInbound(app.db, e, realtime, media());
    expect(await mediaQ.getJob(mediaJobId(number.id, e.waMessageId))).toBeUndefined();
  });

  it('text and media without keys get no job; media without keys read as unavailable', async () => {
    const t = inbound({ kind: 'text', text: 'oi', media: undefined, caption: undefined });
    const noPath = inbound({ media: { mimetype: 'image/jpeg', mediaKey: 'a2V5' } });
    await processWaInbound(app.db, t, realtime, media());
    await processWaInbound(app.db, noPath, realtime, media());
    expect(await mediaQ.getJob(mediaJobId(number.id, t.waMessageId))).toBeUndefined();
    expect(await mediaQ.getJob(mediaJobId(number.id, noPath.waMessageId))).toBeUndefined();
    expect((await mediaOf(noPath.waMessageId))?.status).toBeUndefined();
  });

  it('the cap: exactly 1 MB is fetched, 1 MB + 1 byte is too_large with no job', async () => {
    const exact = inbound({
      media: {
        mimetype: 'application/pdf',
        directPath: '/p',
        mediaKey: 'a2V5',
        fileLength: 1048576,
      },
      kind: 'document',
    });
    const over = inbound({
      media: {
        mimetype: 'application/pdf',
        directPath: '/p',
        mediaKey: 'a2V5',
        fileLength: 1048577,
      },
      kind: 'document',
    });
    await processWaInbound(app.db, exact, realtime, media());
    await processWaInbound(app.db, over, realtime, media());
    expect((await mediaOf(exact.waMessageId))?.status).toBe('pending');
    expect((await mediaOf(over.waMessageId))?.status).toBe('too_large');
    expect(await mediaQ.getJob(mediaJobId(number.id, over.waMessageId))).toBeUndefined();
  });
});

describe('S1: the worker records the gateway result (criteria 3, 5)', () => {
  it('stored once with key and size, a realtime event; a second stored changes nothing', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    events.length = 0;
    await processWaUpdate(
      app.db,
      update(e.waMessageId, { status: 'stored', key: 'media/k', size: 15 }),
      { realtime },
    );
    expect(await mediaOf(e.waMessageId)).toMatchObject({
      status: 'stored',
      key: 'media/k',
      size: 15,
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe('message');
    await processWaUpdate(
      app.db,
      update(e.waMessageId, { status: 'stored', key: 'media/other', size: 99 }),
      { realtime },
    );
    expect(await mediaOf(e.waMessageId)).toMatchObject({ key: 'media/k', size: 15 });
    expect(events).toHaveLength(1);
  });

  it('failed replaces only pending; a late stored wins over failed', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    await processWaUpdate(app.db, update(e.waMessageId, { status: 'failed', reason: 'expired' }));
    expect(await mediaOf(e.waMessageId)).toMatchObject({ status: 'failed', reason: 'expired' });
    await processWaUpdate(app.db, update(e.waMessageId, { status: 'stored', key: 'k2', size: 1 }));
    const m = await mediaOf(e.waMessageId);
    expect(m).toMatchObject({ status: 'stored', key: 'k2' });
    expect(m?.reason).toBeUndefined();
    await processWaUpdate(
      app.db,
      update(e.waMessageId, { status: 'failed', reason: 'download_error' }),
    );
    expect((await mediaOf(e.waMessageId))?.status).toBe('stored');
  });

  it('a cap hit while downloading reads as too_large in the timeline (review finding 1)', async () => {
    const e = inbound({
      kind: 'document',
      media: { mimetype: 'application/zip', directPath: '/p', mediaKey: 'a2V5' },
    });
    await processWaInbound(app.db, e, realtime, media());
    await processWaUpdate(app.db, update(e.waMessageId, { status: 'failed', reason: 'too_large' }));
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, e.waMessageId)),
    );
    const page = await withTenant(
      app.db,
      { agencyId: number.agencyId, companyIds: [number.companyId] },
      (tx) => listMessages(tx, row?.conversationId as string),
    );
    expect(page.items.find((i) => i.id === row?.id)?.media?.status).toBe('too_large');
  });

  it('a result for a message not stored yet is retried, and dropped on the last attempt', async () => {
    await expect(
      processWaUpdate(app.db, update('NOPE', { status: 'stored', key: 'k', size: 1 })),
    ).rejects.toThrow('not stored yet');
    await expect(
      processWaUpdate(app.db, update('NOPE', { status: 'stored', key: 'k', size: 1 }), {
        isLastAttempt: true,
      }),
    ).resolves.toBeDefined();
  });

  it('the timeline returns status and url only when stored, never keys, and no url when deleted', async () => {
    const pending = inbound();
    const stored = inbound();
    await processWaInbound(app.db, pending, realtime, media());
    await processWaInbound(app.db, stored, realtime, media());
    await processWaUpdate(
      app.db,
      update(stored.waMessageId, { status: 'stored', key: 'kk', size: 4 }),
    );
    const ctx = { agencyId: number.agencyId, companyIds: [number.companyId] };
    const items = async () => {
      const [row] = await withSystem(owner.db, (tx) =>
        tx
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.waMessageId, stored.waMessageId)),
      );
      return withTenant(app.db, ctx, (tx) => listMessages(tx, row?.conversationId as string));
    };
    const page = await items();
    const byWa = async (wa: string) => {
      const [row] = await withSystem(owner.db, (tx) =>
        tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, wa)),
      );
      return page.items.find((i) => i.id === row?.id);
    };
    const p = await byWa(pending.waMessageId);
    const s = await byWa(stored.waMessageId);
    expect(p?.media).toEqual({
      status: 'pending',
      mimetype: 'image/jpeg',
      size: 100,
      canFetch: false,
    });
    expect(s?.media).toEqual({
      status: 'stored',
      mimetype: 'image/jpeg',
      size: 4,
      url: `/api/messages/${s?.id}/media`,
      canFetch: false,
    });
    expect(JSON.stringify(page)).not.toMatch(/mediaKey|directPath|"key"/);
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.messages)
        .set({ deletedAt: new Date() })
        .where(eq(schema.messages.waMessageId, stored.waMessageId)),
    );
    const after = (await items()).items.find((i) => i.id === s?.id);
    expect(after?.media?.url).toBeUndefined();
  });
});

describe('S5: pending media expire after 24 h (criterion 24)', () => {
  it('fails a still-pending media expired, removes its waiting job and publishes', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    events.length = 0;
    const exp = {
      type: 'wa.media.expire',
      ...tenant(),
      at: new Date().toISOString(),
      waMessageId: e.waMessageId,
    };
    expect(await processMediaExpiry(app.db, redis, exp, { prefix, realtime })).toBe(true);
    expect(await mediaOf(e.waMessageId)).toMatchObject({ status: 'failed', reason: 'expired' });
    expect(await mediaQ.getJob(mediaJobId(number.id, e.waMessageId))).toBeUndefined();
    expect(events).toHaveLength(1);
  });

  it('the expiry of a request made by a person removes its own job, and an old failure leaves a newer request (59: 5)', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    const fetch = {
      type: 'wa.media.fetch' as const,
      ...tenant(),
      at: new Date().toISOString(),
      waMessageId: e.waMessageId,
      chatJid: e.chatJid,
      fromMe: false,
      kind: 'image' as const,
      directPath: '/v/p',
      mediaKey: 'a2V5',
    };
    await enqueueMediaFetch(redis, fetch, { prefix, attempt: 'one' });
    const asked = mediaJobId(number.id, e.waMessageId, 'one');
    expect(await mediaQ.getJob(asked)).toBeTruthy();
    const exp = await expiryQ.getJob(`${mediaExpiryJobId(number.id, e.waMessageId)}-one`);
    expect(exp?.opts.delay).toBe(15 * 60_000);
    expect(await processMediaExpiry(app.db, redis, exp?.data, { prefix })).toBe(true);
    expect(await mediaQ.getJob(asked)).toBeUndefined();

    // asked again: what the first job reports late changes nothing, its own failure does
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, e.waMessageId)),
    );
    const payload = row?.payload as { media: object };
    const requestedAt = new Date(Date.parse(fetch.at) + 5_000).toISOString();
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.messages)
        .set({
          payload: { ...payload, media: { ...payload.media, status: 'pending', requestedAt } },
        })
        .where(eq(schema.messages.waMessageId, e.waMessageId)),
    );
    const failed = (askedAt: string) =>
      processWaUpdate(
        app.db,
        update(e.waMessageId, { status: 'failed', reason: 'download_error', askedAt }),
      );
    await failed(fetch.at);
    expect((await mediaOf(e.waMessageId))?.status).toBe('pending');
    await failed(requestedAt);
    expect((await mediaOf(e.waMessageId))?.status).toBe('failed');
  });

  it('leaves a stored media as it is', async () => {
    const e = inbound();
    await processWaInbound(app.db, e, realtime, media());
    await processWaUpdate(app.db, update(e.waMessageId, { status: 'stored', key: 'k', size: 1 }));
    const exp = {
      type: 'wa.media.expire',
      ...tenant(),
      at: new Date().toISOString(),
      waMessageId: e.waMessageId,
    };
    expect(await processMediaExpiry(app.db, redis, exp, { prefix })).toBe(false);
    expect((await mediaOf(e.waMessageId))?.status).toBe('stored');
  });
});

describe('26-history-sync: the history lane (criteria 7, 10)', () => {
  it('stores a synced file as on_demand with no fetch job, one realtime event, and never a bot run', async () => {
    const e = inbound({ chatJid: '5511877776666@s.whatsapp.net', offline: true });
    events.length = 0;
    const changed = await processWaHistory(
      app.db,
      {
        type: 'wa.history.batch',
        ...tenant(),
        at: new Date().toISOString(),
        chatJid: e.chatJid,
        messages: [e],
      },
      realtime,
      media(),
    );
    expect(changed).toHaveLength(1);
    expect((await mediaOf(e.waMessageId))?.status).toBe('on_demand');
    expect(await mediaQ.getJob(mediaJobId(number.id, e.waMessageId))).toBeUndefined();
    expect(events.filter((x) => x.kind === 'message')).toHaveLength(1);
    // the number's sync progress moved: one `history` event, ids only (28-history-progress criterion 7)
    expect(events.filter((x) => x.kind === 'history')).toEqual([
      {
        agencyId: number.agencyId,
        companyId: number.companyId,
        kind: 'history',
        numberId: number.id,
      },
    ]);
    const runs = await withSystem(owner.db, (tx) => tx.select().from(schema.botRuns));
    expect(runs).toHaveLength(0);
    // a repeat batch changes nothing and publishes nothing
    events.length = 0;
    await processWaHistory(
      app.db,
      {
        type: 'wa.history.batch',
        ...tenant(),
        at: new Date().toISOString(),
        chatJid: e.chatJid,
        messages: [e],
      },
      realtime,
      media(),
    );
    expect(events).toHaveLength(0);
  });
});
