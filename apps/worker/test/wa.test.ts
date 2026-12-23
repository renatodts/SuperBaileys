import { randomBytes, randomUUID } from 'node:crypto';
import {
  createDb,
  createWaNumber,
  type DbHandle,
  schema,
  type WaNumber,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  enqueueSend,
  type RealtimeEvent,
  WA_CONTACT_NAMES_QUEUE,
  WA_EVENT_JOB_OPTIONS,
  WA_QUEUES,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue, QueueEvents } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processWaUpdate, startWaWorkers } from '../src/wa.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let workers: ReturnType<typeof startWaWorkers>;
let number: WaNumber;
const realtimeEvents: RealtimeEvent[] = [];
const queues: Queue[] = [];
const queue = (name: string) => {
  const q = new Queue(name, { connection: redis, prefix });
  queues.push(q);
  return q;
};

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
  workers = startWaWorkers(redis, app.db, {
    prefix,
    realtime: async (e) => {
      realtimeEvents.push(e);
    },
  });
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  for (const q of queues) {
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
  redis.disconnect();
  await app.close();
  await owner.close();
  await tdb.drop();
});

const row = async () =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, number.id)),
    )
  )[0];
const tenant = () => ({
  numberId: number.id,
  agencyId: number.agencyId,
  companyId: number.companyId,
});

