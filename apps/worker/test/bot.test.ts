import { randomBytes, randomUUID } from 'node:crypto';
import {
  type Actor,
  createAgent,
  createDb,
  createWaNumber,
  type DbHandle,
  schema,
  setNumberBot,
  updateAgent,
  type WaNumber,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  BOT_QUEUE,
  enqueueSend,
  type RealtimeEvent,
  WA_EVENT_JOB_OPTIONS,
  WA_QUEUES,
  waPresenceQueueName,
  waSendQueueName,
} from '@superbaileys/shared';
import { type Job, Queue, Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWaWorkers } from '../src/wa.js';

// 11-bot end to end in the worker: a customer message on the inbound queue becomes a bot reply on
// the number's send queue with priority 10 and a delayed idle job (criteria 7, 19, 41, 42).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let workers: ReturnType<typeof startWaWorkers>;
let number: WaNumber;
const realtimeEvents: RealtimeEvent[] = [];
let setSimulate: (on: boolean) => Promise<unknown>;
const queues: Queue[] = [];
const queue = (name: string) => {
  const q = new Queue(name, { connection: redis, prefix });
  queues.push(q);
  return q;
};

const MENU = {
  version: 2,
  start: 'boas-vindas',
  steps: {
    'boas-vindas': {
      type: 'message',
      text: 'Olá, {{nome}}! Obrigado por entrar em contato.',
      next: 'menu',
    },
    menu: {
      type: 'menu',
      text: 'Como podemos ajudar? Responda com o número da opção.',
      options: [{ label: 'Falar com atendente', next: 'atendente' }],
    },
    atendente: { type: 'handoff', text: 'Certo, já vou chamar um atendente.' },
  },
};

async function waitFor(check: () => Promise<boolean>, ms = 8000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 3 });
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    return c?.id as string;
  });
  number = (await createWaNumber(owner.db, { companyId, label: 'n' })) as WaNumber;
  const actor: Actor = { id: randomUUID(), name: 'Admin', roleIn: () => 'admin' };
  const scope = { agencyId: number.agencyId, companyIds: [companyId] };
  // audit rows need a real user id or null: use a null-id actor through a fresh user
  const [u] = await withSystem(owner.db, (tx) =>
    tx
      .insert(schema.users)
      .values({ name: 'Admin', email: 'a@x.test', passwordHash: 'x' })
      .returning(),
  );
  actor.id = u?.id as string;
  const { id } = await withTenant(app.db, scope, (tx) =>
    createAgent(tx, actor, { companyId, name: 'Atende' }),
  );
  await withTenant(app.db, scope, (tx) => updateAgent(tx, actor, id, { flow: MENU, active: true }));
  setSimulate = (on) =>
    withTenant(app.db, scope, (tx) =>
      updateAgent(tx, actor, id, { simulate: { on, minSeconds: 1, maxSeconds: 1 } }),
    );
  await withTenant(app.db, scope, (tx) => setNumberBot(tx, actor, number.id, id));
  await withSystem(owner.db, (tx) =>
    tx
      .update(schema.waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.waNumbers.id, number.id)),
  );
  workers = startWaWorkers(redis, app.db, {
    prefix,
    realtime: async (e) => {
      realtimeEvents.push(e);
    },
  });
  for (const w of workers) w.on('failed', (_job, err) => console.error('FAILED', w.name, err));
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

