import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Manager, manageCtx, setAgencyStatus } from '../src/accounts.js';
import {
  addressResult,
  claimDomain,
  domainView,
  getPanelDomain,
  nameInZone,
  recordClaimDns,
  recordClaimHttps,
  recordLiveHttps,
  removeDomain,
  tlsAllowed,
  txtResult,
} from '../src/agency-domains.js';
import { pinnedPanel, setAgencyDomain } from '../src/branding.js';
import { createDb, type DbHandle } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import { agencies, agencyMembers, auditLog, users } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 52-agency-domains: claim, DNS proof, HTTPS, going live and the edge's permission.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let mA: Manager;
let mB: Manager;
const SUPER = { id: null, name: 'Plataforma' };
const TARGET = { host: 'clientes.example.com', addresses: ['203.0.113.7'] };
const T0 = new Date('2026-12-21T12:00:00Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

const as = <T>(m: Manager, fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, manageCtx(m), fn);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

async function err(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof InboxError) return `${e.status} ${e.code}`;
    throw e;
  }
  return 'ok';
}
const claim = (
  m: Manager,
  domain: string,
  token: string,
  extra: { requestHost?: string; now?: Date } = {},
) =>
  as(m, (tx) =>
    claimDomain(tx, m, null, {
      domain,
      token,
      zone: null,
      requestHost: 'app.example.com',
      targetHost: TARGET.host,
      ...extra,
    }),
  );
const good = (token: string) => ({
  txt: [`superbaileys-verify=${token}`],
  addresses: TARGET.addresses,
  target: TARGET.addresses,
});
const view = async (m: Manager, now?: Date) =>
  domainView(await as(m, (tx) => getPanelDomain(tx, m, null)), TARGET, now);
const actions = async (m: Manager) =>
  (
    await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.agencyId, m.agencyId))
      .orderBy(auditLog.createdAt)
  ).map((r) => r.action);
async function golive(m: Manager, domain: string, token: string) {
  await claim(m, domain, token);
  await as(m, (tx) => recordClaimDns(tx, m, null, { domain, token }, good(token)));
  await as(m, (tx) => recordClaimHttps(tx, m, null, { domain, token }, 'ok'));
}
async function reset() {
  await owner.db.update(agencies).set({ domain: null, domainSetup: null, status: 'active' });
  await owner.db.delete(auditLog);
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 4 });
  const make = async (n: string): Promise<Manager> => {
    const [a] = await owner.db.insert(agencies).values({ name: n, slug: n }).returning();
    const [u] = await owner.db
      .insert(users)
      .values({ name: n, email: `${n}@x.com`, passwordHash: 'x' })
      .returning();
    if (!a || !u) throw new Error('seed');
    await owner.db.insert(agencyMembers).values({ agencyId: a.id, userId: u.id });
    return { id: u.id, name: n, agencyId: a.id, isMaster: true, adminCompanyIds: [] };
  };
  mA = await make('sol');
  mB = await make('lua');
});
afterAll(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
});

describe('reading the DNS (criteria 3, 4, 14)', () => {
  it('the TXT must hold this claim value', () => {
    expect(txtResult([], 'abc')).toBe('missing');
    expect(txtResult(['superbaileys-verify=other'], 'abc')).toBe('wrong');
    expect(txtResult(['v=spf1', 'superbaileys-verify=abc'], 'abc')).toBe('ok');
    expect(txtResult(['superbaileys-verify=abcd'], 'abc')).toBe('wrong');
  });
  it('every address must be the target', () => {
    const t = ['203.0.113.7', '2001:db8::7'];
    expect(addressResult([], t)).toBe('missing');
    expect(addressResult(['203.0.113.7'], t)).toBe('ok');
    expect(addressResult(['203.0.113.7', '2001:db8::7'], t)).toBe('ok');
    expect(addressResult(['203.0.113.7', '198.51.100.1'], t)).toBe('elsewhere');
    expect(addressResult(['203.0.113.7', '2001:db8::1'], t)).toBe('extra_v6');
    expect(addressResult(['2001:db8::1'], t)).toBe('elsewhere');
    expect(addressResult(['104.16.1.1', '2606:4700::1'], t)).toBe('proxied');
  });
  it('names relative to the zone', () => {
    expect(nameInZone('painel.agencia.com.br', 'agencia.com.br')).toBe('painel');
    expect(nameInZone('_superbaileys.agencia.com.br', 'agencia.com.br')).toBe('_superbaileys');
    expect(nameInZone('agencia.com.br', 'agencia.com.br')).toBe('@');
    expect(nameInZone('painel.outraagencia.com.br', 'agencia.com.br')).toBeNull();
    expect(nameInZone('painel.agencia.com.br', null)).toBeNull();
  });
});

