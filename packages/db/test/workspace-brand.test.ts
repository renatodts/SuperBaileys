import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listOwnWorkspaces, type Manager, manageCtx, managerOf } from '../src/accounts.js';
import { createSession, loadAccess, resolveSession } from '../src/auth.js';
import {
  brandOfPanel,
  brandWorkspace,
  getBrandingSettings,
  pinnedPanel,
  resolveBrand,
  setLogo,
  storedLogo,
  updateBranding,
} from '../src/branding.js';
import { createDb, type DbHandle } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import { auditLog, users, workspaceMembers, workspaces } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import {
  claimDomain,
  recordClaimDns,
  recordClaimHttps,
  removeDomain,
  tlsAllowed,
} from '../src/workspace-domains.js';
import { agencies, createTestDatabase, insideOrganization, type TestDatabase } from './helpers.js';

// 80-company-brand: the brand and domain of a workspace, with the platform's as the default.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
/** Agency a: workspaces x, y, z (archived); agency b: workspace w. */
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
  const m = managerOf(await loadAccess(app.db, userId), { id: userId, name: 'M' });
  if (!m) throw new Error('not a manager');
  return m;
}
const claim = (m: Manager, workspaceId: string, domain: string, token = 't', now?: Date) =>
  as(m, (tx) =>
    claimDomain(tx, m, workspaceId, {
      domain,
      token,
      zone: null,
      requestHost: 'app.example.com',
      targetHost: 'clients.example.com',
      ...(now ? { now } : {}),
    }),
  );
const prove = (m: Manager, workspaceId: string, domain: string, token = 't') =>
  as(m, (tx) =>
    recordClaimDns(
      tx,
      m,
      workspaceId,
      { domain, token },
      { txt: [`superbaileys-verify=${token}`], addresses: TARGET, target: TARGET },
    ),
  );
const golive = async (m: Manager, workspaceId: string, domain: string, token = 't') => {
  await claim(m, workspaceId, domain, token);
  await prove(m, workspaceId, domain, token);
  await as(m, (tx) => recordClaimHttps(tx, m, workspaceId, { domain, token }, 'ok'));
};
const status = (c: string, s: 'active' | 'archived') =>
  owner.db.update(workspaces).set({ status: s }).where(eq(workspaces.id, c));

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 6 });
  const workspace = async (name: string) =>
    (await owner.db.insert(workspaces).values({ name }).returning())[0]?.id ?? '';
  id.x = await workspace('Xis');
  id.y = await workspace('Ypsilon');
  id.z = await workspace('Zeta');
  id.w = await workspace('Wok');
  id.a = await insideOrganization(owner.db, { name: 'sol' }, id.x, id.y, id.z);
  for (const k of Object.keys(who) as (keyof typeof who)[]) {
    const [u] = await owner.db
      .insert(users)
      .values({ name: k, email: `${k}@x.com`, passwordHash: 'x' })
      .returning();
    who[k] = u?.id ?? '';
  }
  const member = (workspaceId: string, userId: string, role: 'admin' | 'agent') => ({
    workspaceId,
    userId,
    role,
  });
  await owner.db
    .insert(workspaceMembers)
    .values([
      member(id.x, who.mara, 'admin'),
      member(id.y, who.mara, 'admin'),
      member(id.z, who.mara, 'admin'),
      member(id.w, who.bob, 'admin'),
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

/** The admin of every workspace of a. */
const mara = () => manager(who.mara);

describe('who may edit (criteria 1, 2)', () => {
  it('the admins of that workspace, audited with the workspace', async () => {
    const xavi = await manager(who.xavi);
    const s = await as(xavi, (tx) =>
      updateBranding(tx, { m: xavi, workspaceId: id.x }, { appName: ' Loja X ' }),
    );
    expect(s).toMatchObject({ appName: 'Loja X', color: null, domain: null });
    const m = await mara();
    await as(m, (tx) => updateBranding(tx, { m: m, workspaceId: id.x }, { color: '#0B5FFF' }));
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'workspace.branding_updated'));
    expect(rows.map((r) => [r.workspaceId, r.targetId])).toEqual([
      [id.x, id.x],
      [id.x, id.x],
    ]);
    expect(rows[0]?.detail).toMatchObject({ workspace: 'Xis', to: { appName: 'Loja X' } });
    const [a] = await owner.db.select().from(agencies).where(eq(agencies.id, id.a));
    expect(a?.branding).toEqual({});
  });
  it('nobody else, of the same organization or of another', async () => {
    const xavi = await manager(who.xavi);
    const m = await mara();
    const edit = (by: Manager, c: string) =>
      err(as(by, (tx) => updateBranding(tx, { m: by, workspaceId: c }, { appName: 'No' })));
    expect(await edit(xavi, id.y)).toBe('403 forbidden');
    expect(await edit(xavi, id.w)).toBe('403 forbidden');
    expect(await edit(m, id.w)).toBe('403 forbidden');
    expect(await err(claim(xavi, id.y, 'no.sol.com.br'))).toBe('403 forbidden');
    expect(await err(claim(m, id.w, 'no.sol.com.br'))).toBe('403 forbidden');
    expect(
      await err(
        as(m, (tx) => updateBranding(tx, { m: m, workspaceId: id.x }, { color: '#ffcc00' })),
      ),
    ).toBe('422 low_contrast');
  });
});

