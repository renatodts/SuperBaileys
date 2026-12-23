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
import { and, eq, sql } from 'drizzle-orm';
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

describe('S2: tags', () => {
  const tag = { vip: '', lead: '' };

  it('agents may not create, rename or delete tags (14)', async () => {
    const ana = await as('ana');
    expect(
      (await ana.post('/tags', { companyId: id.x, name: 'VIP', color: 'red' })).statusCode,
    ).toBe(403);
    const carla = await as('carla');
    // a company the caller is not in answers 404, not 403
    expect(
      (await carla.post('/tags', { companyId: id.x, name: 'VIP', color: 'red' })).statusCode,
    ).toBe(404);
  });

  it('an admin creates tags; same name ignoring case refused per company; colours limited (15, 20)', async () => {
    const bruno = await as('bruno');
    const res = await bruno.post('/tags', { companyId: id.x, name: ' VIP ', color: 'red' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: 'VIP', color: 'red', companyId: id.x, contacts: 0 });
    tag.vip = res.json().id;
    expect(
      (await bruno.post('/tags', { companyId: id.x, name: 'vip', color: 'blue' })).json(),
    ).toEqual({ error: 'tag_exists' });
    expect(
      (await bruno.post('/tags', { companyId: id.x, name: 'Lead', color: 'pink' })).statusCode,
    ).toBe(400);
    expect(
      (await bruno.post('/tags', { companyId: id.x, name: 'x'.repeat(41), color: 'red' }))
        .statusCode,
    ).toBe(400);
    tag.lead = (
      await bruno.post('/tags', { companyId: id.x, name: 'Lead quente', color: 'orange' })
    ).json().id;
    // the same name in another company is fine (master creates it there)
    const mara = await as('mara');
    expect(
      (await mara.post('/tags', { companyId: id.y, name: 'VIP', color: 'green' })).statusCode,
    ).toBe(201);
    const audits = await owner.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.targetId, tag.vip), eq(schema.auditLog.action, 'tag.create')));
    expect(audits).toHaveLength(1);
  });

  it('stops at 100 tags per company (15)', async () => {
    const mara = await as('mara');
    for (let i = 1; i < 100; i++) {
      const r = await mara.post('/tags', { companyId: id.y, name: `t${i}`, color: 'gray' });
      expect(r.statusCode).toBe(201);
    }
    const over = await mara.post('/tags', { companyId: id.y, name: 'um a mais', color: 'gray' });
    expect(over.statusCode).toBe(422);
    expect(over.json()).toMatchObject({ error: 'limit_reached', limit: 'tags' });
  });

  it('any member tags and untags; twice is a no-op; audited; realtime (18, 20)', async () => {
    const ana = await as('ana');
    events.length = 0;
    expect((await ana.put(`/contacts/${c.ana}/tags/${tag.vip}`)).statusCode).toBe(204);
    expect((await ana.put(`/contacts/${c.ana}/tags/${tag.vip}`)).statusCode).toBe(204);
    expect((await ana.put(`/contacts/${c.ana}/tags/${tag.lead}`)).statusCode).toBe(204);
    const detail = (await ana.get(`/contacts/${c.ana}`)).json();
    expect(detail.tags.map((t: { name: string }) => t.name)).toEqual(['Lead quente', 'VIP']);
    await waitFor(() => events.some((e) => e.contactId === c.ana));
    const adds = await owner.db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.targetId, c.ana), eq(schema.auditLog.action, 'contact.tag_add')),
      );
    expect(adds.map((a) => a.detail)).toEqual(
      expect.arrayContaining([{ tag: 'VIP' }, { tag: 'Lead quente' }]),
    );
    expect(adds).toHaveLength(2);
    expect((await ana.del(`/contacts/${c.ana}/tags/${tag.lead}`)).statusCode).toBe(204);
    expect((await ana.del(`/contacts/${c.ana}/tags/${tag.lead}`)).statusCode).toBe(204);
    const removes = await owner.db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.targetId, c.ana), eq(schema.auditLog.action, 'contact.tag_remove')),
      );
    expect(removes).toHaveLength(1);
  });

  it('a tag of another company cannot go on the contact (19)', async () => {
    const mara = await as('mara');
    const yTags = (await mara.get(`/tags?companyId=${id.y}`)).json();
    const yVip = yTags.find((t: { name: string }) => t.name === 'VIP').id;
    expect((await mara.put(`/contacts/${c.ana}/tags/${yVip}`)).statusCode).toBe(404);
    const carla = await as('carla');
    expect((await carla.put(`/contacts/${c.ana}/tags/${tag.vip}`)).statusCode).toBe(404);
  });

  it('filters the list by tag and lists tags with counts (15, 21)', async () => {
    const ana = await as('ana');
    const list = (await ana.get(`/contacts?tagId=${tag.vip}`)).json();
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ id: c.ana, tags: [{ name: 'VIP', color: 'red' }] });
    const tags = (await ana.get(`/tags?companyId=${id.x}`)).json();
    expect(tags.find((t: { id: string }) => t.id === tag.vip)).toMatchObject({ contacts: 1 });
    // Ana sees no tag of company Y
    expect(
      (await ana.get('/tags')).json().every((t: { companyId: string }) => t.companyId === id.x),
    ).toBe(true);
  });

  it('renames and recolours a tag; every contact shows it (16)', async () => {
    const bruno = await as('bruno');
    const res = await bruno.patch(`/tags/${tag.vip}`, { name: 'Cliente VIP', color: 'purple' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'Cliente VIP', color: 'purple' });
    expect((await bruno.patch(`/tags/${tag.vip}`, { name: 'lead QUENTE' })).json()).toEqual({
      error: 'tag_exists',
    });
    expect((await (await as('ana')).patch(`/tags/${tag.vip}`, { name: 'x' })).statusCode).toBe(403);
    const detail = (await bruno.get(`/contacts/${c.ana}`)).json();
    expect(detail.tags).toEqual([{ id: tag.vip, name: 'Cliente VIP', color: 'purple' }]);
  });

  it('deleting a tag removes its links and keeps the contacts (17)', async () => {
    expect((await (await as('ana')).del(`/tags/${tag.vip}`)).statusCode).toBe(403);
    const bruno = await as('bruno');
    expect((await bruno.del(`/tags/${tag.vip}`)).statusCode).toBe(204);
    const detail = (await bruno.get(`/contacts/${c.ana}`)).json();
    expect(detail.tags).toEqual([]);
    expect(detail.name).toBe('ana');
    const links = await owner.db
      .select()
      .from(schema.contactTags)
      .where(eq(schema.contactTags.tagId, tag.vip));
    expect(links).toHaveLength(0);
    expect((await bruno.del(`/tags/${tag.vip}`)).statusCode).toBe(404);
  });
});

