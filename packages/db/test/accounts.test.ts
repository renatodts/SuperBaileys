import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptInvitation,
  addMaster,
  agencyUsage,
  assertNumberRoom,
  audit,
  createAgency,
  createCompany,
  createInvitation,
  createMemberReset,
  INVITE_TTL_MS,
  insertInvitation,
  listAudit,
  listCompanies,
  listInvitations,
  listMembers,
  listWorkspaces,
  type Manager,
  manageCtx,
  managerOf,
  removeMaster,
  removeMember,
  revokeInvitation,
  setAgencyStatus,
  setCompanyStatus,
  setMemberRole,
  setWorkspaceLimits,
  updateAgency,
  useReset,
  viewInvitation,
} from '../src/accounts.js';
import { loadAccess } from '../src/auth.js';
import { completeSetup, setupNeeded } from '../src/bootstrap.js';
import { createDb, type DbHandle } from '../src/client.js';
import { addNumber, InboxError } from '../src/inbox.js';
import { verifyPassword } from '../src/password.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import {
  agencies,
  agencyMembers,
  auditLog,
  companies,
  companyMembers,
  contacts,
  conversations,
  invitations,
  messages,
  userSessions,
  users,
  waAuthKeys,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { numbersToRun } from '../src/wa.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { a: '', b: '', x: '', y: '', z: '', mario: '', carla: '', ana: '', yara: '', zed: '' };
const SUPER = { id: null, name: 'Plataforma' };

async function err(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof InboxError) return `${e.status} ${e.code}`;
    const x = e as Error & { cause?: Error };
    return x.cause?.message ?? x.message;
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

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 6 });
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
        { agencyId: b.id, name: 'Z' },
      ])
      .returning();
    if (!x || !y || !z) throw new Error('seed');
    const us = await tx
      .insert(users)
      .values(
        ['mario', 'carla', 'ana', 'yara', 'zed'].map((n) => ({
          name: n[0]?.toUpperCase() + n.slice(1),
          email: `${n}@x.com`,
          passwordHash: 'x',
        })),
      )
      .returning();
    const [mario, carla, ana, yara, zed] = us;
    if (!mario || !carla || !ana || !yara || !zed) throw new Error('seed');
    await tx.insert(agencyMembers).values({ agencyId: a.id, userId: mario.id });
    await tx.insert(companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: carla.id, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: yara.id, role: 'agent' },
      { agencyId: b.id, companyId: z.id, userId: zed.id, role: 'agent' },
    ]);
    Object.assign(id, {
      a: a.id,
      b: b.id,
      x: x.id,
      y: y.id,
      z: z.id,
      mario: mario.id,
      carla: carla.id,
      ana: ana.id,
      yara: yara.id,
      zed: zed.id,
    });
  });
});

afterAll(async () => {
  await app?.close();
  await owner?.close();
  await tdb?.drop();
});

describe('schema guards', () => {
  it('every new tenant table has forced RLS (AD-003)', async () => {
    expect(await findRlsGaps(owner.sql)).toEqual([]);
  });

  it('the runtime role cannot update or delete audit rows (criterion 34)', async () => {
    await withTenant(app.db, { agencyId: id.a, companyIds: '*' }, (tx) =>
      audit(tx, SUPER, { agencyId: id.a, action: 'test.row', targetType: 'test' }),
    );
    const upd = await err(
      withTenant(app.db, { agencyId: id.a, companyIds: '*' }, (tx) =>
        tx.update(auditLog).set({ action: 'x' }),
      ),
    );
    const del = await err(
      withTenant(app.db, { agencyId: id.a, companyIds: '*' }, (tx) => tx.delete(auditLog)),
    );
    expect(upd).toMatch(/permission denied/);
    expect(del).toMatch(/permission denied/);
  });

  it('the runtime role may insert an instance audit row but not read it (break H2)', async () => {
    await audit(
      app.db,
      { id: id.mario, name: 'Mario' },
      {
        agencyId: null,
        action: 'user.login',
        targetType: 'user',
        targetId: id.mario,
      },
    );
    const seen = await withTenant(app.db, { agencyId: id.a, companyIds: '*' }, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'user.login')),
    );
    expect(seen).toHaveLength(0);
    const all = await owner.db.select().from(auditLog).where(eq(auditLog.action, 'user.login'));
    expect(all).toHaveLength(1);
  });

  it('audit detail drops secret-looking keys (criterion 32)', async () => {
    await withTenant(app.db, { agencyId: id.a, companyIds: '*' }, (tx) =>
      audit(tx, SUPER, {
        agencyId: id.a,
        action: 'test.secret',
        targetType: 'test',
        detail: { email: 'e@x.com', token: 't', password: 'p', setupCode: 'c' },
      }),
    );
    const [row] = await owner.db.select().from(auditLog).where(eq(auditLog.action, 'test.secret'));
    expect(row?.detail).toEqual({ email: 'e@x.com' });
  });
});

