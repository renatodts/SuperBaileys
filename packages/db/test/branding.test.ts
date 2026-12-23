import { eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Manager, manageCtx, managerOf } from '../src/accounts.js';
import { loadAccess } from '../src/auth.js';
import {
  type BrandEditor,
  brandOfPanel,
  clearLogo,
  contrastWithWhite,
  DEFAULT_APP_NAME,
  DEFAULT_COLOR,
  getBrandingSettings,
  hostOf,
  logoInUse,
  normalizeDomain,
  ownLogos,
  parseColor,
  pinnedPanel,
  readBranding,
  resolveBrand,
  setLogo,
  sniffImage,
  updateBranding,
} from '../src/branding.js';
import { createDb, type DbHandle, type Tx } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import {
  agencies,
  agencyMembers,
  auditLog,
  companies,
  companyMembers,
  instanceSettings,
  users,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { a: '', b: '', x: '', y: '', mario: '', carla: '', bea: '' };
const SUPER = { id: null, name: 'Plataforma' };

async function err(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    if (e instanceof InboxError) return `${e.status} ${e.code}`;
    return (e as Error).message;
  }
  return 'ok';
}

async function manager(userId: string): Promise<Manager> {
  const [u] = await owner.db.select().from(users).where(eq(users.id, userId));
  const access = await loadAccess(app.db, userId, null);
  const m = managerOf(access, { id: userId, name: u?.name ?? '' });
  if (!m) throw new Error('not a manager');
  return m;
}
const as = <T>(m: Manager, fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, manageCtx(m), fn);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 4 });
  await sys(async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y] = await tx
      .insert(companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a.id, name })))
      .returning();
    const us = await tx
      .insert(users)
      .values(
        ['mario', 'carla', 'bea'].map((n) => ({ name: n, email: `${n}@x.com`, passwordHash: 'x' })),
      )
      .returning();
    const [mario, carla, bea] = us;
    if (!x || !y || !mario || !carla || !bea) throw new Error('seed');
    await tx.insert(agencyMembers).values([
      { agencyId: a.id, userId: mario.id },
      { agencyId: b.id, userId: bea.id },
    ]);
    await tx
      .insert(companyMembers)
      .values({ agencyId: a.id, companyId: x.id, userId: carla.id, role: 'admin' });
    Object.assign(id, {
      a: a.id,
      b: b.id,
      x: x.id,
      y: y.id,
      mario: mario.id,
      carla: carla.id,
      bea: bea.id,
    });
  });
});

afterAll(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
});

describe('colour rules (criteria 3, 4)', () => {
  it('normalises hex and rejects malformed values', async () => {
    expect(parseColor('#12805C')).toBe('#12805c');
    for (const bad of ['12805c', '#fff', 'red', '#12805cc']) {
      expect(await err(() => parseColor(bad))).toBe('400 invalid_request');
    }
  });
  it('requires 4.5:1 contrast with white', async () => {
    expect(contrastWithWhite('#12805c')).toBeGreaterThan(4.5);
    expect(parseColor('#767676')).toBe('#767676');
    expect(await err(() => parseColor('#777777'))).toBe('422 low_contrast');
    expect(await err(() => parseColor('#ffcc00'))).toBe('422 low_contrast');
  });
});