async function waitFor(check: () => Promise<boolean>, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

describe('worker consumers of gateway events', () => {
  it('applies session status events to the number (criterion 4)', async () => {
    const q = queue(WA_QUEUES.sessionStatus);
    const at = new Date();
    const base = {
      type: 'wa.session.status',
      ...tenant(),
      sessionToken: 'token-123',
      gatewayId: 'gw-1',
    };
    await q.add('s', { ...base, at: at.toISOString(), sessionStart: true, status: 'connecting' });
    await q.add('s', {
      ...base,
      at: new Date(at.getTime() + 1).toISOString(),
      sessionStart: false,
      status: 'connected',
      phone: '5511999998888',
    });
    await waitFor(async () => (await row())?.status === 'connected');
    expect(await row()).toMatchObject({
      phone: '5511999998888',
      ownerGateway: 'gw-1',
      sessionToken: 'token-123',
    });
  });

  it('sets last_message_at on inbound messages (criterion 22)', async () => {
    const q = queue(WA_QUEUES.inbound);
    const at = new Date();
    await q.add('i', {
      type: 'wa.message.inbound',
      ...tenant(),
      at: at.toISOString(),
      waMessageId: 'IN1',
      chatJid: '5511888887777@s.whatsapp.net',
      fromMe: false,
      timestamp: 1_800_000_000,
      kind: 'text',
      text: 'oi',
      offline: false,
    });
    await waitFor(async () => (await row())?.lastMessageAt?.getTime() === at.getTime());
  });

  it('stores an inbound message as a conversation and publishes an ids-only event (03-inbox 8, 9)', async () => {
    const q = queue(WA_QUEUES.inbound);
    await q.add(
      'i',
      {
        type: 'wa.message.inbound',
        ...tenant(),
        at: new Date().toISOString(),
        waMessageId: 'IN-CONV-1',
        chatJid: '5511777776666@s.whatsapp.net',
        fromMe: false,
        pushName: 'Bia',
        timestamp: 1_800_000_100,
        kind: 'text',
        text: 'quero um orçamento',
        offline: false,
      },
      WA_EVENT_JOB_OPTIONS,
    );
    const stored = async () =>
      (
        await withSystem(owner.db, (tx) =>
          tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, 'IN-CONV-1')),
        )
      )[0];
    await waitFor(async () => !!(await stored()));
    const conversationId = (await stored())?.conversationId;
    await waitFor(async () => realtimeEvents.some((e) => e.conversationId === conversationId));
    const event = realtimeEvents.find((e) => e.conversationId === conversationId);
    expect(Object.keys(event ?? {}).sort()).toEqual([
      'agencyId',
      'companyId',
      'conversationId',
      'kind',
    ]);
    expect(await stored()).toMatchObject({ direction: 'in', text: 'quero um orçamento' });
  });

  it('groups have their own lane: stored while one-to-one inbound waits (24-wa-groups 1, 12, 28)', async () => {
    const GROUP = '120363000000000077@g.us';
    const oneToOne = queue(WA_QUEUES.inbound);
    await oneToOne.pause();
    try {
      await queue(WA_QUEUES.groupInbound).add(
        'g',
        {
          type: 'wa.message.inbound',
          ...tenant(),
          at: new Date().toISOString(),
          waMessageId: 'GRP-IN-1',
          chatJid: GROUP,
          fromMe: false,
          timestamp: 1_800_000_200,
          kind: 'text',
          text: 'oi grupo',
          offline: false,
          sender: { jid: '111111111111111@lid', pushName: 'Ana' },
          mentionsMe: true,
        },
        WA_EVENT_JOB_OPTIONS,
      );
      const stored = async () =>
        (
          await withSystem(owner.db, (tx) =>
            tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, 'GRP-IN-1')),
          )
        )[0];
      await waitFor(async () => !!(await stored()));
      const conversationId = (await stored())?.conversationId as string;
      const conv = async () =>
        (
          await withSystem(owner.db, (tx) =>
            tx
              .select()
              .from(schema.conversations)
              .where(eq(schema.conversations.id, conversationId)),
          )
        )[0];
      expect(await conv()).toMatchObject({ contactId: null, status: 'waiting' });

      realtimeEvents.length = 0;
      await queue(WA_QUEUES.groupUpdate).add(
        'u',
        {
          type: 'wa.group.update',
          ...tenant(),
          at: new Date().toISOString(),
          kind: 'patch',
          groupJid: GROUP,
          subject: 'Clientes VIP',
        },
        WA_EVENT_JOB_OPTIONS,
      );
      const group = async () =>
        (
          await withSystem(owner.db, (tx) =>
            tx.select().from(schema.waGroups).where(eq(schema.waGroups.jid, GROUP)),
          )
        )[0];
      await waitFor(async () => (await group())?.subject === 'Clientes VIP');
      await waitFor(async () =>
        realtimeEvents.some(
          (e) => e.conversationId === conversationId && e.kind === 'conversation',
        ),
      );
    } finally {
      await oneToOne.resume();
    }
  });

  it('retries an update whose message is not stored yet, then applies it (break H2, criteria 21, 38)', async () => {
    const updates = queue(WA_QUEUES.messageUpdate);
    await updates.add(
      'u',
      {
        type: 'wa.message.update',
        ...tenant(),
        at: new Date().toISOString(),
        change: 'deleted',
        waMessageId: 'LATE-1',
      },
      { ...WA_EVENT_JOB_OPTIONS, backoff: { type: 'fixed', delay: 300 } },
    );
    await new Promise((r) => setTimeout(r, 150));
    await queue(WA_QUEUES.inbound).add('i', {
      type: 'wa.message.inbound',
      ...tenant(),
      at: new Date().toISOString(),
      waMessageId: 'LATE-1',
      chatJid: '5511777776665@s.whatsapp.net',
      fromMe: false,
      timestamp: 1_800_000_200,
      kind: 'text',
      text: 'apaga isso',
      offline: true,
    });
    await waitFor(async () => {
      const [m] = await withSystem(owner.db, (tx) =>
        tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, 'LATE-1')),
      );
      return !!m?.deletedAt;
    });
  });

  it('a session status change publishes a number event; a heartbeat does not', async () => {
    const before = realtimeEvents.filter((e) => e.kind === 'number').length;
    const q = queue(WA_QUEUES.sessionStatus);
    const at = new Date(Date.now() + 120_000);
    await q.add('s', {
      type: 'wa.session.status',
      ...tenant(),
      sessionToken: 'token-123',
      gatewayId: 'gw-1',
      at: at.toISOString(),
      sessionStart: false,
      status: 'heartbeat',
    });
    await q.add('s', {
      type: 'wa.session.status',
      ...tenant(),
      sessionToken: 'token-123',
      gatewayId: 'gw-1',
      at: new Date(at.getTime() + 1).toISOString(),
      sessionStart: false,
      status: 'reconnecting',
    });
    await waitFor(async () => (await row())?.status === 'reconnecting');
    await waitFor(
      async () => realtimeEvents.filter((e) => e.kind === 'number').length === before + 1,
    );
  });

  it('fails an invalid payload once, without retrying (criterion 25)', async () => {
    const q = queue(WA_QUEUES.inbound);
    const events = new QueueEvents(WA_QUEUES.inbound, { connection: redis.duplicate(), prefix });
    await events.waitUntilReady();
    const job = await q.add('i', { type: 'wa.message.inbound', numberId: 'nope' }, { attempts: 3 });
    await expect(job.waitUntilFinished(events, 5000)).rejects.toThrow(/invalid wa.message.inbound/);
    const failed = await q.getJob(job.id as string);
    expect(failed?.attemptsMade).toBe(1);
    await events.close();
  });

  it('a sent update counts as the last message', async () => {
    const at = new Date(Date.now() + 60_000);
    await processWaUpdate(app.db, {
      type: 'wa.message.update',
      ...tenant(),
      at: at.toISOString(),
      change: 'sent',
      waMessageId: 'W1',
      clientMessageId: randomUUID(),
    });
    expect((await row())?.lastMessageAt?.getTime()).toBe(at.getTime());
  });

  it('tells the deal when its link does not leave (92-sales-tabs criterion 11)', async () => {
    const [clientMessageId, dealId] = [randomUUID(), randomUUID()];
    await withSystem(owner.db, async (tx) => {
      const [c] = await tx.select().from(schema.conversations).limit(1);
      await tx.insert(schema.messages).values({
        agencyId: number.agencyId,
        companyId: number.companyId,
        conversationId: c?.id as string,
        waNumberId: number.id,
        clientMessageId,
        direction: 'out',
        authorType: 'user',
        kind: 'text',
        status: 'pending',
        payload: { sale: dealId },
      });
    });
    const heard: RealtimeEvent[] = [];
    const update = {
      type: 'wa.message.update',
      ...tenant(),
      at: new Date().toISOString(),
      change: 'failed',
      reason: 'expired',
      clientMessageId,
    };
    const options = {
      isLastAttempt: true,
      realtime: async (e: RealtimeEvent) => void heard.push(e),
    };
    await processWaUpdate(app.db, update, options);
    // the same failure again changes nothing
    await processWaUpdate(app.db, update, options);
    expect(heard.map((e) => [e.kind, e.dealId])).toEqual([
      ['message', undefined],
      ['deal', dealId],
    ]);
  });

  it('expires a send still waiting at expiresAt, with no gateway holding the number (criterion 21)', async () => {
    const send = queue(waSendQueueName(number.id));
    // the worker's own update consumer completes the `failed` update and returns it
    const seen: string[] = [];
    const events = new QueueEvents(WA_QUEUES.messageUpdate, {
      connection: redis.duplicate(),
      prefix,
    });
    await events.waitUntilReady();
    events.on('completed', ({ returnvalue }) => {
      const u = (typeof returnvalue === 'string' ? JSON.parse(returnvalue) : returnvalue) as {
        reason?: string;
        change?: string;
        clientMessageId?: string;
      };
      if (u?.change === 'failed' && u.reason === 'expired' && u.clientMessageId)
        seen.push(u.clientMessageId);
    });
    const job = await enqueueSend(
      redis,
      { ...tenant(), to: '5511888887777', text: 'olá', expiresAt: new Date(Date.now() + 300) },
      { prefix },
    );
    expect(await send.getJob(job.clientMessageId)).toBeTruthy();
    await waitFor(async () => seen.includes(job.clientMessageId));
    expect(await send.getJob(job.clientMessageId)).toBeUndefined();
    await events.close();
  });
});

describe('names of synced contacts (68-contact-names criterion 8)', () => {
  it('names the contact and publishes one event with no id or name; a repeat publishes none', async () => {
    const jid = '5511933334444@s.whatsapp.net';
    const tenant = { agencyId: number.agencyId, companyId: number.companyId };
    await owner.db.insert(schema.contacts).values({ ...tenant, jid, phone: '5511933334444' });
    const q = queue(WA_CONTACT_NAMES_QUEUE);
    const events = new QueueEvents(q.name, { connection: { url: REDIS_URL }, prefix });
    await events.waitUntilReady();
    realtimeEvents.length = 0;
    const send = async () => {
      const job = await q.add('wa.contact.names', {
        type: 'wa.contact.names',
        ...tenant,
        numberId: number.id,
        at: new Date().toISOString(),
        entries: [{ waId: jid, saved: 'Maria', push: 'Mari' }],
      });
      await job.waitUntilFinished(events, 10_000);
    };
    await send();
    await send();
    await events.close();
    expect(realtimeEvents).toEqual([{ ...tenant, kind: 'contact' }]);
    const [c] = await owner.db.select().from(schema.contacts).where(eq(schema.contacts.jid, jid));
    expect(c?.name).toBe('Maria');
  });
});
