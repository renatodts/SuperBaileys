import { eq, isNull, or } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Manager, manageCtx, setWorkspaceStatus } from '../src/accounts.js';
import { pinnedPanel } from '../src/branding.js';
import { createDb, type DbHandle } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import { settleWaitingDomain, waitingDomains } from '../src/legacy-organizations.js';
import { auditLog, users, workspaces } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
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
  setDomainByHand,
  tlsAllowed,
  txtResult,
} from '../src/workspace-domains.js';
import { agencies, createTestDatabase, insideOrganization, type TestDatabase } from './helpers.js';

// 52-agency-domains: claim, DNS proof, HTTPS, going live and the edge's permission.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
/** The admin of a workspace, and the organization the database still keeps for it. */
type Owner = Manager & { co: string; organizationId: string };
let mA: Owner;
let mB: Owner;
const SUPER = { id: null, name: 'Plataforma' };
const TARGET = { host: 'clientes.example.com', addresses: ['203.0.113.7'] };
const T0 = new Date('2026-12-21T12:00:00Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

const as = <T>(m: Owner, fn: Parameters<typeof withTenant<T>>[2]) =>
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
  m: Owner,
  domain: string,
  token: string,
  extra: { requestHost?: string; now?: Date } = {},
) =>
  as(m, (tx) =>
    claimDomain(tx, m, m.co, {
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
const view = async (m: Owner, now?: Date) =>
  domainView(await as(m, (tx) => getPanelDomain(tx, m, m.co)), TARGET, now);
const actions = async (m: Owner) =>
  (
    await owner.db
      .select()
      .from(auditLog)
      .where(or(eq(auditLog.workspaceId, m.co), isNull(auditLog.workspaceId)))
      .orderBy(auditLog.createdAt)
  ).map((r) => r.action);
async function golive(m: Owner, domain: string, token: string) {
  await claim(m, domain, token);
  await as(m, (tx) => recordClaimDns(tx, m, m.co, { domain, token }, good(token)));
  await as(m, (tx) => recordClaimHttps(tx, m, m.co, { domain, token }, 'ok'));
}
async function reset() {
  const none = { domain: null, domainSetup: null, status: 'active' as const };
  await owner.db.update(agencies).set(none);
  await owner.db.update(workspaces).set(none);
  await owner.db.delete(auditLog);
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 4 });
  const make = async (n: string): Promise<Owner> => {
    const [u] = await owner.db
      .insert(users)
      .values({ name: n, email: `${n}@x.com`, passwordHash: 'x' })
      .returning();
    const [c] = await owner.db.insert(workspaces).values({ name: n }).returning();
    if (!u || !c) throw new Error('seed');
    const organizationId = await insideOrganization(owner.db, { name: n }, c.id);
    return { id: u.id, name: n, adminWorkspaceIds: [c.id], co: c.id, organizationId };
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
      as(mA, (tx) => recordClaimDns(tx, mA, mA.co, of, l, T0));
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

    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'certificate', later(1000)));
    expect((await view(mA, later(9 * 60_000))).claim).toMatchObject({
      status: 'verified',
      problems: [],
    });
    expect((await view(mA, later(11 * 60_000))).claim).toMatchObject({
      status: 'error',
      problems: ['certificate'],
    });

    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'ok'));
    expect(await view(mA)).toMatchObject({ claim: null, live: { domain: d, status: 'active' } });
    expect(await pinnedPanel(app.db, d)).toEqual({ workspaceId: mA.co });
    expect(await actions(mA)).toEqual([
      'workspace.domain_requested',
      'workspace.domain_verified',
      'workspace.domain_set',
    ]);
  });

  it('a result applies only to the claim it was made for (break C2)', async () => {
    await reset();
    await claim(mA, 'x.evil.com', 'slow');
    await as(mA, (tx) => removeDomain(tx, mA, mA.co, 'x.evil.com', ''));
    await claim(mA, 'app.victim.com', 'other');
    const of = { domain: 'x.evil.com', token: 'slow' };
    expect(await as(mA, (tx) => recordClaimDns(tx, mA, mA.co, of, good('slow')))).toBe(false);
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'ok'));
    expect(await tlsAllowed(app.db, 'app.victim.com')).toBe(false);
    expect(await view(mA)).toMatchObject({ live: null, claim: { status: 'pending' } });
    // an unverified claim never goes live on HTTPS alone
    const own = { domain: 'app.victim.com', token: 'other' };
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, own, 'ok'));
    expect((await view(mA)).live).toBeNull();
  });

  it('the live domain stays until the new one answers over HTTPS (break C1)', async () => {
    await reset();
    await golive(mA, 'old.sol.com.br', 'o');
    const of = { domain: 'new.sol.com.br', token: 'n' };
    await claim(mA, of.domain, of.token);
    await as(mA, (tx) => recordClaimDns(tx, mA, mA.co, of, good('n')));
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'unreachable'));
    expect(await pinnedPanel(app.db, 'old.sol.com.br')).toEqual({
      workspaceId: mA.co,
    });
    expect(await tlsAllowed(app.db, 'old.sol.com.br')).toBe(true);
    expect((await view(mA)).live?.domain).toBe('old.sol.com.br');
    // the records went wrong after the verification: HTTPS alone does not switch
    await as(mA, (tx) => recordClaimDns(tx, mA, mA.co, of, { ...good('n'), txt: [] }));
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'ok'));
    expect((await view(mA)).live?.domain).toBe('old.sol.com.br');
    await as(mA, (tx) => recordClaimDns(tx, mA, mA.co, of, good('n')));
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'ok'));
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
      as(mB, (tx) => setDomainByHand(tx, mB, mB.co, of.domain, 'app.example.com'));
    await claim(mA, of.domain, of.token);
    expect(await err(byOperator())).toBe('409 domain_taken');
    await as(mA, (tx) => removeDomain(tx, mA, mA.co, of.domain, 'app.example.com'));
    // a registration left for over a week no longer keeps the host
    const old = new Date(Date.now() - 8 * 24 * 3600_000);
    await claim(mA, of.domain, of.token, { now: old });
    await as(mA, (tx) => recordClaimDns(tx, mA, mA.co, of, good('a'), old));
    await byOperator();
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'ok'));
    expect(await view(mA)).toMatchObject({
      live: null,
      claim: { status: 'error', problems: ['taken'] },
    });
    // the real probe sees the other workspace's brand there (review finding 2)
    const later = new Date(Date.now() + 11 * 60_000);
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, of, 'other_site', later));
    const row = await as(mA, (tx) => getPanelDomain(tx, mA, mA.co));
    expect(domainView(row, TARGET, later).claim).toMatchObject({
      status: 'error',
      problems: ['taken'],
    });
    expect(await pinnedPanel(app.db, of.domain)).toEqual({
      workspaceId: mB.co,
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
    expect(await err(as(mA, (tx) => setDomainByHand(tx, mA, mA.co, D, 'app.example.com')))).toBe(
      '409 domain_taken',
    );
    // the first one may still prove itself, and then the second learns that it is taken
    const a = { domain: D, token: 'a' };
    const b = { domain: D, token: 'b' };
    await as(mA, (tx) => recordClaimDns(tx, mA, mA.co, a, good('a')));
    await as(mA, (tx) => recordClaimHttps(tx, mA, mA.co, a, 'ok'));
    expect((await view(mA)).live?.domain).toBe(D);
    await as(mB, (tx) => recordClaimDns(tx, mB, mB.co, b, good('b')));
    await as(mB, (tx) => recordClaimHttps(tx, mB, mB.co, b, 'ok'));
    expect((await view(mB)).claim?.problems).toEqual(['taken']);
  });
  it('the host in use, the target and a non-master', async () => {
    await reset();
    expect(await err(claim(mA, 'app.example.com', 't'))).toBe('422 domain_in_use');
    expect(await err(claim(mA, TARGET.host, 't'))).toBe('422 domain_in_use');
    expect(await err(claim(mA, 'https://x.com', 't'))).toBe('400 invalid_domain');
    expect(await err(claim({ ...mA, adminWorkspaceIds: [] }, 'a.b.com', 't'))).toBe(
      '403 forbidden',
    );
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
      .where(eq(auditLog.action, 'workspace.domain_verified'))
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
      err(as(mA, (tx) => removeDomain(tx, mA, mA.co, d, host)));
    expect(await rm('c.sol.com.br')).toBe('404 not_found');
    expect(await rm('a.sol.com.br', 'a.sol.com.br:443')).toBe('422 domain_in_use');
    expect(await rm('b.sol.com.br')).toBe('ok');
    expect(await view(mA)).toMatchObject({ claim: null, live: { domain: 'a.sol.com.br' } });
    expect(await rm('a.sol.com.br')).toBe('ok');
    expect(await view(mA)).toMatchObject({ claim: null, live: null });
    expect(await tlsAllowed(app.db, 'a.sol.com.br')).toBe(false);
    expect((await actions(mA)).slice(-2)).toEqual([
      'workspace.domain_cancelled',
      'workspace.domain_set',
    ]);
  });
});