describe('the bot in the worker', () => {
  it('answers a customer message on the send queue with priority 10 and schedules idle (7, 41, 42)', async () => {
    const inbound = queue(WA_QUEUES.inbound);
    const send = queue(waSendQueueName(number.id));
    const bot = queue(BOT_QUEUE);
    await inbound.add(
      'wa.message.inbound',
      {
        type: 'wa.message.inbound',
        numberId: number.id,
        agencyId: number.agencyId,
        companyId: number.companyId,
        at: new Date().toISOString(),
        waMessageId: `WA-${randomUUID()}`,
        chatJid: '5511988887777@s.whatsapp.net',
        fromMe: false,
        pushName: 'Bia',
        timestamp: Math.floor(Date.now() / 1000),
        kind: 'text',
        text: 'oi',
        offline: false,
      },
      WA_EVENT_JOB_OPTIONS,
    );
    let jobs: Job[] = [];
    await waitFor(async () => {
      jobs = await send.getJobs(['prioritized', 'waiting']);
      return jobs.length === 1;
    });
    const job = jobs[0] as Job;
    expect(job.opts.priority).toBe(10);
    expect(job.data.text).toBe(
      'Olá, Bia! Obrigado por entrar em contato.\n\nComo podemos ajudar? Responda com o número da opção.\n1. Falar com atendente',
    );
    expect(job.data.to).toBe('5511988887777@s.whatsapp.net');
    // The delivery queues the send before the delayed jobs and the realtime events: wait for
    // the rest of it instead of reading it the moment the send appears.
    let delayed: Job[] = [];
    await waitFor(async () => {
      delayed = await bot.getJobs(['delayed']);
      return delayed.length > 0 && realtimeEvents.some((e) => e.kind === 'message');
    });
    expect(delayed.map((j) => j.name)).toEqual(['bot.idle']);
  });

  it("an attendant's send waiting with a bot send goes first under the limiter (criterion 42)", async () => {
    const numberId = randomUUID();
    const tenant = { numberId, agencyId: number.agencyId, companyId: number.companyId };
    const name = waSendQueueName(numberId);
    queue(name);
    await enqueueSend(
      redis,
      { ...tenant, to: '5511900000001', text: 'bot', priority: 10 },
      { prefix },
    );
    await enqueueSend(redis, { ...tenant, to: '5511900000001', text: 'humano' }, { prefix });
    const order: string[] = [];
    const w = new Worker(
      name,
      async (job: Job) => {
        order.push(job.data.text);
      },
      {
        connection: redis.duplicate(),
        prefix,
        concurrency: 1,
        limiter: { max: 20, duration: 60_000 },
      },
    );
    await waitFor(async () => order.length === 2);
    await w.close();
    expect(order).toEqual(['humano', 'bot']);
  });

  it('"Simulate an attendant": typing first, then each message on the send queue (43-bot-typing criteria 5, 7, 8)', async () => {
    await setSimulate(true);
    try {
      const inbound = queue(WA_QUEUES.inbound);
      const send = queue(waSendQueueName(number.id));
      const presence = queue(waPresenceQueueName(number.id));
      const bot = queue(BOT_QUEUE);
      const before = (await send.getJobs(['prioritized', 'waiting'])).length;
      await inbound.add(
        'wa.message.inbound',
        {
          type: 'wa.message.inbound',
          numberId: number.id,
          agencyId: number.agencyId,
          companyId: number.companyId,
          at: new Date().toISOString(),
          waMessageId: `WA-${randomUUID()}`,
          chatJid: '5511977776666@s.whatsapp.net',
          fromMe: false,
          pushName: 'Caio',
          timestamp: Math.floor(Date.now() / 1000),
          kind: 'text',
          text: 'oi',
          offline: false,
        },
        WA_EVENT_JOB_OPTIONS,
      );
      // planned: `bot.say` jobs wait, nothing is on the send queue yet
      await waitFor(async () => (await bot.getJobs(['delayed'])).some((j) => j.name === 'bot.say'));
      expect((await send.getJobs(['prioritized', 'waiting'])).length).toBe(before);
      await waitFor(
        async () => (await presence.getJobs(['waiting', 'completed'])).length > 0,
        10_000,
      );
      let jobs: Job[] = [];
      await waitFor(async () => {
        jobs = (await send.getJobs(['prioritized', 'waiting'])).filter(
          (j) => j.data.to === '5511977776666@s.whatsapp.net',
        );
        return jobs.length === 2;
      }, 20_000);
      expect(jobs.every((j) => j.opts.priority === 10)).toBe(true);
      const texts = jobs.map((j) => j.data.text as string).sort();
      expect(texts.some((t) => t.startsWith('Olá, Caio!'))).toBe(true);
      const [p] = await presence.getJobs(['waiting', 'completed']);
      expect(p?.data).toMatchObject({ state: 'composing', to: '5511977776666@s.whatsapp.net' });
    } finally {
      await setSimulate(false);
    }
  }, 30_000);
});
