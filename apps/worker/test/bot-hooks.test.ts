import { randomBytes, randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import {
  createAgent,
  createDb,
  createSecretCipher,
  createWaNumber,
  createWebhook,
  type DbHandle,
  receiveWebhook,
  schema,
  updateAgent,
  type WaNumber,
  WEBHOOK_CIPHER_INFO,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  BOT_HOOKS_QUEUE,
  enqueueBotHook,
  waLookupQueueName,
  waSendQueueName,
} from '@superbaileys/shared';
import { type Job, Queue, UnrecoverableError, type Worker } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processBotHook, startBotHooksWorker } from '../src/bot-hooks.js';

// 51-http-integrations S3 in the worker: an accepted request becomes the flow's first message on
// the number's send queue, with a lookup first for someone new (criteria 26, 28, 34).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('y'.repeat(40), WEBHOOK_CIPHER_INFO);
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let number: WaNumber;
let webhookId = '';
let seq = 0;
const queues: Queue[] = [];
const workers: Worker[] = [];
const queue = (name: string) => {
  const q = new Queue(name, { connection: redis, prefix });
  queues.push(q);
  return q;
};
const options = () => ({ redis, connection: redis, prefix, realtime: async () => undefined });

async function waitFor(check: () => Promise<boolean>, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  const ids = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    const [u] = await tx
      .insert(schema.users)
      .values({ name: 'Admin', email: 'a@x.test', passwordHash: 'x' })
      .returning();
    return { company: c?.id as string, user: u?.id as string };
  });
  number = (await createWaNumber(owner.db, { companyId: ids.company, label: 'n' })) as WaNumber;
  await withSystem(owner.db, (tx) =>
    tx
      .update(schema.waNumbers)
      .set({ desiredState: 'running' })
      .where(eq(schema.waNumbers.id, number.id)),
  );
  const actor = {
    id: ids.user,
    name: 'Admin',
    agencyId: number.agencyId,
    isMaster: false,
    roleIn: () => 'admin' as const,
  };
  const flow: Flow = {
    version: 2,
    start: 'fim',
    steps: { fim: { type: 'end', text: 'Pedido {{pedido}} pago' } },
  };
  webhookId = await withTenant(
    app.db,
    { agencyId: number.agencyId, companyIds: [number.companyId] },
    async (tx) => {
      const agent = await createAgent(tx, actor, { companyId: number.companyId, name: 'Avisos' });
      // the webhook that gives `pedido` is made after the flow
      await updateAgent(tx, actor, agent.id, { active: true, flow }, { checkVariables: false });
      const w = await createWebhook(tx, actor, cipher, agent.id, {
        name: 'Pedido pago',
        numberId: number.id,
        phonePath: 'telefone',
        vars: [{ path: 'pedido', name: 'pedido' }],
        allowNew: true,
      });
      return w.id;
    },
  );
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

/** One accepted request, as the api leaves it: a stored call, not queued yet. */
async function call(known = false) {
  const phone = `55119${String(50_000_000 + ++seq)}`;
  if (known) {
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.contacts).values({
        agencyId: number.agencyId,
        companyId: number.companyId,
        name: 'Bia',
        phone,
        jid: `${phone}@s.whatsapp.net`,
      }),
    );
  }
  const tenant = { agencyId: number.agencyId, companyId: number.companyId };
  const r = await receiveWebhook(app.db, cipher, tenant, webhookId, {
    secret: '',
    body: Buffer.from(JSON.stringify({ telefone: phone, pedido: 'segredo-77' })),
    header: () => undefined,
  });
  if (!r.ok) throw new Error(r.code);
  return { phone, ref: { ...tenant, callId: r.id } };
}
const data = (ref: object) => ({ type: 'bot.hook', at: new Date().toISOString(), ...ref });
const sent = async (phone: string) =>
  (await queue(waSendQueueName(number.id)).getJobs(['prioritized', 'waiting', 'delayed'])).filter(
    (j) => j.data.to.startsWith(phone),
  );
