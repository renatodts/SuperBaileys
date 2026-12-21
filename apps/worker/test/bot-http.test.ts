import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sendHttp } from '@superbaileys/ai';
import type { Flow } from '@superbaileys/bot-engine';
import {
  createAgent,
  createDb,
  createHttpCredential,
  createSecretCipher,
  createWaNumber,
  type DbHandle,
  HTTP_CIPHER_INFO,
  schema,
  setAgentNumbers,
  updateAgent,
  type WaNumber,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  BOT_HTTP_QUEUE,
  botHttpJobId,
  WA_EVENT_JOB_OPTIONS,
  WA_QUEUES,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type BotHttpOptions, processBotHttp, startBotHttpWorker } from '../src/bot-http.js';
import { startWaWorkers } from '../src/wa.js';

// 51-http-integrations S2 in the worker: a customer message in an HTTP step becomes one request
// and a bot reply on the send queue (criteria 10, 13, 16, 17, 34), against a local server.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('y'.repeat(40), HTTP_CIPHER_INFO);
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let shop: Server;
let base = '';
let number: WaNumber;
let flowId = '';
let cred = '';
let seq = 0;
let answer: (req: IncomingMessage, res: ServerResponse) => void;
const seen: { url: string; auth: string | undefined; body: string }[] = [];
const queues: Queue[] = [];
const workers: Worker[] = [];
const queue = (name: string) => {
  const q = new Queue(name, { connection: redis, prefix });
  queues.push(q);
  return q;
};
const actor = () => ({
  id: userId,
  name: 'Admin',
  agencyId: number.agencyId,
  isMaster: false,
  roleIn: () => 'admin' as const,
});
let userId = '';
const inCompany = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: number.agencyId, companyIds: [number.companyId] }, fn);

async function waitFor(check: () => Promise<boolean>, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

const options = (): BotHttpOptions => ({
  redis,
  connection: redis,
  prefix,
  realtime: async () => undefined,
  cipher,
  privateHostsEnv: '',
  send: (call, auth, o) =>
    sendHttp({ ...call, url: `${base}${new URL(call.url).pathname}` }, auth, {
      ...o,
      testHosts: ['127.0.0.1'],
    }),
});

beforeAll(async () => {
  shop = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization, body });
      answer(req, res);
    });
  });
  await new Promise<void>((r) => shop.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    const [u] = await tx
      .insert(schema.users)
      .values({ name: 'Admin', email: 'a@x.test', passwordHash: 'x' })
      .returning();
    userId = u?.id as string;
    return c?.id as string;
  });
  number = (await createWaNumber(owner.db, { companyId, label: 'n' })) as WaNumber;
  cred = (
    await inCompany((tx) =>
      createHttpCredential(tx, actor(), cipher, companyId, {
        name: 'Loja',
        kind: 'bearer',
        host: 'api.loja.com',
        secret: { value: 'segredo-worker' },
      }),
    )
  ).id;
  flowId = (await inCompany((tx) => createAgent(tx, actor(), { companyId, name: 'Pedidos' }))).id;
  const flow: Flow = {
    version: 2,
    start: 'h',
    steps: {
      h: {
        type: 'http',
        method: 'POST',
        url: 'https://api.loja.com/pedidos',
        credentialId: cred,
        body: '{"nome": "{{nome}}"}',
        save: [{ path: 'status', name: 'status' }],
        next: 'ok',
        error: 'falha',
      },
      ok: { type: 'end', text: 'Status: {{status}}' },
      falha: { type: 'end', text: 'Tente depois' },
    },
  };
  await inCompany((tx) => updateAgent(tx, actor(), flowId, { active: true, flow }));
  await inCompany((tx) => setAgentNumbers(tx, actor(), flowId, [number.id]));
  await withSystem(owner.db, (tx) =>
    tx.update(schema.waNumbers).set({ botLinkedAt: new Date(Date.now() - 60_000) }),
  );
  workers.push(...startWaWorkers(redis, app.db, { prefix, realtime: async () => undefined }));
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
  await new Promise((r) => shop.close(r));
});
beforeEach(() => {
  seen.length = 0;
  answer = (_req, res) => res.end('{"status":"pago"}');
});

