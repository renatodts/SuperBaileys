import { randomBytes } from 'node:crypto';
import {
  createDb,
  type DbHandle,
  hashPassword,
  ingestInbound,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { REALTIME_CHANNEL } from '@superbaileys/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 08-crm: contacts list and page, tags, custom fields, history, CSV import, new and deleted
// contacts, through the api against real Postgres and Redis.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = {
  agency: '',
  other: '',
  x: '',
  y: '',
  z: '',
  ox: '',
  nx: '',
  ana: '',
  bruno: '',
  carla: '',
  mara: '',
};
const c = {
  ana: '',
  bruno: '',
  noName: '',
  alvaro: '',
  lidOnly: '',
  inY: '',
  inZ: '',
  inOther: '',
};
const email = (n: string) => `${n}-${run}@x.com`;
const events: { kind: string; companyId: string; contactId?: string }[] = [];

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'Agência', slug: `a-${run}` },
        { name: 'Outra', slug: `b-${run}` },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y, z, ox] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: a.id, name: 'Antiga', status: 'archived' },
        { agencyId: b.id, name: 'Alheia' },
      ])
      .returning();
    if (!x || !y || !z || !ox) throw new Error('seed');
    const [ana, bruno, carla, mara] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bruno', 'Carla', 'Mara'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bruno || !carla || !mara) throw new Error('seed');
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno.id, role: 'admin' },
      { agencyId: a.id, companyId: y.id, userId: carla.id, role: 'agent' },
      { agencyId: a.id, companyId: z.id, userId: ana.id, role: 'agent' },
    ]);
    await tx
      .insert(schema.agencyMembers)
      .values({ agencyId: a.id, userId: mara.id, role: 'master' });
    const [nx] = await tx
      .insert(schema.waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'Balcão' })
      .returning();
    const ins = async (row: typeof schema.contacts.$inferInsert) => {
      const [r] = await tx.insert(schema.contacts).values(row).returning();
      if (!r) throw new Error('seed');
      return r.id;
    };
    const ax = { agencyId: a.id, companyId: x.id };
    c.ana = await ins({
      ...ax,
      name: 'ana',
      phone: '5511900000002',
      jid: '5511900000002@s.whatsapp.net',
    });
    c.bruno = await ins({
      ...ax,
      name: 'Bruno',
      phone: '5511900000003',
      jid: '5511900000003@s.whatsapp.net',
    });
    c.noName = await ins({
      ...ax,
      name: null,
      phone: '5511900000001',
      jid: '5511900000001@s.whatsapp.net',
    });
    c.alvaro = await ins({ ...ax, name: 'álvaro Silva Souza', phone: '5511987654321' });
    c.lidOnly = await ins({ ...ax, name: 'Zé', lid: '123456@lid' });
    c.inY = await ins({ agencyId: a.id, companyId: y.id, name: 'Yara', phone: '5521900000001' });
    c.inZ = await ins({ agencyId: a.id, companyId: z.id, name: 'Zuleica', phone: '5531900000001' });
    c.inOther = await ins({
      agencyId: b.id,
      companyId: ox.id,
      name: 'Olga',
      phone: '5541900000001',
    });
    Object.assign(id, {
      agency: a.id,
      other: b.id,
      x: x.id,
      y: y.id,
      z: z.id,
      ox: ox.id,
      nx: nx?.id,
      ana: ana.id,
      bruno: bruno.id,
      carla: carla.id,
      mara: mara.id,
    });
  });
  await listener.subscribe(REALTIME_CHANNEL);
  listener.on('message', (_ch, raw) => events.push(JSON.parse(raw)));
  app = buildApp({ checks: {}, inbox: { db: appDb.db, redis, queuePrefix: prefix } });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  listener.disconnect();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.8.0.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function as(name: string) {
  const cookie = await login(name);
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: (url: string, payload?: unknown) =>
      app.inject({ method: 'POST', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
    patch: (url: string, payload?: unknown) =>
      app.inject({ method: 'PATCH', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
    put: (url: string) => app.inject({ method: 'PUT', url, headers: { cookie, ...CSRF } }),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
    raw: (url: string, body: string | Buffer, type = 'text/csv') =>
      app.inject({
        method: 'POST',
        url,
        headers: { cookie, ...CSRF, 'content-type': type },
        payload: body,
      }),
  };
}

const waitFor = async (pred: () => boolean) => {
  for (let i = 0; i < 50 && !pred(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('S1: list and contact page', () => {
  it('lists the companies the user sees, name A-Z ignoring case and accents, unnamed last (2, 5)', async () => {
    const ana = await as('ana');
    const res = await ana.get('/contacts');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const names = body.items.map((i: { name: string | null }) => i.name);
    // Zuleica is in an archived company, Yara in a company Ana is not in, Olga in another agency.
    expect(names).toEqual(['álvaro Silva Souza', 'ana', 'Bruno', 'Zé', null]);
    expect(body.total).toBe(5);
    expect(body.pageSize).toBe(50);
    const ze = body.items.find((i: { name: string }) => i.name === 'Zé');
    expect(ze.phone).toBeNull();
    expect(ze.onWhatsApp).toBe(true);
    const alvaro = body.items[0];
    expect(alvaro.onWhatsApp).toBe(false);
    expect(alvaro.company).toEqual({ id: id.x, name: 'Padaria' });
  });

  it('searches the name ignoring case and accents, and the phone with 3+ digits (3)', async () => {
    const ana = await as('ana');
    const names = async (q: string) =>
      (await ana.get(`/contacts?q=${encodeURIComponent(q)}`))
        .json()
        .items.map((i: { name: string }) => i.name);
    expect(await names('silva')).toEqual(['álvaro Silva Souza']);
    expect(await names('ALVARO')).toEqual(['álvaro Silva Souza']);
    expect(await names('98765')).toEqual(['álvaro Silva Souza']);
    expect(await names('00')).toEqual([]);
    const total = (await ana.get('/contacts?q=0000000')).json().total;
    expect(total).toBe(3);
    expect(await names('50%')).toEqual([]);
  });

  it('a master sees every active company; a company filter narrows it; an invisible one gives nothing (4, 5)', async () => {
    const mara = await as('mara');
    const all = (await mara.get('/contacts')).json();
    expect(all.total).toBe(6);
    const y = (await mara.get(`/contacts?companyId=${id.y}`)).json();
    expect(y.items.map((i: { name: string }) => i.name)).toEqual(['Yara']);
    const carla = await as('carla');
    const none = (await carla.get(`/contacts?companyId=${id.x}`)).json();
    expect(none).toMatchObject({ items: [], total: 0 });
    const other = (await mara.get(`/contacts?companyId=${id.ox}`)).json();
    expect(other.total).toBe(0);
  });

  it('pages 50 at a time (7)', async () => {
    const mara = await as('mara');
    expect((await mara.get('/contacts?page=2')).json()).toMatchObject({ items: [], page: 2 });
    expect((await mara.get('/contacts?page=0')).statusCode).toBe(400);
  });

  it('opens a contact; another agency, another company and an archived one answer 404 (5, 8)', async () => {
    const ana = await as('ana');
    const res = await ana.get(`/contacts/${c.ana}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: c.ana,
      name: 'ana',
      phone: '5511900000002',
      onWhatsApp: true,
      company: { id: id.x, name: 'Padaria' },
      tags: [],
      fields: {},
      conversations: [],
      canManage: false,
    });
    for (const other of [c.inY, c.inZ, c.inOther]) {
      expect((await ana.get(`/contacts/${other}`)).statusCode).toBe(404);
    }
    expect((await ana.get('/contacts/nope')).statusCode).toBe(404);
    expect((await (await as('bruno')).get(`/contacts/${c.ana}`)).json().canManage).toBe(true);
    expect((await (await as('mara')).get(`/contacts/${c.ana}`)).json().canManage).toBe(true);
  });

  it('edits the name: trimmed, empty is null, 121 characters refused, audited, realtime (9, 11, 12)', async () => {
    const ana = await as('ana');
    events.length = 0;
    const res = await ana.patch(`/contacts/${c.bruno}`, { name: ' Bruno  Lima ' });
    expect(res.statusCode).toBe(200);
    expect(res.json().name).toBe('Bruno  Lima');
    await waitFor(() => events.length > 0);
    expect(events).toContainEqual({
      agencyId: id.agency,
      companyId: id.x,
      kind: 'contact',
      contactId: c.bruno,
    });
    const rows = await owner.db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.targetId, c.bruno), eq(schema.auditLog.action, 'contact.update')),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorName).toBe('Ana');
    expect(rows[0]?.detail).toEqual({
      changes: [{ field: 'Nome', from: 'Bruno', to: 'Bruno  Lima' }],
    });
    expect((await ana.patch(`/contacts/${c.bruno}`, { name: 'x'.repeat(121) })).statusCode).toBe(
      400,
    );
    expect((await ana.patch(`/contacts/${c.bruno}`, { name: 'x'.repeat(120) })).statusCode).toBe(
      200,
    );
    expect((await ana.patch(`/contacts/${c.bruno}`, { name: '  ' })).json().name).toBeNull();
    // The same value again changes nothing: no audit row, no event.
    events.length = 0;
    const before = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, c.bruno));
    await ana.patch(`/contacts/${c.bruno}`, { name: null });
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toHaveLength(0);
    const after = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, c.bruno));
    expect(after).toHaveLength(before.length);
    await ana.patch(`/contacts/${c.bruno}`, { name: 'Bruno' });
  });

  it('refuses editing a contact the user cannot see (5)', async () => {
    const carla = await as('carla');
    expect((await carla.patch(`/contacts/${c.ana}`, { name: 'x' })).statusCode).toBe(404);
  });

  it('a name set by a user is kept when WhatsApp sends a push name (10)', async () => {
    const ana = await as('ana');
    await ana.patch(`/contacts/${c.noName}`, { name: 'Cliente Fiel' });
    await ingestInbound(appDb.db, {
      agencyId: id.agency,
      companyId: id.x,
      numberId: id.nx,
      waMessageId: `CRM-${run}-1`,
      chatJid: '5511900000001@s.whatsapp.net',
      fromMe: false,
      pushName: 'Apelido do WhatsApp',
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'text',
      text: 'oi',
    });
    const res = (await ana.get(`/contacts/${c.noName}`)).json();
    expect(res.name).toBe('Cliente Fiel');
    expect(res.conversations).toHaveLength(1);
    expect(res.conversations[0]).toMatchObject({
      number: { id: id.nx, label: 'Balcão' },
      status: 'waiting',
      preview: 'oi',
    });
  });

  it('activity lists the contact audit rows newest first (30)', async () => {
    const ana = await as('ana');
    const res = (await ana.get(`/contacts/${c.noName}/activity`)).json();
    expect(res.items[0]).toMatchObject({ action: 'contact.update', actorName: 'Ana' });
    expect((await ana.get(`/contacts/${c.noName}/activity?before=x`)).statusCode).toBe(400);
  });
});
