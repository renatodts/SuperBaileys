import { randomBytes } from 'node:crypto';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  answerQuestion,
  contactPhotoKey,
  createS3,
  ensureBucket,
  LOOKUPS_PER_DAY,
  REALTIME_CHANNEL,
  SUBSCRIBER_REDIS,
  s3MediaStore,
  takeQuestion,
  type WaAsk,
  type WaAskAnswer,
  type WaPhoto,
  waAskQueueName,
  waPhotoQueueName,
} from '@superbaileys/shared';
import { Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 61-crm-tools through the api, with a stand-in for the number's gateway: starting a
// conversation, the photo, the export, the tag filter and the new field types.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const prefix = `test-${run}`;
// shared with the branding test: a bucket for each run fills the local S3 with volumes
const bucket = 'superbaileys-test';
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
const s3 = createS3({
  endpoint: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:8333',
  region: 'us-east-1',
  accessKey: process.env.TEST_S3_ACCESS_KEY ?? 'examples3accesskey',
  secretKey: process.env.TEST_S3_SECRET_KEY ?? 'examples3secretkey',
});
const store = s3MediaStore(s3, bucket);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]);
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const workers: Worker[] = [];
const id = { agency: '', x: '', number: '' };
const events: { kind: string; contactId?: string; conversationId?: string }[] = [];
/** What the gateway answers; `silent` = it never does. */
let account: WaAskAnswer | 'silent' = { jid: null, lid: null };
let photo: 'stored' | 'none' | 'failed' = 'stored';
const asked: string[] = [];