describe('claim to live (criteria 1, 3, 7, 10, 11)', () => {
  it('nothing public changes until the TXT, the address and HTTPS are right', async () => {
    await reset();
    const d = 'painel.sol.com.br';
    const of = { domain: d, token: 't1' };
    await claim(mA, ' Painel.Sol.com.br. ', 't1');
    await claim(mA, d, 'ignored'); // the same pending domain keeps its token
    expect((await view(mA)).claim).toMatchObject({ domain: d, status: 'pending', problems: [] });
    expect((await view(mA)).claim?.records.map((r) => [r.type, r.name, r.value])).toEqual([
      ['TXT', `_superbaileys.${d}`, 'superbaileys-verify=t1'],
      ['CNAME', d, TARGET.host],
      ['A', d, '203.0.113.7'],
    ]);
    expect(await pinnedPanel(app.db, d)).toBeNull();
    expect(await tlsAllowed(app.db, d)).toBe(false);

    const dns = (l: Parameters<typeof recordClaimDns>[4]) =>
      as(mA, (tx) => recordClaimDns(tx, mA, null, of, l, T0));
    expect(await dns({ ...good('t1'), addresses: ['198.51.100.1'] })).toBe(false);
    expect((await view(mA)).claim).toMatchObject({
      status: 'pending',
      problems: ['address_elsewhere'],
      found: ['198.51.100.1'],
    });
    expect(await dns({ ...good('t1'), txt: ['superbaileys-verify=t2'] })).toBe(false);
    expect((await view(mA)).claim?.problems).toEqual(['txt_wrong']);
    // a failed lookup keeps what was known
    expect(await dns(null)).toBe(false);
    expect((await view(mA)).claim?.problems).toEqual(['lookup_failed', 'txt_wrong']);

    expect(await dns(good('t1'))).toBe(true);
    expect((await view(mA, later(1000))).claim).toMatchObject({ status: 'verified', problems: [] });
    expect(await tlsAllowed(app.db, 'PAINEL.sol.com.br')).toBe(true);
    expect(await pinnedPanel(app.db, d)).toBeNull();

    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'certificate', later(1000)));
    expect((await view(mA, later(9 * 60_000))).claim).toMatchObject({
      status: 'verified',
      problems: [],
    });
    expect((await view(mA, later(11 * 60_000))).claim).toMatchObject({
      status: 'error',
      problems: ['certificate'],
    });

    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'ok'));
    expect(await view(mA)).toMatchObject({ claim: null, live: { domain: d, status: 'active' } });
    expect(await pinnedPanel(app.db, d)).toEqual({ agencyId: mA.agencyId, companyId: null });
    expect(await actions(mA)).toEqual([
      'agency.domain_requested',
      'agency.domain_verified',
      'agency.domain_set',
    ]);
  });

  it('a result applies only to the claim it was made for (break C2)', async () => {
    await reset();
    await claim(mA, 'x.evil.com', 'slow');
    await as(mA, (tx) => removeDomain(tx, mA, null, 'x.evil.com', ''));
    await claim(mA, 'app.victim.com', 'other');
    const of = { domain: 'x.evil.com', token: 'slow' };
    expect(await as(mA, (tx) => recordClaimDns(tx, mA, null, of, good('slow')))).toBe(false);
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'ok'));
    expect(await tlsAllowed(app.db, 'app.victim.com')).toBe(false);
    expect(await view(mA)).toMatchObject({ live: null, claim: { status: 'pending' } });
    // an unverified claim never goes live on HTTPS alone
    const own = { domain: 'app.victim.com', token: 'other' };
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, own, 'ok'));
    expect((await view(mA)).live).toBeNull();
  });

  it('the live domain stays until the new one answers over HTTPS (break C1)', async () => {
    await reset();
    await golive(mA, 'old.sol.com.br', 'o');
    const of = { domain: 'new.sol.com.br', token: 'n' };
    await claim(mA, of.domain, of.token);
    await as(mA, (tx) => recordClaimDns(tx, mA, null, of, good('n')));
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'unreachable'));
    expect(await pinnedPanel(app.db, 'old.sol.com.br')).toEqual({
      agencyId: mA.agencyId,
      companyId: null,
    });
    expect(await tlsAllowed(app.db, 'old.sol.com.br')).toBe(true);
    expect((await view(mA)).live?.domain).toBe('old.sol.com.br');
    // the records went wrong after the verification: HTTPS alone does not switch
    await as(mA, (tx) => recordClaimDns(tx, mA, null, of, { ...good('n'), txt: [] }));
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'ok'));
    expect((await view(mA)).live?.domain).toBe('old.sol.com.br');
    await as(mA, (tx) => recordClaimDns(tx, mA, null, of, good('n')));
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'ok'));
    expect((await view(mA)).live?.domain).toBe('new.sol.com.br');
    expect(await tlsAllowed(app.db, 'old.sol.com.br')).toBe(false);
  });
});

