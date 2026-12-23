import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { publishRealtime, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DomainNet } from '../src/domain-net.js';
import { RealtimeHub } from '../src/realtime.js';
import { THROTTLE } from '../src/session.js';

// 80-company-brand through the api: what a company's domain opens, and to whom.

const redis = new Redis(
  process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379',
  { maxRetriesPerRequest: null },
);
const subscriber = redis.duplicate(SUBSCRIBER_REDIS);
const hub = new RealtimeHub(subscriber);
const run = randomBytes(3).toString('hex');
const PASSWORD = 'correct horse battery';
const MAIN = 'app.example.com';
const X = `x-${run}.example.com`;
const AGENCY = `sol-${run}.example.com`;
const mail = (n: string) => `${n}-${run}@x.com`;
const id: Record<string, string> = {};
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let answers = { agencyId: null as string | null, companyId: null as string | null };
const looked: string[] = [];
const net: DomainNet = {
  zoneOf: async (d) => {
    looked.push(d);
    return null;
  },
  lookup: async () => ({ txt: [], addresses: [] }),
  addressesOf: async () => ['203.0.113.7'],
  probe: async (_d, answer) => (answer(answers) ? 'ok' : 'other_site'),
};

beforeAll(async () => {
  await hub.start();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    for (const a of ['sol', 'lua']) {
      const [r] = await tx
        .insert(schema.agencies)
        .values({ name: a, slug: `${a}-${run}`, domain: a === 'sol' ? AGENCY : null })
        .returning();
      id[a] = r?.id ?? '';
    }
    for (const [c, a] of [
      ['x', 'sol'],
      ['y', 'sol'],
      ['w', 'lua'],
    ] as const) {
      const [r] = await tx
        .insert(schema.companies)
        .values({
          agencyId: id[a] ?? '',
          name: c.toUpperCase(),
          domain: c === 'x' ? X : null,
          branding: c === 'x' ? { appName: 'Loja X' } : {},
        })
        .returning();
      id[c] = r?.id ?? '';
    }
    for (const n of [
      'root',
      'rootmaster',
      'master',
      'adminx',
      'agentx',
      'agenty',
      'both',
      'guest',
    ]) {
      const [r] = await tx
        .insert(schema.users)
        .values({
          name: n,
          email: mail(n),
          passwordHash: hash,
          isSuperAdmin: n.startsWith('root'),
        })
        .returning();
      id[n] = r?.id ?? '';
    }
    await tx.insert(schema.agencyMembers).values(
      [
        ['sol', 'master'],
        ['lua', 'master'],
        ['sol', 'rootmaster'],
      ].map(([a, u]) => ({ agencyId: id[a as string] ?? '', userId: id[u as string] ?? '' })),
    );
    await tx.insert(schema.companyMembers).values(
      (
        [
          ['x', 'adminx', 'admin'],
          ['x', 'agentx', 'agent'],
          ['y', 'agenty', 'agent'],
          ['x', 'both', 'agent'],
          ['y', 'both', 'agent'],
        ] as const
      ).map(([c, u, role]) => ({
        agencyId: id.sol ?? '',
        companyId: id[c] ?? '',
        userId: id[u] ?? '',
        role,
      })),
    );
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      hub,
      recheckMs: 200,
      domains: { targetHost: 'clients.example.com', net },
    },
  });
});
afterAll(async () => {
  await app?.close();
  subscriber.disconnect();
  redis.disconnect();
  await appDb?.close();
  await owner?.close();
  await tdb?.drop();
});

type Method = 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE';
async function call(
  method: Method,
  url: string,
  o: { cookie?: string | undefined; payload?: object; host?: string } = {},
) {
  const res = await app.inject({
    method,
    url,
    headers: {
      ...(o.cookie ? { cookie: o.cookie } : {}),
      'x-sb-csrf': '1',
      'x-forwarded-host': o.host ?? MAIN,
    },
    ...(o.payload ? { payload: o.payload } : {}),
  });
  const set = res.headers['set-cookie'];
  return {
    status: res.statusCode,
    body: res.body ? res.json() : null,
    cookie: set ? (String(set).split(';')[0] as string) : undefined,
  };
}
const login = (n: string, host = MAIN) =>
  call('POST', '/auth/login', { host, payload: { email: mail(n), password: PASSWORD } });
const cookieOf = async (n: string, host = MAIN) => {
  const r = await login(n, host);
  expect(r.status).toBe(200);
  return r.cookie as string;
};

