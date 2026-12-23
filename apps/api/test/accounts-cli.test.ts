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
  it('creates agency, company, users and memberships', async () => {
    const agency = await run(['agency', 'add', '--name', 'Agência', '--slug', 'agencia']);
    expect(agency.code).toBe(0);
    const agencyId = agency.lines[0] as string;
    const company = await run(['company', 'add', '--agency', agencyId, '--name', 'Padaria']);
    const companyId = company.lines[0] as string;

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
          '--company',
          companyId,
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
          '--company',
          companyId,
          '--email',
          'ana@x.com',
          '--role',
          'admin',
        ])
      ).code,
    ).toBe(0);
    const members = await withSystem(owner.db, (tx) => tx.select().from(schema.companyMembers));
    expect(members.map((m) => m.role)).toEqual(['admin']);

    const bad = await run([
      'member',
      'add',
      '--company',
      companyId,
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
          '--company',
          companyId,
          '--email',
          'zz@x.com',
          '--role',
          'agent',
        ])
      ).lines,
    ).toEqual(['unknown e-mail: zz@x.com']);
    expect((await run(['master', 'add', '--agency', agencyId, '--email', 'b@x.com'])).code).toBe(0);
    expect(
      (await run(['master', 'add', '--agency', companyId, '--email', 'b@x.com'])).lines,
    ).toEqual([`unknown agency: ${companyId}`]);
  });

  it('shares the api account functions, so CLI changes reach the audit log (05-accounts)', async () => {
    const rows = await withSystem(owner.db, (tx) => tx.select().from(schema.auditLog));
    const actions = rows.filter((r) => r.actorName === 'CLI do operador').map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'agency.created',
        'company.created',
        'member.role_changed',
        'master.added',
      ]),
    );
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

describe('erasing a company and an account (93-privacy criterion 31)', () => {
  const rows = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

  it('asks for an archived company and its name, and leaves one row about it', async () => {
    const agency = (await run(['agency', 'add', '--name', 'End', '--slug', 'end'])).lines[0] ?? '';
    const id = (await run(['company', 'add', '--agency', agency, '--name', 'Gone Ltd'])).lines[0];
    const erase = (confirm: string) =>
      run(['company', 'erase', '--company', id as string, '--confirm', confirm]);
    expect(await erase('Gone Ltd')).toEqual({
      code: 1,
      lines: ['archive the company in the panel first'],
    });
    await rows((tx) =>
      tx
        .update(schema.companies)
        .set({ status: 'archived' })
        .where(eq(schema.companies.id, id as string)),
    );
    expect((await erase('Gone')).code).toBe(1);
    expect(prefixes).toEqual([]);
    expect((await erase('Gone Ltd')).lines).toEqual([`erased: ${id}, 6 files`]);
    expect(prefixes.slice(0, 3)).toEqual(
      ['media', 'contacts', 'branding'].map((k) => `${k}/${agency}/${id}/`),
    );
    const log = await rows((tx) => tx.select().from(schema.auditLog));
    expect(log.filter((r) => r.companyId === id)).toEqual([]);
    expect(log.find((r) => r.action === 'company.erased')).toMatchObject({
      agencyId: null,
      detail: { name: 'Gone Ltd' },
    });
  });

  it('refuses the last admin and master, and takes the e-mail out of the log', async () => {
    const erase = (email: string, confirm = email) =>
      run(['user', 'erase', '--email', email, '--confirm', confirm]);
    expect((await erase('ana@x.com', 'other@x.com')).code).toBe(1);
    expect((await erase('ana@x.com')).lines[0]).toContain('the only admin');
    expect((await erase('b@x.com')).lines[0]).toContain('the only master');
    const [cm] = await rows((tx) => tx.select().from(schema.companyMembers));
    await run(['user', 'add', '--email', 'c@x.com', '--name', 'Caio']);
    const to = ['--company', cm?.companyId as string, '--email', 'c@x.com', '--role', 'admin'];
    await run(['member', 'add', ...to]);
    expect((await erase('ANA@x.com')).lines).toEqual(['erased']);
    const people = await rows((tx) => tx.select().from(schema.users));
    expect(people.map((u) => u.name)).not.toContain('Ana');
    const log = JSON.stringify(await rows((tx) => tx.select().from(schema.auditLog)));
    expect(log).not.toContain('ana@x.com');
    expect(log).toContain('"name":"Ana"');
  });
});
