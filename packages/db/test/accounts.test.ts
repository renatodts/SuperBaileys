import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptInvitation,
  assertNumberRoom,
  audit,
  createInvitation,
  createWorkspace,
  hashSecret,
  INVITE_TTL_MS,
  insertReset,
  listAudit,
  listCompanies,
  listInvitations,
  listMembers,
  listWorkspaces,
  type Manager,
  manageCtx,
  managerOf,
  removeMember,
  revokeInvitation,
  setCompanyStatus,
  setMemberRole,
  setWorkspaceLimits,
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
  const access = await loadAccess(app.db, userId);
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
    await withTenant(app.db, { companyIds: [id.x] }, (tx) =>
      audit(tx, SUPER, { agencyId: id.a, companyId: id.x, action: 'test.row', targetType: 'test' }),
    );
    const upd = await err(
      withTenant(app.db, { companyIds: [id.x] }, (tx) => tx.update(auditLog).set({ action: 'x' })),
    );
    const del = await err(withTenant(app.db, { companyIds: [id.x] }, (tx) => tx.delete(auditLog)));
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
    const seen = await withTenant(app.db, { companyIds: [id.x] }, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'user.login')),
    );
    expect(seen).toHaveLength(0);
    const all = await owner.db.select().from(auditLog).where(eq(auditLog.action, 'user.login'));
    expect(all).toHaveLength(1);
  });

  it('audit detail drops secret-looking keys (criterion 32)', async () => {
    await withTenant(app.db, { companyIds: [id.x] }, (tx) =>
      audit(tx, SUPER, {
        agencyId: id.a,
        companyId: id.x,
        action: 'test.secret',
        targetType: 'test',
        detail: { email: 'e@x.com', token: 't', password: 'p', setupCode: 'c' },
      }),
    );
    const [row] = await owner.db.select().from(auditLog).where(eq(auditLog.action, 'test.secret'));
    expect(row?.detail).toEqual({ email: 'e@x.com' });
  });
});

describe('roles (criteria 20, 22, 118 criterion 13)', () => {
  it('an agent manages nothing', async () => {
    const access = await loadAccess(app.db, id.ana);
    expect(managerOf(access, { id: id.ana, name: 'Ana' })).toBeNull();
  });

  it('an admin invites admins and agents, only to their companies', async () => {
    const carla = await manager(id.carla);
    const invite = (email: string, companyId: string, role: 'admin' | 'agent') =>
      as(carla, (tx) => createInvitation(tx, carla, { email, role, companyId }));
    expect((await invite('new1@x.com', id.x, 'agent')).token.length).toBeGreaterThan(40);
    expect((await invite('new2@x.com', id.x, 'admin')).role).toBe('admin');
    // any company she does not admin -> 403, whatever the id (29 criterion 8, AD-048): sibling Y,
    // Z of another organization, and an id that does not exist
    for (const companyId of [id.y, id.z, '00000000-0000-4000-8000-000000000000']) {
      expect(await err(invite('n4@x.com', companyId, 'agent'))).toBe('403 forbidden');
    }
  });

  it('sees the invitations and the people of their companies alone (RLS)', async () => {
    const mario = await manager(id.mario);
    await as(mario, (tx) =>
      createInvitation(tx, mario, { email: 'yy@x.com', role: 'agent', companyId: id.y }),
    );
    const carla = await manager(id.carla);
    const seen = await as(carla, (tx) => listInvitations(tx));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((i) => i.company.id === id.x)).toBe(true);
    const raw = await as(carla, (tx) => tx.select().from(invitations));
    expect(raw.every((i) => i.companyId === id.x)).toBe(true);
    expect((await as(mario, (tx) => listInvitations(tx))).map((i) => i.email)).toContain(
      'yy@x.com',
    );
    const list = await as(carla, (tx) => listMembers(tx));
    expect(list.map((x) => [x.name, x.companies.map((c) => c.name)])).toEqual([
      ['Ana', ['X']],
      ['Carla', ['X']],
      ['Mario', ['X']],
    ]);
    const full = await as(mario, (tx) => listMembers(tx));
    expect(full.find((x) => x.id === id.yara)?.email).toBe('yara@x.com');
    expect(full.find((x) => x.id === id.zed)).toBeUndefined();
  });

  it('brings in who is in another company of theirs, and finds nobody else', async () => {
    const mario = await manager(id.mario);
    await as(mario, (tx) => setMemberRole(tx, mario, id.y, id.ana, 'agent'));
    const [cm] = await owner.db
      .select()
      .from(companyMembers)
      .where(sql`${companyMembers.companyId} = ${id.y} and ${companyMembers.userId} = ${id.ana}`);
    expect(cm?.role).toBe('agent');
    for (const u of [id.zed, '00000000-0000-4000-8000-000000000000']) {
      expect(await err(as(mario, (tx) => setMemberRole(tx, mario, id.y, u, 'agent')))).toBe(
        '404 not_found',
      );
    }
    expect(await err(as(mario, (tx) => setMemberRole(tx, mario, id.z, id.ana, 'agent')))).toBe(
      '403 forbidden',
    );
  });
});

