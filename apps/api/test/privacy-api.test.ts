import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  createDb,
  createPersonKeys,
  type DbHandle,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  PRIVACY_QUEUE,
  REALTIME_CHANNEL,
  SUBSCRIBER_REDIS,
  WA_QUEUES,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { strFromU8, unzipSync } from 'fflate';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { personEntries } from '../src/person-zip.js';
import { zipOf } from '../src/zip.js';

// 93-privacy S1 through the api: who may erase, what the request must say, and what leaves Redis.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const prefix = `test-${run}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const id = { agency: '', x: '', number: '', contact: '', conversation: '' };
const events: { kind: string; contactId?: string; conversationId?: string }[] = [];
const PHONE = '5548999990000';
/** Filled by the test that needs files. */
const media = {};
const waiting = randomUUID();
const SEEN = { name: 'Zé', phone: PHONE };

const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

async function withQueue<T>(name: string, use: (q: Queue) => Promise<T>): Promise<T> {
  const queue = new Queue(name, { connection: redis, prefix });
  try {
    return await use(queue);
  } finally {
    await queue.close();
  }
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const passwordHash = await hashPassword('correct horse battery');
  await system(async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'A', slug: `a-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a.id, name })))
      .returning();
    if (!x || !y) throw new Error('seed');
    const people = await tx
      .insert(schema.users)
      .values(
        ['ana', 'bruno', 'carla'].map((n) => ({
          name: n,
          email: `${n}-${run}@x.com`,
          passwordHash,
        })),
      )
      .returning();
    const [ana, bruno, carla] = people.map((p) => p.id) as [string, string, string];
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno, role: 'admin' },
      { agencyId: a.id, companyId: y.id, userId: carla, role: 'admin' },
    ]);
    const of = { agencyId: a.id, companyId: x.id };
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ ...of, label: 'N', desiredState: 'running', status: 'connected' })
      .returning();
    const [c] = await tx
      .insert(schema.contacts)
      .values({ ...of, name: SEEN.name, phone: PHONE, jid: `${PHONE}@s.whatsapp.net` })
      .returning();
    Object.assign(id, { agency: a.id, x: x.id, number: n?.id, contact: c?.id });
    const [v] = await tx
      .insert(schema.conversations)
      .values({ ...of, waNumberId: id.number, contactId: id.contact })
      .returning();
    id.conversation = v?.id as string;
    await tx.insert(schema.messages).values({
      ...of,
      conversationId: id.conversation,
      waNumberId: id.number,
      direction: 'out',
      authorType: 'user',
      kind: 'text',
      text: 'waiting to leave',
      status: 'pending',
      clientMessageId: waiting,
      waTimestamp: new Date(),
    });
  });
  await withQueue(waSendQueueName(id.number), async (q) => {
    await q.add('send', { text: 'waiting to leave' }, { jobId: waiting });
    await q.add('send', { text: 'to another person' }, { jobId: 'c2' });
  });
  await withQueue(WA_QUEUES.sendExpiry, (q) =>
    q.add('expire', {}, { jobId: `exp-${waiting}`, delay: 60_000 }),
  );
  await listener.subscribe(REALTIME_CHANNEL);
  listener.on('message', (_ch, raw) => events.push(JSON.parse(raw)));
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      redis,
      queuePrefix: prefix,
      media: media as never,
      personKeys: createPersonKeys('x'.repeat(40)),
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  for (const name of [waSendQueueName(id.number), WA_QUEUES.sendExpiry, PRIVACY_QUEUE]) {
    await withQueue(name, (q) => q.obliterate({ force: true }));
  }
  listener.disconnect();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

async function call(
  who: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: object,
) {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { 'x-sb-csrf': '1', 'x-forwarded-for': `10.8.0.${who.length}` },
    payload: { email: `${who}-${run}@x.com`, password: 'correct horse battery' },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  return app.inject({
    method,
    url,
    headers: { cookie, 'x-sb-csrf': '1' },
    ...(payload ? { payload } : {}),
  });
}

describe('the copy and the requests', () => {
  const S3 = {
    // only what the copy uses: one file is there, the other was lost
    send: async (cmd: { input: { Key: string } }) => {
      if (cmd.input.Key !== 'k/there')
        throw Object.assign(new Error('gone'), { name: 'NoSuchKey' });
      return { ContentLength: 5, Body: Readable.from([Buffer.from('bytes')]) };
    },
  };
  it('streams a ZIP once per address, and registers what was asked as done', async () => {
    Object.assign(media, { s3: S3, bucket: 'b' });
    await system((tx) =>
      tx.insert(schema.messages).values(
        ['k/there', 'k/lost'].map((key, i) => ({
          agencyId: id.agency,
          companyId: id.x,
          conversationId: id.conversation,
          waNumberId: id.number,
          direction: 'in' as const,
          authorType: 'contact' as const,
          kind: 'document',
          payload: { media: { key, mimetype: 'text/plain', fileName: `f${i}.txt` } },
          createdAt: new Date(Date.now() + i * 1000),
        })),
      ),
    );
    const url = `/contacts/${id.contact}/copy`;
    expect((await call('ana', 'POST', url)).statusCode).toBe(403);
    expect((await call('carla', 'POST', url)).statusCode).toBe(404);
    const { ticket } = (await call('bruno', 'POST', url)).json();
    expect((await call('carla', 'GET', `${url}?ticket=${ticket}`)).statusCode).toBe(404);
    const again = (await call('bruno', 'POST', url)).json().ticket;
    const res = await call('bruno', 'GET', `${url}?ticket=${again}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const there = Object.keys(files).find((f) => f.endsWith('f0.txt')) as string;
    expect(Object.keys(files).sort()).toEqual(['data.json', there].sort());
    expect(strFromU8(files[there] as Uint8Array)).toBe('bytes');
    const data = JSON.parse(strFromU8(files['data.json'] as Uint8Array));
    expect(data).toMatchObject({ contact: SEEN, filesLeftOut: [{ why: 'missing' }] });
    expect(data.messages).toHaveLength(3);
    expect((await call('bruno', 'GET', `${url}?ticket=${again}`)).statusCode).toBe(404);

    const list = await call('bruno', 'GET', `/companies/${id.x}/privacy/requests`);
    expect(list.json().items).toMatchObject([{ kind: 'copy', outcome: 'done' }]);
    await call('bruno', 'POST', url);
    await call('bruno', 'POST', url);
    await call('bruno', 'POST', url);
    expect((await call('bruno', 'POST', url)).statusCode).toBe(429);
    await system((tx) => tx.delete(schema.messages).where(eq(schema.messages.direction, 'in')));
  });

  it('leaves out files above the limit, and says so', async () => {
    const file = async (key: string) => ({
      size: key === 'big' ? 100 : 10,
      body: (async function* () {
        yield new Uint8Array(1);
      })(),
      drop: () => undefined,
    });
    const plan = {
      agencyId: '',
      companyId: '',
      contactId: '',
      waIds: [],
      head: { format: 'x' },
      chats: new Map(),
      messageIds: ['1'],
      photoKey: null,
    };
    const page = async () => ({
      items: [{ text: 'é' }],
      files: ['a', 'big', 'b'].map((key) => ({ key, path: `files/${key}` })),
    });
    const parts: Buffer[] = [];
    for await (const c of zipOf(personEntries(plan, page, file, 50))) parts.push(c);
    const files = unzipSync(new Uint8Array(Buffer.concat(parts)));
    expect(Object.keys(files)).toEqual(['files/a', 'files/b', 'data.json']);
    expect(JSON.parse(strFromU8(files['data.json'] as Uint8Array))).toEqual({
      format: 'x',
      filesLeftOut: [{ file: 'files/big', why: 'too_large' }],
      messages: [{ text: 'é' }],
    });
  });

  it('keeps the details and the requests of a company for who manages it', async () => {
    const base = `/companies/${id.x}/privacy`;
    const details = { law: 'gdpr', controller: 'X Ltd', contactEmail: 'dpo@x.test', basis: null };
    expect((await call('ana', 'GET', base)).statusCode).toBe(403);
    expect((await call('bruno', 'PUT', base, { ...details, contactEmail: 'x' })).statusCode).toBe(
      422,
    );
    expect((await call('bruno', 'PUT', base, details)).json()).toEqual(details);
    expect((await call('bruno', 'GET', base)).json()).toEqual({
      details,
      open: 0,
      recipients: [],
      retention: { months: null, from: null },
      company: 'X',
    });
    const ask = { contactId: id.contact, kind: 'access', receivedOn: '2026-02-30' };
    const url = `${base}/requests`;
    expect((await call('bruno', 'POST', url, ask)).statusCode).toBe(400);
    const made = await call('bruno', 'POST', url, { ...ask, receivedOn: '2026-01-10' });
    expect(made.statusCode).toBe(201);
    const close = `/privacy-requests/${made.json().id}/close`;
    expect((await call('carla', 'POST', close, { outcome: 'done' })).statusCode).toBe(404);
    expect((await call('bruno', 'POST', close, { outcome: 'identity' })).statusCode).toBe(200);
    expect((await call('bruno', 'POST', close, { outcome: 'done' })).statusCode).toBe(409);
  });
});

