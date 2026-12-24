import type { TeamPerson } from '@superbaileys/store/contract';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { dealActivity, updateDeal } from '../src/deals.js';
import { eraseUser } from '../src/erase-account.js';
import {
  auditLog,
  deals,
  storePanelUsers,
  storeRequests,
  stores,
  users,
  workspaceMembers,
} from '../src/schema.js';
import { keepStoreTeam, linkStorePerson, storePeople } from '../src/store-panel-users.js';
import { updateStore } from '../src/stores.js';
import { cipher, type Fixture, startFixture } from './store-fixture.js';

// 122-store-people against Postgres with RLS: who the people of the store are here, and whose their sales are.

let f: Fixture;
const u = { bruno: '', carla: '' };
beforeAll(async () => {
  f = await startFixture();
});
afterAll(() => f.stop());
beforeEach(async () => {
  await f.reset();
  await f.asOwner(async (tx) => {
    await tx.execute(sql`truncate store_requests, audit_log`);
    await tx.delete(workspaceMembers);
    await tx.delete(users).where(sql`${users.id} <> ${f.id.user}`);
    const rows = await tx
      .insert(users)
      .values(
        ['Bruno', 'Carla'].map((name) => ({
          name,
          email: `${name}@X.test`,
          passwordHash: 'x',
        })),
      )
      .returning();
    u.bruno = rows.find((r) => r.name === 'Bruno')?.id as string;
    u.carla = rows.find((r) => r.name === 'Carla')?.id as string;
    await tx.insert(workspaceMembers).values(
      [f.id.user, u.bruno, u.carla].map((userId) => ({
        workspaceId: f.id.x,
        userId,
        role: userId === f.id.user ? ('admin' as const) : ('agent' as const),
      })),
    );
  });
});

/** A sale of the store's panel as it is here once applied. */
async function sold(
  personId: string | null,
  over: Partial<typeof storeRequests.$inferInsert> = {},
) {
  const dealId = await f.deal(await f.contact());
  await f.asOwner((tx) =>
    tx.insert(storeRequests).values({
      workspaceId: f.id.x,
      storeId: f.id.store,
      requestId: crypto.randomUUID(),
      kind: 'create',
      dealId,
      requestedBy: 'Bia',
      requestedById: personId,
      ...over,
    }),
  );
  return dealId;
}
const ownerOf = async (dealId: string) =>
  (await f.asOwner((tx) => tx.select().from(deals).where(eq(deals.id, dealId))))[0]?.ownerUserId;
const link = (personId: string, userId: string | null, a: AiActor = f.admin) =>
  f.inX((tx) => linkStorePerson(tx, a, f.id.store, { personId, userId }));
const all = () => f.inX((tx) => storePeople(tx, f.admin, f.id.x));
const person = async (id: string) => (await all()).people.find((p) => p.id === id);
const leave = (userId: string) =>
  f.asOwner((tx) => tx.delete(workspaceMembers).where(eq(workspaceMembers.userId, userId)));
const member = (over: Partial<TeamPerson> = {}): TeamPerson => ({
  id: 'p1',
  name: 'Bia',
  email: 'bruno@x.test',
  active: true,
  ...over,
});
const team = async (...people: TeamPerson[]) => {
  const revision = (await f.asOwner((tx) => tx.select().from(stores))).find(
    (s) => s.id === f.id.store,
  )?.revision as number;
  return f.inX((tx) => keepStoreTeam(tx, { id: f.id.store, revision }, people));
};
const audits = (action: string) =>
  f.asOwner((tx) => tx.select().from(auditLog).where(eq(auditLog.action, action)));