describe('roles (criteria 20, 22)', () => {
  it('an agent manages nothing', async () => {
    const access = await loadAccess(app.db, id.ana, null);
    expect(managerOf(access, { id: id.ana, name: 'Ana' })).toBeNull();
  });

  it('a company admin invites only agents of their companies (PO Q6)', async () => {
    const carla = await manager(id.carla);
    expect(carla.isMaster).toBe(false);
    const ok = await as(carla, (tx) =>
      createInvitation(tx, carla, { email: 'new1@x.com', role: 'agent', companyId: id.x }),
    );
    expect(ok.token.length).toBeGreaterThan(40);
    expect(
      await err(
        as(carla, (tx) =>
          createInvitation(tx, carla, { email: 'n2@x.com', role: 'admin', companyId: id.x }),
        ),
      ),
    ).toBe('403 forbidden');
    expect(
      await err(
        as(carla, (tx) => createInvitation(tx, carla, { email: 'n3@x.com', role: 'master' })),
      ),
    ).toBe('403 forbidden');
    // any company she does not admin -> 403, whatever the id (29 criterion 8, AD-048): sibling Y,
    // Z of another agency, and an id that does not exist
    for (const companyId of [id.y, id.z, '00000000-0000-4000-8000-000000000000']) {
      expect(
        await err(
          as(carla, (tx) =>
            createInvitation(tx, carla, { email: 'n4@x.com', role: 'agent', companyId }),
          ),
        ),
      ).toBe('403 forbidden');
    }
  });

  it('a company admin sees no master invitation and no other company (RLS)', async () => {
    const mario = await manager(id.mario);
    await as(mario, (tx) => createInvitation(tx, mario, { email: 'boss@x.com', role: 'master' }));
    await as(mario, (tx) =>
      createInvitation(tx, mario, { email: 'yy@x.com', role: 'agent', companyId: id.y }),
    );
    const carla = await manager(id.carla);
    const seen = await as(carla, (tx) => listInvitations(tx, carla));
    expect(seen.map((i) => i.email)).not.toContain('boss@x.com');
    expect(seen.map((i) => i.email)).not.toContain('yy@x.com');
    const raw = await as(carla, (tx) => tx.select().from(invitations));
    expect(raw.every((i) => i.companyId === id.x)).toBe(true);
    const all = await as(mario, (tx) => listInvitations(tx, mario));
    expect(all.map((i) => i.email)).toEqual(expect.arrayContaining(['boss@x.com', 'yy@x.com']));
  });

  it('a company admin cannot change or remove an admin, and a master can (criteria 21, 22)', async () => {
    const carla = await manager(id.carla);
    expect(await err(as(carla, (tx) => setMemberRole(tx, carla, id.x, id.ana, 'admin')))).toBe(
      '403 forbidden',
    );
    // removing herself as X's only admin: 409 since 29-accounts-security (AD-048)
    expect(await err(as(carla, (tx) => removeMember(tx, carla, id.x, id.carla)))).toBe(
      '409 last_admin',
    );
    const mario = await manager(id.mario);
    await as(mario, (tx) => setMemberRole(tx, mario, id.y, id.ana, 'agent'));
    const [cm] = await owner.db
      .select()
      .from(companyMembers)
      .where(sql`${companyMembers.companyId} = ${id.y} and ${companyMembers.userId} = ${id.ana}`);
    expect(cm?.role).toBe('agent');
    expect(await err(as(mario, (tx) => setMemberRole(tx, mario, id.y, id.zed, 'agent')))).toBe(
      '422 not_in_agency',
    );
    expect(await err(as(mario, (tx) => setMemberRole(tx, mario, id.z, id.ana, 'agent')))).toBe(
      '404 not_found',
    );
  });

  it('members list: masters without e-mail for a company admin (criterion 22)', async () => {
    const carla = await manager(id.carla);
    const list = await as(carla, (tx) => listMembers(tx, carla));
    const m = list.find((x) => x.id === id.mario);
    expect(m?.master).toBe(true);
    expect(m?.email).toBeNull();
    expect(list.find((x) => x.id === id.yara)).toBeUndefined();
    const mario = await manager(id.mario);
    const full = await as(mario, (tx) => listMembers(tx, mario));
    expect(full.find((x) => x.id === id.yara)?.email).toBe('yara@x.com');
    expect(full.find((x) => x.id === id.zed)).toBeUndefined();
  });
});