describe('S3: custom fields', () => {
  const f = { cpf: '', plano: '', nasc: '', valor: '', extra: '' };

  it('admins create fields; agents get 403; keys unique per company; key format (22)', async () => {
    const ana = await as('ana');
    expect(
      (
        await ana.post('/custom-fields', {
          companyId: id.x,
          key: 'cpf',
          label: 'CPF',
          type: 'text',
        })
      ).statusCode,
    ).toBe(403);
    const bruno = await as('bruno');
    const cpf = await bruno.post('/custom-fields', {
      companyId: id.x,
      key: 'cpf',
      label: 'CPF',
      type: 'text',
    });
    expect(cpf.statusCode).toBe(201);
    expect(cpf.json()).toMatchObject({ key: 'cpf', label: 'CPF', type: 'text', position: 0 });
    f.cpf = cpf.json().id;
    expect(
      (
        await bruno.post('/custom-fields', {
          companyId: id.x,
          key: 'cpf',
          label: 'Outro',
          type: 'text',
        })
      ).json(),
    ).toEqual({ error: 'field_exists' });
    expect(
      (
        await bruno.post('/custom-fields', {
          companyId: id.x,
          key: '1cpf',
          label: 'X',
          type: 'text',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await bruno.post('/custom-fields', {
          companyId: id.x,
          key: 'plano',
          label: 'Plano',
          type: 'select',
          options: ['Ouro', 'ouro'],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await bruno.post('/custom-fields', {
          companyId: id.x,
          key: 'plano',
          label: 'Plano',
          type: 'select',
        })
      ).statusCode,
    ).toBe(400);
    const plano = await bruno.post('/custom-fields', {
      companyId: id.x,
      key: 'plano',
      label: 'Plano',
      type: 'select',
      options: ['Ouro', 'Prata', 'Bronze'],
    });
    expect(plano.json()).toMatchObject({ position: 1, options: ['Ouro', 'Prata', 'Bronze'] });
    f.plano = plano.json().id;
    f.nasc = (
      await bruno.post('/custom-fields', {
        companyId: id.x,
        key: 'data_de_nascimento',
        label: 'Data de nascimento',
        type: 'date',
      })
    ).json().id;
    f.valor = (
      await bruno.post('/custom-fields', {
        companyId: id.x,
        key: 'valor',
        label: 'Valor',
        type: 'number',
      })
    ).json().id;
    expect(
      (
        await bruno.post('/custom-fields', {
          companyId: id.x,
          key: 'n',
          label: 'N',
          type: 'number',
          options: ['a'],
        })
      ).statusCode,
    ).toBe(400);
  });

  it('stops at 50 fields per company (22)', async () => {
    const mara = await as('mara');
    for (let i = 0; i < 50; i++) {
      const r = await mara.post('/custom-fields', {
        companyId: id.y,
        key: `f${i}`,
        label: `F${i}`,
        type: 'text',
      });
      expect(r.statusCode).toBe(201);
    }
    const over = await mara.post('/custom-fields', {
      companyId: id.y,
      key: 'mais',
      label: 'Mais',
      type: 'text',
    });
    expect(over.statusCode).toBe(422);
    expect(over.json()).toMatchObject({ error: 'limit_reached', limit: 'fields' });
  });

  it('any member saves values validated by type (26, 27a)', async () => {
    const ana = await as('ana');
    const ok = await ana.patch(`/contacts/${c.ana}`, {
      fields: {
        cpf: ' 123.456.789-00 ',
        plano: 'Ouro',
        data_de_nascimento: '1990-05-17',
        valor: '1234,5',
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().fields).toEqual({
      cpf: '123.456.789-00',
      plano: 'Ouro',
      data_de_nascimento: '1990-05-17',
      valor: 1234.5,
    });
    expect(ok.json().definitions.map((d: { key: string }) => d.key)).toEqual([
      'cpf',
      'plano',
      'data_de_nascimento',
      'valor',
    ]);
    const bad = async (fields: Record<string, unknown>) => {
      const r = await ana.patch(`/contacts/${c.ana}`, { fields });
      return { status: r.statusCode, body: r.json() };
    };
    expect(await bad({ valor: '1.234,5' })).toEqual({
      status: 422,
      body: { error: 'invalid_field', key: 'valor', label: 'Valor' },
    });
    expect((await bad({ data_de_nascimento: '2026-02-30' })).status).toBe(422);
    expect((await bad({ plano: 'Diamante' })).status).toBe(422);
    expect((await bad({ cpf: 'x'.repeat(501) })).status).toBe(422);
    expect((await bad({ nada: 'x' })).body).toEqual({ error: 'invalid_field', key: 'nada' });
    // a refused value writes nothing, also the valid key sent with it
    expect((await bad({ cpf: '999', valor: 'abc' })).status).toBe(422);
    expect((await ana.get(`/contacts/${c.ana}`)).json().fields.cpf).toBe('123.456.789-00');
    expect(
      (await ana.patch(`/contacts/${c.ana}`, { fields: { valor: 10 } })).json().fields.valor,
    ).toBe(10);
    expect(
      (await ana.patch(`/contacts/${c.ana}`, { fields: { valor: '-3.25' } })).json().fields.valor,
    ).toBe(-3.25);
    // empty removes
    expect(
      (await ana.patch(`/contacts/${c.ana}`, { fields: { valor: '' } })).json().fields,
    ).not.toHaveProperty('valor');
    // audit: label, from, to; only the keys that changed; nothing for an unchanged save
    const before = await owner.db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.targetId, c.ana), eq(schema.auditLog.action, 'contact.update')),
      );
    await ana.patch(`/contacts/${c.ana}`, { fields: { plano: 'Prata', cpf: '123.456.789-00' } });
    await ana.patch(`/contacts/${c.ana}`, { fields: { plano: 'Prata' } });
    const after = await owner.db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.targetId, c.ana), eq(schema.auditLog.action, 'contact.update')),
      );
    expect(after.length - before.length).toBe(1);
    const last = after.sort((a, b) => +b.createdAt - +a.createdAt)[0];
    expect(last?.detail).toEqual({ changes: [{ field: 'Plano', from: 'Ouro', to: 'Prata' }] });
    // long values are cut at 200 in the audit row (approval condition 2a)
    await ana.patch(`/contacts/${c.ana}`, { fields: { cpf: 'y'.repeat(300) } });
    const long = (
      await owner.db
        .select()
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.targetId, c.ana), eq(schema.auditLog.action, 'contact.update')),
        )
    ).sort((a, b) => +b.createdAt - +a.createdAt)[0];
    const ch = (long?.detail as { changes: { from: string; to: string }[] } | undefined)
      ?.changes[0];
    expect(ch?.from).toBe('123.456.789-00');
    expect(ch?.to).toHaveLength(200);
  });

  it('label, options and order change; key and type do not; agents get 403 (23, 24)', async () => {
    const bruno = await as('bruno');
    expect((await bruno.patch(`/custom-fields/${f.plano}`, { key: 'x' })).statusCode).toBe(400);
    expect((await bruno.patch(`/custom-fields/${f.plano}`, { type: 'text' })).statusCode).toBe(400);
    const ana = await as('ana');
    const denied = await ana.patch(`/custom-fields/${f.plano}`, { label: 'Nope' });
    expect(denied.statusCode).toBe(403);
    // removing an option a contact holds keeps the stored value
    const res = await bruno.patch(`/custom-fields/${f.plano}`, {
      label: 'Plano contratado',
      options: ['Ouro', 'Bronze'],
    });
    expect(res.json()).toMatchObject({ label: 'Plano contratado', options: ['Ouro', 'Bronze'] });
    expect((await ana.get(`/contacts/${c.ana}`)).json().fields.plano).toBe('Prata');
    const moved = await bruno.patch(`/custom-fields/${f.valor}`, { move: 'up' });
    expect(moved.statusCode).toBe(200);
    const keys = (await bruno.get(`/custom-fields?companyId=${id.x}`))
      .json()
      .map((d: { key: string }) => d.key);
    expect(keys).toEqual(['cpf', 'plano', 'valor', 'data_de_nascimento']);
    // moving the first one up changes nothing
    expect((await bruno.patch(`/custom-fields/${f.cpf}`, { move: 'up' })).statusCode).toBe(200);
    expect(
      (await bruno.get(`/custom-fields?companyId=${id.x}`))
        .json()
        .map((d: { key: string }) => d.key),
    ).toEqual(['cpf', 'plano', 'valor', 'data_de_nascimento']);
  });

  it('places a field after another by id; stale, invalid and forbidden moves change nothing (41-base-components 10)', async () => {
    const bruno = await as('bruno');
    const keys = async () =>
      (await bruno.get(`/custom-fields?companyId=${id.x}`))
        .json()
        .map((d: { key: string }) => d.key);
    expect(await keys()).toEqual(['cpf', 'plano', 'valor', 'data_de_nascimento']);
    expect((await bruno.patch(`/custom-fields/${f.nasc}`, { after: null })).statusCode).toBe(200);
    expect(await keys()).toEqual(['data_de_nascimento', 'cpf', 'plano', 'valor']);
    expect((await bruno.patch(`/custom-fields/${f.cpf}`, { after: f.valor })).statusCode).toBe(200);
    expect(await keys()).toEqual(['data_de_nascimento', 'plano', 'valor', 'cpf']);
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.targetId, f.cpf),
            eq(schema.auditLog.action, 'custom_field.update'),
          ),
        ),
    );
    expect(rows.map((r) => r.detail)).toContainEqual({ key: 'cpf', after: 'valor' });
    for (const body of [{ after: f.cpf }, { after: 'x' }, { after: null, move: 'up' }]) {
      expect((await bruno.patch(`/custom-fields/${f.cpf}`, body)).statusCode).toBe(400);
    }
    // a field of another company is not a sibling: 409, order unchanged
    const other = await withSystem(owner.db, async (tx) => {
      const [row] = await tx
        .insert(schema.customFields)
        .values({
          agencyId: id.agency,
          companyId: id.y,
          key: 'outra_ordem',
          label: 'Outra',
          type: 'text',
        })
        .returning();
      return row?.id ?? '';
    });
    const stale = await bruno.patch(`/custom-fields/${f.cpf}`, { after: other });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'order_changed' });
    expect(
      (await (await as('ana')).patch(`/custom-fields/${f.cpf}`, { after: null })).statusCode,
    ).toBe(403);
    expect(await keys()).toEqual(['data_de_nascimento', 'plano', 'valor', 'cpf']);
    // restore the order the next tests expect
    await bruno.patch(`/custom-fields/${f.cpf}`, { after: null });
    await bruno.patch(`/custom-fields/${f.nasc}`, { after: f.valor });
    expect(await keys()).toEqual(['cpf', 'plano', 'valor', 'data_de_nascimento']);
  });

  it('deleting a field removes its values from every contact; agents get 403 (25)', async () => {
    const ana = await as('ana');
    await ana.patch(`/contacts/${c.bruno}`, { fields: { data_de_nascimento: '2000-01-01' } });
    expect((await ana.del(`/custom-fields/${f.nasc}`)).statusCode).toBe(403);
    const bruno = await as('bruno');
    const list = (await bruno.get(`/custom-fields?companyId=${id.x}`)).json();
    // Ana and Bruno hold a birth date
    expect(list.find((d: { id: string }) => d.id === f.nasc).contacts).toBe(2);
    expect((await bruno.del(`/custom-fields/${f.nasc}`)).statusCode).toBe(204);
    const rows = await owner.db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.companyId, id.x));
    expect(rows.some((r) => 'data_de_nascimento' in (r.customFields as object))).toBe(false);
    const del = await owner.db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.targetId, f.nasc),
          eq(schema.auditLog.action, 'custom_field.delete'),
        ),
      );
    expect(del[0]?.detail).toMatchObject({ key: 'data_de_nascimento', contacts: 2 });
  });
});