describe('the operator and the edge (criteria 2, 10, 11)', () => {
  it('a domain set by the super-admin settles a claim and may get a certificate', async () => {
    await reset();
    await claim(mA, 'op.sol.com.br', 'x');
    await as(mA, (tx) => setDomainByHand(tx, mA, mA.co, 'op.sol.com.br', 'app.example.com'));
    expect(await view(mA)).toMatchObject({
      claim: null,
      live: { domain: 'op.sol.com.br', status: 'verified' },
    });
    expect(await tlsAllowed(app.db, 'op.sol.com.br')).toBe(true);
    await as(mA, (tx) => recordLiveHttps(tx, mA, mA.co, 'op.sol.com.br', 'other_site'));
    await as(mA, (tx) => recordLiveHttps(tx, mA, mA.co, 'gone.sol.com.br', 'ok'));
    expect((await view(mA)).live).toMatchObject({ status: 'error', problems: ['other_site'] });
    // with the feature off the live domain still shows, the claim does not
    const row = await as(mA, (tx) => getPanelDomain(tx, mA, mA.co));
    expect(domainView(row, null)).toMatchObject({ enabled: false, claim: null });
    expect(domainView(row, null).live?.domain).toBe('op.sol.com.br');
  });
  it('an archived workspace gets no certificate; unknown hosts neither', async () => {
    await sys((tx) => setWorkspaceStatus(tx, mA, mA.co, 'archived'));
    expect(await tlsAllowed(app.db, 'op.sol.com.br')).toBe(false);
    await sys((tx) => setWorkspaceStatus(tx, mA, mA.co, 'active'));
    expect(await tlsAllowed(app.db, 'op.sol.com.br')).toBe(true);
    expect(await tlsAllowed(app.db, 'unknown.example')).toBe(false);
    expect(await tlsAllowed(app.db, '')).toBe(false);
  });
});