describe('refusals (criteria 5, 6, 8, 18)', () => {
  it('taken when registering and when going live', async () => {
    await reset();
    await golive(mB, 'lua.example.org', 'b');
    expect(await err(claim(mA, 'LUA.example.org', 'a'))).toBe('409 domain_taken');
    const of = { domain: 'race.example.org', token: 'a' };
    const byOperator = () =>
      sys((tx) => setAgencyDomain(tx, SUPER, mB.agencyId, of.domain, 'app.example.com'));
    await claim(mA, of.domain, of.token);
    expect(await err(byOperator())).toBe('409 domain_taken');
    await as(mA, (tx) => removeDomain(tx, mA, null, of.domain, 'app.example.com'));
    // a registration left for over a week no longer keeps the host
    const old = new Date(Date.now() - 8 * 24 * 3600_000);
    await claim(mA, of.domain, of.token, { now: old });
    await as(mA, (tx) => recordClaimDns(tx, mA, null, of, good('a'), old));
    await byOperator();
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'ok'));
    expect(await view(mA)).toMatchObject({
      live: null,
      claim: { status: 'error', problems: ['taken'] },
    });
    // the real probe sees the other agency's brand there (review finding 2)
    const later = new Date(Date.now() + 11 * 60_000);
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, of, 'other_site', later));
    const row = await as(mA, (tx) => getPanelDomain(tx, mA, null));
    expect(domainView(row, TARGET, later).claim).toMatchObject({
      status: 'error',
      problems: ['taken'],
    });
    expect(await pinnedPanel(app.db, of.domain)).toEqual({
      agencyId: mB.agencyId,
      companyId: null,
    });
  });
  it('a registration holds the host for a week; whoever proves it first has it', async () => {
    await reset();
    const D = 'espera.example.org';
    await claim(mA, D, 'a');
    expect(await err(claim(mB, 'ESPERA.example.org.', 'b'))).toBe('409 domain_taken');
    // two at once: the database lets one through
    const both = await Promise.all([
      err(claim(mA, 'junto.example.org', 'a')),
      err(claim(mB, 'junto.example.org', 'b')),
    ]);
    expect(both.sort()).toEqual(['409 domain_taken', 'ok']);

    await reset();
    await claim(mA, D, 'a', { now: new Date(Date.now() - 8 * 24 * 3600_000) });
    await claim(mB, D, 'b');
    // by hand there is no proof, so the newer registration is respected
    expect(
      await err(sys((tx) => setAgencyDomain(tx, SUPER, mA.agencyId, D, 'app.example.com'))),
    ).toBe('409 domain_taken');
    // the first one may still prove itself, and then the second learns that it is taken
    const a = { domain: D, token: 'a' };
    const b = { domain: D, token: 'b' };
    await as(mA, (tx) => recordClaimDns(tx, mA, null, a, good('a')));
    await as(mA, (tx) => recordClaimHttps(tx, mA, null, a, 'ok'));
    expect((await view(mA)).live?.domain).toBe(D);
    await as(mB, (tx) => recordClaimDns(tx, mB, null, b, good('b')));
    await as(mB, (tx) => recordClaimHttps(tx, mB, null, b, 'ok'));
    expect((await view(mB)).claim?.problems).toEqual(['taken']);
  });
  it('the host in use, the target and a non-master', async () => {
    await reset();
    expect(await err(claim(mA, 'app.example.com', 't'))).toBe('422 domain_in_use');
    expect(await err(claim(mA, TARGET.host, 't'))).toBe('422 domain_in_use');
    expect(await err(claim(mA, 'https://x.com', 't'))).toBe('400 invalid_domain');
    expect(await err(claim({ ...mA, isMaster: false }, 'a.b.com', 't'))).toBe('403 forbidden');
  });
  it('five verified domains in seven days', async () => {
    await reset();
    for (let i = 0; i < 5; i++) await golive(mA, `p${i}.sol.com.br`, `t${i}`);
    expect(await err(claim(mA, 'p5.sol.com.br', 't5'))).toBe('429 domain_limit');
    expect(await err(claim(mB, 'p5.lua.com.br', 't5'))).toBe('ok');
    const old = new Date(Date.now() - 8 * 24 * 3600_000);
    const [first] = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'agency.domain_verified'))
      .orderBy(auditLog.createdAt);
    await owner.db
      .update(auditLog)
      .set({ createdAt: old })
      .where(eq(auditLog.id, String(first?.id)));
    expect(await err(claim(mA, 'p5.sol.com.br', 't5'))).toBe('ok');
  });
  it('removing: the claim, the live one, not the one in use, not an unknown one', async () => {
    await reset();
    await golive(mA, 'a.sol.com.br', 'a');
    await claim(mA, 'b.sol.com.br', 'b');
    const rm = (d: string, host = 'app.example.com') =>
      err(as(mA, (tx) => removeDomain(tx, mA, null, d, host)));
    expect(await rm('c.sol.com.br')).toBe('404 not_found');
    expect(await rm('a.sol.com.br', 'a.sol.com.br:443')).toBe('422 domain_in_use');
    expect(await rm('b.sol.com.br')).toBe('ok');
    expect(await view(mA)).toMatchObject({ claim: null, live: { domain: 'a.sol.com.br' } });
    expect(await rm('a.sol.com.br')).toBe('ok');
    expect(await view(mA)).toMatchObject({ claim: null, live: null });
    expect(await tlsAllowed(app.db, 'a.sol.com.br')).toBe(false);
    expect((await actions(mA)).slice(-2)).toEqual(['agency.domain_cancelled', 'agency.domain_set']);
  });
});

