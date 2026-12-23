import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listCompanies, type Manager, manageCtx, managerOf } from '../src/accounts.js';
import {
  claimDomain,
  recordClaimDns,
  recordClaimHttps,
  removeDomain,
  tlsAllowed,
} from '../src/agency-domains.js';
import { createSession, loadAccess, resolveSession } from '../src/auth.js';
import {
  brandCompany,
  brandOfPanel,
  DEFAULT_COLOR,
  getBrandingSettings,
  type PanelCompany,
  pinnedPanel,
  resolveBrand,
  setAgencyDomain,
  setLogo,
  storedLogo,
  updateBranding,
} from '../src/branding.js';
import { createDb, type DbHandle } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import {
  agencies,
  agencyMembers,
  auditLog,
  companies,
  companyMembers,
  users,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 80-company-brand: the brand and domain of a company, with the agency's as the default.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
/** Agency a: companies x, y, z (archived); agency b: company w. */
const id = { a: '', b: '', x: '', y: '', z: '', w: '' };
const who = { mara: '', xavi: '', ana: '', both: '', bob: '' };
const SUPER = { id: null, name: 'Platform' };
const TARGET = ['203.0.113.7'];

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
async function manager(userId: string): Promise<Manager> {
  const m = managerOf(await loadAccess(app.db, userId, null), { id: userId, name: 'M' });
  if (!m) throw new Error('not a manager');
  return m;
}
const claim = (m: Manager, companyId: PanelCompany, domain: string, token = 't', now?: Date) =>
  as(m, (tx) =>
    claimDomain(tx, m, companyId, {
      domain,
      token,
      zone: null,
      requestHost: 'app.example.com',
      targetHost: 'clients.example.com',
      ...(now ? { now } : {}),
    }),
  );
const prove = (m: Manager, companyId: PanelCompany, domain: string, token = 't') =>
  as(m, (tx) =>
    recordClaimDns(
      tx,
      m,
      companyId,
      { domain, token },
      { txt: [`superbaileys-verify=${token}`], addresses: TARGET, target: TARGET },
    ),
  );
const golive = async (m: Manager, companyId: PanelCompany, domain: string, token = 't') => {
  await claim(m, companyId, domain, token);
  await prove(m, companyId, domain, token);
  await as(m, (tx) => recordClaimHttps(tx, m, companyId, { domain, token }, 'ok'));
};
const status = (c: string, s: 'active' | 'archived') =>
  owner.db.update(companies).set({ status: s }).where(eq(companies.id, c));

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 6 });
  const agency = async (name: string) =>
    (await owner.db.insert(agencies).values({ name, slug: name }).returning())[0]?.id ?? '';
  const company = async (agencyId: string, name: string) =>
    (await owner.db.insert(companies).values({ agencyId, name }).returning())[0]?.id ?? '';
  id.a = await agency('sol');
  id.b = await agency('lua');
  id.x = await company(id.a, 'Xis');
  id.y = await company(id.a, 'Ypsilon');
  id.z = await company(id.a, 'Zeta');
  id.w = await company(id.b, 'Wok');
  for (const k of Object.keys(who) as (keyof typeof who)[]) {
    const [u] = await owner.db
      .insert(users)
      .values({ name: k, email: `${k}@x.com`, passwordHash: 'x' })
      .returning();
    who[k] = u?.id ?? '';
  }
  await owner.db.insert(agencyMembers).values([
    { agencyId: id.a, userId: who.mara },
    { agencyId: id.b, userId: who.mara },
    { agencyId: id.b, userId: who.bob },
  ]);
  const member = (companyId: string, userId: string, role: 'admin' | 'agent') => ({
    agencyId: id.a,
    companyId,
    userId,
    role,
  });
  await owner.db
    .insert(companyMembers)
    .values([
      member(id.x, who.xavi, 'admin'),
      member(id.x, who.ana, 'agent'),
      member(id.x, who.both, 'agent'),
      member(id.y, who.both, 'agent'),
    ]);
});
afterAll(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
});

/** Mara in agency a, whatever the order of the names. */
const mara = async () => {
  const m = managerOf(await loadAccess(app.db, who.mara, id.a), { id: who.mara, name: 'Mara' });
  if (!m) throw new Error('not a manager');
  return m;
};

