import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { withOldNames } from '../src/legacy-names.js';
import { prepareSetup, SETUP_KEY } from '../src/setup.js';
import { versionInfo } from '../src/updates.js';

// 05-accounts through the api: first install, super-admin, team, invitations, limits, profile.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const run = randomBytes(3).toString('hex');
const email = (n: string) => `${n}-${run}@x.com`;
const PASSWORD = 'correct horse battery';
const CSRF = { 'x-sb-csrf': '1', 'x-sb-names': '3' };
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let ip = 0;
const updates = async () => versionInfo('v1.0.0', [{ tag: 'v1.1.0', breaking: false }], true);
const nextIp = () => `10.9.${Math.floor(++ip / 250)}.${ip % 250}`;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  await redis.del(SETUP_KEY);
  app = buildApp({ checks: {}, inbox: { db: appDb.db, ownerDb: owner.db, redis, updates } });
});

afterAll(async () => {
  await app.close();
  const keys = await redis.keys('setup:*');
  if (keys.length) await redis.del(...keys);
  const fails = await redis.keys(`auth:fail:*${run}*`);
  if (fails.length) await redis.del(...fails);
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const cookieOf = (res: { headers: Record<string, unknown> }) =>
  String(res.headers['set-cookie']).split(';')[0] as string;

function as(cookie?: string) {
  const headers = (extra = {}) => ({ ...(cookie ? { cookie } : {}), ...CSRF, ...extra });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: headers() }),
    send: (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
      app.inject({
        method,
        url,
        headers: headers({ 'x-forwarded-for': nextIp() }),
        ...(payload !== undefined ? { payload } : {}),
      } as InjectOptions),
  };
}

async function login(name: string, password = PASSWORD) {
  const res = await as().send('POST', '/auth/login', { email: email(name), password });
  expect(res.statusCode).toBe(200);
  return cookieOf(res);
}

const tokenOf = (link: { token: string }) => link.token;

let superCookie = '';
let defaultId = '';
let adminCookie = '';
let workspaceX = '';
let workspaceY = '';