describe('which brand shows (criteria 3, 4, 5)', () => {
  const show = async (workspaceId: string) =>
    resolveBrand(app.db, { host: 'app.example.com', workspaceId });
  it('colour by itself; name and logo together', async () => {
    const m = await mara();
    const defaultKey = `branding/default/11111111-1111-4111-8111-111111111111`;
    await sys((tx) =>
      updateBranding(tx, { platform: SUPER }, { appName: 'Sol', color: '#7a1fa2' }),
    );
    await sys((tx) => setLogo(tx, { platform: SUPER }, { key: defaultKey, type: 'image/png' }));
    const defaultLogo = `/api/branding/logo/default?v=11111111-1111-4111-8111-111111111111`;
    // nothing set: the default
    expect(await show(id.y)).toEqual({
      workspaceId: id.y,
      appName: 'Sol',
      color: '#7a1fa2',
      logoUrl: defaultLogo,
      pinned: false,
      poweredBy: true,
    });
    // a name and a colour of its own: never beside the default logo
    expect(await show(id.x)).toMatchObject({ appName: 'Loja X', color: '#0b5fff', logoUrl: null });
    await as(m, (tx) => updateBranding(tx, { m: m, workspaceId: id.y }, { color: '#0b5fff' }));
    expect(await show(id.y)).toMatchObject({
      appName: 'Sol',
      color: '#0b5fff',
      logoUrl: defaultLogo,
    });
    // a logo of its own and no name: the workspace's name
    const key = `branding/${id.a}/${id.y}/22222222-2222-4222-8222-222222222222`;
    const r = await as(m, (tx) =>
      setLogo(tx, { m: m, workspaceId: id.y }, { key, type: 'image/webp' }),
    );
    expect(r.settings.inherited).toEqual({
      appName: 'Ypsilon',
      color: '#7a1fa2',
      logoUrl: expect.toSatisfy((u) => u === null || String(u).startsWith('/api/branding/logo/')),
    });
    expect(await show(id.y)).toMatchObject({
      appName: 'Ypsilon',
      logoUrl: `/api/branding/logo/workspace/${id.y}?v=22222222-2222-4222-8222-222222222222`,
    });
    expect((await storedLogo(app.db, { workspaceId: id.y }))?.key).toBe(key);
    expect(await storedLogo(app.db, { workspaceId: id.x })).toBeNull();
    expect((await storedLogo(app.db, 'default'))?.key).toBe(defaultKey);
  });
  it('a person of one workspace sees its brand; one of several, the default', async () => {
    const of = async (u: string) => brandWorkspace(await loadAccess(app.db, u));
    expect(await of(who.ana)).toBe(id.x);
    expect(await of(who.xavi)).toBe(id.x);
    expect(await of(who.both)).toBeNull();
    expect(await of(who.mara)).toBeNull();
    expect(await of(who.bob)).toBe(id.w);
  });
  it('the invitation page: the workspace, or the default with none', async () => {
    expect((await brandOfPanel(app.db, id.x)).appName).toBe('Loja X');
    expect((await brandOfPanel(app.db, null)).appName).toBe('Sol');
    expect((await brandOfPanel(app.db, id.w)).color).toBe('#7a1fa2');
  });
});

