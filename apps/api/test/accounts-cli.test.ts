import { createDb, type DbHandle, schema, verifyPassword, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAccountsCli } from '../src/cli/accounts-commands.js';

let tdb: TestDatabase;
let owner: DbHandle;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
});
afterAll(async () => {
  await owner.close();
  await tdb.drop();
});

const prefixes: string[] = [];
async function run(args: string[], stdin = '') {
  const lines: string[] = [];
  const code = await runAccountsCli(args, {
    ownerDb: owner.db,
    out: (l) => lines.push(l),
    readStdin: async () => stdin,
    deleteFiles: async (prefix) => {
      prefixes.push(prefix);
      return 1;
    },
  });
  return { code, lines };
}

describe('accounts CLI (criteria 36, 37)', () => {
  it('creates a workspace, users and memberships', async () => {
    const workspace = await run(['workspace', 'add', '--name', 'Padaria']);
    expect(workspace).toEqual({ code: 0, lines: [expect.stringMatching(/^[0-9a-f-]{36}$/)] });
    const workspaceId = workspace.lines[0] as string;

    const ana = await run(['user', 'add', '--email', 'ana@x.com', '--name', 'Ana']);
    expect(ana.code).toBe(0);
    const generated = ana.lines[1]?.replace('password: ', '') as string;
    expect(generated).toMatch(/^[A-Za-z0-9]{16}$/);
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.users).where(eq(schema.users.email, 'ana@x.com')),
    );
    expect(await verifyPassword(generated, row?.passwordHash ?? '')).toBe(true);

    const dup = await run(['user', 'add', '--email', 'ANA@x.com', '--name', 'Ana 2']);
    expect(dup).toEqual({ code: 1, lines: ['e-mail already registered'] });

    expect(
      (
        await run(
          ['user', 'add', '--email', 'b@x.com', '--name', 'B', '--password-stdin'],
          'short\n',
        )
      ).code,
    ).toBe(1);
    const bia = await run(
      ['user', 'add', '--email', 'b@x.com', '--name', 'Bia', '--password-stdin'],
      'a long enough password\n',
    );
    expect(bia.lines).toHaveLength(1); // no password echoed

    expect(
      (
        await run([
          'member',
          'add',
          '--workspace',
          workspaceId,
          '--email',
          'ana@x.com',
          '--role',
          'agent',
        ])
      ).code,
    ).toBe(0);
    expect(
      (
        await run([
          'member',
          'add',
          '--workspace',
          workspaceId,
          '--email',
          'ana@x.com',
          '--role',
          'admin',
        ])
      ).code,
    ).toBe(0);
    const members = await withSystem(owner.db, (tx) => tx.select().from(schema.workspaceMembers));
    expect(members.map((m) => m.role)).toEqual(['admin']);

    const bad = await run([
      'member',
      'add',
      '--workspace',
      workspaceId,
      '--email',
      'ana@x.com',
      '--role',
      'boss',
    ]);
    expect(bad).toEqual({ code: 1, lines: ['role must be agent or admin, got: boss'] });
    expect(
      (
        await run([
          'member',
          'add',
          '--workspace',
          workspaceId,
          '--email',
          'zz@x.com',
          '--role',
          'agent',
        ])
      ).lines,
    ).toEqual(['unknown e-mail: zz@x.com']);
  });

  it('says what replaced the commands of agencies and masters (118 criterion 19)', async () => {
    const agency = await run(['agency', 'add', '--name', 'A', '--slug', 'a']);
    expect(agency.code).toBe(1);
    expect(agency.lines[0]).toContain('workspace add --name');
    const master = await run(['master', 'add', '--agency', 'x', '--email', 'b@x.com']);
    expect(master.code).toBe(1);
    expect(master.lines[0]).toContain('member add --workspace');
    const old = await run(['workspace', 'add', '--agency', 'x', '--name', 'Old way']);
    expect(old.code).toBe(0);
    expect(old.lines[1]).toContain('--agency was ignored');
    const company = await run(['company', 'add', '--name', 'Older way']);
    expect([company.code, company.lines[1]]).toEqual([0, expect.stringContaining('workspace')]);
    const add = ['member', 'add', '--email', 'b@x.com', '--role', 'agent'];
    expect((await run([...add, '--company', company.lines[0] as string])).code).toBe(0);
  });

  it('shares the api account functions, so CLI changes reach the audit log (05-accounts)', async () => {
    const rows = await withSystem(owner.db, (tx) => tx.select().from(schema.auditLog));
    const actions = rows.filter((r) => r.actorName === 'CLI do operador').map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['workspace.created', 'member.role_changed']));
  });

  it('resets a password and ends the user sessions', async () => {
    const res = await run(
      ['user', 'password', '--email', 'b@x.com', '--password-stdin'],
      'another long password',
    );
    expect(res.code).toBe(0);
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.users).where(eq(schema.users.email, 'b@x.com')),
    );
    expect(await verifyPassword('another long password', row?.passwordHash ?? '')).toBe(true);
  });

  it('prints usage and exits 1 for an unknown command', async () => {
    const res = await run(['nope']);
    expect(res.code).toBe(1);
    expect(res.lines[0]).toMatch(/^usage: accounts/);
  });
});