const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  await ensureBucket(s3, bucket);
  const passwordHash = await hashPassword('correct horse battery');
  await system(async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'A', slug: `a-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values(['Padaria', 'Oficina'].map((name) => ({ agencyId: a.id, name })))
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
      { agencyId: a.id, companyId: y.id, userId: carla, role: 'agent' },
    ]);
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({
        agencyId: a.id,
        companyId: x.id,
        label: 'Balcão',
        desiredState: 'running',
        status: 'connected',
      })
      .returning();
    Object.assign(id, { agency: a.id, x: x.id, number: n?.id });
  });
  const options = { connection: redis.duplicate(), prefix };
  workers.push(
    new Worker<WaAsk>(
      waAskQueueName(id.number),
      async (job) => {
        asked.push(job.data.phone);
        if (account !== 'silent') await answerQuestion(redis, job.data.askId, account);
      },
      options,
    ),
    new Worker<WaPhoto>(
      waPhotoQueueName(id.number),
      async (job) => {
        asked.push(job.data.jid);
        if (photo === 'stored') await store.put(job.data.key, JPEG, 'image/jpeg');
        await answerQuestion(redis, job.data.askId, { photo });
      },
      { connection: redis.duplicate(), prefix },
    ),
  );
  await listener.subscribe(REALTIME_CHANNEL);
  listener.on('message', (_ch, raw) => events.push(JSON.parse(raw)));
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      redis,
      queuePrefix: prefix,
      askWaitMs: 1_500,
      media: { s3, bucket } as NonNullable<Parameters<typeof buildApp>[0]['inbox']>['media'],
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await Promise.all(workers.map((w) => w.close(true)));
  listener.disconnect();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

beforeEach(async () => {
  asked.length = 0;
  events.length = 0;
  await system((tx) => tx.delete(schema.conversations));
  await system((tx) => tx.delete(schema.contacts));
});

const cookies = new Map<string, string>();
async function call(
  who: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) {
  let cookie = cookies.get(who);
  if (!cookie) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'x-sb-csrf': '1', 'x-forwarded-for': `10.9.0.${who.length}` },
      payload: { email: `${who}-${run}@x.com`, password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(200);
    cookie = String(res.headers['set-cookie']).split(';')[0] as string;
    cookies.set(who, cookie);
  }
  return app.inject({
    method,
    url,
    headers: { cookie, 'x-sb-csrf': '1' },
    ...(method === 'GET' || method === 'DELETE' ? {} : { payload: payload ?? {} }),
  });
}
const contact = (over: Partial<typeof schema.contacts.$inferInsert> = {}) =>
  system(async (tx) => {
    const [c] = await tx
      .insert(schema.contacts)
      .values({ agencyId: id.agency, companyId: id.x, name: 'Zé', ...over })
      .returning();
    return c?.id as string;
  });
const row = (contactId: string) =>
  system(async (tx) => {
    const [c] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
    return c;
  });
const kindsOf = (c: string) =>
  events
    .filter((e) => e.contactId === c)
    .map((e) => e.kind)
    .sort();
const start = (c: string, who = 'ana') =>
  call(who, 'POST', `/contacts/${c}/conversations`, { numberId: id.number });

describe('POST /contacts/:id/conversations', () => {
  it('asks WhatsApp about a typed phone, then opens the conversation (1, 3, 4, 5)', async () => {
    account = { jid: '551188887777@s.whatsapp.net', lid: '777@lid' };
    const c = await contact({ phone: '5511988887777' });
    const res = await start(c);
    expect([res.statusCode, res.json().created]).toEqual([200, true]);
    expect(asked).toEqual(['5511988887777']);
    await expect.poll(() => kindsOf(c)).toEqual(['contact']);
    await expect
      .poll(() => events)
      .toContainEqual(
        expect.objectContaining({ kind: 'conversation', conversationId: res.json().id }),
      );
    expect(await row(c)).toMatchObject(account);
    // known now: opened again without a question
    expect((await start(c, 'bruno')).json()).toEqual({ id: res.json().id, created: false });
    expect(asked).toHaveLength(1);
  });

  it.each<[string, WaAskAnswer | 'silent', string]>([
    ['no account', { jid: null, lid: null }, 'not_on_whatsapp'],
    ['a failure', { failed: true }, 'lookup_failed'],
    ['no answer in time', 'silent', 'lookup_failed'],
  ])('%s answers 409 and creates nothing (4)', async (_name, answer, code) => {
    account = answer;
    const c = await contact({ phone: '5511988887777' });
    const res = await start(c);
    expect([res.statusCode, res.json().error]).toEqual([409, code]);
    expect(await system((tx) => tx.select().from(schema.conversations))).toEqual([]);
    // an event of its own would have come before this one
    await redis.publish(REALTIME_CHANNEL, JSON.stringify({ kind: 'end', contactId: c }));
    await expect.poll(() => kindsOf(c)).toEqual(['end']);
  });

  it('stops at the limit of the day, for unknown phones only (6)', async () => {
    account = { jid: '5511977776666@s.whatsapp.net', lid: null };
    const c = await contact({ phone: '5511977776666' });
    for (let i = 0; i < LOOKUPS_PER_DAY; i++) {
      await takeQuestion(redis, 'lookup', id.number, `outro-${i}`);
    }
    const res = await start(c);
    expect([res.statusCode, res.json().error]).toEqual([429, 'lookup_limit']);
    expect(asked).toEqual([]);
    const known = await contact({ jid: '5511966665555@s.whatsapp.net' });
    expect((await start(known)).statusCode).toBe(200);
  });

  it('is hidden from who is not of the company; a bad body is refused (7)', async () => {
    const c = await contact({ jid: '5511966665555@s.whatsapp.net' });
    expect((await start(c, 'carla')).statusCode).toBe(404);
    const bad = await call('ana', 'POST', `/contacts/${c}/conversations`, { numberId: 'x' });
    expect(bad.statusCode).toBe(400);
  });
});

describe('the photo (13-15)', () => {
  const JID = '5511966665555@s.whatsapp.net';
  const check = async (c: string) =>
    expect((await call('ana', 'POST', `/contacts/${c}/photo`)).json()).toEqual({ checking: true });
  const again = () => system((tx) => tx.update(schema.contacts).set({ photoCheckedAt: null }));
  const photoKey = async (c: string) => (await row(c))?.photoKey;
  const key = (c: string) => contactPhotoKey({ agencyId: id.agency, companyId: id.x }, c);

  it('is asked on opening, once a day, and served to the company only', async () => {
    photo = 'stored';
    const c = await contact({ jid: JID });
    expect((await call('ana', 'GET', `/contacts/${c}/photo`)).statusCode).toBe(404);
    await check(c);
    await expect.poll(() => kindsOf(c)).toEqual(['contact']);
    const soon = await call('bruno', 'POST', `/contacts/${c}/photo`);
    expect(soon.json()).toEqual({ checking: false });
    expect(asked).toEqual([JID]);
    const res = await call('ana', 'GET', `/contacts/${c}/photo?v=1`);
    expect(res.rawPayload).toEqual(JPEG);
    expect(res.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'x-content-type-options': 'nosniff',
    });
    expect((await call('carla', 'GET', `/contacts/${c}/photo`)).statusCode).toBe(404);
    expect((await call('carla', 'POST', `/contacts/${c}/photo`)).statusCode).toBe(404);
    // the list and the chat know the version
    const conv = (await start(c)).json().id;
    const detail = (await call('ana', 'GET', `/conversations/${conv}`)).json();
    expect(detail.contact.photo).toMatch(/^\d+$/);
  });

  it('goes away with "no photo", with the object; a failure is quiet', async () => {
    const c = await contact({ jid: JID });
    photo = 'stored';
    await check(c);
    await expect.poll(() => photoKey(c)).toBe(key(c));
    await again();
    photo = 'failed';
    await check(c);
    // tried again in an hour: the time is put back by 23
    const hoursAgo = async () =>
      (Date.now() - ((await row(c))?.photoCheckedAt?.getTime() ?? 0)) / 3.6e6;
    await expect.poll(hoursAgo).toBeGreaterThan(22);
    expect(await photoKey(c)).toBe(key(c));
    await again();
    photo = 'none';
    await check(c);
    await expect.poll(() => photoKey(c)).toBeNull();
    await expect.poll(() => store.get(key(c))).toBeNull();
  });

  it('a deleted contact takes its photo along', async () => {
    account = { jid: '5511955554444@s.whatsapp.net', lid: null };
    photo = 'stored';
    const c = await contact({ jid: '5511955554444@s.whatsapp.net', waIdAsked: true });
    await check(c);
    await expect.poll(() => photoKey(c)).toBe(key(c));
    expect(await store.get(key(c))).toEqual(JPEG);
    expect((await call('bruno', 'DELETE', `/contacts/${c}`)).statusCode).toBe(204);
    expect(await store.get(key(c))).toBeNull();
  });
});

describe('export, tag filter and field types', () => {
  it('downloads the CSV as a file for admins; agents get 403 (8)', async () => {
    await contact({ name: 'Ana Maria', phone: '5511988887777' });
    const body = { companyId: id.x, q: 'ana' };
    const res = await call('bruno', 'POST', '/contacts/export', body);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.payload).toContain('Ana Maria;+55 11 98888-7777;');
    expect((await call('ana', 'POST', '/contacts/export', body)).statusCode).toBe(403);
    expect((await call('carla', 'POST', '/contacts/export', body)).statusCode).toBe(404);
  });

  it('filters conversations by tag and refuses what is not an id (12)', async () => {
    const c = await contact({ jid: '5511966665555@s.whatsapp.net' });
    await start(c);
    const tagId = (
      await call('bruno', 'POST', '/tags', { companyId: id.x, name: 'VIP', color: 'gray' })
    ).json().id;
    const list = async (t: string) =>
      (await call('ana', 'GET', `/conversations?tagId=${t}`)).json();
    expect((await list(tagId)).items).toHaveLength(0);
    await system((tx) =>
      tx
        .insert(schema.contactTags)
        .values({ agencyId: id.agency, companyId: id.x, contactId: c, tagId }),
    );
    expect((await list(tagId)).items).toHaveLength(1);
    expect((await call('ana', 'GET', '/conversations?tagId=x')).statusCode).toBe(400);
  });

  it('creates and saves the new field types (17)', async () => {
    const field = (key: string, type: string, options?: string[]) =>
      call('bruno', 'POST', '/custom-fields', {
        companyId: id.x,
        key,
        label: key,
        type,
        ...(options ? { options } : {}),
      });
    expect((await field('planos', 'multiselect', ['A', 'B'])).statusCode).toBe(201);
    expect((await field('cliente', 'boolean')).statusCode).toBe(201);
    expect((await field('renda', 'money')).statusCode).toBe(201);
    expect((await field('ruim', 'multiselect')).statusCode).toBe(400);
    const c = await contact();
    const res = await call('ana', 'PATCH', `/contacts/${c}`, {
      fields: { planos: ['B', 'A'], cliente: true, renda: 'R$ 1.234,56' },
    });
    expect(res.json().fields).toEqual({ planos: ['A', 'B'], cliente: 'Sim', renda: 1234.56 });
    const bad = await call('ana', 'PATCH', `/contacts/${c}`, { fields: { renda: '12,345' } });
    expect([bad.statusCode, bad.json().error]).toEqual([422, 'invalid_field']);
  });
});