/** A customer message through the inbound worker, and the call it queued. */
async function queued() {
  const phone = `55119${String(40_000_000 + ++seq)}`;
  await queue(WA_QUEUES.inbound).add(
    'wa.message.inbound',
    {
      type: 'wa.message.inbound',
      at: new Date().toISOString(),
      offline: false,
      agencyId: number.agencyId,
      companyId: number.companyId,
      numberId: number.id,
      waMessageId: `WA-${randomUUID()}`,
      chatJid: `${phone}@s.whatsapp.net`,
      fromMe: false,
      pushName: 'Bia',
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'text',
      text: 'oi',
    },
    WA_EVENT_JOB_OPTIONS,
  );
  return phone;
}
const http = () => queue(BOT_HTTP_QUEUE);
const sent = async (phone: string) =>
  (await queue(waSendQueueName(number.id)).getJobs(['prioritized', 'waiting']))
    .filter((j) => j.data.to.startsWith(phone))
    .map((j) => j.data.text);
/** The queued call, taken off the queue so the test runs it. */
async function take() {
  const q = http();
  await queued();
  await waitFor(async () => (await q.getWaitingCount()) === 1);
  const [job] = await q.getWaiting();
  if (!job) throw new Error('no job');
  await job.remove();
  return job;
}

describe('the HTTP step in the worker', () => {
  it('a GET-less call is queued once per turn and never sent again by a retry (16)', async () => {
    const job = await take();
    expect(job.id).toBe(botHttpJobId(job.data));
    expect(JSON.stringify(job.data)).not.toMatch(/api\.loja|segredo|pedidos/);
    // the job dies after the request left
    const lost = processBotHttp(app.db, job.data, {
      ...options(),
      send: async (...a) => {
        await (options().send as typeof sendHttp)(...a);
        throw new Error('killed');
      },
    });
    await expect(lost).rejects.toThrow('killed');
    const again = await processBotHttp(app.db, job.data, { ...options(), retried: true });
    expect(again).toMatchObject({ status: 'error', code: 'http_unknown' });
    expect(seen).toHaveLength(1);
  });

  it('above 60 calls a minute takes "Deu erro" without a request (17)', async () => {
    const job = await take();
    const minute = Math.floor(Date.now() / 60_000);
    for (const m of [minute, minute + 1]) {
      await redis.set(`bot-http:minute:${number.companyId}:${m}`, 60, 'EX', 120);
    }
    const r = await processBotHttp(app.db, job.data, options());
    expect(r).toMatchObject({ status: 'error', code: 'http_rate' });
    expect(seen).toEqual([]);
    await redis.del(...[minute, minute + 1].map((m) => `bot-http:minute:${number.companyId}:${m}`));
  });

  it('refuses the slot when five calls of the company are in flight, and frees its own', async () => {
    const jobs = [];
    for (let i = 0; i < 6; i++) jobs.push(await take());
    let open = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    answer = async (_req, res) => {
      await gate;
      res.end('{}');
    };
    const running = jobs.slice(0, 5).map((j) => processBotHttp(app.db, j.data, options()));
    await waitFor(async () => seen.length === 5);
    expect((await processBotHttp(app.db, jobs[5]?.data, options())).status).toBe('busy');
    open();
    expect((await Promise.all(running)).map((r) => r.status)).toEqual(Array(5).fill('ok'));
    expect((await processBotHttp(app.db, jobs[5]?.data, options())).status).toBe('ok');
  });

  it('from the customer message to the reply, with codes only in what the job returns (10, 34)', async () => {
    const results: unknown[] = [];
    const w = startBotHttpWorker(app.db, options());
    w.on('completed', (_job, r) => results.push(r));
    workers.push(w);
    const phone = await queued();
    await waitFor(async () => (await sent(phone)).length === 1);
    expect(await sent(phone)).toEqual(['Status: pago']);
    expect(seen).toEqual([
      { url: '/pedidos', auth: 'Bearer segredo-worker', body: '{"nome": "Bia"}' },
    ]);
    await waitFor(async () => results.length > 0);
    expect(results[0]).toEqual({ status: 'ok', http: 200, ms: expect.any(Number) });

    answer = (_req, res) => {
      res.statusCode = 500;
      res.end();
    };
    const other = await queued();
    await waitFor(async () => (await sent(other)).length === 1);
    expect(await sent(other)).toEqual(['Tente depois']);
  });
});