describe('S1: first install to the first admin', () => {
  it('throttles wrong setup codes per address (criterion 2)', async () => {
    await prepareSetup(appDb.db, redis);
    const headers = { ...CSRF, 'x-forwarded-for': '10.200.0.1' };
    let last = 0;
    for (let i = 0; i < 11; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/setup',
        headers,
        payload: {
          code: 'bad',
          name: 'R',
          email: email('y'),
          password: PASSWORD,
          workspaceName: 'C',
        },
      });
      last = r.statusCode;
    }
    expect(last).toBe(429);
  });

  it('stores a setup code only while no super-admin exists (criterion 1)', async () => {
    const code = await prepareSetup(appDb.db, redis);
    expect(code).toMatch(/^[a-zA-Z2-9]{20}$/);
    expect(await redis.get(SETUP_KEY)).not.toBe(code);
    expect((await as().get('/setup')).json()).toEqual({ needed: true });
    // wrong code
    const bad = await as().send('POST', '/setup', {
      code: 'nope',
      name: 'R',
      email: email('root'),
      password: PASSWORD,
      workspaceName: 'C',
    });
    expect(bad.statusCode).toBe(403);
    expect(bad.json()).toEqual({ error: 'invalid_code' });
    const weak = await as().send('POST', '/setup', {
      code,
      name: 'R',
      email: email('root'),
      password: 'short',
      workspaceName: 'C',
    });
    expect(weak.json()).toEqual({ error: 'weak_password' });
    // 45-default-org criterion 4: a workspace name is required
    const noName = await as().send('POST', '/setup', {
      code,
      name: 'Renato',
      email: email('root'),
      password: PASSWORD,
      workspaceName: '  ',
    });
    expect(noName.json()).toEqual({ error: 'invalid_request' });
    // 91-operation-mode criterion 2
    const badMode = await as().send('POST', '/setup', {
      code,
      name: 'Renato',
      email: email('root'),
      password: PASSWORD,
      workspaceName: 'C',
      mode: 'reseller',
    });
    expect(badMode.json()).toEqual({ error: 'invalid_request' });
    const ok = await as().send('POST', '/setup', {
      code,
      name: 'Renato',
      email: email('root'),
      password: PASSWORD,
      workspaceName: `Casa ${run}`,
      mode: 'personal',
      // 103-platform-currency criterion 2
      currency: 'USD',
    });
    expect(ok.statusCode).toBe(201);
    // 45-default-org criteria 1, 4: admin of the default workspace
    const setupMe = ok.json();
    expect(setupMe).toMatchObject({
      mode: 'personal',
      currency: 'USD',
      isSuperAdmin: true,
      canManageTeam: true,
    });
    expect(setupMe.workspaces).toEqual([
      { id: expect.any(String), name: `Casa ${run}`, role: 'admin', isDefault: true },
    ]);
    defaultId = setupMe.workspaces[0].id;
    superCookie = cookieOf(ok);
    expect(await redis.get(SETUP_KEY)).toBeNull();
    const again = await as().send('POST', '/setup', {
      code,
      name: 'X',
      email: email('x'),
      password: PASSWORD,
      workspaceName: 'C',
    });
    expect(again.json()).toEqual({ error: 'already_set_up' });
    expect(await prepareSetup(appDb.db, redis)).toBeNull();
  });

  it('only the super-admin changes the operation mode, which refuses what it does not take (91-operation-mode 3 to 6)', async () => {
    expect((await as().get('/admin/mode')).statusCode).toBe(401);
    const get = async () => (await as(superCookie).get('/admin/mode')).json();
    expect(await get()).toEqual({ mode: 'personal', workspaces: 1 });
    const add = () => as(superCookie).send('POST', '/admin/workspaces', { name: 'Outra' });
    const second = await add();
    expect([second.statusCode, second.json()]).toEqual([409, { error: 'mode_single_workspace' }]);

    const put = (mode: string) => as(superCookie).send('PUT', '/admin/mode', { mode });
    expect((await put('agencies')).statusCode).toBe(400);
    expect((await put('workspaces')).json()).toEqual({ mode: 'workspaces', workspaces: 1 });
    const other = await add();
    expect(other.statusCode).toBe(201);
    const small = await put('personal');
    expect([small.statusCode, small.json()]).toEqual([
      409,
      { error: 'mode_too_small', workspaces: 2 },
    ]);
    await as(superCookie).send('POST', `/admin/workspaces/${other.json().id}/archive`);
    expect((await put('personal')).statusCode).toBe(200);
    expect((await put('workspaces')).statusCode).toBe(200);
    expect((await as(superCookie).get('/me')).json().mode).toBe('workspaces');
  });

  it('only the super-admin changes the currency (103-platform-currency 3)', async () => {
    expect((await as().get('/admin/currency')).statusCode).toBe(401);
    expect((await as(superCookie).get('/admin/currency')).json()).toEqual({
      currency: 'USD',
      stores: 0,
    });
    const put = (currency: string) => as(superCookie).send('PUT', '/admin/currency', { currency });
    expect((await put('JPY')).statusCode).toBe(400);
    expect((await put('BRL')).json()).toEqual({ currency: 'BRL', stores: 0 });
    const me = (await as(superCookie).get('/me')).json();
    expect(me.currency).toBe('BRL');
    // what the page of v0.1.0 reads, still open while an update runs (118 criterion 23)
    const [first] = me.workspaces;
    expect(me).toMatchObject({
      agencies: first ? [{ id: first.id, name: first.name, isMaster: false }] : [],
      activeAgencyId: first?.id ?? null,
      isMaster: false,
    });
  });

  it('only the super-admin turns the branding of SuperBaileys off, for who is signed in or not (135-powered-by 1, 2)', async () => {
    const shown = async () => (await as().get('/branding')).json().poweredBy;
    expect((await as().get('/admin/powered-by')).statusCode).toBe(401);
    expect((await as(superCookie).get('/admin/powered-by')).json()).toEqual({ poweredBy: true });
    expect(await shown()).toBe(true);
    const put = (poweredBy: unknown) =>
      as(superCookie).send('PUT', '/admin/powered-by', { poweredBy });
    expect((await put('no')).statusCode).toBe(400);
    expect((await put(false)).json()).toEqual({ poweredBy: false });
    await put(false);
    expect(await shown()).toBe(false);
    const rows = await owner.db
      .select({ detail: schema.auditLog.detail })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'instance.powered_by_changed'));
    // the same answer again changes nothing and is not written down
    expect(rows).toEqual([{ detail: { on: false } }]);
    expect((await put(true)).json()).toEqual({ poweredBy: true });
  });

  it('the star invitation ends for the person, and stays ended (135-powered-by 6)', async () => {
    const star = async () => (await as(superCookie).get('/me')).json().preferences.onboarding.star;
    expect(await star()).toBeUndefined();
    const end = () => as(superCookie).send('PATCH', '/me/preferences', { onboarding: 'star' });
    expect((await end()).statusCode).toBe(200);
    expect(await star()).toEqual(expect.any(String));
  });

  it('only the super-admin reads whether there is a new version (107-version-notice 1)', async () => {
    expect((await as().get('/admin/version')).statusCode).toBe(401);
    expect((await as(superCookie).get('/admin/version')).json()).toMatchObject({
      current: 'v1.0.0',
      latest: { tag: 'v1.1.0' },
      update: true,
    });
  });

  it('a login is audited for the installation (criterion 32)', async () => {
    const c = await login('root');
    expect((await as(c).get('/me')).json()).toMatchObject({ isSuperAdmin: true });
    const rows = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'user.login'));
    expect(rows.map((r) => r.workspaceId)).toEqual([null]);
  });

  it('makes a workspace and invites its admin, who joins (118 criteria 27, 28)', async () => {
    const s = as(superCookie);
    const made = await s.send('POST', '/admin/workspaces', { name: 'Padaria' });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ name: 'Padaria', status: 'active', limits: {} });
    workspaceX = made.json().id;
    // not in it: the super-admin sees nothing of it until they add themselves
    const mine = async () =>
      (await s.get('/me')).json().workspaces.map((x: { name: string }) => x.name);
    expect(await mine()).toEqual([`Casa ${run}`]);

    const url = `/admin/workspaces/${workspaceX}`;
    const inv = await s.send('POST', `${url}/invitations`, {
      email: email('mario'),
      role: 'admin',
    });
    expect(inv.statusCode).toBe(201);
    const token = tokenOf(inv.json());
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const spare = (
      await s.send('POST', `${url}/invitations`, { email: email('w'), role: 'agent' })
    ).json();
    expect((await s.send('DELETE', `${url}/invitations/${spare.id}`)).statusCode).toBe(204);
    const view = await as().get(`/invitations/${token}`);
    expect(view.json()).toMatchObject({
      workspaceName: 'Padaria',
      role: 'admin',
      email: email('mario'),
      accountExists: false,
    });
    const acc = await as().send('POST', `/invitations/${token}/accept`, {
      name: 'Mario',
      password: PASSWORD,
    });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({
      canManageTeam: true,
      workspaces: [{ name: 'Padaria', role: 'admin' }],
    });
    adminCookie = cookieOf(acc);
    const used = await as().get(`/invitations/${token}`);
    expect(used.statusCode).toBe(410);
    expect(used.json()).toEqual({ error: 'used' });
    expect((await as().get('/invitations/unknown-token')).statusCode).toBe(404);

    // the super-admin comes in, for all to see in its log, and leaves
    const rootId = (await s.get('/me')).json().user.id;
    const seat = `${url}/members/${rootId}`;
    expect((await s.send('PUT', seat, { role: 'admin' })).statusCode).toBe(200);
    expect(await mine()).toEqual([`Casa ${run}`, 'Padaria']);
    const log = (await as(adminCookie).get('/account/audit')).json().items;
    expect(log[0]).toMatchObject({ action: 'member.role_changed', actorName: 'Renato' });
    const people = (await s.get(`${url}/people`)).json();
    expect(people.members.map((p: { name: string }) => p.name)).toEqual(['Mario', 'Renato']);
    expect(people.invitations).toEqual([]);
    expect((await s.send('DELETE', seat)).statusCode).toBe(204);
    expect(await mine()).toEqual([`Casa ${run}`]);
  });

  it('lists the accounts and opens one, with no secret (90-account-list criteria 1, 4, 7)', async () => {
    const get = (path: string) => as(superCookie).get(path);
    const list = (await get(`/admin/accounts?q=${encodeURIComponent(email('root'))}`)).json();
    expect(list).toMatchObject({ total: 1, page: 1, pageSize: 25 });
    expect(Object.keys(list.items[0]).sort()).toEqual(['email', 'id', 'name', 'permission']);
    expect(list.items[0]).toMatchObject({ email: email('root'), permission: 'super' });
    const one = await get(`/admin/accounts/${list.items[0].id}`);
    expect(one.json()).toMatchObject({
      name: 'Renato',
      isSuperAdmin: true,
      workspaces: [{ id: defaultId, name: `Casa ${run}`, status: 'active', role: 'admin' }],
    });
    expect(one.body).not.toMatch(/hash|token/i);
    expect((await get(`/admin/accounts/${randomUUID()}`)).statusCode).toBe(404);
    for (const page of ['0', 'x', '1.5', '99999999999999999999'])
      expect((await get(`/admin/accounts?page=${page}`)).statusCode, page).toBe(400);
    expect((await get('/admin/accounts?q=%00')).statusCode).toBe(400);
  });

  it('a non super-admin gets 403 on /admin (criterion 3)', async () => {
    const id = randomUUID();
    for (const path of [
      '/admin/accounts',
      `/admin/accounts/${id}`,
      '/admin/version',
      '/admin/powered-by',
    ]) {
      expect((await as(adminCookie).get(path)).statusCode).toBe(403);
      expect((await as().get(path)).statusCode).toBe(401);
    }
    // 118 criterion 27: an admin makes, archives and brings back nothing, theirs included
    const own = `/admin/workspaces/${workspaceX}`;
    for (const [method, path] of [
      ['PUT', '/admin/powered-by'],
      ['POST', '/admin/workspaces'],
      ['POST', `${own}/archive`],
      ['POST', `${own}/unarchive`],
      ['PUT', `${own}/members/${id}`],
      ['DELETE', `${own}/members/${id}`],
      ['POST', `${own}/invitations`],
      ['POST', `/admin/users/${id}/password-reset`],
    ] as const) {
      expect((await as(adminCookie).send(method, path, {})).statusCode, path).toBe(403);
    }
    expect((await as(adminCookie).get(`${own}/people`)).statusCode).toBe(403);
    // turning the flag off takes effect on the next request
    const root = await login('root');
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.users)
        .set({ isSuperAdmin: false })
        .where(eq(schema.users.email, email('root'))),
    );
    expect((await as(root).get('/admin/workspaces')).statusCode).toBe(403);
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.users)
        .set({ isSuperAdmin: true })
        .where(eq(schema.users.email, email('root'))),
    );
    expect((await as(root).get('/admin/workspaces')).statusCode).toBe(200);
  });
});