describe('who may edit (criteria 1, 2)', () => {
  it('the master and the admin of that company, audited with the company', async () => {
    const xavi = await manager(who.xavi);
    const s = await as(xavi, (tx) => updateBranding(tx, xavi, id.x, { appName: ' Loja X ' }));
    expect(s).toMatchObject({ appName: 'Loja X', color: null, domain: null });
    const m = await mara();
    await as(m, (tx) => updateBranding(tx, m, id.x, { color: '#0B5FFF' }));
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'company.branding_updated'));
    expect(rows.map((r) => [r.companyId, r.targetId])).toEqual([
      [id.x, id.x],
      [id.x, id.x],
    ]);
    expect(rows[0]?.detail).toMatchObject({ company: 'Xis', to: { appName: 'Loja X' } });
    const [a] = await owner.db.select().from(agencies).where(eq(agencies.id, id.a));
    expect(a?.branding).toEqual({});
  });
  it('nobody else: another company, another agency, the agency by an admin', async () => {
    const xavi = await manager(who.xavi);
    const m = await mara();
    const edit = (by: Manager, c: PanelCompany) =>
      err(as(by, (tx) => updateBranding(tx, by, c, { appName: 'No' })));
    expect(await edit(xavi, id.y)).toBe('403 forbidden');
    expect(await edit(xavi, id.w)).toBe('403 forbidden');
    expect(await edit(xavi, null)).toBe('403 forbidden');
    expect(await edit(m, id.w)).toBe('404 not_found');
    expect(await err(claim(xavi, null, 'no.sol.com.br'))).toBe('403 forbidden');
    expect(await err(claim(xavi, id.y, 'no.sol.com.br'))).toBe('403 forbidden');
    expect(await err(claim(m, id.w, 'no.sol.com.br'))).toBe('404 not_found');
    expect(await err(as(m, (tx) => updateBranding(tx, m, id.x, { color: '#ffcc00' })))).toBe(
      '422 low_contrast',
    );
  });
});

describe('which brand shows (criteria 3, 4, 5)', () => {
  const show = async (companyId: string) =>
    resolveBrand(app.db, { host: 'app.example.com', activeAgencyId: id.a, companyId });
  it('colour by itself; name and logo together', async () => {
    const m = await mara();
    const agencyKey = `branding/${id.a}/11111111-1111-4111-8111-111111111111`;
    await as(m, (tx) => updateBranding(tx, m, null, { appName: 'Sol', color: '#7a1fa2' }));
    await as(m, (tx) => setLogo(tx, m, null, { key: agencyKey, type: 'image/png' }));
    const agencyLogo = `/api/branding/logo/${id.a}?v=11111111-1111-4111-8111-111111111111`;
    // nothing set: the agency's
    expect(await show(id.y)).toEqual({
      agencyId: id.a,
      companyId: id.y,
      appName: 'Sol',
      color: '#7a1fa2',
      logoUrl: agencyLogo,
      pinned: false,
    });
    // a name and a colour of its own: never beside the agency's logo
    expect(await show(id.x)).toMatchObject({ appName: 'Loja X', color: '#0b5fff', logoUrl: null });
    await as(m, (tx) => updateBranding(tx, m, id.y, { color: '#0b5fff' }));
    expect(await show(id.y)).toMatchObject({
      appName: 'Sol',
      color: '#0b5fff',
      logoUrl: agencyLogo,
    });
    // a logo of its own and no name: the company's name
    const key = `branding/${id.a}/${id.y}/22222222-2222-4222-8222-222222222222`;
    const r = await as(m, (tx) => setLogo(tx, m, id.y, { key, type: 'image/webp' }));
    expect(r.settings.inherited).toEqual({
      appName: 'Ypsilon',
      color: '#7a1fa2',
      logoUrl: expect.toSatisfy((u) => u === null || String(u).startsWith('/api/branding/logo/')),
    });
    expect(await show(id.y)).toMatchObject({
      appName: 'Ypsilon',
      logoUrl: `/api/branding/logo/company/${id.y}?v=22222222-2222-4222-8222-222222222222`,
    });
    expect((await storedLogo(app.db, { companyId: id.y }))?.key).toBe(key);
    expect(await storedLogo(app.db, { companyId: id.x })).toBeNull();
    expect((await storedLogo(app.db, { agencyId: id.a }))?.key).toBe(agencyKey);
  });
  it('a person of one company sees its brand; a master and one of several, the agency', async () => {
    const of = async (u: string) => brandCompany(await loadAccess(app.db, u, id.a));
    expect(await of(who.ana)).toBe(id.x);
    expect(await of(who.xavi)).toBe(id.x);
    expect(await of(who.both)).toBeNull();
    expect(await of(who.mara)).toBeNull();
    // a master of an agency with one company still sees the agency's
    expect(brandCompany(await loadAccess(app.db, who.bob, null))).toBeNull();
  });
  it('the invitation page: the company, or the agency with none', async () => {
    expect((await brandOfPanel(app.db, { agencyId: id.a, companyId: id.x })).appName).toBe(
      'Loja X',
    );
    expect((await brandOfPanel(app.db, { agencyId: id.a, companyId: null })).appName).toBe('Sol');
    expect((await brandOfPanel(app.db, { agencyId: id.b, companyId: id.w })).color).toBe(
      DEFAULT_COLOR,
    );
  });
});