describe('the operator and the edge (criteria 2, 10, 11)', () => {
  it('a domain set by the super-admin settles a claim and may get a certificate', async () => {
    await reset();
    await claim(mA, 'op.sol.com.br', 'x');
    await sys((tx) => setAgencyDomain(tx, SUPER, mA.agencyId, 'op.sol.com.br', 'app.example.com'));
    expect(await view(mA)).toMatchObject({
      claim: null,
      live: { domain: 'op.sol.com.br', status: 'verified' },
    });
    expect(await tlsAllowed(app.db, 'op.sol.com.br')).toBe(true);
    await as(mA, (tx) => recordLiveHttps(tx, mA, null, 'op.sol.com.br', 'other_site'));
    await as(mA, (tx) => recordLiveHttps(tx, mA, null, 'gone.sol.com.br', 'ok'));
    expect((await view(mA)).live).toMatchObject({ status: 'error', problems: ['other_site'] });
    // with the feature off the live domain still shows, the claim does not
    const row = await as(mA, (tx) => getPanelDomain(tx, mA, null));
    expect(domainView(row, null)).toMatchObject({ enabled: false, claim: null });
    expect(domainView(row, null).live?.domain).toBe('op.sol.com.br');
  });
  it('a blocked agency gets no certificate; unknown hosts neither', async () => {
    await sys((tx) => setAgencyStatus(tx, SUPER, mA.agencyId, 'blocked'));
    expect(await tlsAllowed(app.db, 'op.sol.com.br')).toBe(false);
    await sys((tx) => setAgencyStatus(tx, SUPER, mA.agencyId, 'active'));
    expect(await tlsAllowed(app.db, 'op.sol.com.br')).toBe(true);
    expect(await tlsAllowed(app.db, 'unknown.example')).toBe(false);
    expect(await tlsAllowed(app.db, '')).toBe(false);
  });
});