describe('the super-admin (118 criteria 24, 27, 28)', () => {
  const boss = async () => {
    const [u] = await owner.db
      .insert(users)
      .values({ name: 'Sara', email: 'sara@x.com', passwordHash: 'x', isSuperAdmin: true })
      .returning();
    if (!u) throw new Error('seed');
    return u;
  };

  it('makes a workspace that opens to nobody else, joins it, and its log says so', async () => {
    const sara = await boss();
    const made = await withSystem(owner.db, (tx) => createWorkspace(tx, sara, { name: ' Nova ' }));
    expect(made).toMatchObject({ name: 'Nova', status: 'active', usage: { users: 0 } });
    const m: Manager = { id: sara.id, name: 'Sara', adminCompanyIds: [made.id], platform: true };
    expect((await loadAccess(app.db, sara.id)).companies).toEqual([]);
    await as(m, (tx) => setMemberRole(tx, m, made.id, sara.id, 'admin'));
    expect((await loadAccess(app.db, sara.id)).companies.map((c) => c.name)).toEqual(['Nova']);
    const log = await as(m, (tx) => listAudit(tx));
    expect(log.items.map((i) => [i.action, i.company?.name])).toEqual([
      ['member.role_changed', 'Nova'],
      ['company.created', 'Nova'],
    ]);
    expect(log.items[0]?.detail).toMatchObject({ self: true, role: 'admin' });
    await owner.db.delete(users).where(eq(users.id, sara.id));
  });

  it('brings back a workspace of a blocked organization, and it alone', async () => {
    const [ag] = await owner.db
      .insert(agencies)
      .values({ name: 'Old', slug: 'old', status: 'blocked' })
      .returning();
    if (!ag) throw new Error('seed');
    const [o1, o2] = await owner.db
      .insert(companies)
      .values(['O1', 'O2'].map((name) => ({ agencyId: ag.id, name })))
      .returning();
    if (!o1 || !o2) throw new Error('seed');
    const statuses = async () =>
      (await withSystem(owner.db, (tx) => listWorkspaces(tx)))
        .filter((w) => [o1.id, o2.id].includes(w.id))
        .map((w) => w.status);
    // as v0.1.0 leaves it: shut by the organization alone
    expect(await statuses()).toEqual(['archived', 'archived']);
    await withSystem(owner.db, (tx) => setCompanyStatus(tx, SUPER, o1.id, 'active'));
    expect(await statuses()).toEqual(['active', 'archived']);
  });
});