describe('S3/S4: limits and the team', () => {
  it('a person of two workspaces sees both, and renames theirs (criterion 17, 118 criterion 2)', async () => {
    const s = as(superCookie);
    const y = await s.send('POST', '/admin/workspaces', { name: 'Oficina', join: true });
    workspaceY = y.json().id;
    const inv = await s.send('POST', `/admin/workspaces/${workspaceY}/invitations`, {
      email: email('mario'),
      role: 'admin',
    });
    const m = as(adminCookie);
    const joined = await m.send('POST', `/invitations/${inv.json().token}/accept`);
    expect(joined.json().workspaces.map((c: { name: string }) => c.name)).toEqual([
      'Oficina',
      'Padaria',
    ]);
    const renamed = await m.send('PATCH', `/account/workspaces/${workspaceY}`, {
      name: 'Oficina 2',
    });
    expect(renamed.json()).toMatchObject({ name: 'Oficina 2' });
    const back = await s.send('PATCH', `/admin/workspaces/${workspaceY}`, { name: 'Oficina 3' });
    expect(back.json()).toMatchObject({ name: 'Oficina 3' });
    const list = (await m.get('/account/workspaces')).json();
    expect(list.map((c: { name: string }) => c.name)).toEqual(['Oficina 3', 'Padaria']);
  });

  it('the super-admin limits a workspace, and its numbers stop there (118 criterion 12)', async () => {
    const url = `/admin/workspaces/${workspaceX}`;
    const limits = { numbers: 1, users: null };
    expect((await as(adminCookie).send('PATCH', url, { limits })).statusCode).toBe(403);
    expect((await as(adminCookie).get('/admin/workspaces')).statusCode).toBe(403);
    expect(
      (await as(superCookie).send('PATCH', url, { limits: { workspaces: 1 } })).statusCode,
    ).toBe(400);
    expect((await as(superCookie).send('PATCH', url, { limits })).json()).toMatchObject({
      id: workspaceX,
      limits: { numbers: 1 },
    });
    const m = as(adminCookie);
    const add = (workspaceId: string, label: string) =>
      m.send('POST', '/numbers', { workspaceId, label });
    expect((await add(workspaceX, 'Balcão')).statusCode).toBe(201);
    const two = await add(workspaceX, 'Outro');
    expect(two.statusCode).toBe(422);
    expect(two.json()).toEqual({ error: 'limit_reached', limit: 'numbers', max: 1 });
    const list = (await as(superCookie).get('/admin/workspaces')).json();
    expect(list.find((w: { id: string }) => w.id === workspaceX)).toMatchObject({
      usage: { numbers: 1 },
    });
  });

  it('invites an admin and an agent; an admin manages both, there alone (criterion 19, 118 criterion 13)', async () => {
    const m = as(adminCookie);
    const inv = await m.send('POST', '/account/invitations', {
      email: email('carla'),
      role: 'admin',
      workspaceId: workspaceX,
    });
    expect(inv.statusCode).toBe(201);
    const carla = cookieOf(
      await as().send('POST', `/invitations/${inv.json().token}/accept`, {
        name: 'Carla',
        password: PASSWORD,
      }),
    );
    const c = as(carla);
    expect((await c.get('/me')).json()).toMatchObject({ canManageTeam: true });
    const agentInv = await c.send('POST', '/account/invitations', {
      email: email('ana'),
      role: 'agent',
      workspaceId: workspaceX,
    });
    expect(agentInv.statusCode).toBe(201);
    const other = await c.send('POST', '/account/invitations', {
      email: email('b'),
      role: 'agent',
      workspaceId: workspaceY,
    });
    // a sibling workspace answers 403 since 29-accounts-security (criterion 8, AD-048)
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual({ error: 'forbidden' });
    expect((await c.get('/account/audit')).statusCode).toBe(200);
    await as().send('POST', `/invitations/${agentInv.json().token}/accept`, {
      name: 'Ana',
      password: PASSWORD,
    });
    const ana = await login('ana');
    expect((await as(ana).get('/account/members')).statusCode).toBe(403);
    // the admin removes the agent; DELETE works through inject as it will through the proxy
    const members = (await c.get('/account/members')).json() as { id: string; email: string }[];
    const anaId = members.find((x) => x.email === email('ana'))?.id;
    const del = await c.send('DELETE', `/account/workspaces/${workspaceX}/members/${anaId}`);
    expect(del.statusCode).toBe(204);
    const carlaId = members.find((x) => x.email === email('carla'))?.id;
    const marioId = members.find((x) => x.email === email('mario'))?.id;
    const gone = await c.send('DELETE', `/account/workspaces/${workspaceX}/members/${marioId}`);
    expect(gone.statusCode).toBe(204);
    // Carla is X's only admin now: she cannot leave it (29-accounts-security criterion 14)
    const self = await c.send('DELETE', `/account/workspaces/${workspaceX}/members/${carlaId}`);
    expect(self.statusCode).toBe(409);
    expect(self.json()).toEqual({ error: 'last_admin' });
    expect(
      (
        await c.send('PUT', `/account/workspaces/${workspaceX}/members/${carlaId}`, {
          role: 'agent',
        })
      ).statusCode,
    ).toBe(409);
    // removing someone in a sibling workspace: 403, not 404 (criterion 9)
    expect(
      (await c.send('DELETE', `/account/workspaces/${workspaceY}/members/${anaId}`)).statusCode,
    ).toBe(403);
    // out of X, Mario brings nobody from it to Y
    const seat = `/members/${carlaId}`;
    expect(
      (await m.send('PUT', `/account/workspaces/${workspaceY}${seat}`, { role: 'agent' }))
        .statusCode,
    ).toBe(404);
    const s = as(superCookie);
    await s.send('PUT', `/admin/workspaces/${workspaceX}/members/${marioId}`, { role: 'admin' });
    const put = await m.send('PUT', `/account/workspaces/${workspaceY}${seat}`, { role: 'agent' });
    expect(put.json()).toMatchObject({ role: 'agent' });
  });

  it('revokes an invitation with DELETE and lists the rest (criterion 28)', async () => {
    const m = as(adminCookie);
    const inv = (
      await m.send('POST', '/account/invitations', {
        email: email('zz'),
        role: 'agent',
        workspaceId: workspaceX,
      })
    ).json();
    const list = (await m.get('/account/invitations')).json() as { id: string; state: string }[];
    expect(list.find((i) => i.id === inv.id)?.state).toBe('pending');
    expect((await m.send('DELETE', `/account/invitations/${inv.id}`)).statusCode).toBe(204);
    expect((await as().get(`/invitations/${inv.token}`)).json()).toEqual({ error: 'revoked' });
  });

  it('an admin reads the log of their workspaces alone (criterion 33, 118 criterion 17)', async () => {
    const r = await as(adminCookie).get('/account/audit');
    expect(r.statusCode).toBe(200);
    const items = r.json().items as {
      action: string;
      workspace: { id: string; name: string } | null;
    }[];
    expect(items.map((i) => i.action)).toEqual(
      expect.arrayContaining(['workspace.created', 'invitation.accepted', 'number.created']),
    );
    expect([...new Set(items.map((i) => i.workspace?.name))].sort()).toEqual([
      'Oficina 3',
      'Padaria',
    ]);
    const id = items.find((i) => i.workspace?.name === 'Padaria')?.workspace?.id;
    const one = (await as(adminCookie).get(`/account/audit?workspaceId=${id}`)).json().items;
    expect([...new Set(one.map((i: { workspace: { id: string } }) => i.workspace.id))]).toEqual([
      id,
    ]);
  });
});