describe('limits (criteria 13-16)', () => {
  it('counts the whole agency whatever the caller sees (break H1)', async () => {
    const u = await withTenant(app.db, { agencyId: id.a, companyIds: [id.x] }, (tx) =>
      agencyUsage(tx, id.a, 'yara@x.com'),
    );
    expect(u.companies).toBe(2);
    expect(u.users).toBe(4);
    expect(u.emailInAgency).toBe(true);
  });

  it('companies: create and unarchive stop at the limit, also when two run at once', async () => {
    const [ag] = await owner.db
      .insert(agencies)
      .values({ name: 'L', slug: 'l', limits: { companies: 2 } })
      .returning();
    const [u] = await owner.db
      .insert(users)
      .values({ name: 'Lu', email: 'lu@x.com', passwordHash: 'x' })
      .returning();
    if (!ag || !u) throw new Error('seed');
    await owner.db.insert(agencyMembers).values({ agencyId: ag.id, userId: u.id });
    const m = await manager(u.id);
    const c1 = await as(m, (tx) => createCompany(tx, m, 'One'));
    const results = await Promise.all([
      err(as(m, (tx) => createCompany(tx, m, 'Two'))),
      err(as(m, (tx) => createCompany(tx, m, 'Three'))),
    ]);
    expect(results.sort()).toEqual(['422 limit_reached', 'ok']);
    await as(m, (tx) => setCompanyStatus(tx, m, c1.id, 'archived'));
    await as(m, (tx) => createCompany(tx, m, 'Four'));
    expect(await err(as(m, (tx) => setCompanyStatus(tx, m, c1.id, 'active')))).toBe(
      '422 limit_reached',
    );
  });

  it('each company has its own; what is over it stays (118-workspaces-only criterion 12)', async () => {
    // what an organization had reaches the companies made in it, as the update gives the older ones
    const [ag] = await owner.db
      .insert(agencies)
      .values({ name: 'U', slug: 'u', limits: { companies: 9, numbers: 1, users: 2 } })
      .returning();
    if (!ag) throw new Error('seed');
    const [c1, c2] = await owner.db
      .insert(companies)
      .values([
        { agencyId: ag.id, name: 'C1' },
        { agencyId: ag.id, name: 'C2' },
      ])
      .returning();
    const [boss, p1, p2] = await owner.db
      .insert(users)
      .values(
        ['boss-u', 'p1-u', 'p2-u'].map((n) => ({
          name: n,
          email: `${n}@x.com`,
          passwordHash: 'x',
        })),
      )
      .returning();
    if (!c1 || !c2 || !boss || !p1 || !p2) throw new Error('seed');
    expect(c1.limits).toEqual({ numbers: 1, users: 2 });
    await owner.db.insert(agencyMembers).values({ agencyId: ag.id, userId: boss.id });
    const put = (companyId: string, userId: string) =>
      owner.db
        .insert(companyMembers)
        .values({ agencyId: ag.id, companyId, userId, role: 'admin' as const });
    await put(c1.id, p1.id);
    await put(c2.id, p2.id);
    const m = await manager(boss.id);
    const invite = (email: string, companyId = c1.id, by = m) =>
      as(by, (tx) => createInvitation(tx, by, { email, role: 'agent', companyId }));
    // one in it and one invited: full, for its own admin too; the same e-mail again takes no place
    const link = await invite('q1@x.com');
    const admin = await manager(p1.id);
    expect(await err(invite('q2@x.com', c1.id, admin))).toBe('422 limit_reached');
    const again = await invite('q1@x.com', c1.id, admin);
    expect(await err(as(m, (tx) => setMemberRole(tx, m, c1.id, p2.id, 'agent')))).toBe(
      '422 limit_reached',
    );
    // a role of somebody in it takes no place, and the other company has its own room
    await as(m, (tx) => setMemberRole(tx, m, c1.id, p1.id, 'admin'));
    await invite('q2@x.com', c2.id);

    const limit = (limits: { numbers?: number; users?: number }) =>
      withSystem(owner.db, (tx) => setWorkspaceLimits(tx, SUPER, c1.id, limits));
    expect(await limit({ users: 1 })).toMatchObject({
      limits: { users: 1 },
      usage: { numbers: 0, users: 1, pending: 1 },
    });
    const accept = () =>
      withSystem(owner.db, (tx) =>
        acceptInvitation(tx, again.token, {
          sessionUser: null,
          name: 'Q',
          password: 'longenoughpass',
        }),
      );
    expect(link.token).not.toBe(again.token);
    expect(await err(accept())).toBe('422 limit_reached');
    await limit({ users: 2, numbers: 1 });
    await accept();

    const number = () =>
      as(admin, async (tx) => {
        await assertNumberRoom(tx, ag.id, c1.id);
        await addNumber(tx, ag.id, c1.id, 'N');
      });
    expect((await Promise.all([err(number()), err(number())])).sort()).toEqual([
      '422 limit_reached',
      'ok',
    ]);
    // nobody waits for another in a circle: a limit, an invitation and a role, each with its log row
    await limit({ users: 90 });
    const all = [1, 2, 3, 4].flatMap((n) => [
      limit({ users: 90 }),
      invite(`w${n}@x.com`),
      as(m, (tx) => setMemberRole(tx, m, c1.id, p1.id, 'admin')),
    ]);
    expect((await Promise.all(all.map((p) => err(p)))).filter((r) => r !== 'ok')).toEqual([]);
    await limit({ numbers: 0 });
    // Personal has no screen for them
    const mode = (v: 'individual' | 'agencies') =>
      owner.sql`insert into instance_settings (id, mode) values (1, ${v}) on conflict (id) do update set mode = excluded.mode`;
    await mode('individual');
    expect(await err(as(admin, (tx) => assertNumberRoom(tx, ag.id, c1.id)))).toBe('ok');
    await mode('agencies');
    expect(await err(as(admin, (tx) => assertNumberRoom(tx, ag.id, c1.id)))).toBe(
      '422 limit_reached',
    );
    const [seen] = await withSystem(owner.db, (tx) => listWorkspaces(tx, c1.id));
    expect(seen).toMatchObject({ limits: { numbers: 0 }, usage: { numbers: 1, users: 2 } });
  });
});