describe('S5: CSV import, new and deleted contacts', () => {
  const contactsOfX = () =>
    owner.db.select().from(schema.contacts).where(eq(schema.contacts.companyId, id.x));
  const auditOf = (action: string) =>
    owner.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));
  const importUrl = (companyId: string, dry: boolean) =>
    `/contacts/import?companyId=${companyId}${dry ? '&dryRun=1' : ''}&fileName=clientes.csv`;
  // Windows-1252, `;`-separated, as Excel saves it (criterion 41).
  const csv = Buffer.from(
    [
      'Nome;Telefone;plano;Etiquetas;Cidade',
      'João Novo;(11) 91111-0001;Ouro;VIP|Cliente novo;SP',
      'Outro nome;11 98765-4321;Bronze;;RJ',
      ';(11) 90000-0001;;;',
      'Repetido;11 91111-0001;;;',
      'Ruim;12345;;;',
      'Plano ruim;(11) 91111-0002;Diamante;;',
      'Wilson CSV;11 98765-4000;;cliente NOVO;',
      '"Silva; Bia";(021) 99999-0003;;;',
      'Nome Dado;11 93333-0001;;;',
    ].join('\r\n'),
    'latin1',
  );
  let wilson = '';
  let nameless = '';

  beforeAll(async () => {
    const [w] = await owner.db
      .insert(schema.contacts)
      .values({
        agencyId: id.agency,
        companyId: id.x,
        name: 'Wilson',
        jid: '551187654000@s.whatsapp.net',
      })
      .returning();
    wilson = w?.id ?? '';
    const [n] = await owner.db
      .insert(schema.contacts)
      .values({ agencyId: id.agency, companyId: id.x, phone: '5511933330001' })
      .returning();
    nameless = n?.id ?? '';
  });

  it('agents never import (32)', async () => {
    const ana = await as('ana');
    expect((await ana.raw(importUrl(id.x, true), csv)).statusCode).toBe(403);
  });

  it('the dry run reports and writes nothing; the real run gives the same counts (32-39, 42)', async () => {
    const bruno = await as('bruno');
    const beforeRows = await contactsOfX();
    const before = beforeRows.length;
    const noNameBefore = beforeRows.find((r) => r.id === c.noName)?.name;
    events.length = 0;
    const dry = await bruno.raw(importUrl(id.x, true), csv);
    expect(dry.statusCode).toBe(200);
    const report = dry.json();
    expect(report).toMatchObject({
      rows: 9,
      created: 2,
      updated: 4,
      skippedCount: 3,
      unknownColumns: ['Cidade'],
      newTags: ['VIP', 'Cliente novo'],
      company: { id: id.x, name: 'Padaria' },
    });
    expect(report.skipped).toEqual([
      { line: 5, reason: 'telefone repetido (linha 2)', code: 'repeated', first: 2 },
      { line: 6, reason: 'telefone inválido', code: 'phone' },
      {
        line: 7,
        reason: 'valor inválido em Plano contratado',
        code: 'field',
        field: 'Plano contratado',
      },
    ]);
    expect((await contactsOfX()).length).toBe(before);
    expect(await auditOf('contacts.import')).toHaveLength(0);

    const real = await bruno.raw(importUrl(id.x, false), csv);
    expect(real.statusCode).toBe(200);
    expect(real.json()).toEqual(report);
    const rows = await contactsOfX();
    expect(rows.length).toBe(before + 2);
    const byPhone = (p: string) => rows.find((r) => r.phone === p);
    expect(byPhone('5511911110001')).toMatchObject({
      name: 'João Novo',
      jid: null,
      customFields: { plano: 'Ouro' },
    });
    expect(byPhone('5521999990003')?.name).toBe('Silva; Bia');
    // an existing name stays, the field is set (36); an empty cell changes nothing
    expect(rows.find((r) => r.id === c.alvaro)).toMatchObject({
      name: 'álvaro Silva Souza',
      customFields: expect.objectContaining({ plano: 'Bronze' }),
    });
    expect(rows.find((r) => r.id === c.noName)?.name).toBe(noNameBefore);
    expect(rows.find((r) => r.id === nameless)?.name).toBe('Nome Dado');
    // matched by the jid's digits under the other 9-digit form (34)
    expect(rows.find((r) => r.id === wilson)?.name).toBe('Wilson');

    const tags = await owner.db.select().from(schema.tags).where(eq(schema.tags.companyId, id.x));
    expect(tags.find((t) => t.name === 'Cliente novo')?.color).toBe('gray');
    const links = await owner.db
      .select()
      .from(schema.contactTags)
      .where(eq(schema.contactTags.contactId, wilson));
    expect(links).toHaveLength(1);

    const [summary] = await auditOf('contacts.import');
    expect(summary?.detail).toEqual({
      fileName: 'clientes.csv',
      rows: 9,
      created: 2,
      updated: 4,
      skipped: 3,
      newTags: 2,
    });
    expect(JSON.stringify(summary?.detail)).not.toContain('João');
    const perContact = await auditOf('contact.import');
    expect(perContact).toHaveLength(6);
    expect(perContact.filter((a) => (a.detail as { created: boolean }).created)).toHaveLength(2);
    await waitFor(() => events.length > 0);
    expect(events).toEqual([{ agencyId: id.agency, companyId: id.x, kind: 'contact' }]);
  });

  it('answers 413, 422 and 400 for files it cannot take (41)', async () => {
    const bruno = await as('bruno');
    const big = await bruno.raw(importUrl(id.x, true), Buffer.alloc(5 * 1024 * 1024 + 1, 'a'));
    expect(big.statusCode).toBe(413);
    expect(big.json()).toMatchObject({ error: 'too_large' });
    const many = `telefone\n${'11911110009\n'.repeat(10_001)}`;
    const tooMany = await bruno.raw(importUrl(id.x, true), many);
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.json()).toMatchObject({ error: 'too_many_rows' });
    const noPhone = await bruno.raw(importUrl(id.x, true), 'nome;cidade\nAna;SP\n');
    expect(noPhone.statusCode).toBe(400);
    expect(noPhone.json()).toMatchObject({ error: 'invalid_csv', reason: 'no_phone_column' });
    const empty = await bruno.raw(importUrl(id.x, true), 'nome;telefone\n');
    expect(empty.json()).toMatchObject({ error: 'invalid_csv', reason: 'empty' });
  });

  it('refuses before writing when new tags would pass 100 (38)', async () => {
    const mara = await as('mara');
    const res = await mara.raw(
      importUrl(id.y, false),
      'nome,telefone,tags\nNova,11911110050,nova\n',
    );
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: 'limit_reached', limit: 'tags' });
    const rows = await owner.db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.phone, '5511911110050'));
    expect(rows).toHaveLength(0);
  });

  it('a failed import writes nothing, no audit and no event (39, approval condition 4)', async () => {
    const bruno = await as('bruno');
    const file = 'nome,telefone\nFalha,11911110060\n';
    const imports = (await auditOf('contacts.import')).length;
    await owner.db.execute(sql`revoke insert on audit_log from superbaileys_app`);
    events.length = 0;
    try {
      const res = await bruno.raw(importUrl(id.x, false), file);
      expect(res.statusCode).toBe(500);
      // the error that reaches the log names no cell (42a)
      expect(res.body).not.toContain('Falha');
    } finally {
      await owner.db.execute(sql`grant insert on audit_log to superbaileys_app`);
    }
    const rows = await owner.db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.phone, '5511911110060'));
    expect(rows).toHaveLength(0);
    expect(await auditOf('contacts.import')).toHaveLength(imports);
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toHaveLength(0);
  });

  it('"Novo contato": any member, dedupe in the company only, audited (43, 43a, 44)', async () => {
    const ana = await as('ana');
    events.length = 0;
    const res = await ana.post('/contacts', {
      companyId: id.x,
      name: ' Carla Nova ',
      phone: '(11) 92222-0001',
    });
    expect(res.statusCode).toBe(201);
    const newId = res.json().id;
    const [row] = await owner.db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.id, newId));
    expect(row).toMatchObject({ name: 'Carla Nova', phone: '5511922220001', jid: null });
    expect((await auditOf('contact.create')).some((a) => a.targetId === newId)).toBe(true);
    await waitFor(() => events.length > 0);
    expect(events[0]).toMatchObject({ kind: 'contact', contactId: newId });
    // the other 9-digit form of a WhatsApp contact
    const dup = await ana.post('/contacts', { companyId: id.x, name: 'W', phone: '11 98765-4000' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'contact_exists', contactId: wilson });
    expect(
      (await ana.post('/contacts', { companyId: id.x, name: 'X', phone: '123' })).statusCode,
    ).toBe(422);
    // Carla (agent of Y) may create in Y the same phone a contact of X holds
    const carla = await as('carla');
    const inY = await carla.post('/contacts', {
      companyId: id.y,
      name: 'Outra',
      phone: '(11) 92222-0001',
    });
    expect(inY.statusCode).toBe(201);
    expect(
      (await carla.post('/contacts', { companyId: id.x, name: 'X', phone: '11922220002' }))
        .statusCode,
    ).toBe(404);
  });

  it('"Excluir contato" only for admins and contacts with no WhatsApp history (50, 51)', async () => {
    const ana = await as('ana');
    const created = (
      await ana.post('/contacts', { companyId: id.x, name: 'Apagar', phone: '11922220003' })
    ).json().id;
    expect((await ana.get(`/contacts/${created}`)).json().canDelete).toBe(false);
    expect((await ana.del(`/contacts/${created}`)).statusCode).toBe(403);
    const bruno = await as('bruno');
    expect((await bruno.get(`/contacts/${created}`)).json().canDelete).toBe(true);
    expect((await bruno.get(`/contacts/${c.ana}`)).json().canDelete).toBe(false);
    const ok = await bruno.del(`/contacts/${created}`);
    expect(ok.statusCode).toBe(204);
    const [del] = (await auditOf('contact.delete')).filter((a) => a.targetId === created);
    // without who it was (93-privacy criterion 9)
    expect(del?.detail).toEqual({ erased: true });
    expect((await bruno.del(`/contacts/${c.ana}`)).statusCode).toBe(409);
    expect((await bruno.del(`/contacts/${c.lidOnly}`)).json()).toMatchObject({
      error: 'contact_has_history',
    });
  });

  it('an edit saved while an import runs stays (review finding 1)', async () => {
    const bruno = await as('bruno');
    const [target] = await owner.db
      .insert(schema.contacts)
      .values({ agencyId: id.agency, companyId: id.x, phone: '5511944440001' })
      .returning();
    const cid = target?.id ?? '';
    let pending: Promise<{ statusCode: number }> | undefined;
    await owner.db.transaction(async (tx) => {
      // An attendant's save holds the row; the import must wait for it and then keep it.
      await tx
        .update(schema.contacts)
        .set({ name: 'Maria Digitada', customFields: { cpf: '123.456.789-00' } })
        .where(eq(schema.contacts.id, cid));
      pending = bruno.raw(
        importUrl(id.x, false),
        'nome,telefone,plano\nImportado,11944440001,Ouro\n',
      );
      await new Promise((r) => setTimeout(r, 300));
    });
    expect((await pending)?.statusCode).toBe(200);
    const [row] = await owner.db.select().from(schema.contacts).where(eq(schema.contacts.id, cid));
    expect(row).toMatchObject({
      name: 'Maria Digitada',
      customFields: { cpf: '123.456.789-00', plano: 'Ouro' },
    });
  });

  it('a NUL character never reaches the database (review finding 3)', async () => {
    const bruno = await as('bruno');
    const res = await bruno.patch(`/contacts/${c.alvaro}`, { fields: { cpf: 'CPF-1\u0000' } });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: 'invalid_field', key: 'cpf' });
    expect((await bruno.patch(`/contacts/${c.alvaro}`, { name: 'A\u0000B' })).statusCode).toBe(400);
    const imp = await bruno.raw(
      importUrl(id.x, false),
      'nome,telefone\nNul\u0000o,11944440002\nOutra,11944440003\n',
    );
    expect(imp.statusCode).toBe(200);
    expect(imp.json()).toMatchObject({ created: 2, skippedCount: 0 });
    const rows = await owner.db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.phone, '5511944440002'));
    expect(rows[0]?.name).toBe('Nulo');
  });
});

