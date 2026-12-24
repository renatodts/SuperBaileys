import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { prepareSetup, SETUP_KEY } from '../src/setup.js';
import { versionInfo } from '../src/updates.js';

// 05-accounts through the api: first install, super-admin, team, invitations, limits, profile.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const run = randomBytes(3).toString('hex');
const email = (n: string) => `${n}-${run}@x.com`;
const PASSWORD = 'correct horse battery';
const CSRF = { 'x-sb-csrf': '1' };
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
let agencyId = '';
let defaultAgencyId = '';
let masterCookie = '';

describe('S1: first install to the first master', () => {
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
          companyName: 'C',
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
      companyName: 'C',
    });
    expect(bad.statusCode).toBe(403);
    expect(bad.json()).toEqual({ error: 'invalid_code' });
    const weak = await as().send('POST', '/setup', {
      code,
      name: 'R',
      email: email('root'),
      password: 'short',
      companyName: 'C',
    });
    expect(weak.json()).toEqual({ error: 'weak_password' });
    // 45-default-org criterion 4: a company name is required
    const noName = await as().send('POST', '/setup', {
      code,
      name: 'Renato',
      email: email('root'),
      password: PASSWORD,
      companyName: '  ',
    });
    expect(noName.json()).toEqual({ error: 'invalid_request' });
    // 91-operation-mode criterion 2
    const badMode = await as().send('POST', '/setup', {
      code,
      name: 'Renato',
      email: email('root'),
      password: PASSWORD,
      companyName: 'C',
      mode: 'reseller',
    });
    expect(badMode.json()).toEqual({ error: 'invalid_request' });
    const ok = await as().send('POST', '/setup', {
      code,
      name: 'Renato',
      email: email('root'),
      password: PASSWORD,
      companyName: `Casa ${run}`,
      mode: 'individual',
      // 103-platform-currency criterion 2
      currency: 'USD',
    });
    expect(ok.statusCode).toBe(201);
    // 45-default-org criteria 1, 4: master of the default agency, admin of its default company
    const setupMe = ok.json();
    expect(setupMe).toMatchObject({
      mode: 'individual',
      currency: 'USD',
      isSuperAdmin: true,
      isMaster: true,
      canManageTeam: true,
      agencies: [{ name: `Casa ${run}` }],
      companies: [{ name: `Casa ${run}`, role: 'admin' }],
    });
    expect(setupMe.activeAgencyId).toBe(setupMe.agencies[0].id);
    defaultAgencyId = setupMe.activeAgencyId;
    superCookie = cookieOf(ok);
    expect(await redis.get(SETUP_KEY)).toBeNull();
    const again = await as().send('POST', '/setup', {
      code,
      name: 'X',
      email: email('x'),
      password: PASSWORD,
      companyName: 'C',
    });
    expect(again.json()).toEqual({ error: 'already_set_up' });
    expect(await prepareSetup(appDb.db, redis)).toBeNull();
  });

  it('only the super-admin changes the operation mode, which refuses what it does not take (91-operation-mode 3 to 6)', async () => {
    expect((await as().get('/admin/mode')).statusCode).toBe(401);
    const get = async () => (await as(superCookie).get('/admin/mode')).json();
    expect(await get()).toEqual({ mode: 'individual', agencies: 1, companies: 1 });
    const second = await as(superCookie).send('POST', '/account/companies', { name: 'Outra' });
    expect([second.statusCode, second.json()]).toEqual([409, { error: 'mode_single_company' }]);
    const agency = await as(superCookie).send('POST', '/admin/agencies', {
      name: 'B',
      slug: `modo-${run}`,
      masterSelf: true,
    });
    expect([agency.statusCode, agency.json()]).toEqual([409, { error: 'mode_single_agency' }]);

    const put = (mode: string) => as(superCookie).send('PUT', '/admin/mode', { mode });
    expect((await put('nope')).statusCode).toBe(400);
    expect((await put('business')).json().mode).toBe('business');
    const other = await as(superCookie).send('POST', '/account/companies', { name: 'Outra' });
    expect(other.statusCode).toBe(201);
    const small = await put('individual');
    expect([small.statusCode, small.json()]).toEqual([
      409,
      { error: 'mode_too_small', agencies: 1, companies: 2 },
    ]);
    await as(superCookie).send('POST', `/account/companies/${other.json().id}/archive`);
    expect((await put('agencies')).statusCode).toBe(200);
    expect((await as(superCookie).get('/me')).json().mode).toBe('agencies');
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
    expect((await as(superCookie).get('/me')).json().currency).toBe('BRL');
  });

  it('only the super-admin reads whether there is a new version (107-version-notice 1)', async () => {
    expect((await as().get('/admin/version')).statusCode).toBe(401);
    expect((await as(superCookie).get('/admin/version')).json()).toMatchObject({
      current: 'v1.0.0',
      latest: { tag: 'v1.1.0' },
      update: true,
    });
  });

  it('the super-admin logs in to the default agency and the login is audited (criteria 7, 32)', async () => {
    const c = await login('root');
    const me = (await as(c).get('/me')).json();
    // 45-default-org criterion 4 changed this claim: setup made them master of the default agency
    expect(me).toMatchObject({ isSuperAdmin: true, activeAgencyId: defaultAgencyId });
    const rows = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'user.login'));
    expect(rows.some((r) => r.agencyId === defaultAgencyId)).toBe(true);
  });

  it('creates an agency with a master link, and the master joins (criteria 4-6)', async () => {
    const before = await as(superCookie).get('/admin/agencies');
    // 45-default-org criterion 7: only the default agency so far
    expect(before.json()).toMatchObject([{ id: defaultAgencyId, isDefault: true }]);
    const res = await as(superCookie).send('POST', '/admin/agencies', {
      name: 'Agência Sol',
      slug: `sol-${run}`,
      limits: { companies: 3 },
      masterEmail: email('mario'),
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    agencyId = body.agency.id;
    expect(body.agency).toMatchObject({
      status: 'active',
      limits: { companies: 3 },
      // 86-agency-first-company criterion 1: born with its default company
      usage: { companies: 1 },
    });
    expect(body.invitation.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const dup = await as(superCookie).send('POST', '/admin/agencies', {
      name: 'Outra',
      slug: `sol-${run}`,
      limits: {},
      masterEmail: email('z'),
    });
    expect(dup.json()).toEqual({ error: 'slug_taken' });

    const token = tokenOf(body.invitation);
    const view = await as().get(`/invitations/${token}`);
    expect(view.json()).toMatchObject({
      agencyName: 'Agência Sol',
      companyName: null,
      role: 'master',
      email: email('mario'),
      accountExists: false,
    });
    const acc = await as().send('POST', `/invitations/${token}/accept`, {
      name: 'Mario',
      password: PASSWORD,
    });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({
      isMaster: true,
      activeAgencyId: agencyId,
      canManageTeam: true,
      companies: [{ name: 'Agência Sol', isDefault: true }],
    });
    masterCookie = cookieOf(acc);
    const used = await as().get(`/invitations/${token}`);
    expect(used.statusCode).toBe(410);
    expect(used.json()).toEqual({ error: 'used' });
    expect((await as().get('/invitations/unknown-token')).statusCode).toBe(404);
  });

  it('masterSelf makes the super-admin master with no invitation (45-default-org criterion 8)', async () => {
    const res = await as(superCookie).send('POST', '/admin/agencies', {
      name: 'Agência Própria',
      slug: `propria-${run}`,
      limits: {},
      masterSelf: true,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ invitation: null, master: true });
    const me = (await as(superCookie).get('/me')).json();
    expect(me.agencies.map((a: { name: string }) => a.name)).toContain('Agência Própria');
    const noEmail = await as(superCookie).send('POST', '/admin/agencies', {
      name: 'Sem master',
      slug: `semmaster-${run}`,
      limits: {},
    });
    expect(noEmail.json()).toEqual({ error: 'invalid_request' });
    const list = (await as(superCookie).get('/admin/agencies')).json();
    expect(list[0]).toMatchObject({ id: defaultAgencyId, isDefault: true });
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
      agencies: expect.arrayContaining([
        expect.objectContaining({ id: defaultAgencyId, masterOf: 1, companies: [] }),
      ]),
    });
    expect(one.body).not.toMatch(/hash|token/i);
    expect((await get(`/admin/accounts/${randomUUID()}`)).statusCode).toBe(404);
    for (const page of ['0', 'x', '1.5', '99999999999999999999'])
      expect((await get(`/admin/accounts?page=${page}`)).statusCode, page).toBe(400);
    expect((await get('/admin/accounts?q=%00')).statusCode).toBe(400);
    // the panel of the version before still asks by e-mail while a deploy runs
    const old = await get(`/admin/users?email=${encodeURIComponent(email('root'))}`);
    expect(old.json()).toMatchObject({ email: email('root'), isSuperAdmin: true });
    expect(old.json().agencies.length).toBeGreaterThan(0);
  });

  it('a non super-admin gets 403 on /admin (criterion 3)', async () => {
    for (const path of ['/admin/accounts', `/admin/accounts/${randomUUID()}`, '/admin/version']) {
      expect((await as(masterCookie).get(path)).statusCode).toBe(403);
      expect((await as().get(path)).statusCode).toBe(401);
    }
    const r = await as(masterCookie).get('/admin/agencies');
    expect(r.statusCode).toBe(403);
    // turning the flag off takes effect on the next request
    const root = await login('root');
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.users)
        .set({ isSuperAdmin: false })
        .where(eq(schema.users.email, email('root'))),
    );
    expect((await as(root).get('/admin/agencies')).statusCode).toBe(403);
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.users)
        .set({ isSuperAdmin: true })
        .where(eq(schema.users.email, email('root'))),
    );
    expect((await as(root).get('/admin/agencies')).statusCode).toBe(200);
  });
});

