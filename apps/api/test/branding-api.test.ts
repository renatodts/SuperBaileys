import { randomBytes } from 'node:crypto';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { createS3, ensureBucket } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { MediaConverter } from '../src/ffmpeg.js';

// 06-white-label through the api: brand of a request, "Brand" settings, logo, domain and its pin.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const run = randomBytes(3).toString('hex');
// The bucket health.test.ts already uses: CI runners have disk for few buckets (ci.yml).
const bucket = 'superbaileys-test';
const s3 = createS3({
  endpoint: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:8333',
  region: 'us-east-1',
  accessKey: process.env.TEST_S3_ACCESS_KEY ?? 'examples3accesskey',
  secretKey: process.env.TEST_S3_SECRET_KEY ?? 'examples3secretkey',
});
const converter: MediaConverter = {
  toVoiceNote: async () => ({ data: Buffer.alloc(0), seconds: 0 }),
  toMp4: async () => ({ data: Buffer.alloc(0) }),
  toVideo: async () => ({ data: Buffer.alloc(0) }),
  toSticker: async () => ({ data: Buffer.alloc(0) }),
};
const email = (n: string) => `${n}-${run}@x.com`;
const PASSWORD = 'correct horse battery';
const CSRF = { 'x-sb-csrf': '1' };
const MAIN = 'app.example.com';
const SOL = `painel-${run}.sol.com.br`;
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let ip = 0;
const nextIp = () => `10.77.${Math.floor(++ip / 250)}.${ip % 250}`;
const id = { a: '', b: '', x: '', z: '' };

/** Company X's brand, which its admin Carla and the master Mario edit. */
const BASE = () => `/account/companies/${id.x}/branding`;

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100, 1)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

beforeAll(async () => {
  await ensureBucket(s3, bucket);
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'Sol', slug: `sol-${run}` },
        { name: 'Lua', slug: `lua-${run}` },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, z] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: b.id, name: 'Z' },
      ])
      .returning();
    if (!x || !z) throw new Error('seed');
    const us = await tx
      .insert(schema.users)
      .values(
        ['root', 'mario', 'carla', 'bea', 'duo'].map((n) => ({
          name: n,
          email: email(n),
          passwordHash: hash,
          isSuperAdmin: n === 'root',
        })),
      )
      .returning();
    const u = Object.fromEntries(us.map((r) => [r.name, r.id])) as Record<string, string>;
    await tx.insert(schema.agencyMembers).values([
      { agencyId: a.id, userId: u.mario as string },
      { agencyId: b.id, userId: u.bea as string },
      { agencyId: a.id, userId: u.duo as string },
      { agencyId: b.id, userId: u.duo as string },
    ]);
    await tx
      .insert(schema.companyMembers)
      .values({ agencyId: a.id, companyId: x.id, userId: u.carla as string, role: 'admin' });
    Object.assign(id, { a: a.id, b: b.id, x: x.id, z: z.id });
  });
  app = buildApp({
    checks: {},
    inbox: { db: appDb.db, ownerDb: owner.db, redis, media: { s3, bucket, converter } },
  });
});

afterAll(async () => {
  await app.close();
  const fails = await redis.keys(`auth:fail:*${run}*`);
  if (fails.length) await redis.del(...fails);
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const cookieOf = (res: { headers: Record<string, unknown> }) =>
  String(res.headers['set-cookie']).split(';')[0] as string;

function as(cookie?: string, host = MAIN) {
  const headers = (extra = {}) => ({
    ...(cookie ? { cookie } : {}),
    ...CSRF,
    'x-forwarded-host': host,
    ...extra,
  });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: headers() }),
    send: (
      method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
      url: string,
      payload?: unknown,
      extra: Record<string, string> = {},
    ) =>
      app.inject({
        method,
        url,
        headers: headers({ 'x-forwarded-for': nextIp(), ...extra }),
        ...(payload !== undefined ? { payload } : {}),
      } as InjectOptions),
  };
}