describe('merging contacts (60-contact-merge)', () => {
  const add = async (row: Partial<typeof schema.contacts.$inferInsert>) => {
    const [r] = await owner.db
      .insert(schema.contacts)
      .values({ agencyId: id.agency, companyId: id.x, ...row })
      .returning();
    return (r as { id: string }).id;
  };

  it('lists, compares and joins; the old id says where it went; events after the commit', async () => {
    const [ana, bruno] = [await as('ana'), await as('bruno')];
    const a = await add({ name: 'Lia Prado', lid: '777001@lid' });
    const b = await add({ name: 'lia prado', phone: '5511977770001' });
    const url = `/contacts/duplicates?companyId=${id.x}`;
    expect((await ana.get(url)).statusCode).toBe(403);
    expect((await bruno.get('/contacts/duplicates')).statusCode).toBe(400);
    const { items } = (await bruno.get(url)).json();
    expect(
      items.some(
        (p: { a: { id: string }; b: { id: string }; reason: string }) =>
          p.reason === 'name' && [p.a.id, p.b.id].sort().join() === [a, b].sort().join(),
      ),
    ).toBe(true);
    expect((await ana.get(`/contacts/${a}/merge/${b}`)).statusCode).toBe(403);
    const shown = (await bruno.get(`/contacts/${a}/merge/${b}`)).json();
    expect(shown).toMatchObject({ refusal: null, lost: [{ field: 'Nome', value: 'lia prado' }] });
    const body = { otherId: b, version: shown.version };
    expect((await ana.post(`/contacts/${a}/merge`, body)).statusCode).toBe(403);
    const stale = await bruno.post(`/contacts/${a}/merge`, { ...body, version: 'old' });
    expect([stale.statusCode, stale.json().error]).toEqual([409, 'contact_changed']);
    events.length = 0;
    const done = await bruno.post(`/contacts/${a}/merge`, body);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ id: a, phone: '5511977770001' });
    await waitFor(() => events.length > 1);
    expect(events.map((e) => e.contactId).sort()).toEqual([a, b].sort());
    const old = await ana.get(`/contacts/${b}`);
    expect([old.statusCode, old.json().movedTo]).toEqual([404, a]);
    const carla = await (await as('carla')).get(`/contacts/${b}`);
    expect(carla.json()).toEqual({ error: 'not_found' });
  });

  it('takes a pair off the list', async () => {
    const bruno = await as('bruno');
    const a = await add({ name: 'Um', phone: '5511977770002' });
    const b = await add({ name: 'Dois', phone: '551177770002' });
    expect(
      (await (await as('ana')).post('/contacts/duplicates/dismiss', { a, b })).statusCode,
    ).toBe(403);
    expect((await bruno.post('/contacts/duplicates/dismiss', { a, b })).statusCode).toBe(204);
    const list = (await bruno.get(`/contacts/duplicates?companyId=${id.x}`)).body;
    expect(list).not.toContain(a);
  });

  it('a member corrects a phone (17-19)', async () => {
    const ana = await as('ana');
    const a = await add({ name: 'Tel', phone: '5511977770003' });
    const ok = await ana.patch(`/contacts/${a}`, { phone: '(11) 97777-0004' });
    expect(ok.json().phone).toBe('5511977770004');
    const taken = await ana.patch(`/contacts/${a}`, { phone: '11900000002' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toEqual({ error: 'contact_exists', contactId: c.ana });
    const fixed = await ana.patch(`/contacts/${c.ana}`, { phone: '11977770005' });
    expect([fixed.statusCode, fixed.json().error]).toEqual([409, 'phone_of_whatsapp']);
    expect((await ana.patch(`/contacts/${a}`, { phone: 'x' })).statusCode).toBe(422);
  });
});