describe('image sniffing (criterion 10)', () => {
  it('decides by magic bytes', () => {
    expect(sniffImage(Buffer.from('89504e470d0a1a0a0000', 'hex'))).toBe('image/png');
    expect(sniffImage(Buffer.from('ffd8ffe000', 'hex'))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a'))).toBeNull();
  });
});

describe('domains (criteria 15, 25)', () => {
  it('normalises a host and rejects anything else', async () => {
    expect(normalizeDomain(' Painel.AgenciaSol.com.br. ')).toBe('painel.agenciasol.com.br');
    for (const bad of [
      'https://x.com',
      'x.com/a',
      'localhost',
      '10.0.0.1',
      'x.com:8080',
      '-a.com',
      'a..com',
    ]) {
      expect(await err(() => normalizeDomain(bad))).toBe('400 invalid_domain');
    }
  });
  it('reads a host header without port', () => {
    expect(hostOf('Painel.Sol.com:443')).toBe('painel.sol.com');
    expect(hostOf(undefined)).toBe('');
    expect(hostOf('[::1]:3000')).toBe('[::1]:3000');
  });
});

/** The settings of company X by Mario, and the platform's by the super-admin. */
const X = async () => {
  const m = await manager(id.mario);
  const by: BrandEditor = { m, companyId: id.x };
  return <T>(fn: (tx: Tx, by: BrandEditor) => Promise<T>) => as(m, (tx) => fn(tx, by));
};
const PLATFORM: BrandEditor = { platform: SUPER };

describe('brand settings of a company (criteria 3, 7, 9, 11)', () => {
  it('saves name and colour, audited, without touching another', async () => {
    const x = await X();
    const s = await x((tx, by) =>
      updateBranding(tx, by, { appName: '  Agência Sol  ', color: '#12805C' }),
    );
    expect(s).toEqual({
      appName: 'Agência Sol',
      color: '#12805c',
      logoUrl: null,
      domain: null,
      inherited: { appName: DEFAULT_APP_NAME, color: DEFAULT_COLOR, logoUrl: null },
    });
    const [y] = await owner.db.select().from(companies).where(eq(companies.id, id.y));
    expect(y?.branding).toEqual({});
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'company.branding_updated'));
    expect(rows[0]?.detail).toEqual({
      company: 'X',
      from: { appName: null, color: null },
      to: { appName: 'Agência Sol', color: '#12805c' },
    });
  });
  it('rejects bad input and stores nothing', async () => {
    const x = await X();
    const edit = (input: { appName?: string; color?: string }) =>
      err(x((tx, by) => updateBranding(tx, by, input)));
    expect(await edit({ appName: 'x'.repeat(41) })).toBe('400 invalid_request');
    expect(await edit({ appName: '   ' })).toBe('400 invalid_request');
    expect(await edit({ color: '#ffcc00' })).toBe('422 low_contrast');
    expect((await x(getBrandingSettings)).color).toBe('#12805c');
  });
  it('logo set and cleared returns the previous key', async () => {
    const x = await X();
    const key1 = `branding/${id.a}/${id.x}/11111111-1111-4111-8111-111111111111`;
    const r1 = await x((tx, by) => setLogo(tx, by, { key: key1, type: 'image/png' }));
    expect(r1.previousKey).toBeNull();
    expect(r1.settings.logoUrl).toBe(
      `/api/branding/logo/company/${id.x}?v=11111111-1111-4111-8111-111111111111`,
    );
    const key2 = `branding/${id.a}/${id.x}/22222222-2222-4222-8222-222222222222`;
    const r2 = await x((tx, by) => setLogo(tx, by, { key: key2, type: 'image/webp' }));
    expect(r2.previousKey).toBe(key1);
    const r3 = await x(clearLogo);
    expect(r3.previousKey).toBe(key2);
    expect(r3.settings.logoUrl).toBeNull();
  });
  it('null resets a key to the default', async () => {
    const x = await X();
    const s = await x((tx, by) => updateBranding(tx, by, { color: null }));
    expect(s.color).toBeNull();
    await x((tx, by) => updateBranding(tx, by, { color: '#12805c' }));
  });
});

