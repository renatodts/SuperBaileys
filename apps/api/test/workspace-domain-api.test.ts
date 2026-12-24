import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import {
  createTestDatabase,
  insideOrganization,
  makeAdmins,
  type TestDatabase,
} from '@superbaileys/db/testing';
import { publishRealtime, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DomainNet } from '../src/domain-net.js';
import { RealtimeHub } from '../src/realtime.js';
import { THROTTLE } from '../src/session.js';

// 80-company-brand through the api: what a workspace's domain opens, and to whom.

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
let answers = { workspaceId: null as string | null };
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
    for (const c of ['x', 'y', 'w']) {
      const [r] = await tx
        .insert(schema.workspaces)
        .values({
          name: c.toUpperCase(),
          domain: c === 'x' ? X : null,
          branding: c === 'x' ? { appName: 'Loja X' } : {},
        })
        .returning();
      id[c] = r?.id ?? '';
    }
    // only the old domain is of interest: it opens what the organization held
    await insideOrganization(tx, { name: 'sol', domain: AGENCY }, id.x, id.y);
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
    await makeAdmins(tx, [id.master], id.x, id.y, id.w);
    await makeAdmins(tx, [id.rootmaster], id.x, id.y);
    await tx.insert(schema.workspaceMembers).values(
      (
        [
          ['x', 'adminx', 'admin'],
          ['x', 'agentx', 'agent'],
          ['y', 'agenty', 'agent'],
          ['x', 'both', 'agent'],
          ['y', 'both', 'agent'],
        ] as const
      ).map(([c, u, role]) => ({
        workspaceId: id[c] ?? '',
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

describe('signing in on a workspace domain (criteria 6, 7)', () => {
  it('shows the workspace brand before login', async () => {
    expect((await call('GET', '/branding', { host: X })).body).toMatchObject({
      workspaceId: id.x,
      appName: 'Loja X',
      pinned: true,
    });
  });
  it('only its people, with the answer of a wrong password for others', async () => {
    for (const n of ['agenty', 'root', 'guest']) {
      const r = await login(n, X);
      expect([n, r.status, r.body.error]).toEqual([n, 401, 'invalid_credentials']);
    }
    for (const n of ['agentx', 'adminx', 'both', 'master', 'rootmaster']) {
      const { status, body } = await login(n, X);
      expect([n, status]).toEqual([n, 200]);
      expect(body.workspaces.map((c: { id: string }) => c.id)).toEqual([id.x]);
      expect(body.isSuperAdmin).toBe(false);
    }
  });
  it('a super-admin has no power over the installation there, nor an admin over another workspace', async () => {
    const cookie = await cookieOf('rootmaster', X);
    const o = { cookie, host: X };
    expect((await call('GET', '/me', o)).body.isSuperAdmin).toBe(false);
    expect((await call('GET', '/admin/workspaces', o)).status).toBe(403);
    expect((await call('GET', '/admin/domains/waiting', o)).status).toBe(403);
    expect((await call('GET', '/admin/branding', o)).status).toBe(403);
    expect((await call('GET', `/account/workspaces/${id.y}/branding`, o)).status).toBe(403);
    expect((await call('GET', `/account/workspaces/${id.x}/branding`, o)).status).toBe(200);
    const listed = (await call('GET', '/account/workspaces', o)).body as { id: string }[];
    expect(listed.map((c) => c.id)).toEqual([id.x]);
    const log = (await call('GET', '/account/audit', o)).body.items as {
      workspace: { id: string };
    }[];
    expect(log.every((i) => i.workspace.id === id.x)).toBe(true);
  });
  it('only a super-admin is told there where the platform opens (123-settings-order 8 to 10)', async () => {
    const seen = async (n: string) => {
      const cookie = await cookieOf(n, X);
      const saved = await call('PATCH', '/me/preferences', {
        cookie,
        host: X,
        payload: { receiving: true },
      });
      const me = (await call('GET', '/me', { cookie, host: X })).body;
      // what a save answers replaces what the page knows
      expect(saved.body.platform).toEqual(me.platform);
      return me.platform;
    };
    const visit = async (host: string, proto = 'https') => {
      const cookie = await cookieOf('root');
      const res = await app.inject({
        method: 'GET',
        url: '/me',
        headers: { cookie, 'x-forwarded-host': host, 'x-forwarded-proto': proto },
      });
      expect(res.json().platform).toBeUndefined();
    };
    await redis.del('panel:main-address');
    expect(await seen('adminx')).toBeUndefined();
    expect(await seen('rootmaster')).toEqual({ address: null });
    // plain http, and a name that a workspace registered long ago and never proved, are not kept
    await visit('panel.example.com', 'http');
    await owner.db
      .update(schema.workspaces)
      .set({
        domainSetup: {
          claim: { domain: 'claimed.example.com', at: '2020-01-01T00:00:00.000Z' },
        } as never,
      })
      .where(eq(schema.workspaces.id, id.w ?? ''));
    await visit('claimed.example.com');
    expect(await seen('rootmaster')).toEqual({ address: null });
    await visit('panel.example.com');
    expect(await seen('rootmaster')).toEqual({ address: 'https://panel.example.com' });
    expect(await seen('adminx')).toBeUndefined();
    // it became a workspace's since
    await redis.set('panel:main-address', `https://${X}`);
    expect(await seen('rootmaster')).toEqual({ address: null });
    await owner.db
      .update(schema.workspaces)
      .set({ domainSetup: {} })
      .where(eq(schema.workspaces.id, id.w ?? ''));
    await redis.del('panel:main-address');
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
  it('ends when the workspace is archived', async () => {
    const cookie = await cookieOf('agentx', X);
    const set = (status: 'archived' | 'active') =>
      owner.db
        .update(schema.workspaces)
        .set({ status })
        .where(eq(schema.workspaces.id, id.x ?? ''));
    await set('archived');
    expect((await call('GET', '/me', { cookie, host: X })).status).toBe(401);
    expect((await login('master', X)).status).toBe(401);
    await set('active');
  });
});

describe('the agency domain and the main address (criteria 4, 10)', () => {
  it('the old domain of an agency serves all the workspaces it held', async () => {
    const { body } = await login('both', AGENCY);
    expect(body.workspaces).toHaveLength(2);
    expect((await login('master', AGENCY)).body.workspaces).toHaveLength(2);
  });
  it('the brand after login: the only workspace, or the default', async () => {
    const brand = async (n: string) =>
      (await call('GET', '/branding', { cookie: await cookieOf(n) })).body.workspaceId;
    expect(await brand('agentx')).toBe(id.x);
    expect(await brand('both')).toBeNull();
    expect(await brand('master')).toBeNull();
    const there = { cookie: await cookieOf('agentx', AGENCY), host: AGENCY };
    expect((await call('GET', '/branding', there)).body).toMatchObject({
      workspaceId: id.x,
      pinned: true,
    });
  });
});

describe('who edits a workspace brand and domain (criterion 2)', () => {
  it('refuses before any lookup', async () => {
    const urls = (c: string) =>
      [
        ['GET', `/account/workspaces/${c}/branding`],
        ['PATCH', `/account/workspaces/${c}/branding`],
        ['PUT', `/account/workspaces/${c}/branding/logo`],
        ['DELETE', `/account/workspaces/${c}/branding/logo`],
        ['GET', `/account/workspaces/${c}/domain`],
        ['PUT', `/account/workspaces/${c}/domain`],
        ['POST', `/account/workspaces/${c}/domain/check`],
        ['DELETE', `/account/workspaces/${c}/domain/a.example.com`],
      ] as const;
    const statuses = async (c: string, cookie?: string) =>
      new Set(
        await Promise.all(urls(c).map(async ([m, u]) => (await call(m, u, { cookie })).status)),
      );
    expect(await statuses(id.x ?? '')).toEqual(new Set([401]));
    expect(await statuses(id.x ?? '', await cookieOf('agentx'))).toEqual(new Set([403]));
    expect(await statuses(id.y ?? '', await cookieOf('adminx'))).toEqual(new Set([403]));
    const master = await cookieOf('master');
    expect(await statuses(randomUUID(), master)).toEqual(new Set([403]));
    expect(await statuses('nope', master)).toEqual(new Set([404]));
    expect(looked).toEqual([]);
  });
  it('the live check tells this workspace from its siblings', async () => {
    const cookie = await cookieOf('adminx');
    const check = async () => {
      await redis.del(`domain:check:${id.x}:pace`);
      const r = await call('POST', `/account/workspaces/${id.x}/domain/check`, { cookie });
      return r.body.live.status;
    };
    answers = { workspaceId: id.x ?? '' };
    expect(await check()).toBe('active');
    answers = { workspaceId: id.y ?? '' };
    expect(await check()).toBe('error');
    answers = { workspaceId: null };
    expect(await check()).toBe('error');
  });
});

describe('invitations there (criteria 8, 9)', () => {
  const invite = async (email: string, role: string, c: string) => {
    const cookie = await cookieOf('master');
    const r = await call('POST', '/account/invitations', {
      cookie,
      payload: { email, role, workspaceId: id[c] },
    });
    expect(r.status).toBe(201);
    return r.body.token as string;
  };
  it('another workspace is not found; the brand is the workspace', async () => {
    const y = await invite(mail('new1'), 'agent', 'y');
    const w = await invite(mail('new2'), 'admin', 'w');
    for (const t of [y, w]) {
      expect((await call('GET', `/invitations/${t}`, { host: X })).status).toBe(404);
      const payload = { name: 'N', password: PASSWORD };
      expect((await call('POST', `/invitations/${t}/accept`, { host: X, payload })).status).toBe(
        404,
      );
    }
    const x = await invite(mail('new3'), 'agent', 'x');
    const view = (await call('GET', `/invitations/${x}`)).body;
    expect(view.brand).toMatchObject({ workspaceId: id.x, appName: 'Loja X' });
    expect(view.passwordHere).toBe(false);
    const payload = { name: 'New', password: PASSWORD };
    const r = await call('POST', `/invitations/${x}/accept`, { host: X, payload });
    expect(r.status).toBe(200);
    expect((await call('GET', '/me', { host: X, cookie: r.cookie })).body.workspaces).toHaveLength(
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
    expect(ok.body.workspaces.map((c: { id: string }) => c.id)).toEqual([id.x]);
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
  it('carry that workspace alone, for an admin of several too, and end when it is archived', async () => {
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
    const event = (workspaceId: string | undefined) => ({
      workspaceId: workspaceId ?? '',
      kind: 'conversation' as const,
      conversationId: randomUUID(),
    });
    await publishRealtime(redis, event(id.y));
    await publishRealtime(redis, event(id.x));
    await expect.poll(() => text.includes(id.x ?? '-')).toBe(true);
    expect(text).not.toContain(id.y);
    await owner.db
      .update(schema.workspaces)
      .set({ status: 'archived' })
      .where(eq(schema.workspaces.id, id.x ?? ''));
    await publishRealtime(redis, event(id.x));
    await expect.poll(() => ended, { timeout: 5000 }).toBe(true);
  });
});
