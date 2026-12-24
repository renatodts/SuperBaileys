import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { insertWorkspace, listOwnWorkspaces } from '../src/accounts.js';
import { loadAccess } from '../src/auth.js';
import { completeSetup } from '../src/bootstrap.js';
import { createDb, type DbHandle } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import { auditLog, users, workspaceMembers, workspaces } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { agencies, agencyMembers, createTestDatabase, type TestDatabase } from './helpers.js';

// 45-default-org: the installation's default workspace. Each test gets a fresh database.

let tdb: TestDatabase | undefined;
let owner: DbHandle;
let app: DbHandle;

beforeEach(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 3 });
});

afterAll(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
});

const setup = (over: Partial<Parameters<typeof completeSetup>[1]> = {}) =>
  completeSetup(owner.db, {
    name: 'Renato',
    email: 'Renato@X.com',
    password: 'longenoughpass',
    workspaceName: 'Riviera Ltda',
    ...over,
  });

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

describe('setup creates the default workspace (criteria 1-4)', () => {
  it('creates the super-admin, an admin of the default workspace', async () => {
    const r = await setup();
    expect(r.status).toBe('created');
    if (r.status !== 'created') return;
    // for v0.1.0 alone: no default, and no master
    const as = await owner.db.select().from(agencies);
    expect(as).toMatchObject([{ slug: 'workspaces-since-update', status: 'active' }]);
    expect(await owner.db.select().from(agencyMembers)).toHaveLength(0);
    const cs = await owner.db.select().from(workspaces);
    expect(cs).toMatchObject([{ name: 'Riviera Ltda', isDefault: true }]);
    const members = await owner.db.select().from(workspaceMembers);
    expect(members.map((m) => [m.userId, m.role])).toEqual([[r.userId, 'admin']]);
    const actions = (await owner.db.select().from(auditLog)).map((l) => l.action).sort();
    expect(actions).toEqual(['member.role_changed', 'setup.completed', 'workspace.created']);
    // criterion 4: the session opens on it
    const access = await loadAccess(app.db, r.userId);
    expect(access.workspaces.map((c) => [c.name, c.role])).toEqual([['Riviera Ltda', 'admin']]);
  });

  it('refuses a blank workspace name and creates nothing', async () => {
    expect(await err(setup({ workspaceName: '   ' }))).toBe('400 invalid_request');
    expect(await err(setup({ workspaceName: 'x'.repeat(81) }))).toBe('400 invalid_request');
    expect(await owner.db.select().from(users)).toHaveLength(0);
    expect(await owner.db.select().from(agencies)).toHaveLength(0);
  });

  it('rolls everything back when a later insert fails (criterion 3)', async () => {
    // a trigger makes the workspace insert fail after the user was written
    await owner.db.execute(
      sql.raw(`create function fail_workspace() returns trigger language plpgsql as $f$
        begin raise exception 'boom'; end $f$;
        create trigger fail_workspace before insert on workspaces
        for each row execute function fail_workspace();`),
    );
    expect(await err(setup())).toContain('boom');
    expect(await owner.db.select().from(users)).toHaveLength(0);
    expect(await owner.db.select().from(agencies)).toHaveLength(0);
    expect(await owner.db.select().from(agencyMembers)).toHaveLength(0);
  });
});

describe('setup on an install whose workspaces came first (criterion 5)', () => {
  it('joins the default workspace, creating nothing', async () => {
    await owner.db.insert(workspaces).values([
      { name: 'Antiga', createdAt: new Date(0) },
      { name: 'Loja', isDefault: true },
    ]);
    const r = await setup();
    if (r.status !== 'created') throw new Error('setup');
    expect(await owner.db.select().from(workspaces)).toHaveLength(2);
    const access = await loadAccess(app.db, r.userId);
    expect(access.workspaces.map((c) => [c.name, c.role])).toEqual([['Loja', 'admin']]);
  });
});

describe('the default workspace', () => {
  const actor = { id: null, name: 'Platform' };
  const add = (name: string) => withSystem(owner.db, (tx) => insertWorkspace(tx, actor, name));

  it('is listed first (criterion 7)', async () => {
    const zeta = await add('Zeta');
    const beta = await add('Beta');
    const cs = await withTenant(app.db, { workspaceIds: [zeta.id, beta.id] }, (tx) =>
      listOwnWorkspaces(tx),
    );
    expect(cs.map((c) => [c.name, c.isDefault])).toEqual([
      ['Zeta', true],
      ['Beta', false],
    ]);
  });

  it('is the first one made, also at once (86-agency-first-company criterion 2)', async () => {
    await Promise.all(['X', 'Y', 'Z'].map(add));
    const cs = await owner.db.select().from(workspaces);
    expect(cs).toHaveLength(3);
    expect(cs.filter((c) => c.isDefault)).toHaveLength(1);
  });
});
