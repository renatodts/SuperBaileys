import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAgency,
  createCompany,
  insertAgency,
  insertCompany,
  insertInvitation,
  type Manager,
  manageCtx,
  renameCompany,
  setAgencyStatus,
  setCompanyStatus,
  viewInvitation,
} from '../src/accounts.js';
import { completeSetup } from '../src/bootstrap.js';
import type { Tx } from '../src/client.js';
import { createDb, type DbHandle } from '../src/client.js';
import { getMode, lockMode, type Mode, modeCounts, modeFits, setMode } from '../src/mode.js';
import { agencies, auditLog, companies, instanceSettings, users } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 91-operation-mode. Each test gets a fresh database.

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
    companyName: 'Romantize',
    ...(mode ? { mode } : {}),
  });

/** The master of the first agency, in the runtime role as the api runs it. */
async function master(): Promise<Manager> {
  const [a] = await owner.db.select().from(agencies).where(eq(agencies.isDefault, true));
  const [u] = await owner.db.select().from(users);
  if (!a || !u) throw new Error('not installed');
  return { id: u.id, name: u.name, agencyId: a.id, isMaster: true, adminCompanyIds: [] };
}
const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(app.db, manageCtx(m), fn);

describe('choosing the mode', () => {
  it('is agencies after the migration, and with a setup that names none (criteria 1, 2)', async () => {
    expect(await getMode(app.db)).toBe('agencies');
    await install();
    expect(await getMode(app.db)).toBe('agencies');
  });

  it.each(['individual', 'business'] as const)(
    'setup sets %s with its agency and company',
    async (mode) => {
      expect((await install(mode)).status).toBe('created');
      expect(await getMode(app.db)).toBe(mode);
      expect(await sys(modeCounts)).toEqual({ agencies: 1, companies: 1 });
    },
  );

  it('setup leaves nothing when agencies of the CLI do not fit (criterion 2)', async () => {
    await sys((tx) => insertAgency(tx, actor, { name: 'Da CLI', slug: 'da-cli' }));
    expect(await err(install('business'))).toBe('mode_too_small');
    expect(await owner.db.select().from(users)).toHaveLength(0);
    expect((await install('agencies')).status).toBe('created');
  });

  it('the runtime role reads it and cannot write it', async () => {
    await expect(app.db.update(instanceSettings).set({ mode: 'individual' })).rejects.toMatchObject(
      { cause: { code: '42501' } },
    );
  });

  it('changes with one audit row, and none for the same mode (criterion 3)', async () => {
    await install();
    await sys((tx) => setMode(tx, actor, 'individual'));
    await sys((tx) => setMode(tx, actor, 'individual'));
    const rows = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'instance.mode_changed'));
    expect(rows.map((r) => r.detail)).toEqual([{ from: 'agencies', to: 'individual' }]);
    expect(rows[0]?.agencyId).toBeNull();
  });

  it('fits only what would not hide anything active', () => {
    const fit = (mode: Mode, a: number, c: number) => modeFits(mode, { agencies: a, companies: c });
    expect([fit('agencies', 0, 0), fit('agencies', 3, 9)]).toEqual([true, true]);
    expect([fit('business', 0, 0), fit('business', 1, 4), fit('business', 2, 2)]).toEqual([
      false,
      true,
      false,
    ]);
    expect([fit('individual', 1, 0), fit('individual', 1, 1), fit('individual', 1, 2)]).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('refuses a mode that hides an active company or agency; archived and blocked do not count (criteria 4, 5)', async () => {
    await install();
    const m = await master();
    const c = await as(m, (tx) => createCompany(tx, m, 'Outra'));
    expect(await err(sys((tx) => setMode(tx, actor, 'individual')))).toBe('mode_too_small');
    await as(m, (tx) => setCompanyStatus(tx, m, c.id, 'archived'));
    await sys((tx) => setMode(tx, actor, 'individual'));
    await sys((tx) => setMode(tx, actor, 'agencies'));
    const { agency } = await sys((tx) =>
      createAgency(tx, actor, { name: 'B', slug: 'bb', limits: {}, masterEmail: 'b@x.com' }),
    );
    expect(await err(sys((tx) => setMode(tx, actor, 'business')))).toBe('mode_too_small');
    await sys((tx) => setAgencyStatus(tx, actor, agency.id, 'blocked'));
    await sys((tx) => setMode(tx, actor, 'business'));
    expect(await getMode(app.db)).toBe('business');
  });
});