describe('S2: archive and bring back (criteria 10, 11)', () => {
  it('its people lose it, and have it again', async () => {
    const names = async () =>
      (await as(adminCookie).get('/me')).json().workspaces.map((c: { id: string }) => c.id);
    const url = `/admin/workspaces/${workspaceY}`;
    const off = await as(superCookie).send('POST', `${url}/archive`);
    expect(off.json()).toMatchObject({ status: 'archived' });
    expect(await names()).toEqual([workspaceX]);
    const on = await as(superCookie).send('POST', `${url}/unarchive`);
    expect(on.json()).toMatchObject({ status: 'active' });
    expect(await names()).toEqual([workspaceY, workspaceX]);
  });
});

describe('S8: the super-admin stays out of inboxes (criterion 36)', () => {
  it('sees no conversation or number of a workspace they are not in', async () => {
    const s = as(superCookie);
    expect((await s.get('/conversations')).json()).toEqual({ items: [], nextCursor: null });
    expect((await s.get('/numbers')).json()).toEqual([]);
  });
});

describe('S6: resets and profile (criteria 30, 31)', () => {
  it('a link of the super-admin sets a new password and ends sessions', async () => {
    const m = as(adminCookie);
    const members = (await m.get('/account/members')).json() as { id: string; email: string }[];
    const carlaId = members.find((x) => x.email === email('carla'))?.id;
    const r = await as(superCookie).send('POST', `/admin/users/${carlaId}/password-reset`);
    expect(r.statusCode).toBe(201);
    const token = r.json().token;
    expect((await as().get(`/password-resets/${token}`)).json()).toEqual({ email: email('carla') });
    const old = await login('carla');
    expect(
      (await as().send('POST', `/password-resets/${token}`, { password: 'new password 123' }))
        .statusCode,
    ).toBe(204);
    expect((await as(old).get('/me')).statusCode).toBe(401);
    await login('carla', 'new password 123');
  });

  it('changes own name and password, keeping only this session', async () => {
    const hash = await hashPassword(PASSWORD);
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.users).values({ name: 'Pat', email: email('pat'), passwordHash: hash }),
    );
    const a = await login('pat');
    const b = await login('pat');
    const named = await as(a).send('PATCH', '/me', { name: 'Patrícia' });
    expect(named.json().user.name).toBe('Patrícia');
    const wrong = await as(a).send('POST', '/me/password', {
      currentPassword: 'nope',
      newPassword: 'whatever long one',
    });
    expect(wrong.json()).toEqual({ error: 'invalid_credentials' });
    const ok = await as(a).send('POST', '/me/password', {
      currentPassword: PASSWORD,
      newPassword: 'whatever long one',
    });
    expect(ok.statusCode).toBe(204);
    expect((await as(a).get('/me')).statusCode).toBe(200);
    expect((await as(b).get('/me')).statusCode).toBe(401);
  });
});