let companyX = '';
let companyY = '';

describe('S3/S4: companies, limits and the team', () => {
  it('creates companies up to the limit (criteria 13, 17)', async () => {
    const m = as(masterCookie);
    const x = await m.send('POST', '/account/companies', { name: 'Padaria' });
    expect(x.statusCode).toBe(201);
    companyX = x.json().id;
    companyY = (await m.send('POST', '/account/companies', { name: 'Oficina' })).json().id;
    const third = await m.send('POST', '/account/companies', { name: 'Terceira' });
    expect(third.statusCode).toBe(422);
    expect(third.json()).toEqual({ error: 'limit_reached', limit: 'companies', max: 3 });
    const renamed = await m.send('PATCH', `/account/companies/${companyY}`, { name: 'Oficina 2' });
    expect(renamed.json()).toMatchObject({ name: 'Oficina 2' });
    const list = (await m.get('/account/companies')).json();
    expect(list.map((c: { name: string }) => c.name)).toEqual([
      'Agência Sol',
      'Oficina 2',
      'Padaria',
    ]);
  });

  it('the super-admin limits a workspace, and its numbers stop there (118 criterion 12)', async () => {
    const url = `/admin/workspaces/${companyX}`;
    const limits = { numbers: 1, users: null };
    expect((await as(masterCookie).send('PATCH', url, { limits })).statusCode).toBe(403);
    expect((await as(masterCookie).get('/admin/workspaces')).statusCode).toBe(403);
    expect(
      (await as(superCookie).send('PATCH', url, { limits: { companies: 1 } })).statusCode,
    ).toBe(400);
    expect((await as(superCookie).send('PATCH', url, { limits })).json()).toMatchObject({
      id: companyX,
      limits: { numbers: 1 },
    });
    const m = as(masterCookie);
    const add = (companyId: string, label: string) =>
      m.send('POST', '/numbers', { companyId, label });
    expect((await add(companyX, 'Balcão')).statusCode).toBe(201);
    const two = await add(companyX, 'Outro');
    expect(two.statusCode).toBe(422);
    expect(two.json()).toEqual({ error: 'limit_reached', limit: 'numbers', max: 1 });
    const list = (await as(superCookie).get('/admin/workspaces')).json();
    expect(list.find((w: { id: string }) => w.id === companyX)).toMatchObject({
      usage: { numbers: 1 },
    });
  });

  it('invites a company admin and an agent; the admin manages only agents (criteria 19, 22)', async () => {
    const m = as(masterCookie);
    const inv = await m.send('POST', '/account/invitations', {
      email: email('carla'),
      role: 'admin',
      companyId: companyX,
    });
    expect(inv.statusCode).toBe(201);
    const carla = cookieOf(
      await as().send('POST', `/invitations/${inv.json().token}/accept`, {
        name: 'Carla',
        password: PASSWORD,
      }),
    );
    const c = as(carla);
    expect((await c.get('/me')).json()).toMatchObject({ canManageTeam: true, isMaster: false });
    const agentInv = await c.send('POST', '/account/invitations', {
      email: email('ana'),
      role: 'agent',
      companyId: companyX,
    });
    expect(agentInv.statusCode).toBe(201);
    const adminInv = await c.send('POST', '/account/invitations', {
      email: email('b'),
      role: 'admin',
      companyId: companyX,
    });
    expect(adminInv.statusCode).toBe(403);
    const other = await c.send('POST', '/account/invitations', {
      email: email('b'),
      role: 'agent',
      companyId: companyY,
    });
    // a sibling company answers 403 since 29-accounts-security (criterion 8, AD-048)
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual({ error: 'forbidden' });
    expect((await c.get('/account/audit')).statusCode).toBe(403);
    await as().send('POST', `/invitations/${agentInv.json().token}/accept`, {
      name: 'Ana',
      password: PASSWORD,
    });
    const ana = await login('ana');
    expect((await as(ana).get('/account/members')).statusCode).toBe(403);
    // the admin removes the agent; DELETE works through inject as it will through the proxy
    const members = (await c.get('/account/members')).json() as { id: string; email: string }[];
    const anaId = members.find((x) => x.email === email('ana'))?.id;
    const del = await c.send('DELETE', `/account/companies/${companyX}/members/${anaId}`);
    expect(del.statusCode).toBe(204);
    const carlaId = members.find((x) => x.email === email('carla'))?.id;
    // Carla is X's only admin: she cannot leave it (29-accounts-security criterion 14)
    const self = await c.send('DELETE', `/account/companies/${companyX}/members/${carlaId}`);
    expect(self.statusCode).toBe(409);
    expect(self.json()).toEqual({ error: 'last_admin' });
    expect(
      (await c.send('PUT', `/account/companies/${companyX}/members/${carlaId}`, { role: 'agent' }))
        .statusCode,
    ).toBe(409);
    expect(
      (await c.send('PUT', `/account/companies/${companyX}/members/${anaId}`, { role: 'admin' }))
        .statusCode,
    ).toBe(403);
    // removing someone in a sibling company: 403, not 404 (criterion 9)
    expect(
      (await c.send('DELETE', `/account/companies/${companyY}/members/${anaId}`)).statusCode,
    ).toBe(403);
    // a master sets roles with PUT
    const put = await m.send('PUT', `/account/companies/${companyY}/members/${carlaId}`, {
      role: 'agent',
    });
    expect(put.json()).toMatchObject({ role: 'agent' });
  });

  it('revokes an invitation with DELETE and lists the rest (criterion 28)', async () => {
    const m = as(masterCookie);
    const inv = (
      await m.send('POST', '/account/invitations', { email: email('zz'), role: 'master' })
    ).json();
    const list = (await m.get('/account/invitations')).json() as { id: string; state: string }[];
    expect(list.find((i) => i.id === inv.id)?.state).toBe('pending');
    expect((await m.send('DELETE', `/account/invitations/${inv.id}`)).statusCode).toBe(204);
    expect((await as().get(`/invitations/${inv.token}`)).json()).toEqual({ error: 'revoked' });
  });

  it('the last master cannot leave (criterion 23)', async () => {
    const me = (await as(masterCookie).get('/me')).json();
    const r = await as(masterCookie).send('DELETE', `/account/masters/${me.user.id}`);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'last_master' });
  });

  it('the master reads the agency audit log (criterion 33)', async () => {
    const r = await as(masterCookie).get('/account/audit');
    expect(r.statusCode).toBe(200);
    const actions = r.json().items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(
      expect.arrayContaining(['company.created', 'invitation.accepted', 'number.created']),
    );
  });
});