describe('what a mode refuses to add (criterion 6)', () => {
  const newAgency = (slug: string) => sys((tx) => insertAgency(tx, actor, { name: slug, slug }));

  it('business takes companies, not a second agency', async () => {
    await install('business');
    const m = await master();
    await as(m, (tx) => createCompany(tx, m, 'Outra'));
    expect(await err(newAgency('bb'))).toBe('mode_single_agency');
  });

  it('individual takes no second company, new or unarchived, and its first again', async () => {
    await install();
    const m = await master();
    const c = await as(m, (tx) => createCompany(tx, m, 'Outra'));
    await as(m, (tx) => setCompanyStatus(tx, m, c.id, 'archived'));
    await sys((tx) => setMode(tx, actor, 'individual'));
    expect(await err(as(m, (tx) => createCompany(tx, m, 'Mais uma')))).toBe('mode_single_company');
    expect(await err(as(m, (tx) => setCompanyStatus(tx, m, c.id, 'active')))).toBe(
      'mode_single_company',
    );
    expect(await err(sys((tx) => insertCompany(tx, actor, m.agencyId, 'CLI')))).toBe(
      'mode_single_company',
    );
    const [first] = await owner.db.select().from(companies).where(eq(companies.isDefault, true));
    await as(m, (tx) => setCompanyStatus(tx, m, first?.id ?? '', 'archived'));
    await as(m, (tx) => setCompanyStatus(tx, m, c.id, 'active'));
  });

  it('unblocking counts agencies, and in individual the companies that come with it', async () => {
    await install();
    const m = await master();
    const b = await newAgency('bb');
    await sys((tx) => insertCompany(tx, actor, b.id, 'B1'));
    await sys((tx) => insertCompany(tx, actor, b.id, 'B2'));
    const status = (id: string, to: 'active' | 'blocked') =>
      sys((tx) => setAgencyStatus(tx, actor, id, to));
    await status(b.id, 'blocked');
    await sys((tx) => setMode(tx, actor, 'individual'));
    expect(await err(status(b.id, 'active'))).toBe('mode_single_agency');
    // one that is active already stays so
    await status(m.agencyId, 'active');
    await status(m.agencyId, 'blocked');
    expect(await err(status(b.id, 'active'))).toBe('mode_single_company');
    await status(m.agencyId, 'active');
  });

  it('a change of mode and a new company at once never leave two', async () => {
    await install();
    const m = await master();
    for (let i = 0; i < 5; i++) {
      const [a, b] = await Promise.allSettled([
        as(m, (tx) => createCompany(tx, m, `C${i}`)),
        sys((tx) => setMode(tx, actor, 'individual')),
      ]);
      expect([a.status, b.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      if (a.status === 'fulfilled')
        await as(m, (tx) => setCompanyStatus(tx, m, a.value.id, 'archived'));
      await sys((tx) => setMode(tx, actor, 'agencies'));
    }
  });

  it('two unblocks at once leave one active agency', async () => {
    await install();
    const m = await master();
    const b = await newAgency('bb');
    await sys((tx) => setAgencyStatus(tx, actor, b.id, 'blocked'));
    await sys((tx) => setMode(tx, actor, 'business'));
    await sys((tx) => setAgencyStatus(tx, actor, m.agencyId, 'blocked'));
    await Promise.allSettled(
      [m.agencyId, b.id].map((id) => sys((tx) => setAgencyStatus(tx, actor, id, 'active'))),
    );
    expect((await sys(modeCounts)).agencies).toBe(1);
  });
});

describe('an unblock beside a block (criterion 6)', () => {
  it('checks the mode on the status it changes, not on an older one', async () => {
    await install();
    const m = await master();
    const b = await newAgency('cc');
    await sys((tx) => setAgencyStatus(tx, actor, b.id, 'blocked'));
    await sys((tx) => setMode(tx, actor, 'business'));
    let unblock: Promise<unknown> = Promise.resolve();
    await sys(async (tx) => {
      await lockMode(tx);
      await setAgencyStatus(tx, actor, m.agencyId, 'blocked');
      // still active for everybody else: it waits, then finds `b` in its place
      unblock = sys((t) => setAgencyStatus(t, actor, m.agencyId, 'active')).catch((e) => e);
      await new Promise((r) => setTimeout(r, 200));
      await setAgencyStatus(tx, actor, b.id, 'active');
    });
    expect(await unblock).toMatchObject({ code: 'mode_single_agency' });
    expect((await sys(modeCounts)).agencies).toBe(1);
  });
});

describe('names (criteria 10, 12)', () => {
  const names = async () => {
    const [a] = await owner.db.select().from(agencies).where(eq(agencies.isDefault, true));
    const [c] = await owner.db.select().from(companies).where(eq(companies.isDefault, true));
    return [a?.name, c?.name, c?.id ?? ''] as const;
  };

  it('individual renames the agency with its company while both are the same', async () => {
    await install('individual');
    const m = await master();
    const [, , id] = await names();
    await as(m, (tx) => renameCompany(tx, m, id, 'Ana'));
    expect((await names()).slice(0, 2)).toEqual(['Ana', 'Ana']);
    await sys((tx) => tx.update(agencies).set({ name: 'Grupo' }));
    await as(m, (tx) => renameCompany(tx, m, id, 'Bia'));
    expect((await names()).slice(0, 2)).toEqual(['Grupo', 'Bia']);
  });

  it('the other modes rename the company alone', async () => {
    await install('business');
    const m = await master();
    const [, , id] = await names();
    await as(m, (tx) => renameCompany(tx, m, id, 'Ana'));
    expect((await names()).slice(0, 2)).toEqual(['Romantize', 'Ana']);
  });

  it('an invitation carries the mode', async () => {
    await install('individual');
    const m = await master();
    const [, , companyId] = await names();
    const { token } = await sys((tx) =>
      insertInvitation(tx, actor, {
        agencyId: m.agencyId,
        companyId,
        email: 'x@x.com',
        role: 'agent',
      }),
    );
    expect((await sys((tx) => viewInvitation(tx, token))).mode).toBe('individual');
  });
});
