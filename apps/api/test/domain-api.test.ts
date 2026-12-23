import { randomBytes } from 'node:crypto';
import {
  createDb,
  type DbHandle,
  type HttpsResult,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { DnsAnswers, DomainNet } from '../src/domain-net.js';

// 52-agency-domains through the api, with a stand-in for the DNS and the HTTPS probe.

const redis = new Redis(
  process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379',
  { maxRetriesPerRequest: null },
);
const run = randomBytes(3).toString('hex');
const PASSWORD = 'correct horse battery';
const TARGET = 'clientes.example.com';
const D = `painel-${run}.sol.com.br`;
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let on: FastifyInstance;
let off: FastifyInstance;
let agencyId = '';
let master = '';
let admin = '';
let root = '';
let rootmaster = '';
let login: (n: string) => Promise<string>;
let companyId = '';

let dns: DnsAnswers | null = { txt: [], addresses: [] };
let https: HttpsResult = 'unreachable';
/** Runs while the "handshake" happens, as the edge would ask then. */
let duringProbe: () => Promise<void> = async () => undefined;
const probed: string[] = [];
const net: DomainNet = {
  zoneOf: async () => 'sol.com.br',
  lookup: async () => dns,
  addressesOf: async () => ['203.0.113.7'],
  probe: async (domain, answer) => {
    probed.push(domain);
    await duringProbe();
    return https === 'ok' &&
      !answer({ agencyId: null, companyId: null }) &&
      !answer({ agencyId, companyId: null })
      ? 'other_site'
      : https;
  },
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'Sol', slug: `sol-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    agencyId = a.id;
    const [x] = await tx.insert(schema.companies).values({ agencyId, name: 'X' }).returning();
    const [m, c, , rm, ra] = await tx
      .insert(schema.users)
      .values(
        ['master', 'admin', 'root', 'rootmaster', 'rootadmin'].map((n) => ({
          name: n,
          email: `${n}-${run}@x.com`,
          passwordHash: hash,
          isSuperAdmin: n.startsWith('root'),
        })),
      )
      .returning();
    if (!x || !m || !c || !rm || !ra) throw new Error('seed');
    companyId = x.id;
    await tx.insert(schema.agencyMembers).values([m, rm].map((u) => ({ agencyId, userId: u.id })));
    await tx
      .insert(schema.companyMembers)
      .values(
        [c, ra].map((u) => ({ agencyId, companyId: x.id, userId: u.id, role: 'admin' as const })),
      );
  });
  const base = { db: appDb.db, ownerDb: owner.db, redis };
  on = buildApp({ checks: {}, inbox: { ...base, domains: { targetHost: TARGET, net } } });
  off = buildApp({ checks: {}, inbox: { ...base, domains: { targetHost: '', net } } });
  login = async (n: string) => {
    const res = await on.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'x-sb-csrf': '1' },
      payload: { email: `${n}-${run}@x.com`, password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    return String(res.headers['set-cookie']).split(';')[0] as string;
  };
  master = await login('master');
  admin = await login('admin');
  root = await login('root');
  rootmaster = await login('rootmaster');
});
afterAll(async () => {
  await on?.close();
  await off?.close();
  redis.disconnect();
  await appDb?.close();
  await owner?.close();
  await tdb?.drop();
});

type Method = 'GET' | 'PUT' | 'POST' | 'DELETE';
async function call(
  method: Method,
  url: string,
  o: { cookie?: string; payload?: object; app?: FastifyInstance; host?: string } = {},
) {
  const res = await (o.app ?? on).inject({
    method,
    url,
    headers: {
      cookie: o.cookie ?? master,
      'x-sb-csrf': '1',
      'x-forwarded-host': o.host ?? 'app.example.com',
    },
    ...(o.payload ? { payload: o.payload } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function check() {
  await redis.del(`domain:check:${agencyId}:pace`);
  return (await call('POST', '/account/domain/check')).body;
}
const allowed = async (d: string) =>
  (await on.inject({ url: `/internal/tls-allowed?domain=${d}` })).statusCode;

describe('who and when (criteria 2, 18, 19)', () => {
  it('master only', async () => {
    for (const [method, url] of [
      ['GET', '/account/domain'],
      ['PUT', '/account/domain'],
      ['POST', '/account/domain/check'],
      ['DELETE', `/account/domain/${D}`],
    ] as const) {
      expect((await call(method, url, { cookie: admin })).status).toBe(403);
      expect((await call(method, url, { cookie: 'x=1' })).status).toBe(401);
    }
  });
  it('off: nothing to register or remove', async () => {
    const o = { app: off };
    expect((await call('GET', '/account/domain', o)).body).toEqual({
      enabled: false,
      byHand: false,
      live: null,
      claim: null,
    });
    const put = await call('PUT', '/account/domain', { ...o, payload: { domain: D } });
    expect([put.status, put.body.error]).toEqual([409, 'domains_disabled']);
    expect((await call('DELETE', `/account/domain/${D}`, o)).status).toBe(409);
  });
  it('off: a super-admin who is a master sets it by hand, for the agency or a company', async () => {
    const H = 'hand.sol.com.br';
    const o = { app: off, cookie: rootmaster };
    const put = (base: string, domain: string, extra: object = {}) =>
      call('PUT', `${base}/domain`, { ...o, ...extra, payload: { domain } });
    const x = `/account/companies/${companyId}`;
    // a super-admin of no agency or only a company's admin, and a company admin, get nothing new
    expect((await put(x, H, { cookie: root })).status).toBe(403);
    expect((await put(x, H, { cookie: admin })).body.error).toBe('domains_disabled');

    const rootadmin = await login('rootadmin');
    expect((await put(x, H, { cookie: rootadmin })).body.error).toBe('domains_disabled');
    expect((await call('GET', `${x}/domain`, { ...o, cookie: rootadmin })).body.byHand).toBe(false);

    const agency = await put('/account', H);
    expect([agency.status, agency.body.byHand, agency.body.live.domain]).toEqual([200, true, H]);
    // moving it to a company: free it first, from another address
    expect((await put(x, H)).body.error).toBe('domain_taken');
    expect((await call('DELETE', `/account/domain/${H}`, { ...o, host: H })).body.error).toBe(
      'domain_in_use',
    );
    expect((await put('/account', 'other.sol.com.br', { host: H })).body.error).toBe(
      'domain_in_use',
    );
    expect((await call('DELETE', `/account/domain/${H}`, o)).body.live).toBeNull();
    expect((await put(x, 'app.example.com')).body.error).toBe('domain_in_use');
    expect((await put(x, 'no dots')).body.error).toBe('invalid_domain');
    expect((await put(x, H)).body.live).toMatchObject({ domain: H, status: 'verified' });
    const audits = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'company.domain_set'));
    expect(audits.map((a) => [a.companyId, a.detail])).toEqual([
      [companyId, { from: null, to: H, company: 'X' }],
    ]);
    const brand = await call('GET', '/branding', { app: off, host: H, cookie: 'x=1' });
    expect(brand.body).toMatchObject({ companyId, pinned: true });
    // on that domain the super-admin has no instance power
    expect((await call('GET', `${x}/domain`, { ...o, host: H })).status).toBe(401);
    expect((await call('DELETE', `${x}/domain/${H}`, o)).body.live).toBeNull();
    // with registration on, the proof is asked of a super-admin too
    const proof = await call('PUT', '/account/domain', {
      cookie: rootmaster,
      payload: { domain: H },
    });
    expect([proof.body.byHand, proof.body.live, proof.body.claim.status]).toEqual([
      false,
      null,
      'pending',
    ]);
    await call('DELETE', `/account/domain/${H}`, { cookie: rootmaster });
  });
});

describe('the domain of any agency, by the super-admin (104-one-domain-place)', () => {
  it('sets, registers and removes it without working there; nobody else', async () => {
    const url = `/admin/agencies/${agencyId}/domain`;
    const H = 'operador.sol.com.br';
    const payload = { domain: H };
    expect((await call('GET', url)).status).toBe(403);
    expect((await call('PUT', url, { cookie: admin, payload })).status).toBe(403);
    const missing = `/admin/agencies/${companyId}/domain`;
    expect((await call('GET', missing, { cookie: root })).status).toBe(404);

    const hand = await call('PUT', url, { app: off, cookie: root, payload });
    expect([hand.status, hand.body.byHand, hand.body.live.domain]).toEqual([200, true, H]);
    expect((await call('DELETE', `${url}/${H}`, { app: off, cookie: root })).body.live).toBeNull();
    const proof = await call('PUT', url, { cookie: root, payload });
    expect([proof.body.byHand, proof.body.claim.status]).toEqual([false, 'pending']);
    // the same host for a company of that agency
    const again = await call('PUT', `/account/companies/${companyId}/domain`, { payload });
    expect([again.status, again.body.error]).toEqual([409, 'domain_taken']);
    expect((await call('DELETE', `${url}/${H}`, { cookie: root })).body.claim).toBeNull();
  });
});

describe('from the form to the certificate (criteria 1, 3, 10, 11, 14)', () => {
  it('registers, verifies, gets its certificate and goes live', async () => {
    expect((await call('PUT', '/account/domain', { payload: { domain: 'x' } })).status).toBe(400);
    const { body } = await call('PUT', '/account/domain', { payload: { domain: D } });
    const token = /^superbaileys-verify=([0-9a-f]{32})$/.exec(body.claim.records[0].value)?.[1];
    expect(token).toBeTruthy();
    expect(body.claim.records.map((r: { shortName: string }) => r.shortName)).toEqual([
      `_superbaileys.painel-${run}`,
      `painel-${run}`,
      `painel-${run}`,
    ]);
    expect((await check()).claim).toMatchObject({
      status: 'pending',
      problems: ['txt_missing', 'address_missing'],
    });
    expect(probed).toEqual([]);
    expect(await allowed(D)).toBe(403);

    dns = { txt: [`superbaileys-verify=${token}`], addresses: ['203.0.113.7'] };
    https = 'certificate';
    let seen = 0;
    duringProbe = async () => {
      seen = await allowed(D);
    };
    expect((await check()).claim).toMatchObject({ status: 'verified', problems: [] });
    // the permission is already committed while the certificate is being issued
    expect(seen).toBe(200);
    https = 'ok';
    expect(await check()).toMatchObject({ claim: null, live: { domain: D, status: 'active' } });
    https = 'other_site';
    expect((await check()).live).toMatchObject({ status: 'error', problems: ['other_site'] });
  });
  it('an extra check inside 10 seconds returns the last state', async () => {
    const before = probed.length;
    await call('POST', '/account/domain/check');
    expect(probed.length).toBe(before);
  });
  it('cannot remove the domain in use; from the main host it can', async () => {
    const url = `/account/domain/${D}`;
    expect((await call('DELETE', url, { host: D })).body.error).toBe('domain_in_use');
    expect((await call('DELETE', url)).body).toEqual({
      enabled: true,
      byHand: false,
      live: null,
      claim: null,
    });
    expect(await allowed(D)).toBe(403);
    const [a] = await owner.db
      .select()
      .from(schema.agencies)
      .where(eq(schema.agencies.id, agencyId));
    expect([a?.domain, a?.domainSetup]).toEqual([null, null]);
  });
  it('the permission route needs a domain', async () => {
    expect((await on.inject({ url: '/internal/tls-allowed' })).statusCode).toBe(403);
    expect((await on.inject({ url: '/internal/tls-allowed?domain=a&domain=b' })).statusCode).toBe(
      403,
    );
  });
});