describe('S2: block and unblock (criteria 10, 11)', () => {
  it('blocks the agency: its people lose access; unblock returns it', async () => {
    const blocked = await as(superCookie).send('POST', `/admin/agencies/${agencyId}/block`);
    expect(blocked.json()).toMatchObject({ status: 'blocked' });
    expect((await as(masterCookie).get('/me')).json()).toMatchObject({ activeAgencyId: null });
    const ok = await as(superCookie).send('POST', `/admin/agencies/${agencyId}/unblock`);
    expect(ok.json()).toMatchObject({ status: 'active' });
    expect((await as(masterCookie).get('/me')).json()).toMatchObject({ activeAgencyId: agencyId });
  });

  it('edits limits with PATCH (criterion 9)', async () => {
    const r = await as(superCookie).send('PATCH', `/admin/agencies/${agencyId}`, {
      limits: { companies: 4 },
    });
    expect(r.json()).toMatchObject({ limits: { companies: 4 } });
  });
});

describe('S8: the super-admin stays out of inboxes (criterion 36)', () => {
  it('sees no conversation or number of an agency', async () => {
    const s = as(superCookie);
    expect((await s.get('/conversations')).json()).toEqual({ items: [], nextCursor: null });
    expect((await s.get('/numbers')).json()).toEqual([]);
  });
});

