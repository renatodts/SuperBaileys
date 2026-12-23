import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNTS_PAGE, getAccount, listAccounts, SENT_DAYS } from '../src/account-list.js';
import type { Tx } from '../src/client.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  agencies,
  agencyMembers,
  auditLog,
  companies,
  companyMembers,
  contacts,
  conversations,
  messages,
  userSessions,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 90-account-list: what the super-admin reads of every account.

const NOW = new Date('2026-12-23T12:00:00Z');
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let tdb: TestDatabase;
let owner: DbHandle;
const id: Record<string, string> = {};
const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(owner.db, fn);
const list = (q?: string, page?: number) =>
  sys((tx) => listAccounts(tx, { ...(q ? { q } : {}), ...(page ? { page } : {}) }));
const get = (name: string) => sys((tx) => getAccount(tx, id[name] ?? '', NOW));
const permissionOf = async (name: string) =>
  (await list(`${name}@x.com`)).items.find((i) => i.id === id[name])?.permission;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  await sys(async (tx) => {
    const add = async (names: string[], make: (n: string) => Promise<{ id: string }[]>) => {
      for (const n of names) id[n] = (await make(n))[0]?.id ?? '';
    };
    await add(['alfa', 'beta', 'closed'], (n) =>
      tx
        .insert(agencies)
        .values({ name: n, slug: n, status: n === 'closed' ? 'blocked' : 'active' })
        .returning(),
    );
    const at: Record<string, string> = {
      x: 'alfa',
      y: 'alfa',
      old: 'alfa',
      z: 'beta',
      c: 'closed',
    };
    await add(Object.keys(at), (n) =>
      tx
        .insert(companies)
        .values({
          name: n,
          agencyId: id[at[n] ?? ''] ?? '',
          status: n === 'old' ? 'archived' : 'active',
        })
        .returning(),
    );
    await add(['root', 'mara', 'ana', 'caio', 'gone', 'shut', 'nobody'], (n) =>
      tx
        .insert(users)
        .values({
          name: n === 'ana' ? 'Ána 50%' : n,
          email: `${n}@x.com`,
          passwordHash: 'secret',
          isSuperAdmin: n === 'root',
        })
        .returning(),
    );
    const master = (a: string, u: string) =>
      tx.insert(agencyMembers).values({ agencyId: id[a] ?? '', userId: id[u] ?? '' });
    const seat = (c: string, u: string, role: 'admin' | 'agent') =>
      tx.insert(companyMembers).values({
        agencyId: id[at[c] ?? ''] ?? '',
        companyId: id[c] ?? '',
        userId: id[u] ?? '',
        role,
      });
    await master('alfa', 'mara');
    await seat('x', 'mara', 'agent');
    await seat('z', 'mara', 'agent');
    await seat('x', 'ana', 'agent');
    await seat('y', 'ana', 'admin');
    await seat('old', 'ana', 'agent');
    await seat('x', 'caio', 'agent');
    await seat('old', 'gone', 'admin');
    await master('closed', 'shut');
    await seat('c', 'shut', 'admin');
  });
}, 60_000);

afterAll(async () => {
  await owner.close();
  await tdb.drop();
});

describe('the list', () => {
  it('shows the highest permission that works now (criterion 1)', async () => {
    const got: Record<string, unknown> = {};
    for (const n of ['root', 'mara', 'ana', 'caio', 'gone', 'shut', 'nobody'])
      got[n] = await permissionOf(n);
    // an archived company and a blocked agency give nothing
    expect(got).toEqual({
      root: 'super',
      mara: 'master',
      ana: 'admin',
      caio: 'agent',
      gone: null,
      shut: null,
      nobody: null,
    });
  });

  it('is in the order of the names, without regard to case or accents (criterion 1)', async () => {
    await sys((tx) =>
      tx.insert(users).values(
        ['Zoe', 'élio', 'Eva', 'Édson', 'bruno'].map((name, i) => ({
          name,
          email: `o${i}@order.com`,
          passwordHash: 'x',
        })),
      ),
    );
    expect((await list('@order.com')).items.map((i) => i.name)).toEqual([
      'bruno',
      'Édson',
      'élio',
      'Eva',
      'Zoe',
    ]);
  });

  it('searches name and e-mail, with wildcards taken literally (criterion 2)', async () => {
    const names = async (q: string) => (await list(q)).items.map((i) => i.name);
    expect(await names('ANA')).toEqual(['Ána 50%']);
    expect(await names(' áná ')).toEqual(['Ána 50%']);
    expect(await names('50%')).toEqual(['Ána 50%']);
    expect(await names('%')).toEqual(['Ána 50%']);
    expect(await names('_')).toEqual([]);
    expect(await names('NOBODY@X.com')).toEqual(['nobody']);
    expect((await list('nothing like it')).total).toBe(0);
  });

  it('pages without skipping or repeating, and stops at the last page (criteria 1, 3)', async () => {
    await sys((tx) =>
      tx.insert(users).values(
        Array.from({ length: ACCOUNTS_PAGE * 2 + 1 }, (_, i) => ({
          name: 'Same name',
          email: `same${i}@y.com`,
          passwordHash: 'x',
        })),
      ),
    );
    const pages = [await list('@y.com'), await list('@y.com', 2), await list('@y.com', 3)];
    expect(pages.map((p) => p.items.length)).toEqual([ACCOUNTS_PAGE, ACCOUNTS_PAGE, 1]);
    expect(new Set(pages.flatMap((p) => p.items.map((i) => i.id))).size).toBe(
      ACCOUNTS_PAGE * 2 + 1,
    );
    expect(await list('@y.com', 9)).toEqual(pages[2]);
    expect(await list('nothing like it', 9)).toMatchObject({ page: 1, items: [] });
  });
});