describe('29-accounts-security', () => {
  it('the password change has its own per-session throttle (criteria 1, 2)', async () => {
    const hash = await hashPassword(PASSWORD);
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.users).values({ name: 'Gus', email: email('gus'), passwordHash: hash }),
    );
    const a = await login('gus');
    const b = await login('gus');
    for (let i = 0; i < 10; i++) {
      const r = await as(a).send('POST', '/me/password', {
        currentPassword: `wrong-${i}`,
        newPassword: 'another long one',
      });
      expect(r.statusCode).toBe(403);
    }
    // the 11th, even with the right password, is refused and changes nothing
    const blocked = await as(a).send('POST', '/me/password', {
      currentPassword: PASSWORD,
      newPassword: 'another long one',
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({ error: 'too_many_attempts' });
    // those failures fed the login throttle for the e-mail (pair counter is per IP, the e-mail
    // counter is shared): 10 recorded
    expect(Number(await redis.get(`auth:fail:email:${email('gus')}`))).toBe(10);
    // another session of the same user is not blocked, and failed logins never block it
    for (let i = 0; i < 30; i++) {
      await as().send('POST', '/auth/login', { email: email('gus'), password: 'nope' });
    }
    expect(
      (await as().send('POST', '/auth/login', { email: email('gus'), password: PASSWORD }))
        .statusCode,
    ).toBe(429);
    const ok = await as(b).send('POST', '/me/password', {
      currentPassword: PASSWORD,
      newPassword: 'another long one',
    });
    expect(ok.statusCode).toBe(204);
    // the change ended session a
    expect((await as(a).get('/me')).statusCode).toBe(401);
  });

  it('a burst of password changes sent at once checks at most 10 passwords (review finding 1)', async () => {
    const hash = await hashPassword(PASSWORD);
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.users).values({ name: 'Bia', email: email('bia'), passwordHash: hash }),
    );
    const a = await login('bia');
    const codes = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        as(a)
          .send('POST', '/me/password', {
            currentPassword: `wrong-${i}`,
            newPassword: 'another long one',
          })
          .then((r) => r.statusCode),
      ),
    );
    expect(codes.filter((c) => c === 403)).toHaveLength(10);
    expect(codes.filter((c) => c === 429)).toHaveLength(40);
  });

  it('a right current password gives its attempt back: only failures count (criterion 1)', async () => {
    const hash = await hashPassword(PASSWORD);
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.users).values({ name: 'Leo', email: email('leo'), passwordHash: hash }),
    );
    const a = await login('leo');
    let current = PASSWORD;
    for (let i = 0; i < 12; i++) {
      const next = `rotated password ${i}`;
      const r = await as(a).send('POST', '/me/password', {
        currentPassword: current,
        newPassword: next,
      });
      expect(r.statusCode).toBe(204);
      current = next;
    }
  });

  it('an invitation into an archived workspace answers 409 on the page and on accept (criteria 4, 6)', async () => {
    const s = as(superCookie);
    const { id } = (await s.send('POST', '/admin/workspaces', { name: 'Fechada' })).json();
    const url = `/admin/workspaces/${id}`;
    const inv = await s.send('POST', `${url}/invitations`, {
      email: email('fechada'),
      role: 'admin',
    });
    const token = inv.json().token as string;
    await s.send('POST', `${url}/archive`);
    const view = await as().get(`/invitations/${token}`);
    expect(view.statusCode).toBe(409);
    expect(view.json()).toEqual({ error: 'workspace_archived' });
    const acc = await as().send('POST', `/invitations/${token}/accept`, {
      name: 'F',
      password: PASSWORD,
    });
    expect(acc.statusCode).toBe(409);
    await s.send('POST', `${url}/unarchive`);
    expect((await as().get(`/invitations/${token}`)).statusCode).toBe(200);
  });

  it('a page of v0.1.0 still open reads and writes in its names (118 criterion 19)', async () => {
    const old = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: { cookie: superCookie, 'x-sb-csrf': '1' },
        ...(payload ? { payload } : {}),
      });
    const me = (await old('GET', '/me')).json();
    expect(me.companies).toEqual(me.workspaces);
    const { id, name } = me.companies[0];
    const field = await old('POST', '/custom-fields', {
      companyId: id,
      key: 'company',
      label: 'Company',
      type: 'text',
    });
    expect(field.json()).toMatchObject({ key: 'company' });
    const contact = await old('POST', '/contacts', {
      companyId: id,
      name: 'Old page',
      phone: '5511988887777',
    });
    expect(contact.statusCode).toBe(201);
    const at = `/contacts/${contact.json().id}`;
    await old('PATCH', at, { fields: { company: 'Acme' } });
    expect((await old('GET', at)).json()).toMatchObject({
      company: { id, name },
      fields: { company: 'Acme' },
    });
    // the names a flow gives its variables are the person's, and the log reads in its old words
    const vars = { company: 'Acme', workspace: 'X' };
    expect(withOldNames({ vars, action: 'workspace.renamed' })).toEqual({
      vars,
      action: 'company.renamed',
    });
    expect((await old('GET', `/custom-fields?companyId=${id}`)).json()).toHaveLength(1);
    expect((await old('GET', `/companies/${id}/assignees`)).statusCode).toBe(200);
    expect((await old('PATCH', `/account/companies/${id}`, { name })).statusCode).toBe(200);
  });
});
