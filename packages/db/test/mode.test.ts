import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { insertCompany, setCompanyStatus } from '../src/accounts.js';
import { completeSetup } from '../src/bootstrap.js';
import type { Tx } from '../src/client.js';
import { createDb, type DbHandle } from '../src/client.js';
import { getMode, type Mode, modeCounts, setMode } from '../src/mode.js';
import { auditLog, companies, instanceSettings, users } from '../src/schema.js';
import { withSystem } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 91-operation-mode, and the two modes of 118-workspaces-only. Each test gets a fresh database.

let tdb: TestDatabase | undefined;
let owner: DbHandle;
let app: DbHandle;

const close = async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
};
beforeEach(async () => {
  await close();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 4 });
  app = createDb(tdb.appUrl, { max: 4 });
});
afterAll(close);

const actor = { id: null, name: 'Sara' };
const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(owner.db, fn);
const err = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'no error',
    (e: { code?: string }) => e.code ?? String(e),
  );
const install = (mode?: Mode) =>
  completeSetup(owner.db, {
    name: 'Renato',
    email: 'renato@x.com',
    password: 'longenoughpass',
    companyName: 'Riviera',
    ...(mode ? { mode } : {}),
  });
const add = (name: string) => sys((tx) => insertCompany(tx, actor, name));
const status = (id: string, to: 'active' | 'archived') =>
  sys((tx) => setCompanyStatus(tx, actor, id, to));
const mode = (to: Mode) => sys((tx) => setMode(tx, actor, to));
const stored = async () => (await owner.db.select().from(instanceSettings))[0]?.mode;

describe('choosing the mode', () => {
  it('is workspaces after the migration, and with a setup that names none (criteria 1, 2)', async () => {
    expect(await getMode(app.db)).toBe('workspaces');
    await install();
    expect(await getMode(app.db)).toBe('workspaces');
  });

  it.each(['personal', 'workspaces'] as const)('setup sets %s with its company', async (m) => {
    expect((await install(m)).status).toBe('created');
    expect(await getMode(app.db)).toBe(m);
    expect(await sys(modeCounts)).toEqual({ companies: 1 });
    // what v0.1.0 reads, if somebody goes back to it
    expect(await stored()).toBe(m === 'personal' ? 'individual' : 'agencies');
  });

  it('reads the modes v0.1.0 left (118 criterion 15), and one organization no longer holds them all', async () => {
    const leave = (m: string) =>
      owner.db
        .insert(instanceSettings)
        .values({ id: 1, mode: m })
        .onConflictDoUpdate({ target: instanceSettings.id, set: { mode: m } });
    await leave('individual');
    expect(await getMode(app.db)).toBe('personal');
    await leave('business');
    expect(await getMode(app.db)).toBe('workspaces');
    await add('Nova');
    expect(await stored()).toBe('agencies');
  });

  it('setup leaves nothing when companies of the CLI do not fit (criterion 2)', async () => {
    await add('Da CLI');
    await add('Outra');
    expect(await err(install('personal'))).toBe('mode_too_small');
    expect(await owner.db.select().from(users)).toHaveLength(0);
    expect((await install('workspaces')).status).toBe('created');
  });

  it('the runtime role reads it and cannot write it', async () => {
    await expect(app.db.update(instanceSettings).set({ mode: 'individual' })).rejects.toMatchObject(
      { cause: { code: '42501' } },
    );
  });

  it('changes with one audit row, and none for the same mode (criterion 3)', async () => {
    await install();
    await mode('personal');
    await mode('personal');
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'instance.mode_changed'));
    expect(rows.map((r) => r.detail)).toEqual([{ from: 'workspaces', to: 'personal' }]);
    expect(rows[0]?.agencyId).toBeNull();
  });

  it('personal needs just one active company (criteria 4, 5)', async () => {
    expect(await err(mode('personal'))).toBe('mode_too_small');
    await install();
    const c = await add('Outra');
    expect(await err(mode('personal'))).toBe('mode_too_small');
    await status(c.id, 'archived');
    await mode('personal');
    expect(await getMode(app.db)).toBe('personal');
  });
});

describe('what personal refuses to add (criterion 6)', () => {
  it('no second company, new or back, and its first again', async () => {
    await install();
    const c = await add('Outra');
    await status(c.id, 'archived');
    await mode('personal');
    expect(await err(add('Mais uma'))).toBe('mode_single_company');
    expect(await err(status(c.id, 'active'))).toBe('mode_single_company');
    const [first] = await owner.db.select().from(companies).where(eq(companies.isDefault, true));
    await status(first?.id ?? '', 'archived');
    expect((await status(c.id, 'active')).status).toBe('active');
  });

  it('a change of mode and a new company at once never leave two', async () => {
    await install();
    for (let i = 0; i < 5; i++) {
      const [a, b] = await Promise.allSettled([add(`C${i}`), mode('personal')]);
      expect([a.status, b.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      if (a.status === 'fulfilled') await status(a.value.id, 'archived');
      await mode('workspaces');
    }
  });
});