async function login(name: string, host = MAIN) {
  const res = await as(undefined, host).send('POST', '/auth/login', {
    email: email(name),
    password: PASSWORD,
  });
  expect(res.statusCode, `${name} on ${host}`).toBe(200);
  return cookieOf(res);
}

const cookies: Record<string, string> = {};

describe('S1: name and colour (criteria 1-7)', () => {
  it('default brand with exactly six keys for no session on the main host (criterion 2)', async () => {
    const r = await as().get('/branding');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      agencyId: null,
      companyId: null,
      appName: 'SuperBaileys',
      color: '#12805c',
      logoUrl: null,
      pinned: false,
    });
  });

  it('a master saves name and colour; who works there sees them (criteria 1, 3)', async () => {
    cookies.mario = await login('mario');
    const r = await as(cookies.mario).send('PATCH', BASE(), {
      appName: ' Agência Sol ',
      color: '#0B5CAD',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      appName: 'Agência Sol',
      color: '#0b5cad',
      logoUrl: null,
      domain: null,
      inherited: { appName: 'SuperBaileys', color: '#12805c', logoUrl: null },
    });
    cookies.carla = await login('carla');
    const b = (await as(cookies.carla).get('/branding')).json();
    expect(b).toMatchObject({
      companyId: id.x,
      appName: 'Agência Sol',
      color: '#0b5cad',
      pinned: false,
    });
  });

  it('rejects low contrast and bad input (criteria 3, 4)', async () => {
    const low = await as(cookies.mario).send('PATCH', BASE(), { color: '#ffcc00' });
    expect([low.statusCode, low.json()]).toEqual([422, { error: 'low_contrast' }]);
    const bad = await as(cookies.mario).send('PATCH', BASE(), { color: 'red' });
    expect(bad.statusCode).toBe(400);
    const extra = await as(cookies.mario).send('PATCH', BASE(), { domain: 'x.com' });
    expect(extra.statusCode).toBe(400);
  });

  it('another agency gets 404, no session 401 (criteria 6, 7)', async () => {
    cookies.bea = await login('bea');
    expect((await as(cookies.bea).get(BASE())).statusCode).toBe(404);
    expect((await as(cookies.bea).send('PATCH', BASE(), { appName: 'X' })).statusCode).toBe(404);
    expect((await as().get(BASE())).statusCode).toBe(401);
    expect((await as(cookies.bea).get('/branding')).json().appName).toBe('SuperBaileys');
  });
  it('only the super-admin edits the default, which shows where nothing is set (118)', async () => {
    cookies.root = await login('root');
    for (const c of [cookies.mario, cookies.carla]) {
      expect((await as(c).get('/admin/branding')).statusCode).toBe(403);
      expect((await as(c).send('PATCH', '/admin/branding', { appName: 'X' })).statusCode).toBe(403);
      expect((await as(c).send('PUT', '/admin/branding/logo', PNG)).statusCode).toBe(403);
    }
    const set = await as(cookies.root).send('PATCH', '/admin/branding', { appName: 'Casa' });
    expect(set.json()).toMatchObject({ appName: 'Casa', color: null });
    const logo = await as(cookies.root).send('PUT', '/admin/branding/logo', PNG, {
      'content-type': 'image/png',
    });
    const url = logo.json().logoUrl as string;
    expect(url).toMatch(/^\/api\/branding\/logo\/default\?v=[0-9a-f-]{36}$/);
    expect((await as().get(url.replace('/api', ''))).rawPayload.equals(PNG)).toBe(true);
    expect((await as().get('/branding')).json()).toMatchObject({ appName: 'Casa', logoUrl: url });
    expect(
      (await as(cookies.root).send('DELETE', '/admin/branding/logo')).json().logoUrl,
    ).toBeNull();
    expect((await as().get('/branding/logo/default')).statusCode).toBe(404);
    await as(cookies.root).send('PATCH', '/admin/branding', { appName: null });
  });
});