describe('domains with no workspace yet (118-workspaces-only criterion 10)', () => {
  const H = 'antigo.sol.com.br';
  const settle = (workspaceId: string | null, host = 'app.example.com') =>
    sys((tx) => settleWaitingDomain(tx, SUPER, { domain: H, workspaceId }, host));
  const wait = async () => {
    await reset();
    const live = { domain: H, check: { at: T0.toISOString(), https: 'ok' } };
    await owner.db
      .update(agencies)
      .set({ domain: H, domainSetup: { live } })
      .where(eq(agencies.id, mA.organizationId));
  };
  it('lists what its people open there, and gives it live to the one picked', async () => {
    await wait();
    const [other] = await owner.db
      .insert(workspaces)
      .values({ name: 'outra', domain: 'outra.sol.com.br' })
      .returning();
    const id = String(other?.id);
    await owner.sql`update workspaces set agency_id = ${mA.organizationId} where id = ${id}`;
    expect(await sys(waitingDomains)).toEqual([
      {
        domain: H,
        name: 'sol',
        workspaces: [
          { id, name: 'outra', domain: 'outra.sol.com.br' },
          { id: mA.co, name: 'sol', domain: null },
        ],
      },
    ]);
    // another workspace cannot register it meanwhile
    expect(await err(claim(mB, H, 't'))).toBe('409 domain_taken');
    expect(await err(settle(id))).toBe('409 workspace_has_domain');
    expect(await err(settle(mB.co))).toBe('404 not_found');
    expect(await err(settle(mA.co, H))).toBe('422 domain_in_use');
    // an old registration of the same host, which can never finish, does not hold it
    const old = { domain: H, token: 't', at: new Date().toISOString() };
    await owner.sql`alter table workspaces disable trigger workspaces_panel_domain`;
    await owner.db
      .update(workspaces)
      .set({ domainSetup: { claim: old } })
      .where(eq(workspaces.id, mB.co));
    await owner.sql`alter table workspaces enable trigger workspaces_panel_domain`;
    // refused, it goes on opening for everybody
    expect(await pinnedPanel(app.db, H)).toEqual({
      workspaceId: null,
      organizationId: mA.organizationId,
    });
    await settle(mA.co);
    expect(await pinnedPanel(app.db, H)).toEqual({ workspaceId: mA.co });
    expect((await view(mA)).live).toMatchObject({ domain: H, status: 'active' });
    expect(await sys(waitingDomains)).toEqual([]);
    expect(await err(settle(mA.co))).toBe('404 not_found');
    expect(await actions(mA)).toEqual(['workspace.domain_set']);
    await owner.db.delete(workspaces).where(eq(workspaces.id, id));
  });
  it('lets it go; with nobody active it can only do that', async () => {
    await wait();
    await owner.db.update(workspaces).set({ status: 'archived' }).where(eq(workspaces.id, mA.co));
    expect((await sys(waitingDomains))[0]?.workspaces).toEqual([]);
    expect(await err(settle(mA.co))).toBe('404 not_found');
    await settle(null);
    expect(await pinnedPanel(app.db, H)).toBeNull();
    expect(await actions(mA)).toEqual(['agency.domain_set']);
  });
});
