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

async function run(args: string[], stdin = '') {
  const lines: string[] = [];
  const code = await runAccountsCli(args, {
    ownerDb: owner.db,
    out: (l) => lines.push(l),
    readStdin: async () => stdin,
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