describe('invitations (criteria 6, 25-29)', () => {
  it('a new account takes the invited e-mail and gets the role', async () => {
    const mario = await manager(id.mario);
    const inv = await as(mario, (tx) =>
      createInvitation(tx, mario, { email: 'Nova@X.com', role: 'agent', companyId: id.y }),
    );
    const view = await withSystem(owner.db, (tx) => viewInvitation(tx, inv.token));
    expect(view).toMatchObject({
      agencyName: 'A',
      companyName: 'Y',
      role: 'agent',
      email: 'nova@x.com',
      accountExists: false,
    });
    expect(
      await err(
        withSystem(owner.db, (tx) =>
          acceptInvitation(tx, inv.token, { sessionUser: null, name: 'Nova', password: 'short' }),
        ),
      ),
    ).toBe('422 weak_password');
    const r = await withSystem(owner.db, (tx) =>
      acceptInvitation(tx, inv.token, {
        sessionUser: null,
        name: 'Nova',
        password: 'longenoughpass',
      }),
    );
    expect(r.created).toBe(true);
    const [u] = await owner.db.select().from(users).where(eq(users.id, r.userId));
    expect(u?.email).toBe('nova@x.com');
    expect(await verifyPassword('longenoughpass', u?.passwordHash ?? '')).toBe(true);
    const access = await loadAccess(app.db, r.userId, null);
    expect(access.companies).toEqual([{ id: id.y, name: 'Y', role: 'agent' }]);
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, inv.token)))).toBe('410 used');
  });

  it('an existing account must be logged in as itself (criterion 26)', async () => {
    const mario = await manager(id.mario);
    const inv = await as(mario, (tx) =>
      createInvitation(tx, mario, { email: 'yara@x.com', role: 'admin', companyId: id.x }),
    );
    expect(
      await err(
        withSystem(owner.db, (tx) => acceptInvitation(tx, inv.token, { sessionUser: null })),
      ),
    ).toBe('401 login_required');
    expect(
      await err(
        withSystem(owner.db, (tx) =>
          acceptInvitation(tx, inv.token, { sessionUser: { id: id.ana, email: 'ana@x.com' } }),
        ),
      ),
    ).toBe('403 wrong_account');
    await withSystem(owner.db, (tx) =>
      acceptInvitation(tx, inv.token, { sessionUser: { id: id.yara, email: 'yara@x.com' } }),
    );
    const access = await loadAccess(app.db, id.yara, null);
    expect(access.companies.map((c) => [c.name, c.role])).toEqual([
      ['X', 'admin'],
      ['Y', 'agent'],
    ]);
  });

  it('two accepts at once: exactly one wins (criterion 27)', async () => {
    const mario = await manager(id.mario);
    const inv = await as(mario, (tx) =>
      createInvitation(tx, mario, { email: 'twice@x.com', role: 'agent', companyId: id.x }),
    );
    const go = () =>
      err(
        withSystem(owner.db, (tx) =>
          acceptInvitation(tx, inv.token, {
            sessionUser: null,
            name: 'T',
            password: 'longenoughpass',
          }),
        ),
      );
    expect((await Promise.all([go(), go()])).sort()).toEqual(['410 used', 'ok']);
    const n = await owner.db.select().from(users).where(eq(users.email, 'twice@x.com'));
    expect(n).toHaveLength(1);
  });

  it('expired, revoked and unknown links (criterion 25)', async () => {
    const mario = await manager(id.mario);
    const now = new Date();
    const old = await as(mario, (tx) =>
      insertInvitation(
        tx,
        mario,
        { agencyId: id.a, companyId: id.x, email: 'old@x.com', role: 'agent' },
        new Date(now.getTime() - INVITE_TTL_MS),
      ),
    );
    const almost = await as(mario, (tx) =>
      insertInvitation(
        tx,
        mario,
        { agencyId: id.a, companyId: id.x, email: 'almost@x.com', role: 'agent' },
        new Date(now.getTime() - INVITE_TTL_MS + 60_000),
      ),
    );
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, old.token)))).toBe(
      '410 expired',
    );
    expect((await withSystem(owner.db, (tx) => viewInvitation(tx, almost.token))).state).toBe(
      'pending',
    );
    await as(mario, (tx) => revokeInvitation(tx, mario, almost.id));
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, almost.token)))).toBe(
      '410 revoked',
    );
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, 'nope')))).toBe(
      '404 not_found',
    );
  });

  it('a second link for the same e-mail and target revokes the first (criterion 12)', async () => {
    const r1 = await withSystem(owner.db, (tx) =>
      insertInvitation(tx, SUPER, {
        agencyId: id.b,
        companyId: null,
        email: 'm2@x.com',
        role: 'master',
      }),
    );
    await withSystem(owner.db, (tx) =>
      insertInvitation(tx, SUPER, {
        agencyId: id.b,
        companyId: null,
        email: 'm2@x.com',
        role: 'master',
      }),
    );
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, r1.token)))).toBe(
      '410 revoked',
    );
  });

  it('already has exactly that access -> 409 (criterion 19)', async () => {
    const mario = await manager(id.mario);
    expect(
      await err(
        as(mario, (tx) =>
          createInvitation(tx, mario, { email: 'ana@x.com', role: 'agent', companyId: id.x }),
        ),
      ),
    ).toBe('409 already_member');
  });
});

describe('people (criteria 23, 24)', () => {
  it('removing a member releases their open conversations of that company only', async () => {
    const [nx, ny] = await owner.db
      .insert(waNumbers)
      .values([
        { agencyId: id.a, companyId: id.x, label: 'NX' },
        { agencyId: id.a, companyId: id.y, label: 'NY' },
      ])
      .returning();
    const [kx, ky] = await owner.db
      .insert(contacts)
      .values([
        { agencyId: id.a, companyId: id.x, jid: '1@s.whatsapp.net' },
        { agencyId: id.a, companyId: id.y, jid: '2@s.whatsapp.net' },
        { agencyId: id.a, companyId: id.x, jid: '3@s.whatsapp.net' },
      ])
      .returning();
    const kx2 = (
      await owner.db.select().from(contacts).where(eq(contacts.jid, '3@s.whatsapp.net'))
    )[0];
    if (!nx || !ny || !kx || !ky || !kx2) throw new Error('seed');
    // Ana works in X and Y.
    await owner.db
      .insert(companyMembers)
      .values({ agencyId: id.a, companyId: id.y, userId: id.ana, role: 'agent' })
      .onConflictDoNothing();
    const base = { agencyId: id.a, ownerType: 'user' as const, ownerUserId: id.ana };
    const convs = await owner.db
      .insert(conversations)
      .values([
        { ...base, companyId: id.x, waNumberId: nx.id, contactId: kx.id, status: 'open' },
        { ...base, companyId: id.y, waNumberId: ny.id, contactId: ky.id, status: 'open' },
        {
          agencyId: id.a,
          companyId: id.x,
          waNumberId: nx.id,
          contactId: kx2.id,
          status: 'resolved',
          ownerType: 'none',
        },
      ])
      .returning();
    const carla = await manager(id.carla);
    const released = await as(carla, (tx) => removeMember(tx, carla, id.x, id.ana));
    expect(released.map((r) => r.conversationId)).toEqual([convs[0]?.id]);
    const rows = await owner.db.select().from(conversations);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(convs[0]?.id ?? '')).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      ownerUserId: null,
    });
    expect(byId.get(convs[1]?.id ?? '')).toMatchObject({ status: 'open', ownerUserId: id.ana });
    const hist = await owner.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, convs[0]?.id ?? ''));
    expect(hist[0]?.payload).toMatchObject({ event: 'release', actorName: 'Carla' });
    const left = await owner.db
      .select()
      .from(companyMembers)
      .where(sql`${companyMembers.companyId} = ${id.x} and ${companyMembers.userId} = ${id.ana}`);
    expect(left).toHaveLength(0);
    const [row] = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'member.removed'));
    expect(row).toMatchObject({ actorName: 'Carla', companyId: id.x, targetId: id.ana });
  });

  it('never removes the last master (criterion 23)', async () => {
    const mario = await manager(id.mario);
    expect(await err(as(mario, (tx) => removeMaster(tx, mario, id.mario)))).toBe('409 last_master');
    await as(mario, (tx) => addMaster(tx, mario, id.yara));
    await as(mario, (tx) => removeMaster(tx, mario, id.yara));
    expect(await err(as(mario, (tx) => addMaster(tx, mario, id.zed)))).toBe('422 not_in_agency');
  });
});