describe('signing in on a company domain (criteria 6, 7)', () => {
  it('shows the company brand before login', async () => {
    expect((await call('GET', '/branding', { host: X })).body).toMatchObject({
      agencyId: id.sol,
      companyId: id.x,
      appName: 'Loja X',
      pinned: true,
    });
  });
  it('only its people and the masters, with the answer of a wrong password for others', async () => {
    for (const n of ['agenty', 'root', 'guest']) {
      const r = await login(n, X);
      expect([n, r.status, r.body.error]).toEqual([n, 401, 'invalid_credentials']);
    }
    for (const n of ['agentx', 'adminx', 'both', 'master', 'rootmaster']) {
      const { status, body } = await login(n, X);
      expect([n, status]).toEqual([n, 200]);
      expect(body.companies.map((c: { id: string }) => c.id)).toEqual([id.x]);
      expect(body.agencies.map((a: { id: string }) => a.id)).toEqual([id.sol]);
      expect([body.isMaster, body.isSuperAdmin]).toEqual([false, false]);
    }
  });
  it('a master or super-admin has no agency or instance power there', async () => {
    const cookie = await cookieOf('rootmaster', X);
    const o = { cookie, host: X };
    expect((await call('GET', '/me', o)).body.isSuperAdmin).toBe(false);
    expect((await call('GET', '/admin/agencies', o)).status).toBe(403);
    expect((await call('GET', `/admin/agencies/${id.sol}/domain`, o)).status).toBe(403);
    expect((await call('GET', '/account/audit', o)).status).toBe(403);
    expect((await call('GET', '/account/branding', o)).status).toBe(403);
    expect((await call('GET', `/account/companies/${id.y}/branding`, o)).status).toBe(403);
    expect((await call('GET', `/account/companies/${id.x}/branding`, o)).status).toBe(200);
    const listed = (await call('GET', '/account/companies', o)).body as { id: string }[];
    expect(listed.map((c) => c.id)).toEqual([id.x]);
    expect((await call('POST', '/me/agency', { ...o, payload: { agencyId: id.lua } })).status).toBe(
      404,
    );
    const same = await call('POST', '/me/agency', { ...o, payload: { agencyId: id.sol } });
    expect([same.status, same.body.isMaster, same.body.companies.length]).toEqual([200, false, 1]);
  });
  it('a session is worth nothing on another host (break C1)', async () => {
    const there = await cookieOf('rootmaster', X);
    expect((await call('GET', '/me', { cookie: there, host: X })).status).toBe(200);
    expect((await call('GET', '/me', { cookie: there })).status).toBe(401);
    expect((await call('GET', '/me', { cookie: there, host: AGENCY })).status).toBe(401);
    const main = await cookieOf('rootmaster');
    expect((await call('GET', '/me', { cookie: main })).body.isSuperAdmin).toBe(true);
    expect((await call('GET', '/me', { cookie: main, host: X })).status).toBe(401);
  });
  it('ends when the company is archived', async () => {
    const cookie = await cookieOf('agentx', X);
    const set = (status: 'archived' | 'active') =>
      owner.db
        .update(schema.companies)
        .set({ status })
        .where(eq(schema.companies.id, id.x ?? ''));
    await set('archived');
    expect((await call('GET', '/me', { cookie, host: X })).status).toBe(401);
    expect((await login('master', X)).status).toBe(401);
    await set('active');
  });
});

describe('the agency domain and the main address (criteria 4, 10)', () => {
  it('the agency domain serves all its companies', async () => {
    const { body } = await login('both', AGENCY);
    expect(body.companies).toHaveLength(2);
    expect((await login('master', AGENCY)).body.isMaster).toBe(true);
  });
  it('the brand after login: the only company, or the agency', async () => {
    const brand = async (n: string) =>
      (await call('GET', '/branding', { cookie: await cookieOf(n) })).body.companyId;
    expect(await brand('agentx')).toBe(id.x);
    expect(await brand('both')).toBeNull();
    expect(await brand('master')).toBeNull();
    const there = { cookie: await cookieOf('agentx', AGENCY), host: AGENCY };
    expect((await call('GET', '/branding', there)).body).toMatchObject({
      companyId: id.x,
      pinned: true,
    });
  });
});

describe('who edits a company brand and domain (criterion 2)', () => {
  it('refuses before any lookup', async () => {
    const urls = (c: string) =>
      [
        ['GET', `/account/companies/${c}/branding`],
        ['PATCH', `/account/companies/${c}/branding`],
        ['PUT', `/account/companies/${c}/branding/logo`],
        ['DELETE', `/account/companies/${c}/branding/logo`],
        ['GET', `/account/companies/${c}/domain`],
        ['PUT', `/account/companies/${c}/domain`],
        ['POST', `/account/companies/${c}/domain/check`],
        ['DELETE', `/account/companies/${c}/domain/a.example.com`],
      ] as const;
    const statuses = async (c: string, cookie?: string) =>
      new Set(
        await Promise.all(urls(c).map(async ([m, u]) => (await call(m, u, { cookie })).status)),
      );
    expect(await statuses(id.x ?? '')).toEqual(new Set([401]));
    expect(await statuses(id.x ?? '', await cookieOf('agentx'))).toEqual(new Set([403]));
    expect(await statuses(id.y ?? '', await cookieOf('adminx'))).toEqual(new Set([403]));
    const master = await cookieOf('master');
    await call('POST', '/me/agency', { cookie: master, payload: { agencyId: id.sol } });
    expect(await statuses(id.w ?? '', master)).toEqual(new Set([404]));
    expect(await statuses('nope', master)).toEqual(new Set([404]));
    expect(looked).toEqual([]);
  });
  it('the live check tells this company from its siblings', async () => {
    const cookie = await cookieOf('adminx');
    const check = async () => {
      await redis.del(`domain:check:${id.x}:pace`);
      const r = await call('POST', `/account/companies/${id.x}/domain/check`, { cookie });
      return r.body.live.status;
    };
    answers = { agencyId: id.sol ?? '', companyId: id.x ?? '' };
    expect(await check()).toBe('active');
    answers = { agencyId: id.sol ?? '', companyId: id.y ?? '' };
    expect(await check()).toBe('error');
    answers = { agencyId: id.sol ?? '', companyId: null };
    expect(await check()).toBe('error');
  });
});