const statusOf = async (callId: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.botWebhookCalls).where(eq(schema.botWebhookCalls.id, callId)),
    )
  )[0];

describe('webhook calls in the worker', () => {
  it('asks who a new phone is, closes the call later, and starts on the answer (28)', async () => {
    const { phone, ref } = await call();
    expect(await processBotHook(app.db, data(ref), options())).toEqual({ status: 'lookup' });
    const [lookup] = await queue(waLookupQueueName(number.id)).getWaiting();
    expect(lookup?.data).toMatchObject({ callId: ref.callId, phone });
    const [late] = await queue(BOT_HOOKS_QUEUE).getDelayed();
    expect(late?.data).toMatchObject({ callId: ref.callId, late: true });
    expect(late?.opts.delay).toBe(10 * 60_000);
    // a retry of the first job asks once more under the same ids
    await processBotHook(app.db, data(ref), { ...options(), retried: true });
    expect(await queue(waLookupQueueName(number.id)).getWaitingCount()).toBe(1);

    const found = { jid: `${phone}@s.whatsapp.net`, lid: null };
    const r = await processBotHook(app.db, data({ ...ref, found }), options());
    expect(r).toEqual({ status: 'started' });
    expect((await sent(phone)).map((j) => j.data.text)).toEqual(['Pedido segredo-77 pago']);
    // the job that closes it finds it started
    expect(await processBotHook(app.db, late?.data, options())).toEqual({ status: 'none' });
    expect(await statusOf(ref.callId)).toMatchObject({ status: 'started' });
  });

  it('a retry after the start sends the same message, never a second one (16)', async () => {
    const { phone, ref } = await call(true);
    await processBotHook(app.db, data(ref), options());
    const [first] = await sent(phone);
    // the first attempt died before its text was queued
    await first?.remove();
    await processBotHook(app.db, data(ref), { ...options(), retried: true });
    await processBotHook(app.db, data(ref), { ...options(), retried: true });
    const again = await sent(phone);
    expect(again.map((j) => j.data.clientMessageId)).toEqual([first?.data.clientMessageId]);
  });

  it('runs from the queue, and keeps ids and reasons only (34)', async () => {
    const done: { job: Job; result: unknown }[] = [];
    const w = startBotHooksWorker(app.db, options());
    w.on('completed', (job, result) => done.push({ job, result }));
    workers.push(w);
    const { phone, ref } = await call(true);
    await enqueueBotHook(redis, ref, { prefix });
    // a repeat that arrives while it runs is the same job
    await enqueueBotHook(redis, ref, { prefix });
    await waitFor(async () => (await sent(phone)).length === 1);
    await waitFor(async () => done.some((d) => d.job.data.callId === ref.callId));
    expect(JSON.stringify(done.map((d) => [d.job.data, d.result]))).not.toMatch(
      new RegExp(`${phone}|segredo`),
    );
  });

  it('a job that fails every attempt closes its call; a malformed one never retries', async () => {
    const { ref } = await call(true);
    const failing = startBotHooksWorker(app.db, {
      ...options(),
      prefix: `${prefix}-b`,
    });
    workers.push(failing);
    const q = new Queue(BOT_HOOKS_QUEUE, { connection: redis, prefix: `${prefix}-b` });
    queues.push(q);
    const { callId } = ref;
    await withSystem(owner.db, (tx) =>
      tx.execute(sql`alter table bot_runs add constraint no_runs check (false) not valid`),
    );
    try {
      await q.add('bot.hook', data(ref), { attempts: 2, removeOnFail: true });
      await waitFor(async () => (await statusOf(callId))?.status === 'skipped');
    } finally {
      await withSystem(owner.db, (tx) =>
        tx.execute(sql`alter table bot_runs drop constraint no_runs`),
      );
    }
    expect(await statusOf(callId)).toMatchObject({ reason: 'failed', input: null });
    await expect(processBotHook(app.db, { callId: randomUUID() }, options())).rejects.toThrow(
      UnrecoverableError,
    );
  });
});