describe("a workspace's domain (criteria 6, 7, 11, 12)", () => {
  const D = 'painel.x.com.br';
  it('claim, proof, HTTPS and the certificate, by the workspace admin', async () => {
    const xavi = await manager(who.xavi);
    await claim(xavi, id.x, D);
    expect(await pinnedPanel(app.db, D)).toBeNull();
    expect(await tlsAllowed(app.db, D)).toBe(false);
    await prove(xavi, id.x, D);
    expect(await tlsAllowed(app.db, D)).toBe(true);
    await as(xavi, (tx) => recordClaimHttps(tx, xavi, id.x, { domain: D, token: 't' }, 'ok'));
    expect(await pinnedPanel(app.db, 'PAINEL.x.com.br')).toEqual({
      workspaceId: id.x,
    });
    const verbs = await owner.db
      .select({ action: auditLog.action, detail: auditLog.detail })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, id.x), eq(auditLog.targetType, 'workspace')))
      .orderBy(auditLog.createdAt);
    expect(verbs.slice(-3).map((v) => v.action)).toEqual([
      'workspace.domain_requested',
      'workspace.domain_verified',
      'workspace.domain_set',
    ]);
    expect(verbs.at(-1)?.detail).toEqual({ from: null, to: D, workspace: 'Xis' });
    // the login page there is already the workspace's
    const brand = await resolveBrand(app.db, { host: D });
    expect(brand).toMatchObject({ workspaceId: id.x, appName: 'Loja X', pinned: true });
    // the settings and the links know it; a workspace without one gives its organization's
    expect(
      (await as(xavi, (tx) => getBrandingSettings(tx, { m: xavi, workspaceId: id.x }))).domain,
    ).toBe(D);
    // left by the version before
    await owner.db
      .update(agencies)
      .set({ domain: 'painel.sol.com.br' })
      .where(eq(agencies.id, id.a));
    const m = await mara();
    const links = (await as(m, (tx) => listOwnWorkspaces(tx))).map((c) => [c.name, c.linkDomain]);
    expect(Object.fromEntries(links)).toMatchObject({ Xis: D, Ypsilon: 'painel.sol.com.br' });
  });
  it('only that workspace, for its people', async () => {
    const only = { workspaceId: id.x };
    const at = (u: string) => loadAccess(app.db, u, { workspaceId: id.x });
    expect(await at(who.mara)).toEqual({
      workspaces: [{ id: id.x, name: 'Xis', role: 'admin' }],
      ctx: { workspaceIds: [id.x] },
    });
    expect((await at(who.both)).ctx).toEqual({ workspaceIds: [id.x] });
    expect((await at(who.ana)).workspaces[0]?.role).toBe('agent');
    // people of other workspaces
    expect((await at(who.bob)).ctx).toBeNull();
    expect((await loadAccess(app.db, who.ana, { workspaceId: id.y })).ctx).toBeNull();
    // archived: the host stays pinned and nobody gets in
    await status(id.x, 'archived');
    expect((await at(who.mara)).ctx).toBeNull();
    expect((await at(who.ana)).ctx).toBeNull();
    expect(await pinnedPanel(app.db, D)).toEqual(only);
    expect(await tlsAllowed(app.db, D)).toBe(false);
    await status(id.x, 'active');
    expect(await tlsAllowed(app.db, D)).toBe(true);
  });
  it('a domain still waiting for its workspace opens those its organization held', async () => {
    const names = async (u: string) =>
      (await loadAccess(app.db, u, { workspaceId: null, organizationId: id.a })).workspaces.map(
        (c) => c.name,
      );
    expect(await names(who.mara)).toEqual(['Xis', 'Ypsilon', 'Zeta']);
    expect(await names(who.both)).toEqual(['Xis', 'Ypsilon']);
    expect(await names(who.bob)).toEqual([]);
  });
  it('the previous version pins such a host to the organization', async () => {
    const rows = (await app.db.execute(
      `select agency_id from branding_for_host('${D}')`,
    )) as unknown as { agency_id: string }[];
    expect(rows).toEqual([{ agency_id: id.a }]);
  });
  it('one host has one owner, across the platform', async () => {
    const m = await mara();
    const bob = await manager(who.bob);
    const xavi = await manager(who.xavi);
    expect(await err(claim(m, id.y, D))).toBe('409 domain_taken');
    expect(await err(claim(bob, id.w, D))).toBe('409 domain_taken');
    expect(await err(claim(xavi, id.x, 'painel.sol.com.br'))).toBe('409 domain_taken');
    // all proved old registrations before one went live: the others learn that it is taken, under RLS too
    const R = 'race.x.com.br';
    const old = new Date(Date.now() - 8 * 24 * 3600_000);
    await claim(bob, id.w, R, 't', old);
    await claim(xavi, id.x, R, 't', old);
    await claim(m, id.y, R, 't', old);
    await prove(bob, id.w, R);
    await prove(xavi, id.x, R);
    await prove(m, id.y, R);
    const live = (who2: Manager, c: string) =>
      as(who2, (tx) => recordClaimHttps(tx, who2, c, { domain: R, token: 't' }, 'ok'));
    await Promise.all([live(bob, id.w), live(xavi, id.x), live(m, id.y)]);
    const holders = [...(await owner.db.select({ d: workspaces.domain }).from(workspaces))].filter(
      (h) => h.d === R,
    );
    expect(holders).toHaveLength(1);
  });
  it('five verified in seven days for each workspace', async () => {
    const m = await mara();
    for (let i = 0; i < 5; i++) {
      await claim(m, id.z, `z${i}.example.com`);
      await prove(m, id.z, `z${i}.example.com`);
    }
    expect(await err(claim(m, id.z, 'z5.example.com'))).toBe('429 domain_limit');
    expect(await err(claim(m, id.y, 'y0.example.com'))).toBe('ok');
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
  it('a session remembers the workspace whose domain it began on', async () => {
    const s = async (workspaceId?: string) => {
      const { token } = await createSession(app.db, who.mara, undefined, workspaceId);
      return (await resolveSession(app.db, token))?.workspaceId;
    };
    expect(await s(id.x)).toBe(id.x);
    expect(await s()).toBeNull();
  });
});