describe('S6: resets and profile (criteria 30, 31)', () => {
  it('a master reset link sets a new password and ends sessions', async () => {
    const m = as(masterCookie);
    const members = (await m.get('/account/members')).json() as { id: string; email: string }[];
    const carlaId = members.find((x) => x.email === email('carla'))?.id;
    const r = await m.send('POST', `/account/members/${carlaId}/password-reset`);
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
    const rootId = (await as(superCookie).get('/me')).json().user.id;
    // the super-admin is never reset by a master
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.agencyMembers).values({ agencyId, userId: rootId }),
    );
    expect((await m.send('POST', `/account/members/${rootId}/password-reset`)).statusCode).toBe(
      403,
    );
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

  it('an invitation into a blocked agency answers 409 on the page and on accept (criteria 4, 6)', async () => {
    const ag = (
      await as(superCookie).send('POST', '/admin/agencies', {
        name: 'Fechada',
        slug: `fechada-${run}`,
        limits: {},
        masterEmail: email('fechada'),
      })
    ).json();
    const token = ag.invitation.token as string;
    const id = ag.agency?.id ?? ag.id;
    await as(superCookie).send('POST', `/admin/agencies/${id}/block`);
    const view = await as().get(`/invitations/${token}`);
    expect(view.statusCode).toBe(409);
    expect(view.json()).toEqual({ error: 'agency_blocked' });
    const acc = await as().send('POST', `/invitations/${token}/accept`, {
      name: 'F',
      password: PASSWORD,
    });
    expect(acc.statusCode).toBe(409);
    await as(superCookie).send('POST', `/admin/agencies/${id}/unblock`);
    expect((await as().get(`/invitations/${token}`)).statusCode).toBe(200);
  });
});