describe('64-tag-suggestions through the api', () => {
  const link = async (suggestionId: string, contactId: string) =>
    withSystem(owner.db, (tx) =>
      tx.insert(schema.tagSuggestionContacts).values({
        agencyId: id.agency,
        companyId: id.x,
        suggestionId,
        contactId,
      }),
    );
  async function suggested(name: string, contactId = c.bruno) {
    const [row] = await withSystem(owner.db, (tx) =>
      tx
        .insert(schema.tagSuggestions)
        .values({ agencyId: id.agency, companyId: id.x, name, nameKey: name.toLowerCase() })
        .returning(),
    );
    await link(row?.id as string, contactId);
    return row?.id as string;
  }
  const list = `/tag-suggestions?companyId=`;

  it('is for admins of the company, and so is the filter of the list and the export (8)', async () => {
    const [ana, bruno, carla] = [await as('ana'), await as('bruno'), await as('carla')];
    const s = await suggested('Atacado');
    expect((await app.inject({ method: 'GET', url: list + id.x })).statusCode).toBe(401);
    expect((await ana.get(list + id.x)).statusCode).toBe(403);
    expect((await carla.get(list + id.x)).statusCode).toBe(404);
    expect((await bruno.get('/tag-suggestions')).statusCode).toBe(400);
    expect((await bruno.get(list + id.x)).json()).toEqual({
      names: [{ id: s, name: 'Atacado', contacts: 1 }],
      full: false,
      pairs: [],
    });
    const filter = `/contacts?suggestionId=${s}`;
    expect((await ana.get(filter)).statusCode).toBe(403);
    expect((await carla.get(filter)).statusCode).toBe(404);
    const found = (await bruno.get(filter)).json();
    expect(found.items.map((i: { id: string }) => i.id)).toEqual([c.bruno]);
    const csv = { companyId: id.x, suggestionId: s };
    expect((await ana.post('/contacts/export', csv)).statusCode).toBe(403);
    const file = await bruno.post('/contacts/export', csv);
    expect(file.statusCode).toBe(200);
    expect(file.body.trim().split('\n')).toHaveLength(2);
    for (const path of ['apply', 'dismiss']) {
      expect((await ana.post(`/tag-suggestions/${s}/${path}`)).statusCode).toBe(403);
      expect((await carla.post(`/tag-suggestions/${s}/${path}`)).statusCode).toBe(404);
    }
  });

  it('applies and discards, with one event each and 404 the second time (9, 10)', async () => {
    const bruno = await as('bruno');
    const s = await suggested('Revenda');
    events.length = 0;
    const bad = await bruno.post(`/tag-suggestions/${s}/apply`, { name: 'x'.repeat(41) });
    expect(bad.statusCode).toBe(400);
    const done = await bruno.post(`/tag-suggestions/${s}/apply`, {
      name: 'Revendas',
      color: 'red',
    });
    expect(done.json()).toMatchObject({ name: 'Revendas', contacts: 1 });
    await waitFor(() => events.length > 0);
    expect(events).toMatchObject([{ kind: 'contact', companyId: id.x }]);
    expect((await bruno.post(`/tag-suggestions/${s}/apply`)).statusCode).toBe(404);
    expect((await bruno.get(`/contacts?suggestionId=${s}`)).statusCode).toBe(404);
    const other = await suggested('Varejo');
    expect((await bruno.post(`/tag-suggestions/${other}/dismiss`)).statusCode).toBe(204);
    expect((await bruno.post(`/tag-suggestions/${other}/dismiss`)).statusCode).toBe(404);
  });

  it('joins and keeps apart; a flow saved with the tag that went is refused (12-14)', async () => {
    const [ana, bruno] = [await as('ana'), await as('bruno')];
    const make = async (name: string) =>
      (await bruno.post('/tags', { companyId: id.x, name, color: 'blue' })).json().id as string;
    const pair = async (one: string, two: string) => {
      const [tagA, tagB] = [one, two].sort();
      const [row] = await withSystem(owner.db, (tx) =>
        tx
          .insert(schema.tagMergeSuggestions)
          .values({
            agencyId: id.agency,
            companyId: id.x,
            tagA: tagA as string,
            tagB: tagB as string,
            reason: 'words',
          })
          .returning(),
      );
      return row?.id as string;
    };
    const [keep, gone, far] = [await make('Fiel'), await make('Fiéis'), await make('Fiel antigo')];
    const flowOf = (tagId: string) => ({
      version: 2,
      start: 'marca',
      steps: { marca: { type: 'tag', tagId, next: 'fim' }, fim: { type: 'end' } },
    });
    const bot = (await bruno.post('/bot-agents', { companyId: id.x, name: 'Fluxo' })).json().id;
    const save = (tagId: string) => bruno.patch(`/bot-agents/${bot}`, { flow: flowOf(tagId) });
    expect((await save(gone)).statusCode).toBe(200);

    const p = await pair(keep, gone);
    expect((await ana.post(`/tag-merges/${p}/apply`, { keepId: keep })).statusCode).toBe(403);
    expect((await bruno.post(`/tag-merges/${p}/apply`)).statusCode).toBe(400);
    expect((await bruno.post(`/tag-merges/${p}/apply`, { keepId: far })).statusCode).toBe(400);
    const done = await bruno.post(`/tag-merges/${p}/apply`, { keepId: keep });
    expect(done.json()).toMatchObject({ tagId: keep, name: 'Fiel' });
    expect((await bruno.get(`/bot-agents/${bot}`)).body).toContain(keep);
    const stale = await save(gone);
    expect([stale.statusCode, stale.json()]).toMatchObject([
      422,
      { error: 'invalid_flow', problems: [{ code: 'missing_tag', stepId: 'marca' }] },
    ]);
    expect((await save(keep)).statusCode).toBe(200);

    const q = await pair(keep, far);
    expect((await ana.post(`/tag-merges/${q}/dismiss`)).statusCode).toBe(403);
    expect((await bruno.post(`/tag-merges/${q}/dismiss`)).statusCode).toBe(204);
    expect((await bruno.post(`/tag-merges/${q}/dismiss`)).statusCode).toBe(404);
  });
});