describe('a link by an admin', () => {
  it('gives the sales without an owner, and never one that somebody chose or removed (1, 5)', async () => {
    const [a, b, removed, chosen] = [
      await sold('p1'),
      await sold('p1'),
      await sold('p1'),
      await sold('p1', { requestedBy: 'Bia Reis' }),
    ];
    const other = await sold('p2');
    const unnamed = await sold(null);
    // who only changed or gave up a sale is nobody's owner
    await sold('p3', { kind: 'change' });
    await f.inX((tx) => updateDeal(tx, f.admin, removed, { ownerUserId: u.bruno }));
    await f.inX((tx) => updateDeal(tx, f.admin, removed, { ownerUserId: null }));
    await f.inX((tx) => updateDeal(tx, f.admin, chosen, { ownerUserId: u.carla }));
    expect((await all()).people).toMatchObject([
      { id: 'p2', sales: 1, state: 'waiting', user: null },
      { id: 'p1', name: 'Bia Reis', sales: 4, state: 'waiting', email: null },
    ]);

    expect((await link('p1', u.bruno)).sales).toBe(2);
    expect(await Promise.all([a, b, removed, chosen, other, unnamed].map(ownerOf))).toEqual([
      u.bruno,
      u.bruno,
      null,
      u.carla,
      null,
      null,
    ]);
    expect(await person('p1')).toMatchObject({ state: 'linked', user: { name: 'Bruno' } });
    const history = await f.inX((tx) => dealActivity(tx, f.admin, a));
    expect(JSON.stringify(history)).toContain('deal.store_owner');

    // linked again, to nobody and to somebody
    expect((await link('p1', u.carla)).sales).toBe(2);
    expect(await ownerOf(a)).toBe(u.carla);
    expect((await link('p1', null)).sales).toBe(2);
    expect([await ownerOf(a), await ownerOf(chosen)]).toEqual([null, u.carla]);
    expect(await person('p1')).toMatchObject({ state: 'nobody', user: null });
    expect((await link('p1', u.bruno)).sales).toBe(2);
    expect(await audits('store.person')).toHaveLength(4);
    expect((await link('p1', u.bruno)).sales).toBe(0);
    expect(await audits('store.person')).toHaveLength(4);
  });

  it('waits for a deal that is being saved, and sees the owner chosen meanwhile (5)', async () => {
    const deal = await sold('p1');
    let linking: Promise<{ sales: number }> | undefined;
    await f.inX(async (tx) => {
      await updateDeal(tx, f.admin, deal, { ownerUserId: u.carla });
      await updateDeal(tx, f.admin, deal, { ownerUserId: null });
      linking = link('p1', u.bruno);
      await new Promise((r) => setTimeout(r, 300));
      // as a won deal takes it after its own row
      await tx.select().from(stores).where(eq(stores.id, f.id.store)).for('share');
    });
    expect((await linking)?.sales).toBe(0);
    expect(await ownerOf(deal)).toBeNull();
  });

  it('leaves the sales of who left, and asks again who they are (3, 5)', async () => {
    const before = await sold('p1');
    await link('p1', u.bruno);
    await leave(u.bruno);
    const after = await sold('p1');
    expect(await person('p1')).toMatchObject({ state: 'waiting', user: null });
    expect((await link('p1', u.carla)).sales).toBe(1);
    expect([await ownerOf(before), await ownerOf(after)]).toEqual([u.bruno, u.carla]);
  });

  it('is of an admin, to a member, for somebody of this store (4)', async () => {
    await sold('p1');
    const as = (role: 'agent' | null): AiActor => ({ ...f.admin, roleIn: () => role });
    await expect(link('p1', u.bruno, as('agent'))).rejects.toMatchObject({ status: 403 });
    await expect(link('p1', u.bruno, as(null))).rejects.toMatchObject({ status: 404 });
    await expect(link('p9', u.bruno)).rejects.toMatchObject({ status: 404 });
    await leave(u.carla);
    await expect(link('p1', u.carla)).rejects.toMatchObject({ code: 'invalid_owner' });
    await expect(f.inX((tx) => storePeople(tx, as('agent'), f.id.x))).rejects.toMatchObject({
      status: 403,
    });
    // the other workspace is out of reach, whatever the code asks
    await f.asOwner((tx) =>
      tx
        .insert(storePanelUsers)
        .values({ workspaceId: f.id.y, storeId: f.id.storeY, personId: 'y', name: 'Y' }),
    );
    expect(await f.inX((tx) => tx.select().from(storePanelUsers))).toEqual([]);
  });

  it('is of the store at this address only (2)', async () => {
    const old = await sold('p1');
    await team(member());
    expect(await ownerOf(old)).toBe(u.bruno);
    const o = { cipher, simHosts: [] };
    const moved = { baseUrl: 'https://other.example/api', secrets: { readKey: 'k'.repeat(20) } };
    await f.inX((tx) => updateStore(tx, f.admin, o, f.id.store, moved));
    expect((await all()).people).toEqual([]);
    // the same id is somebody else there
    await team(member({ name: 'Zeca', email: 'zeca@x.test' }));
    expect((await all()).people).toMatchObject([{ id: 'p1', name: 'Zeca', state: 'waiting' }]);
    expect(await ownerOf(old)).toBe(u.bruno);
  });
});