describe('resets (criterion 30)', () => {
  it('a master may not reset someone who is also in another agency, even a blocked one (break C1)', async () => {
    const mario = await manager(id.mario);
    await owner.db
      .insert(companyMembers)
      .values({ agencyId: id.b, companyId: id.z, userId: id.yara, role: 'agent' });
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, id.b, 'blocked'));
    expect(await err(as(mario, (tx) => createMemberReset(tx, mario, id.yara)))).toBe(
      '403 forbidden',
    );
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, id.b, 'active'));
    await owner.db
      .delete(companyMembers)
      .where(sql`${companyMembers.companyId} = ${id.z} and ${companyMembers.userId} = ${id.yara}`);
    expect(await err(as(mario, (tx) => createMemberReset(tx, mario, id.zed)))).toBe(
      '404 not_found',
    );
  });

  it('a reset sets the password once and ends every session', async () => {
    const mario = await manager(id.mario);
    const r = await as(mario, (tx) => createMemberReset(tx, mario, id.yara));
    await owner.db.insert(userSessions).values({
      userId: id.yara,
      tokenHash: Buffer.alloc(32, 7),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    expect(await err(withSystem(app.db, (tx) => useReset(tx, r.token, 'short')))).toBe(
      '422 weak_password',
    );
    await withSystem(app.db, (tx) => useReset(tx, r.token, 'a brand new password'));
    const sessions = await owner.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.userId, id.yara));
    expect(sessions).toHaveLength(0);
    expect(await err(withSystem(app.db, (tx) => useReset(tx, r.token, 'another password!')))).toBe(
      '410 used',
    );
  });
});

