import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAgencyItem, type Manager, manageCtx, managerOf } from '../src/accounts.js';
import { loadAccess } from '../src/auth.js';
import {
  brandOfPanel,
  clearLogo,
  contrastWithWhite,
  DEFAULT_APP_NAME,
  DEFAULT_COLOR,
  getBrandingSettings,
  hostOf,
  normalizeDomain,
  parseColor,
  pinnedPanel,
  readBranding,
  resolveBrand,
  setAgencyDomain,
  setLogo,
  sniffImage,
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

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { a: '', b: '', x: '', mario: '', carla: '', bea: '' };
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
    const [x] = await tx.insert(companies).values({ agencyId: a.id, name: 'X' }).returning();
    const us = await tx
      .insert(users)
      .values(
        ['mario', 'carla', 'bea'].map((n) => ({ name: n, email: `${n}@x.com`, passwordHash: 'x' })),
      )
      .returning();
    const [mario, carla, bea] = us;
    if (!x || !mario || !carla || !bea) throw new Error('seed');
    await tx.insert(agencyMembers).values([
      { agencyId: a.id, userId: mario.id },
      { agencyId: b.id, userId: bea.id },
    ]);
    await tx
      .insert(companyMembers)
      .values({ agencyId: a.id, companyId: x.id, userId: carla.id, role: 'admin' });
    Object.assign(id, { a: a.id, b: b.id, x: x.id, mario: mario.id, carla: carla.id, bea: bea.id });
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

describe('brand settings by masters (criteria 3, 6, 7, 9, 11)', () => {
  it('a master saves name and colour, audited, without touching another agency', async () => {
    const m = await manager(id.mario);
    const s = await as(m, (tx) =>
      updateBranding(tx, m, null, { appName: '  Agência Sol  ', color: '#12805C' }),
    );
    expect(s).toEqual({
      appName: 'Agência Sol',
      color: '#12805c',
      logoUrl: null,
      domain: null,
      inherited: { appName: DEFAULT_APP_NAME, color: DEFAULT_COLOR, logoUrl: null },
    });
    const [b] = await owner.db.select().from(agencies).where(eq(agencies.id, id.b));
    expect(b?.branding).toEqual({});
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'agency.branding_updated'));
    expect(rows[0]?.detail).toEqual({
      from: { appName: null, color: null },
      to: { appName: 'Agência Sol', color: '#12805c' },
    });
  });
  it('rejects bad input and stores nothing', async () => {
    const m = await manager(id.mario);
    expect(await err(as(m, (tx) => updateBranding(tx, m, null, { appName: 'x'.repeat(41) })))).toBe(
      '400 invalid_request',
    );
    expect(await err(as(m, (tx) => updateBranding(tx, m, null, { appName: '   ' })))).toBe(
      '400 invalid_request',
    );
    expect(await err(as(m, (tx) => updateBranding(tx, m, null, { color: '#ffcc00' })))).toBe(
      '422 low_contrast',
    );
    expect((await as(m, (tx) => getBrandingSettings(tx, m, null))).color).toBe('#12805c');
  });
  it('a company admin may not read or change the brand', async () => {
    const m = await manager(id.carla);
    expect(await err(as(m, (tx) => getBrandingSettings(tx, m, null)))).toBe('403 forbidden');
    expect(await err(as(m, (tx) => updateBranding(tx, m, null, { appName: 'X' })))).toBe(
      '403 forbidden',
    );
  });
  it('logo set and cleared returns the previous key', async () => {
    const m = await manager(id.mario);
    const key1 = `branding/${id.a}/11111111-1111-4111-8111-111111111111`;
    const r1 = await as(m, (tx) => setLogo(tx, m, null, { key: key1, type: 'image/png' }));
    expect(r1.previousKey).toBeNull();
    expect(r1.settings.logoUrl).toBe(
      `/api/branding/logo/${id.a}?v=11111111-1111-4111-8111-111111111111`,
    );
    const key2 = `branding/${id.a}/22222222-2222-4222-8222-222222222222`;
    const r2 = await as(m, (tx) => setLogo(tx, m, null, { key: key2, type: 'image/webp' }));
    expect(r2.previousKey).toBe(key1);
    const r3 = await as(m, (tx) => clearLogo(tx, m, null));
    expect(r3.previousKey).toBe(key2);
    expect(r3.settings.logoUrl).toBeNull();
  });
  it('null resets a key to the default', async () => {
    const m = await manager(id.mario);
    const s = await as(m, (tx) => updateBranding(tx, m, null, { color: null }));
    expect(s.color).toBeNull();
    await as(m, (tx) => updateBranding(tx, m, null, { color: '#12805c' }));
  });
});