describe('S2: logo (criteria 9-12)', () => {
  let firstKey = '';
  it('stores a PNG and serves it with safe headers (criteria 9, 12)', async () => {
    const r = await as(cookies.mario).send('PUT', `${BASE()}/logo`, PNG, {
      'content-type': 'image/png',
    });
    expect(r.statusCode).toBe(200);
    const url = r.json().logoUrl as string;
    expect(url).toMatch(new RegExp(`^/api/branding/logo/company/${id.x}\\?v=[0-9a-f-]{36}$`));
    const got = await as().get(url.replace('/api', ''));
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toBe('sandbox');
    expect(got.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(got.rawPayload.equals(PNG)).toBe(true);
    firstKey = `branding/${id.a}/${id.x}/${url.split('v=')[1]}`;
  });

  it('a new logo replaces and deletes the old object (criterion 9)', async () => {
    const r = await as(cookies.mario).send('PUT', `${BASE()}/logo`, PNG, {
      'content-type': 'application/octet-stream',
    });
    expect(r.statusCode).toBe(200);
    const gone = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: firstKey })).then(
      () => 'present',
      () => 'deleted',
    );
    expect(gone).toBe('deleted');
  });

  it('refuses SVG, GIF and oversize, keeping the logo (criterion 10)', async () => {
    const before = (await as(cookies.mario).get(BASE())).json().logoUrl;
    const svg = await as(cookies.mario).send('PUT', `${BASE()}/logo`, SVG, {
      'content-type': 'image/png',
    });
    expect([svg.statusCode, svg.json()]).toEqual([415, { error: 'unsupported_image' }]);
    const gif = await as(cookies.mario).send('PUT', `${BASE()}/logo`, Buffer.from('GIF89a....'), {
      'content-type': 'image/gif',
    });
    expect(gif.statusCode).toBe(415);
    const edge = Buffer.concat([PNG, Buffer.alloc(512 * 1024 - PNG.length)]);
    const ok = await as(cookies.mario).send('PUT', `${BASE()}/logo`, edge, {
      'content-type': 'image/png',
    });
    expect(ok.statusCode).toBe(200);
    const big = await as(cookies.mario).send(
      'PUT',
      `${BASE()}/logo`,
      Buffer.concat([edge, Buffer.from([0])]),
      {
        'content-type': 'image/png',
      },
    );
    expect([big.statusCode, big.json()]).toEqual([413, { error: 'too_large' }]);
    expect(before).not.toBeNull();
  });

  it('another agency may not upload; removing the logo answers null and 404s the file (criteria 6, 11, 12)', async () => {
    const r = await as(cookies.bea).send('PUT', `${BASE()}/logo`, PNG, {
      'content-type': 'image/png',
    });
    expect(r.statusCode).toBe(404);
    const del = await as(cookies.mario).send('DELETE', `${BASE()}/logo`);
    expect([del.statusCode, del.json().logoUrl]).toEqual([200, null]);
    expect((await as().get(`/branding/logo/company/${id.x}`)).statusCode).toBe(404);
    expect((await as().get('/branding/logo/not-a-uuid')).statusCode).toBe(404);
  });
});