describe('limits (criteria 13-16)', () => {
  it('each company has its own; what is over it stays (118-workspaces-only criterion 12)', async () => {
    // what an organization had reaches the companies made in it, as the update gives the older ones
    const [ag] = await owner.db
      .insert(agencies)
      .values({ name: 'U', slug: 'u', limits: { companies: 9, numbers: 1, users: 3 } })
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
    expect(c1.limits).toEqual({ numbers: 1, users: 3 });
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
    // two in it, the former master is one, and one invited: full, for its own admin too; the same e-mail again takes no place
    const link = await invite('q1@x.com');
    const admin = await manager(p1.id);
    expect(await err(invite('q2@x.com', c1.id, admin))).toBe('422 limit_reached');
    const again = await invite('q1@x.com', c1.id, admin);
    expect(await err(as(m, (tx) => setMemberRole(tx, m, c1.id, p2.id, 'agent')))).toBe(
      '422 limit_reached',
    );
    // the other company has its own room
    await invite('q2@x.com', c2.id);

    const limit = (limits: { numbers?: number; users?: number }) =>
      withSystem(owner.db, (tx) => setWorkspaceLimits(tx, SUPER, c1.id, limits));
    expect(await limit({ users: 2 })).toMatchObject({
      limits: { users: 2 },
      usage: { numbers: 0, users: 2, pending: 1 },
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
    await limit({ users: 3, numbers: 1 });
    await accept();

    const number = () =>
      as(admin, async (tx) => {
        await assertNumberRoom(tx, c1.id);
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
      as(m, (tx) => setMemberRole(tx, m, c1.id, p1.id, n % 2 ? 'agent' : 'admin')),
    ]);
    expect((await Promise.all(all.map((p) => err(p)))).filter((r) => r !== 'ok')).toEqual([]);
    await limit({ numbers: 0 });
    // Personal has no screen for them
    const mode = (v: 'individual' | 'agencies') =>
      owner.sql`insert into instance_settings (id, mode) values (1, ${v}) on conflict (id) do update set mode = excluded.mode`;
    await mode('individual');
    expect(await err(as(admin, (tx) => assertNumberRoom(tx, c1.id)))).toBe('ok');
    await mode('agencies');
    expect(await err(as(admin, (tx) => assertNumberRoom(tx, c1.id)))).toBe('422 limit_reached');
    const [seen] = await withSystem(owner.db, (tx) => listWorkspaces(tx, c1.id));
    expect(seen).toMatchObject({ limits: { numbers: 0 }, usage: { numbers: 1, users: 3 } });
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
    const access = await loadAccess(app.db, r.userId);
    expect(access.companies).toEqual([{ id: id.y, name: 'Y', role: 'agent', agencyId: id.a }]);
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
    const access = await loadAccess(app.db, id.yara);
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
      createInvitation(
        tx,
        mario,
        { companyId: id.x, email: 'old@x.com', role: 'agent' },
        new Date(now.getTime() - INVITE_TTL_MS),
      ),
    );
    const almost = await as(mario, (tx) =>
      createInvitation(
        tx,
        mario,
        { companyId: id.x, email: 'almost@x.com', role: 'agent' },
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

  it('a second link for the same e-mail and role revokes the first (criterion 12)', async () => {
    const mario = await manager(id.mario);
    const make = () =>
      as(mario, (tx) =>
        createInvitation(tx, mario, { companyId: id.y, email: 'm2@x.com', role: 'admin' }),
      );
    const r1 = await make();
    await make();
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, r1.token)))).toBe(
      '410 revoked',
    );
  });

  it('a link to run an organization says that there is none any more (118)', async () => {
    await owner.db.insert(invitations).values({
      agencyId: id.a,
      email: 'boss@x.com',
      role: 'master',
      tokenHash: hashSecret('old-master-link'),
      expiresAt: new Date(Date.now() + 3600_000),
    });
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, 'old-master-link')))).toBe(
      '410 master_ended',
    );
    expect(
      await err(
        withSystem(owner.db, (tx) =>
          acceptInvitation(tx, 'old-master-link', {
            sessionUser: null,
            name: 'B',
            password: 'longenoughpass',
          }),
        ),
      ),
    ).toBe('410 master_ended');
  });

  it('is in it already -> 409; an agent may be invited as admin (criterion 19)', async () => {
    const mario = await manager(id.mario);
    const invite = (email: string, role: 'admin' | 'agent') =>
      err(as(mario, (tx) => createInvitation(tx, mario, { email, role, companyId: id.x })));
    expect(await invite('ana@x.com', 'agent')).toBe('409 already_member');
    expect(await invite('CARLA@x.com', 'agent')).toBe('409 already_member');
    expect(await invite('carla@x.com', 'admin')).toBe('409 already_member');
    expect(await invite('ana@x.com', 'admin')).toBe('ok');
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
});