describe('the default brand (118-workspaces-only criterion 11)', () => {
  const at = (host: string, companyId?: string) =>
    resolveBrand(app.db, { host, ...(companyId ? { companyId } : {}) });
  it('exactly six keys, and the look of the product while nobody sets one', async () => {
    const def = {
      agencyId: null,
      companyId: null,
      appName: DEFAULT_APP_NAME,
      color: DEFAULT_COLOR,
      logoUrl: null,
      pinned: false,
    };
    expect(await at('unknown.example')).toEqual(def);
    expect(await brandOfPanel(app.db, null)).toEqual(def);
    expect(await pinnedPanel(app.db, '')).toBeNull();
  });
  it('is set by the owner connection alone, and shows where a company has none', async () => {
    const key = 'branding/default/33333333-3333-4333-8333-333333333333';
    const logoUrl = '/api/branding/logo/default?v=33333333-3333-4333-8333-333333333333';
    const m = await manager(id.mario);
    await expect(as(m, (tx) => updateBranding(tx, PLATFORM, { appName: 'No' }))).rejects.toThrow();
    await sys((tx) => setLogo(tx, PLATFORM, { key, type: 'image/png' }));
    const s = await sys((tx) =>
      updateBranding(tx, PLATFORM, { appName: 'Casa', color: '#7a1fa2' }),
    );
    expect(s).toEqual({
      appName: 'Casa',
      color: '#7a1fa2',
      logoUrl,
      domain: null,
      inherited: { appName: DEFAULT_APP_NAME, color: DEFAULT_COLOR, logoUrl: null },
    });
    const [row] = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'instance.branding_updated'));
    expect([row?.agencyId, row?.targetType]).toEqual([null, 'instance']);
    const casa = { appName: 'Casa', color: '#7a1fa2', logoUrl };
    expect(await at('unknown.example')).toMatchObject({ ...casa, companyId: null });
    expect(await at('unknown.example', id.y)).toMatchObject({ ...casa, companyId: id.y });
    expect(await at('unknown.example', id.x)).toMatchObject({
      appName: 'Agência Sol',
      color: '#12805c',
      logoUrl: null,
    });
    expect(
      (await as(m, (tx) => getBrandingSettings(tx, { m, companyId: id.x }))).inherited,
    ).toEqual(casa);
  });
  it('in Personal the brand of the one workspace shows before signing in', async () => {
    const mode = (v: string) => owner.db.update(instanceSettings).set({ mode: v });
    const status = (v: 'active' | 'archived') =>
      owner.db.update(companies).set({ status: v }).where(ne(companies.id, id.x));
    await mode('individual');
    await status('archived');
    expect(await at('unknown.example')).toMatchObject({ companyId: id.x, appName: 'Agência Sol' });
    await status('active');
    await mode('agencies');
  });
  it('the old domain of an agency keeps its brand, also for a blocked one', async () => {
    await owner.db
      .update(agencies)
      .set({ domain: 'painel.sol.com.br', branding: { appName: 'Sol' }, status: 'blocked' })
      .where(eq(agencies.id, id.a));
    expect(await at('painel.sol.com.br')).toMatchObject({
      agencyId: id.a,
      companyId: null,
      appName: 'Sol',
      pinned: true,
    });
    await owner.db.update(agencies).set({ status: 'active' });
    // who works in one company sees that one's
    expect(await at('PAINEL.sol.com.br', id.x)).toMatchObject({ companyId: id.x, pinned: true });
  });
  it('a malformed stored brand reads as default', () => {
    expect(
      readBranding({ appName: 3, color: 'red', logo: { key: 'k', type: 'image/svg+xml' } }),
    ).toEqual({});
  });
});

describe('a logo that several shared since the update (118 criterion 5)', () => {
  it('gets a file for each at the boot; one that could not be copied waits', async () => {
    const shared = `branding/${id.a}/44444444-4444-4444-8444-444444444444`;
    const branding = { appName: 'Sol', logo: { key: shared, type: 'image/png' } };
    await owner.db.update(companies).set({ branding });
    await owner.db.update(agencies).set({ branding }).where(eq(agencies.id, id.a));
    let n = 0;
    const copied: string[] = [];
    const boot = (ok: (to: string) => boolean) =>
      ownLogos(
        owner.db,
        async (from, to) => {
          expect(from).toBe(shared);
          if (ok(to)) copied.push(to);
          return ok(to);
        },
        () => `new-${++n}`,
      );
    expect(await boot((to) => !to.includes(id.y))).toBe(1);
    expect(await boot(() => true)).toBe(1);
    expect(await boot(() => true)).toBe(0);
    const rows = await owner.db.select().from(companies);
    const keys = rows.map((c) => readBranding(c.branding).logo?.key);
    expect(keys.toSorted()).toEqual(copied.toSorted());
    expect(rows.every((c) => readBranding(c.branding).appName === 'Sol')).toBe(true);
    // the agency's own is still there for the version before
    expect(await sys((tx) => logoInUse(tx, shared))).toBe(true);
    await owner.db.update(agencies).set({ branding: {} });
    expect(await sys((tx) => logoInUse(tx, shared))).toBe(false);
  });
});