describe('the old domain of an agency (criteria 15-19; 118 criterion 10)', () => {
  it('waits for the super-admin to say whose it is', async () => {
    await owner.db
      .update(schema.agencies)
      .set({ domain: SOL, branding: { appName: 'Agência Sol' } })
      .where(eq(schema.agencies.id, id.a));
    const url = '/admin/domains/waiting';
    expect((await as(cookies.mario).get(url)).statusCode).toBe(403);
    const settle = (by: string | undefined, payload: object) => as(by).send('POST', url, payload);
    expect((await settle(cookies.mario, { domain: SOL, companyId: id.x })).statusCode).toBe(403);
    expect((await as(cookies.root).get(url)).json()).toEqual([
      { domain: SOL, name: 'Sol', workspaces: [{ id: id.x, name: 'X', domain: null }] },
    ]);
    expect((await settle(cookies.root, { domain: SOL })).statusCode).toBe(400);
    expect((await settle(cookies.root, { domain: SOL, companyId: id.z })).statusCode).toBe(404);
  });

  it('the domain shows the agency brand to a logged-out visitor (criterion 17)', async () => {
    const r = (await as(undefined, SOL).get('/branding')).json();
    expect(r).toMatchObject({ agencyId: id.a, appName: 'Agência Sol', pinned: true });
  });

  it('only the agency people log in there, landing in it (criterion 18)', async () => {
    cookies.duoSol = await login('duo', SOL);
    const me = (await as(cookies.duoSol, SOL).get('/me')).json();
    expect(me.activeAgencyId).toBe(id.a);
    for (const n of ['bea', 'root']) {
      const r = await as(undefined, SOL).send('POST', '/auth/login', {
        email: email(n),
        password: PASSWORD,
      });
      expect([r.statusCode, r.json()], n).toEqual([401, { error: 'invalid_credentials' }]);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
  });

  it('switching agency there is refused (criterion 19)', async () => {
    const r = await as(cookies.duoSol, SOL).send('POST', '/me/agency', { agencyId: id.b });
    expect(r.statusCode).toBe(404);
  });

  it('a session that loses the agency is logged out there, never moved (criterion 18a)', async () => {
    await withSystem(owner.db, (tx) =>
      tx.update(schema.agencies).set({ status: 'blocked' }).where(eq(schema.agencies.id, id.a)),
    );
    expect((await as(cookies.duoSol, SOL).get('/me')).statusCode).toBe(401);
    // the blocked agency still shows its brand (criterion 17), nobody logs in (18)
    expect((await as(undefined, SOL).get('/branding')).json().appName).toBe('Agência Sol');
    const r = await as(undefined, SOL).send('POST', '/auth/login', {
      email: email('mario'),
      password: PASSWORD,
    });
    expect(r.statusCode).toBe(401);
    await withSystem(owner.db, (tx) =>
      tx.update(schema.agencies).set({ status: 'active' }).where(eq(schema.agencies.id, id.a)),
    );
    expect((await as(cookies.duoSol, SOL).get('/me')).statusCode).toBe(200);
  });

  it('another agency invitation is not found on the domain (criterion 18b)', async () => {
    const inv = await as(cookies.root).send('POST', `/admin/agencies/${id.b}/invitations`, {
      email: email('newbie'),
    });
    expect(inv.statusCode).toBe(201);
    const token = inv.json().token as string;
    expect((await as(undefined, SOL).get(`/invitations/${token}`)).statusCode).toBe(404);
    const acc = await as(undefined, SOL).send('POST', `/invitations/${token}/accept`, {
      name: 'Newbie',
      password: PASSWORD,
    });
    expect(acc.statusCode).toBe(404);
    const [u] = await owner.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, email('newbie')));
    expect(u).toBeUndefined();
    // on the main host it works, with the default brand (criterion 23)
    const view = (await as().get(`/invitations/${token}`)).json();
    expect(view.brand).toMatchObject({ companyId: null, appName: 'SuperBaileys' });
  });

  it('the invitation view carries the brand of the company (criterion 23)', async () => {
    const inv = await as(cookies.mario).send('POST', '/account/invitations', {
      email: email('solnew'),
      role: 'agent',
      companyId: id.x,
    });
    const view = (await as().get(`/invitations/${inv.json().token}`)).json();
    expect(view.brand).toMatchObject({ companyId: id.x, color: '#0b5cad' });
  });

  it('given to a company it opens that one alone, and nothing waits', async () => {
    const r = await as(cookies.root).send('POST', '/admin/domains/waiting', {
      domain: SOL,
      companyId: id.x,
    });
    expect([r.statusCode, r.json()]).toEqual([200, []]);
    expect((await as(undefined, SOL).get('/branding')).json()).toMatchObject({
      companyId: id.x,
      pinned: true,
    });
    // who was in through the agency signs in once more
    expect((await as(cookies.duoSol, SOL).get('/me')).statusCode).toBe(401);
    expect(
      (
        await as(undefined, SOL).send('POST', '/auth/login', {
          email: email('carla'),
          password: PASSWORD,
        })
      ).statusCode,
    ).toBe(200);
  });
});