describe('how long data is kept, and who is out of the AI', () => {
  it('is for who manages the company, in the months on offer', async () => {
    const url = `/companies/${id.x}/retention`;
    expect((await call('ana', 'PUT', url, { months: 12 })).statusCode).toBe(403);
    expect((await call('carla', 'PUT', url, { months: 12 })).statusCode).toBe(404);
    expect((await call('bruno', 'PUT', url, { months: 7 })).statusCode).toBe(400);
    expect((await call('ana', 'GET', `${url}/preview?months=12`)).statusCode).toBe(403);
    expect((await call('bruno', 'GET', `${url}/preview?months=12`)).json()).toMatchObject({
      messages: 0,
    });
    const saved = await call('bruno', 'PUT', url, { months: 12 });
    expect(saved.statusCode).toBe(200);
    const read = async () =>
      (await call('bruno', 'GET', `/companies/${id.x}/privacy`)).json().retention;
    expect(await read()).toMatchObject({ months: 12 });
    await call('bruno', 'PUT', url, { months: null });
    expect(await read()).toMatchObject({ months: null });
  });

  it('turns the AI off for a contact, for who can edit it', async () => {
    const url = `/contacts/${id.contact}`;
    expect((await call('carla', 'PATCH', url, { aiOff: true })).statusCode).toBe(404);
    expect((await call('ana', 'PATCH', url, { aiOff: true })).statusCode).toBe(200);
    expect((await call('ana', 'GET', url)).json()).toMatchObject({ aiOff: true });
    const log = await system((tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'contact.ai_off')),
    );
    expect(log).toHaveLength(1);
    await call('ana', 'PATCH', url, { aiOff: false });
  });
});