describe('one account', () => {
  it('a master has the active companies counted once, others each company (criterion 4)', async () => {
    expect((await get('mara')).agencies).toEqual([
      { id: id.alfa, name: 'alfa', status: 'active', masterOf: 2, companies: [] },
      {
        id: id.beta,
        name: 'beta',
        status: 'active',
        masterOf: null,
        companies: [{ id: id.z, name: 'z', status: 'active', role: 'agent' }],
      },
    ]);
    expect((await get('ana')).agencies.map((a) => a.companies)).toEqual([
      [
        { id: id.old, name: 'old', status: 'archived', role: 'agent' },
        { id: id.x, name: 'x', status: 'active', role: 'agent' },
        { id: id.y, name: 'y', status: 'active', role: 'admin' },
      ],
    ]);
    expect((await get('shut')).agencies).toMatchObject([{ status: 'blocked', masterOf: 1 }]);
    expect((await get('nobody')).agencies).toEqual([]);
    expect(Object.keys(await get('ana'))).not.toContain('passwordHash');
  });

  it('an unknown account is not found (criterion 7)', async () => {
    await expect(sys((tx) => getAccount(tx, randomUUID()))).rejects.toMatchObject({ status: 404 });
  });

  it('counts only what is theirs, open, sent and recent (criterion 5)', async () => {
    const ana = id.ana ?? '';
    expect((await get('ana')).stats).toEqual({
      lastSignInAt: null,
      sessions: 0,
      openConversations: 0,
      messagesSent: 0,
    });
    await sys(async (tx) => {
      const tenant = { agencyId: id.alfa ?? '', companyId: id.x ?? '' };
      const session = (createdAt: Date, expiresAt: Date) => ({
        userId: ana,
        tokenHash: Buffer.from(randomUUID()),
        createdAt,
        expiresAt,
      });
      await tx
        .insert(userSessions)
        .values([session(ago(40), ago(10)), session(ago(5), ago(-25)), session(ago(9), ago(-21))]);
      const [number] = await tx
        .insert(waNumbers)
        .values({ ...tenant, label: 'N' })
        .returning();
      const open = async (jid: string, status: 'open' | 'resolved', user: string) => {
        const [contact] = await tx
          .insert(contacts)
          .values({ ...tenant, jid })
          .returning();
        const [c] = await tx
          .insert(conversations)
          .values({
            ...tenant,
            waNumberId: number?.id ?? '',
            contactId: contact?.id ?? '',
            status,
            ownerType: 'user',
            ownerUserId: user,
          })
          .returning();
        return c?.id ?? '';
      };
      const conversationId = await open('1@s.whatsapp.net', 'open', ana);
      await open('2@s.whatsapp.net', 'resolved', ana);
      await open('3@s.whatsapp.net', 'open', id.mara ?? '');
      const message = {
        ...tenant,
        conversationId,
        waNumberId: number?.id ?? '',
        direction: 'out' as const,
        authorType: 'user' as const,
        authorUserId: ana,
        kind: 'text',
        status: 'sent' as const,
        createdAt: ago(1),
      };
      await tx
        .insert(messages)
        .values([
          message,
          { ...message, createdAt: ago(SENT_DAYS - 1) },
          { ...message, createdAt: ago(SENT_DAYS + 1) },
          { ...message, status: 'failed' as const },
          { ...message, authorUserId: id.mara ?? '' },
          { ...message, direction: 'internal' as const, kind: 'note', status: null },
        ]);
    });
    expect((await get('ana')).stats).toEqual({
      lastSignInAt: ago(5).toISOString(),
      sessions: 2,
      openConversations: 1,
      messagesSent: 2,
    });
    // signed out since: the session is gone, the audit row stays
    await sys((tx) =>
      tx.insert(auditLog).values([
        {
          actorUserId: ana,
          actorName: 'a',
          action: 'user.login',
          targetType: 'user',
          createdAt: ago(2),
        },
        { actorUserId: ana, actorName: 'a', action: 'x.y', targetType: 'user', createdAt: ago(1) },
      ]),
    );
    expect((await get('ana')).stats.lastSignInAt).toBe(ago(2).toISOString());
  });
});