describe('agencies and numbers (criteria 5, 9-11, 18)', () => {
  it('creating an agency makes a master invitation; slug taken -> 409', async () => {
    const r = await withSystem(owner.db, (tx) =>
      createAgency(tx, SUPER, {
        name: 'Nova',
        slug: 'nova',
        limits: { users: 5 },
        masterEmail: 'm@nova.com',
      }),
    );
    expect(r.agency.limits).toEqual({ users: 5 });
    expect(r.invitation?.role).toBe('master');
    expect(
      await err(
        withSystem(owner.db, (tx) =>
          createAgency(tx, SUPER, {
            name: 'Again',
            slug: 'nova',
            limits: {},
            masterEmail: 'm@nova.com',
          }),
        ),
      ),
    ).toBe('409 slug_taken');
  });

  it('block and archive pause numbers without touching keys; unblock resumes', async () => {
    const [ag] = await owner.db.insert(agencies).values({ name: 'W', slug: 'w' }).returning();
    if (!ag) throw new Error('seed');
    const [c, c2] = await owner.db
      .insert(companies)
      .values([
        { agencyId: ag.id, name: 'W1' },
        { agencyId: ag.id, name: 'W2' },
      ])
      .returning();
    if (!c || !c2) throw new Error('seed');
    const nums = await owner.db
      .insert(waNumbers)
      .values([
        { agencyId: ag.id, companyId: c.id, label: 'r1', desiredState: 'running' },
        { agencyId: ag.id, companyId: c.id, label: 'r2', desiredState: 'running' },
        { agencyId: ag.id, companyId: c.id, label: 's', desiredState: 'stopped' },
        { agencyId: ag.id, companyId: c2.id, label: 'r3', desiredState: 'running' },
      ])
      .returning();
    await owner.db.insert(waAuthKeys).values({
      numberId: nums[0]?.id ?? '',
      agencyId: ag.id,
      companyId: c.id,
      type: 'creds',
      keyId: '',
      value: Buffer.from([1]),
    });
    const mine = async () =>
      (await numbersToRun(app.db))
        .filter((n) => n.agencyId === ag.id)
        .map((n) => n.id)
        .sort();
    expect(await mine()).toHaveLength(3);
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, ag.id, 'blocked'));
    expect(await mine()).toEqual([]);
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, ag.id, 'active'));
    expect(await mine()).toHaveLength(3);
    await owner.db.update(companies).set({ status: 'archived' }).where(eq(companies.id, c2.id));
    expect(await mine()).toEqual([nums[0]?.id, nums[1]?.id].sort());
    const keys = await owner.db.select().from(waAuthKeys).where(eq(waAuthKeys.agencyId, ag.id));
    expect(keys).toHaveLength(1);
    const rows = await owner.db.select().from(auditLog).where(eq(auditLog.agencyId, ag.id));
    expect(rows.map((r) => r.action).sort()).toEqual(['agency.blocked', 'agency.unblocked']);
  });

  it('agency.updated keeps old and new values (criterion 9)', async () => {
    await withSystem(owner.db, (tx) => updateAgency(tx, SUPER, id.b, { limits: { numbers: 1 } }));
    const [row] = await owner.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.action} = 'agency.updated' and ${auditLog.agencyId} = ${id.b}`);
    expect(row?.detail).toMatchObject({ from: { limits: {} }, to: { limits: { numbers: 1 } } });
  });
});

describe('audit list (criterion 33)', () => {
  it('a master reads only the agency, newest first, paged', async () => {
    const mario = await manager(id.mario);
    const page = await as(mario, (tx) => listAudit(tx));
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.agency?.id === id.a)).toBe(true);
    const times = page.items.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
    const all = await withSystem(owner.db, (tx) => listAudit(tx));
    expect(all.items.some((i) => i.agency === null)).toBe(true);
  });

  it('pages of 50 with a cursor', async () => {
    const [ag] = await owner.db.insert(agencies).values({ name: 'P', slug: 'p' }).returning();
    if (!ag) throw new Error('seed');
    for (let i = 0; i < 55; i++) {
      await withTenant(app.db, { agencyId: ag.id, companyIds: '*' }, (tx) =>
        audit(tx, SUPER, { agencyId: ag.id, action: `t.${i}`, targetType: 'test' }),
      );
    }
    const scope = { agencyId: ag.id, companyIds: '*' as const };
    const p1 = await withTenant(app.db, scope, (tx) => listAudit(tx));
    expect(p1.items).toHaveLength(50);
    const p2 = await withTenant(app.db, scope, (tx) => listAudit(tx, p1.nextCursor ?? undefined));
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((i) => i.id)).size).toBe(55);
  });
});

describe('first install (criteria 1, 2)', () => {
  it('creates one super-admin, never two', async () => {
    expect(await setupNeeded(app.db)).toBe(true);
    const results = await Promise.all([
      completeSetup(owner.db, {
        name: 'Renato',
        email: 'r@x.com',
        password: 'longenoughpass',
        companyName: 'Renato Ltda',
      }),
      completeSetup(owner.db, {
        name: 'Other',
        email: 'o@x.com',
        password: 'longenoughpass',
        companyName: 'Other Ltda',
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['created', 'exists']);
    expect(await setupNeeded(app.db)).toBe(false);
    const supers = await owner.db.select().from(users).where(eq(users.isSuperAdmin, true));
    expect(supers).toHaveLength(1);
    const [row] = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'setup.completed'));
    expect(row?.agencyId).toBeNull();
  });
});

describe('review fixes', () => {
  it('an agent invitation from a company admin never demotes another admin (PO Q6)', async () => {
    const [x2] = await owner.db
      .insert(companies)
      .values({ agencyId: id.a, name: 'X2' })
      .returning();
    if (!x2) throw new Error('seed');
    await owner.db.insert(companyMembers).values([
      { agencyId: id.a, companyId: x2.id, userId: id.carla, role: 'admin' },
      { agencyId: id.a, companyId: x2.id, userId: id.ana, role: 'admin' },
    ]);
    const carla = await manager(id.carla);
    expect(
      await err(
        as(carla, (tx) =>
          createInvitation(tx, carla, { email: 'ANA@x.com', role: 'agent', companyId: x2.id }),
        ),
      ),
    ).toBe('403 forbidden');
    // A link made before the person became admin does not demote them on accept either.
    const mario = await manager(id.mario);
    const [y2] = await owner.db
      .insert(companies)
      .values({ agencyId: id.a, name: 'Y2' })
      .returning();
    if (!y2) throw new Error('seed');
    const inv = await as(mario, (tx) =>
      createInvitation(tx, mario, { email: 'yara@x.com', role: 'agent', companyId: y2.id }),
    );
    await owner.db
      .insert(companyMembers)
      .values({ agencyId: id.a, companyId: y2.id, userId: id.yara, role: 'admin' });
    await withSystem(owner.db, (tx) =>
      acceptInvitation(tx, inv.token, { sessionUser: { id: id.yara, email: 'yara@x.com' } }),
    );
    const [row] = await owner.db
      .select({ role: companyMembers.role })
      .from(companyMembers)
      .where(sql`${companyMembers.companyId} = ${y2.id} and ${companyMembers.userId} = ${id.yara}`);
    expect(row?.role).toBe('admin');
  });

  it("companies list counts each company's people (criterion 17)", async () => {
    const mario = await manager(id.mario);
    const list = await as(mario, (tx) => listCompanies(tx));
    const x = list.find((c) => c.id === id.x);
    const [n] = await owner.db
      .select({ n: sql<number>`count(*)::int` })
      .from(companyMembers)
      .where(eq(companyMembers.companyId, id.x));
    expect(x?.members).toBe(n?.n);
    expect(x?.members).toBeGreaterThan(0);
  });

  it('audit pages never drop rows that share a timestamp (criterion 33)', async () => {
    const [ag] = await owner.db.insert(agencies).values({ name: 'Q', slug: 'q' }).returning();
    if (!ag) throw new Error('seed');
    const scope = { agencyId: ag.id, companyIds: '*' as const };
    await withTenant(app.db, scope, async (tx) => {
      // One transaction: every row gets the same now(), with microseconds.
      for (let i = 0; i < 52; i++) {
        await audit(tx, SUPER, { agencyId: ag.id, action: `s.${i}`, targetType: 'test' });
      }
    });
    await owner.db.execute(
      sql`update audit_log set created_at = '2026-01-01 12:00:00.123456+00' where agency_id = ${ag.id}`,
    );
    const p1 = await withTenant(app.db, scope, (tx) => listAudit(tx));
    const p2 = await withTenant(app.db, scope, (tx) => listAudit(tx, p1.nextCursor ?? undefined));
    expect(new Set([...p1.items, ...p2.items].map((i) => i.id)).size).toBe(52);
  });
});

describe('29-accounts-security', () => {
  /** A fresh agency with companies P and Q; boss is master; p1, p2 admins of P; agent in P and Q. */
  async function world(slug: string) {
    return withSystem(owner.db, async (tx) => {
      const [ag] = await tx.insert(agencies).values({ name: slug, slug }).returning();
      if (!ag) throw new Error('seed');
      const [p, q] = await tx
        .insert(companies)
        .values([
          { agencyId: ag.id, name: `${slug}-P` },
          { agencyId: ag.id, name: `${slug}-Q` },
        ])
        .returning();
      if (!p || !q) throw new Error('seed');
      const us = await tx
        .insert(users)
        .values(
          ['boss', 'p1', 'p2', 'agent'].map((n) => ({
            name: n,
            email: `${n}@${slug}.com`,
            passwordHash: 'x',
          })),
        )
        .returning();
      const [boss, p1, p2, agent] = us;
      if (!boss || !p1 || !p2 || !agent) throw new Error('seed');
      await tx.insert(agencyMembers).values({ agencyId: ag.id, userId: boss.id });
      await tx.insert(companyMembers).values([
        { agencyId: ag.id, companyId: p.id, userId: p1.id, role: 'admin' },
        { agencyId: ag.id, companyId: p.id, userId: p2.id, role: 'admin' },
        { agencyId: ag.id, companyId: p.id, userId: agent.id, role: 'agent' },
        { agencyId: ag.id, companyId: q.id, userId: agent.id, role: 'agent' },
      ]);
      return { ag: ag.id, p: p.id, q: q.id, boss: boss.id, p1: p1.id, p2: p2.id, agent: agent.id };
    });
  }
  const roleIn = async (companyId: string, userId: string) =>
    (
      await owner.db
        .select()
        .from(companyMembers)
        .where(
          sql`${companyMembers.companyId} = ${companyId} and ${companyMembers.userId} = ${userId}`,
        )
    )[0]?.role ?? null;
  const accept = (token: string, sessionUser: { id: string; email: string } | null = null) =>
    withSystem(owner.db, (tx) =>
      acceptInvitation(tx, token, { sessionUser, name: 'Nova', password: 'longenoughpass' }),
    );
  const pending = async (token: string) =>
    (await err(withSystem(owner.db, (tx) => viewInvitation(tx, token)))) === 'ok';

  it('blocked agency: view and accept answer 409, nothing is written, the link stays pending (criteria 4, 6)', async () => {
    const w = await world('blk');
    const boss = await manager(w.boss);
    const inv = await as(boss, (tx) =>
      createInvitation(tx, boss, { email: 'new@blk.com', role: 'agent', companyId: w.p }),
    );
    const master = await as(boss, (tx) =>
      createInvitation(tx, boss, { email: 'm2@blk.com', role: 'master' }),
    );
    // an existing account (Zed, of agency B) invited into Q
    const zed = await as(boss, (tx) =>
      createInvitation(tx, boss, { email: 'zed@x.com', role: 'agent', companyId: w.q }),
    );
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, w.ag, 'blocked'));
    for (const t of [inv.token, master.token, zed.token]) {
      expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, t)))).toBe(
        '409 agency_blocked',
      );
    }
    expect(await err(accept(inv.token))).toBe('409 agency_blocked');
    expect(await err(accept(master.token))).toBe('409 agency_blocked');
    expect(await err(accept(zed.token, { id: id.zed, email: 'zed@x.com' }))).toBe(
      '409 agency_blocked',
    );
    expect(await owner.db.select().from(users).where(eq(users.email, 'new@blk.com'))).toEqual([]);
    expect(await roleIn(w.q, id.zed)).toBeNull();
    const accepted = await owner.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.agencyId} = ${w.ag} and ${auditLog.action} = 'invitation.accepted'`);
    expect(accepted).toEqual([]);
    // unblocked: the same link works
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, w.ag, 'active'));
    expect(await pending(inv.token)).toBe(true);
    expect((await accept(inv.token)).created).toBe(true);
  });

  it('archived company: 409 company_archived, blocked agency wins, and it works after unarchiving (criteria 5, 6)', async () => {
    const w = await world('arc');
    const boss = await manager(w.boss);
    const inv = await as(boss, (tx) =>
      createInvitation(tx, boss, { email: 'new@arc.com', role: 'admin', companyId: w.q }),
    );
    const master = await as(boss, (tx) =>
      createInvitation(tx, boss, { email: 'm2@arc.com', role: 'master' }),
    );
    await as(boss, (tx) => setCompanyStatus(tx, boss, w.q, 'archived'));
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, inv.token)))).toBe(
      '409 company_archived',
    );
    expect(await err(accept(inv.token))).toBe('409 company_archived');
    // a master invitation names no company: an archived company does not stop it
    expect(await pending(master.token)).toBe(true);
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, w.ag, 'blocked'));
    expect(await err(accept(inv.token))).toBe('409 agency_blocked');
    await withSystem(owner.db, (tx) => setAgencyStatus(tx, SUPER, w.ag, 'active'));
    await as(boss, (tx) => setCompanyStatus(tx, boss, w.q, 'active'));
    const r = await accept(inv.token);
    expect(await roleIn(w.q, r.userId)).toBe('admin');
  });

  it('a company admin gets 403 for any company they do not admin, a master keeps 404 (criteria 8-10)', async () => {
    const w = await world('scope');
    const p1 = await manager(w.p1);
    const nobody = '00000000-0000-4000-8000-000000000000';
    for (const companyId of [w.q, id.z, nobody]) {
      expect(
        await err(
          as(p1, (tx) => createInvitation(tx, p1, { email: 'a@s.com', role: 'agent', companyId })),
        ),
      ).toBe('403 forbidden');
      expect(await err(as(p1, (tx) => removeMember(tx, p1, companyId, w.agent)))).toBe(
        '403 forbidden',
      );
    }
    expect(await roleIn(w.q, w.agent)).toBe('agent');
    const boss = await manager(w.boss);
    for (const companyId of [id.z, nobody]) {
      expect(
        await err(
          as(boss, (tx) =>
            createInvitation(tx, boss, { email: 'a@s.com', role: 'agent', companyId }),
          ),
        ),
      ).toBe('404 not_found');
      expect(await err(as(boss, (tx) => removeMember(tx, boss, companyId, w.agent)))).toBe(
        '404 not_found',
      );
    }
  });

  it('an admin steps down while another admin stays; the last one gets 409 (criteria 12, 14)', async () => {
    const w = await world('down');
    const p1 = await manager(w.p1);
    const row = await as(p1, (tx) => setMemberRole(tx, p1, w.p, w.p1, 'agent'));
    expect(row.role).toBe('agent');
    expect(await roleIn(w.p, w.p1)).toBe('agent');
    const [a] = await owner.db
      .select()
      .from(auditLog)
      .where(
        sql`${auditLog.agencyId} = ${w.ag} and ${auditLog.action} = 'member.role_changed' and ${auditLog.targetId} = ${w.p1}`,
      );
    expect(a?.actorUserId).toBe(w.p1);
    expect(a?.detail).toMatchObject({ role: 'agent', self: true, companyName: 'down-P' });
    const p2 = await manager(w.p2);
    expect(await err(as(p2, (tx) => setMemberRole(tx, p2, w.p, w.p2, 'agent')))).toBe(
      '409 last_admin',
    );
    expect(await err(as(p2, (tx) => removeMember(tx, p2, w.p, w.p2)))).toBe('409 last_admin');
    expect(await roleIn(w.p, w.p2)).toBe('admin');
  });

  it('an admin leaves: membership gone, conversations released, audited as self (criterion 13)', async () => {
    const w = await world('leave');
    const p1 = await manager(w.p1);
    await as(p1, (tx) => removeMember(tx, p1, w.p, w.p1));
    expect(await roleIn(w.p, w.p1)).toBeNull();
    const [a] = await owner.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.agencyId} = ${w.ag} and ${auditLog.action} = 'member.removed'`);
    expect(a?.detail).toMatchObject({ self: true, companyName: 'leave-P' });
  });

  it('two admins stepping down at once: exactly one succeeds, the other gets 409 (criterion 14)', async () => {
    for (const [i, mix] of [
      [0, 'leave+leave'],
      [1, 'leave+demote'],
    ] as const) {
      const w = await world(`race${i}`);
      const p1 = await manager(w.p1);
      const p2 = await manager(w.p2);
      const r = await Promise.all([
        err(as(p1, (tx) => removeMember(tx, p1, w.p, w.p1))),
        err(
          as<unknown>(p2, (tx) =>
            mix === 'leave+leave'
              ? removeMember(tx, p2, w.p, w.p2)
              : setMemberRole(tx, p2, w.p, w.p2, 'agent'),
          ),
        ),
      ]);
      expect(r.sort()).toEqual(['409 last_admin', 'ok']);
      const admins = await owner.db
        .select()
        .from(companyMembers)
        .where(sql`${companyMembers.companyId} = ${w.p} and ${companyMembers.role} = 'admin'`);
      expect(admins).toHaveLength(1);
    }
  });

  it('unarchiving locks the agency before the company, the order an accept takes (review finding 2)', async () => {
    const w = await world('order');
    const boss = await manager(w.boss);
    await as(boss, (tx) => setCompanyStatus(tx, boss, w.q, 'archived'));
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let held = () => {};
    const holding = new Promise<void>((r) => {
      held = r;
    });
    // someone (an accept) holds the agency row
    const holder = withSystem(owner.db, async (tx) => {
      await tx.select().from(agencies).where(eq(agencies.id, w.ag)).for('update');
      held();
      await gate;
    });
    await holding;
    const unarchive = as(boss, (tx) => setCompanyStatus(tx, boss, w.q, 'active'));
    await new Promise((r) => setTimeout(r, 300));
    // the unarchive waits on the agency and holds no company lock meanwhile, so an accept that
    // holds the agency can still take the company row
    const probe = await err(
      withSystem(owner.db, (tx) =>
        tx.execute(sql`select id from companies where id = ${w.q} for update nowait`),
      ),
    );
    release();
    await holder;
    expect(probe).toBe('ok');
    expect((await unarchive)?.status).toBe('active');
  });

  it('a company admin still cannot raise anyone or touch another admin (criterion 15)', async () => {
    const w = await world('q6');
    const p1 = await manager(w.p1);
    expect(await err(as(p1, (tx) => setMemberRole(tx, p1, w.p, w.agent, 'admin')))).toBe(
      '403 forbidden',
    );
    expect(await err(as(p1, (tx) => setMemberRole(tx, p1, w.p, w.p2, 'agent')))).toBe(
      '403 forbidden',
    );
    expect(await err(as(p1, (tx) => setMemberRole(tx, p1, w.p, w.p1, 'admin')))).toBe(
      '403 forbidden',
    );
    expect(await err(as(p1, (tx) => removeMember(tx, p1, w.p, w.p2)))).toBe('403 forbidden');
    expect(await err(as(p1, (tx) => removeMember(tx, p1, w.p, w.boss)))).toBe('404 not_found');
    // stepped down to agent: no longer a manager of P at all
    await as(p1, (tx) => setMemberRole(tx, p1, w.p, w.p1, 'agent'));
    const access = await loadAccess(app.db, w.p1, null);
    expect(managerOf(access, { id: w.p1, name: 'p1' })).toBeNull();
  });
});