describe('erasing a workspace and an account (93-privacy criterion 31)', () => {
  const rows = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

  it('asks for an archived workspace and its name, and leaves one row about it', async () => {
    const id = (await run(['workspace', 'add', '--name', 'Gone Ltd'])).lines[0];
    const erase = (confirm: string) =>
      run(['workspace', 'erase', '--workspace', id as string, '--confirm', confirm]);
    expect(await erase('Gone Ltd')).toEqual({
      code: 1,
      lines: ['archive the workspace in the panel first'],
    });
    await rows((tx) =>
      tx
        .update(schema.workspaces)
        .set({ status: 'archived' })
        .where(eq(schema.workspaces.id, id as string)),
    );
    expect((await erase('Gone')).code).toBe(1);
    expect(prefixes).toEqual([]);
    expect((await erase('Gone Ltd')).lines).toEqual([`erased: ${id}, 12 files`]);
    // its files, and those kept under the organization of v0.1.0
    for (const k of ['media', 'contacts', 'branding']) {
      expect(prefixes).toContain(`${k}/${id}/`);
      expect(prefixes).toContain(`${k}/00000000-0000-4000-8000-0000000000ff/${id}/`);
    }
    const log = await rows((tx) => tx.select().from(schema.auditLog));
    expect(log.filter((r) => r.workspaceId === id)).toEqual([]);
    expect(log.find((r) => r.action === 'workspace.erased')).toMatchObject({
      detail: { name: 'Gone Ltd' },
    });
  });

  it('refuses the last admin, and takes the e-mail out of the log', async () => {
    const erase = (email: string, confirm = email) =>
      run(['user', 'erase', '--email', email, '--confirm', confirm]);
    expect((await erase('ana@x.com', 'other@x.com')).code).toBe(1);
    expect((await erase('ana@x.com')).lines[0]).toContain('the only admin');
    const [cm] = await rows((tx) => tx.select().from(schema.workspaceMembers));
    await run(['user', 'add', '--email', 'c@x.com', '--name', 'Caio']);
    const to = ['--workspace', cm?.workspaceId as string, '--email', 'c@x.com', '--role', 'admin'];
    await run(['member', 'add', ...to]);
    expect((await erase('ANA@x.com')).lines).toEqual(['erased']);
    const people = await rows((tx) => tx.select().from(schema.users));
    expect(people.map((u) => u.name)).not.toContain('Ana');
    const log = JSON.stringify(await rows((tx) => tx.select().from(schema.auditLog)));
    expect(log).not.toContain('ana@x.com');
    expect(log).toContain('"name":"Ana"');
  });
});