describe('domain by the super-admin (criteria 15, 16)', () => {
  it('sets, audits, refuses taken and in-use domains, and clears', async () => {
    await sys((tx) => setAgencyDomain(tx, SUPER, id.a, 'Painel.Sol.com.br.', 'app.example.com'));
    expect((await sys((tx) => getAgencyItem(tx, id.a))).domain).toBe('painel.sol.com.br');
    expect(
      await err(
        sys((tx) => setAgencyDomain(tx, SUPER, id.b, 'PAINEL.sol.com.br', 'app.example.com')),
      ),
    ).toBe('409 domain_taken');
    expect(
      await err(
        sys((tx) => setAgencyDomain(tx, SUPER, id.b, 'app.example.com', 'App.Example.com:443')),
      ),
    ).toBe('422 domain_in_use');
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'agency.domain_set'));
    expect(rows.map((r) => r.detail)).toEqual([{ from: null, to: 'painel.sol.com.br' }]);
    await sys((tx) => setAgencyDomain(tx, SUPER, id.b, 'b.example.org', 'app.example.com'));
    await sys((tx) => setAgencyDomain(tx, SUPER, id.b, '', 'app.example.com'));
    expect((await sys((tx) => getAgencyItem(tx, id.b))).domain).toBeNull();
  });
  it('two agencies racing for one domain end with one 409', async () => {
    const results = await Promise.all(
      [id.b, id.a].map((ag) =>
        err(sys((tx) => setAgencyDomain(tx, SUPER, ag, 'race.example.net', 'app.example.com'))),
      ),
    );
    expect(results.sort()).toEqual(['409 domain_taken', 'ok']);
    // put A back on its domain
    await sys((tx) => setAgencyDomain(tx, SUPER, id.a, 'painel.sol.com.br', 'app.example.com'));
    await sys((tx) => setAgencyDomain(tx, SUPER, id.b, null, 'app.example.com'));
  });
});

describe('which brand a request gets (criteria 1, 2, 17, Must never)', () => {
  it('session agency first, then host, then default; exactly six keys', async () => {
    const def = await resolveBrand(app.db, { host: 'unknown.example', activeAgencyId: null });
    expect(def).toEqual({
      agencyId: null,
      companyId: null,
      appName: DEFAULT_APP_NAME,
      color: DEFAULT_COLOR,
      logoUrl: null,
      pinned: false,
    });
    const host = await resolveBrand(app.db, { host: 'painel.sol.com.br', activeAgencyId: null });
    expect(Object.keys(host).sort()).toEqual([
      'agencyId',
      'appName',
      'color',
      'companyId',
      'logoUrl',
      'pinned',
    ]);
    expect(host).toMatchObject({
      agencyId: id.a,
      appName: 'Agência Sol',
      color: '#12805c',
      pinned: true,
    });
    const b = await resolveBrand(app.db, { host: 'unknown.example', activeAgencyId: id.b });
    expect(b).toMatchObject({ agencyId: id.b, appName: DEFAULT_APP_NAME, pinned: false });
    expect(await pinnedPanel(app.db, 'PAINEL.sol.com.br')).toEqual({
      agencyId: id.a,
      companyId: null,
    });
    expect(await pinnedPanel(app.db, '')).toBeNull();
    expect((await brandOfPanel(app.db, { agencyId: id.a, companyId: null })).appName).toBe(
      'Agência Sol',
    );
  });
  it('a blocked agency keeps its brand on its domain', async () => {
    await sys((tx) => tx.update(agencies).set({ status: 'blocked' }).where(eq(agencies.id, id.a)));
    expect(
      (await resolveBrand(app.db, { host: 'painel.sol.com.br', activeAgencyId: null })).appName,
    ).toBe('Agência Sol');
    await sys((tx) => tx.update(agencies).set({ status: 'active' }).where(eq(agencies.id, id.a)));
  });
  it('a malformed stored brand reads as default', () => {
    expect(
      readBranding({ appName: 3, color: 'red', logo: { key: 'k', type: 'image/svg+xml' } }),
    ).toEqual({});
  });
});