describe('invitations there (criteria 8, 9)', () => {
  const invite = async (email: string, role: string, c?: string) => {
    const cookie = await cookieOf('master');
    await call('POST', '/me/agency', { cookie, payload: { agencyId: id.sol } });
    const r = await call('POST', '/account/invitations', {
      cookie,
      payload: { email, role, ...(c ? { companyId: id[c] } : {}) },
    });
    expect(r.status).toBe(201);
    return r.body.token as string;
  };
  it('another company or a master is not found; the brand is the company', async () => {
    const y = await invite(mail('new1'), 'agent', 'y');
    const m = await invite(mail('new2'), 'master');
    for (const t of [y, m]) {
      expect((await call('GET', `/invitations/${t}`, { host: X })).status).toBe(404);
      const payload = { name: 'N', password: PASSWORD };
      expect((await call('POST', `/invitations/${t}/accept`, { host: X, payload })).status).toBe(
        404,
      );
    }
    const x = await invite(mail('new3'), 'agent', 'x');
    const view = (await call('GET', `/invitations/${x}`)).body;
    expect(view.brand).toMatchObject({ companyId: id.x, appName: 'Loja X' });
    expect(view.passwordHere).toBe(false);
    const payload = { name: 'New', password: PASSWORD };
    const r = await call('POST', `/invitations/${x}/accept`, { host: X, payload });
    expect(r.status).toBe(200);
    expect((await call('GET', '/me', { host: X, cookie: r.cookie })).body.companies).toHaveLength(
      1,
    );
    expect((await call('GET', '/me', { cookie: r.cookie })).status).toBe(401);
  });
  it('somebody with an account joins there with its password (break H3)', async () => {
    const t = await invite(mail('guest'), 'agent', 'x');
    const accept = (password?: string, host = X) =>
      call('POST', `/invitations/${t}/accept`, { host, payload: password ? { password } : {} });
    expect((await call('GET', `/invitations/${t}`, { host: X })).body).toMatchObject({
      accountExists: true,
      passwordHere: true,
    });
    expect((await accept()).body.error).toBe('login_required');
    const wrong = await accept('wrong password here');
    expect([wrong.status, wrong.body.error]).toEqual([403, 'invalid_credentials']);
    // the main address keeps its own login page
    expect((await accept(PASSWORD, MAIN)).body.error).toBe('login_required');
    const ok = await accept(PASSWORD);
    expect(ok.status).toBe(200);
    expect(ok.body.companies.map((c: { id: string }) => c.id)).toEqual([id.x]);
  });
  it('counts wrong passwords there with those of the login', async () => {
    const t = await invite(mail('agenty'), 'agent', 'x');
    const accept = (password: string) =>
      call('POST', `/invitations/${t}/accept`, { host: X, payload: { password } });
    // one failure is there already: the login refused above
    for (let i = 1; i < THROTTLE.perIpEmail; i++) {
      expect((await accept(`wrong password ${i}`)).status).toBe(403);
    }
    expect((await accept(PASSWORD)).status).toBe(429);
    expect((await login('agenty')).status).toBe(429);
  });
});

describe('live events there (criterion 7)', () => {
  it('carry that company alone, for a master too, and end when it is archived', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/events`, {
      headers: { cookie: await cookieOf('master', X), 'x-forwarded-host': X },
    });
    expect(res.status).toBe(200);
    let text = '';
    let ended = false;
    void (async () => {
      const dec = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        text += dec.decode(chunk);
      }
      ended = true;
    })();
    const event = (companyId: string | undefined) => ({
      agencyId: id.sol ?? '',
      companyId: companyId ?? '',
      kind: 'conversation' as const,
      conversationId: randomUUID(),
    });
    await publishRealtime(redis, event(id.y));
    await publishRealtime(redis, event(id.x));
    await expect.poll(() => text.includes(id.x ?? '-')).toBe(true);
    expect(text).not.toContain(id.y);
    await owner.db
      .update(schema.companies)
      .set({ status: 'archived' })
      .where(eq(schema.companies.id, id.x ?? ''));
    await publishRealtime(redis, event(id.x));
    await expect.poll(() => ended, { timeout: 5000 }).toBe(true);
  });
});