describe('resets (criterion 30)', () => {
  it('a reset sets the password once and ends every session', async () => {
    const r = await withSystem(owner.db, (tx) => insertReset(tx, SUPER, id.yara));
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

describe('numbers of an archived company (criteria 11, 18, 118 criterion 27)', () => {
  it('stop without touching keys, and go on when it is back', async () => {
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
    const status = (s: 'active' | 'archived') =>
      withSystem(owner.db, (tx) => setCompanyStatus(tx, SUPER, c.id, s));
    await status('archived');
    expect(await mine()).toEqual([nums[3]?.id]);
    await status('active');
    expect(await mine()).toHaveLength(3);
    const keys = await owner.db.select().from(waAuthKeys).where(eq(waAuthKeys.agencyId, ag.id));
    expect(keys).toHaveLength(1);
    const rows = await owner.db.select().from(auditLog).where(eq(auditLog.agencyId, ag.id));
    expect(rows.map((r) => r.action).sort()).toEqual(['company.archived', 'company.unarchived']);
  });
});

describe('audit list (criterion 33)', () => {
  it('an admin reads only their companies, newest first; the platform, every row (118 criterion 17)', async () => {
    const mario = await manager(id.mario);
    const page = await as(mario, (tx) => listAudit(tx));
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.company && [id.x, id.y].includes(i.company.id))).toBe(true);
    const times = page.items.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
    const all = await withSystem(owner.db, (tx) => listAudit(tx));
    expect(all.items.some((i) => i.company === null)).toBe(true);
  });

  it('pages of 50 with a cursor', async () => {
    const [ag] = await owner.db.insert(agencies).values({ name: 'P', slug: 'p' }).returning();
    if (!ag) throw new Error('seed');
    const [c] = await owner.db.insert(companies).values({ agencyId: ag.id, name: 'P' }).returning();
    if (!c) throw new Error('seed');
    for (let i = 0; i < 55; i++) {
      await withTenant(app.db, { companyIds: [c.id] }, (tx) =>
        audit(tx, SUPER, {
          agencyId: ag.id,
          companyId: c.id,
          action: `t.${i}`,
          targetType: 'test',
        }),
      );
    }
    const scope = { companyIds: [c.id] };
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
  it('a link made before the person became admin does not demote them (PO Q6)', async () => {
    const [y2] = await owner.db
      .insert(companies)
      .values({ agencyId: id.a, name: 'Y2' })
      .returning();
    if (!y2) throw new Error('seed');
    const mario = await manager(id.mario);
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
    const [c] = await owner.db.insert(companies).values({ agencyId: ag.id, name: 'Q' }).returning();
    if (!c) throw new Error('seed');
    const scope = { companyIds: [c.id] };
    await withTenant(app.db, scope, async (tx) => {
      // One transaction: every row gets the same now(), with microseconds.
      for (let i = 0; i < 52; i++) {
        await audit(tx, SUPER, {
          agencyId: ag.id,
          companyId: c.id,
          action: `s.${i}`,
          targetType: 'test',
        });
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
  /** Companies P and Q; boss is admin of Q; p1, p2 admins of P; agent in both. */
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
      await tx.insert(companyMembers).values([
        { agencyId: ag.id, companyId: q.id, userId: boss.id, role: 'admin' },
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

  it('archived company: 409, nothing is written, and the link works after it is back (criteria 5, 6)', async () => {
    const w = await world('arc');
    const boss = await manager(w.boss);
    const invite = (email: string) =>
      as(boss, (tx) => createInvitation(tx, boss, { email, role: 'admin', companyId: w.q }));
    const inv = await invite('new@arc.com');
    const zed = await invite('zed@x.com');
    const status = (s: 'active' | 'archived') =>
      withSystem(owner.db, (tx) => setCompanyStatus(tx, SUPER, w.q, s));
    await status('archived');
    expect(await err(withSystem(owner.db, (tx) => viewInvitation(tx, inv.token)))).toBe(
      '409 company_archived',
    );
    expect(await err(accept(inv.token))).toBe('409 company_archived');
    expect(await err(accept(zed.token, { id: id.zed, email: 'zed@x.com' }))).toBe(
      '409 company_archived',
    );
    expect(await owner.db.select().from(users).where(eq(users.email, 'new@arc.com'))).toEqual([]);
    expect(await roleIn(w.q, id.zed)).toBeNull();
    await status('active');
    const r = await accept(inv.token);
    expect(r).toMatchObject({ created: true, companyId: w.q });
    expect(await roleIn(w.q, r.userId)).toBe('admin');
  });

  it('an admin gets 403 for any company they do not admin (criteria 8-10)', async () => {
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
  });

  it('an admin steps down while another admin stays; the last one gets 409 (criteria 12, 14)', async () => {
    const w = await world('down');
    const p1 = await manager(w.p1);
    await as(p1, (tx) => setMemberRole(tx, p1, w.p, w.p1, 'agent'));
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

  it('an admin raises, lowers and takes out the others, but for the last admin (118 criterion 13)', async () => {
    const w = await world('team');
    const p1 = await manager(w.p1);
    const role = (userId: string, r: 'admin' | 'agent', m = p1) =>
      err(as(m, (tx) => setMemberRole(tx, m, w.p, userId, r)));
    expect(await role(w.agent, 'admin')).toBe('ok');
    expect(await role(w.p2, 'agent')).toBe('ok');
    expect(await err(as(p1, (tx) => removeMember(tx, p1, w.p, w.p2)))).toBe('ok');
    const agent = await manager(w.agent);
    expect(await role(w.p1, 'agent', agent)).toBe('ok');
    expect(await role(w.agent, 'agent', agent)).toBe('409 last_admin');
    // no longer a manager of P at all
    expect(managerOf(await loadAccess(app.db, w.p1), { id: w.p1, name: 'p1' })).toBeNull();
    // the super-admin does not leave it without one either
    const boss: Manager = { id: w.boss, name: 'S', adminCompanyIds: [w.p], platform: true };
    expect(await err(as(boss, (tx) => removeMember(tx, boss, w.p, w.agent)))).toBe(
      '409 last_admin',
    );
  });
});