describe('erasing a person', () => {
  const url = () => `/contacts/${id.contact}/erasure`;

  it('is for who manages the company', async () => {
    for (const method of ['GET', 'POST'] as const) {
      const body = method === 'POST' ? SEEN : undefined;
      expect((await call('ana', method, url(), body)).statusCode).toBe(403);
      expect((await call('carla', method, url(), body)).statusCode).toBe(404);
    }
  });

  it('asks for who the dialog named, and refuses when they changed', async () => {
    expect((await call('bruno', 'POST', url(), {})).statusCode).toBe(400);
    expect((await call('bruno', 'POST', url(), { ...SEEN, force: true })).statusCode).toBe(400);
    const other = await call('bruno', 'POST', url(), { ...SEEN, name: 'Zeca' });
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBe('contact_changed');
  });

  it('counts first, then erases, and the message waiting never leaves', async () => {
    const preview = await call('bruno', 'GET', url());
    expect(preview.json()).toMatchObject({ ...SEEN, counts: { conversations: 1, messages: 1 } });
    events.length = 0;
    const done = await call('bruno', 'POST', url(), SEEN);
    expect(done.statusCode).toBe(200);
    expect(done.json().counts).toMatchObject({ conversations: 1, messages: 1 });
    expect(done.body).not.toContain(PHONE);

    await withQueue(waSendQueueName(id.number), async (q) => {
      expect(await q.getJob(waiting)).toBeUndefined();
      expect(await q.getJob('c2')).toBeDefined();
    });
    await withQueue(WA_QUEUES.sendExpiry, async (q) =>
      expect(await q.getJob(`exp-${waiting}`)).toBeUndefined(),
    );
    // the files go now, not at the next minute
    await withQueue(PRIVACY_QUEUE, async (q) => expect(await q.count()).toBe(1));
    await expect.poll(() => events.map((e) => e.kind).sort()).toEqual(['contact', 'conversation']);
    expect(await system((tx) => tx.$count(schema.messages))).toBe(0);
    expect((await call('bruno', 'GET', url())).statusCode).toBe(404);
    expect((await call('bruno', 'POST', url(), SEEN)).statusCode).toBe(404);
  });
});