describe("a company's domain (criteria 6, 7, 11, 12)", () => {
  const D = 'painel.x.com.br';
  it('claim, proof, HTTPS and the certificate, by the company admin', async () => {
    const xavi = await manager(who.xavi);
    await claim(xavi, id.x, D);
    expect(await pinnedPanel(app.db, D)).toBeNull();
    expect(await tlsAllowed(app.db, D)).toBe(false);
    await prove(xavi, id.x, D);
    expect(await tlsAllowed(app.db, D)).toBe(true);
    await as(xavi, (tx) => recordClaimHttps(tx, xavi, id.x, { domain: D, token: 't' }, 'ok'));
    expect(await pinnedPanel(app.db, 'PAINEL.x.com.br')).toEqual({
      agencyId: id.a,
      companyId: id.x,
    });
    const verbs = await owner.db
      .select({ action: auditLog.action, detail: auditLog.detail })
      .from(auditLog)
      .where(and(eq(auditLog.companyId, id.x), eq(auditLog.targetType, 'company')))
      .orderBy(auditLog.createdAt);
    expect(verbs.slice(-3).map((v) => v.action)).toEqual([
      'company.domain_requested',
      'company.domain_verified',
      'company.domain_set',
    ]);
    expect(verbs.at(-1)?.detail).toEqual({ from: null, to: D, company: 'Xis' });
    // the login page there is already the company's
    const brand = await resolveBrand(app.db, { host: D, activeAgencyId: null });
    expect(brand).toMatchObject({ companyId: id.x, appName: 'Loja X', pinned: true });
    // the settings and the links know it; a company without one gives the agency's
    expect((await as(xavi, (tx) => getBrandingSettings(tx, xavi, id.x))).domain).toBe(D);
    await sys((tx) => setAgencyDomain(tx, SUPER, id.a, 'painel.sol.com.br', 'app.example.com'));
    const m = await mara();
    const links = (await as(m, (tx) => listCompanies(tx))).map((c) => [c.name, c.linkDomain]);
    expect(Object.fromEntries(links)).toMatchObject({ Xis: D, Ypsilon: 'painel.sol.com.br' });
  });
  it('only that company, for its people and the masters; nobody is a master there', async () => {
    const only = { agencyId: id.a, companyId: id.x };
    const at = (u: string) => loadAccess(app.db, u, id.b, only);
    expect(await at(who.mara)).toEqual({
      agencies: [{ id: id.a, name: 'sol', isMaster: false }],
      activeAgencyId: id.a,
      isMaster: false,
      companies: [{ id: id.x, name: 'Xis', role: 'admin' }],
      ctx: { agencyId: id.a, companyIds: [id.x] },
    });
    expect((await at(who.both)).ctx).toEqual({ agencyId: id.a, companyIds: [id.x] });
    expect((await at(who.ana)).companies[0]?.role).toBe('agent');
    // another agency's master, and somebody of another company
    expect((await at(who.bob)).activeAgencyId).toBeNull();
    const y = { agencyId: id.a, companyId: id.y };
    expect((await loadAccess(app.db, who.ana, id.a, y)).activeAgencyId).toBeNull();
    // archived: the host stays pinned and nobody gets in
    await status(id.x, 'archived');
    expect((await at(who.mara)).ctx).toBeNull();
    expect((await at(who.ana)).ctx).toBeNull();
    expect(await pinnedPanel(app.db, D)).toEqual(only);
    expect(await tlsAllowed(app.db, D)).toBe(false);
    await status(id.x, 'active');
    expect(await tlsAllowed(app.db, D)).toBe(true);
  });
  it('says of which agencies the person is a master', async () => {
    const works = { agencyId: id.a, companyId: id.x, userId: who.bob, role: 'admin' as const };
    await owner.db.insert(companyMembers).values(works);
    const { agencies: list } = await loadAccess(app.db, who.bob, id.a);
    await owner.db.delete(companyMembers).where(eq(companyMembers.userId, who.bob));
    expect(list).toEqual([
      { id: id.b, name: 'lua', isMaster: true },
      { id: id.a, name: 'sol', isMaster: false },
    ]);
  });
  it('the previous version pins such a host to the agency', async () => {
    const rows = (await app.db.execute(
      `select agency_id from branding_for_host('${D}')`,
    )) as unknown as { agency_id: string }[];
    expect(rows).toEqual([{ agency_id: id.a }]);
  });
  it('one host has one owner, across agencies and companies', async () => {
    const m = await mara();
    const bob = await manager(who.bob);
    const xavi = await manager(who.xavi);
    expect(await err(claim(m, null, D))).toBe('409 domain_taken');
    expect(await err(claim(m, id.y, D))).toBe('409 domain_taken');
    expect(await err(claim(bob, id.w, D))).toBe('409 domain_taken');
    expect(await err(claim(xavi, id.x, 'painel.sol.com.br'))).toBe('409 domain_taken');
    expect(await err(sys((tx) => setAgencyDomain(tx, SUPER, id.b, D, 'app.example.com')))).toBe(
      '409 domain_taken',
    );
    // all proved old registrations before one went live: the others learn that it is taken, under RLS too
    const R = 'race.x.com.br';
    const old = new Date(Date.now() - 8 * 24 * 3600_000);
    await claim(bob, null, R, 't', old);
    await claim(xavi, id.x, R, 't', old);
    await claim(m, id.y, R, 't', old);
    await prove(bob, null, R);
    await prove(xavi, id.x, R);
    await prove(m, id.y, R);
    const live = (who2: Manager, c: PanelCompany) =>
      as(who2, (tx) => recordClaimHttps(tx, who2, c, { domain: R, token: 't' }, 'ok'));
    await Promise.all([live(bob, null), live(xavi, id.x), live(m, id.y)]);
    const holders = [
      ...(await owner.db.select({ d: agencies.domain }).from(agencies)),
      ...(await owner.db.select({ d: companies.domain }).from(companies)),
    ].filter((h) => h.d === R);
    expect(holders).toHaveLength(1);
  });
  it('five verified in seven days for each company, not for the agency together', async () => {
    const m = await mara();
    for (let i = 0; i < 5; i++) {
      await claim(m, id.z, `z${i}.example.com`);
      await prove(m, id.z, `z${i}.example.com`);
    }
    expect(await err(claim(m, id.z, 'z5.example.com'))).toBe('429 domain_limit');
    expect(await err(claim(m, id.y, 'y0.example.com'))).toBe('ok');
    expect(await err(claim(m, null, 'a0.example.com'))).toBe('ok');
  });
  it('removing it ends the pin, not from the host itself', async () => {
    const xavi = await manager(who.xavi);
    await golive(xavi, id.x, 'novo.x.com.br', 'n');
    const rm = (host: string) =>
      err(as(xavi, (tx) => removeDomain(tx, xavi, id.x, 'novo.x.com.br', host)));
    expect(await rm('novo.x.com.br')).toBe('422 domain_in_use');
    expect(await rm('app.example.com')).toBe('ok');
    expect(await pinnedPanel(app.db, 'novo.x.com.br')).toBeNull();
  });
});

describe('sessions (break C1)', () => {
  it('a session remembers the company whose domain it began on', async () => {
    const s = async (companyId?: string) => {
      const { token } = await createSession(app.db, who.mara, id.a, undefined, companyId);
      return (await resolveSession(app.db, token))?.companyId;
    };
    expect(await s(id.x)).toBe(id.x);
    expect(await s()).toBeNull();
  });
});