describe('the list of the store', () => {
  it('links by e-mail who waits, with their sales, and says so (10, 11)', async () => {
    const deal = await sold('p1');
    expect(await team(member(), member({ id: 'p2', name: 'Caio', email: 'c@x.test' }))).toBe(true);
    expect(await ownerOf(deal)).toBe(u.bruno);
    expect((await all()).people).toMatchObject([
      { id: 'p2', name: 'Caio', state: 'waiting' },
      { id: 'p1', state: 'linked', user: { name: 'Bruno' }, sales: 1 },
    ]);
    expect(await audits('store.person')).toMatchObject([
      { actorUserId: null, detail: { person: 'Bia', user: 'Bruno', byEmail: true } },
    ]);
    // the same list again is no news; a sale that another version left without an owner is
    const same = [member(), member({ id: 'p2', name: 'Caio', email: 'c@x.test' })];
    expect(await team(...same)).toBe(false);
    const missed = await sold('p1');
    expect(await team(...same)).toBe(true);
    expect(await ownerOf(missed)).toBe(u.bruno);
    // also when the store gives no list
    const again = await sold('p1');
    const read = { id: f.id.store, revision: 1 };
    expect(await f.inX((tx) => keepStoreTeam(tx, read, null))).toBe(true);
    expect(await ownerOf(again)).toBe(u.bruno);
    // who is not in it any more stays
    await team();
    expect(await person('p1')).toMatchObject({ state: 'linked' });
  });

  it('keeps a link when the e-mail changes, and gives no user to two people by itself (11)', async () => {
    await team(member());
    await team(member({ email: 'carla@x.test' }), member({ id: 'p2', email: 'bruno@x.test' }));
    expect(await person('p1')).toMatchObject({ email: 'carla@x.test', user: { name: 'Bruno' } });
    expect(await person('p2')).toMatchObject({ state: 'waiting' });
    // Carla is of nobody, so who has their e-mail and waits is them
    await team(member({ id: 'p3', email: 'CARLA@x.test' }));
    expect(await person('p3')).toMatchObject({ user: { name: 'Carla' } });
    // by hand, two may be one
    await link('p2', u.bruno);
    expect(await person('p2')).toMatchObject({ user: { name: 'Bruno' } });
  });

  it('never changes what an admin chose, nor who left the workspace (11)', async () => {
    await team(member({ email: null }), member({ id: 'p2', email: 'carla@x.test' }));
    await link('p1', null);
    await team(member());
    expect(await person('p1')).toMatchObject({ state: 'nobody' });
    await link('p2', f.id.user);
    await leave(f.id.user);
    await team(member({ id: 'p2', email: 'carla@x.test' }));
    expect(await person('p2')).toMatchObject({ state: 'waiting' });
  });

  it('asks nothing about who left the store without a sale, and is dropped when it is old (10, 12)', async () => {
    await sold('p1');
    const gone = { active: false, email: null };
    await team(member(gone), member({ ...gone, id: 'p2' }));
    expect((await all()).people).toMatchObject([{ id: 'p1', left: true, state: 'waiting' }]);
    const stale = { id: f.id.store, revision: 99 };
    expect(await f.inX((tx) => keepStoreTeam(tx, stale, [member({ id: 'p9' })]))).toBe(false);
    expect(await person('p9')).toBeUndefined();
  });

  it('loses the name and e-mail of an account that is erased (14)', async () => {
    await team(member());
    const operator = { id: null, name: 'Operator' };
    await f.asOwner((tx) => eraseUser(tx, operator, 'bruno@x.test'));
    const [row] = await f.asOwner((tx) => tx.select().from(storePanelUsers));
    expect(row).toMatchObject({ name: null, email: null, userId: null });
    expect((await all()).people).toEqual([]);
  });
});
