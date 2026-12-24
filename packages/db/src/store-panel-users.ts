import type { TeamPerson } from '@superbaileys/store/contract';
import { and, asc, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Db, Tx } from './client.js';
import type { StoreRef } from './deal-sales.js';
import { checkOwner } from './deals.js';
import { InboxError } from './inbox.js';
import {
  auditLog,
  deals,
  storePanelUsers,
  storeRequests,
  stores,
  users,
  workspaceMembers,
} from './schema.js';
import { later } from './store-outbox.js';
import { lockContacts, storeLabel } from './store-people.js';
import { getStore, lockOwnStore, type StoreToRead, toRead } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// Who the people of the store's panel are here, so a sale they make there is theirs (122-store-people,
// AD-143). Every write holds the store (shared: who saves a deal takes it after the deal) and then the contacts
// of the workspace, as a sale does: none is made in between. What came before `site_since` is of another store. Nothing here logs.

type StoreRow = typeof stores.$inferSelect;
type PanelUserRow = typeof storePanelUsers.$inferSelect;

/** Compared in the database: a `Date` has no microseconds. */
const siteSince = (storeId: string) =>
  sql`(select ${stores.siteSince} from ${stores} where ${stores.id} = ${storeId})`;

export interface StorePerson {
  id: string;
  name: string;
  email: string | null;
  /** They left the store. */
  left: boolean;
  /** Sales they made in the store's panel. */
  sales: number;
  state: 'waiting' | 'linked' | 'nobody';
  user: { id: string; name: string } | null;
}

export interface StorePeople {
  /** Null without a store. */
  storeId: string | null;
  /** Who waits comes first. */
  people: StorePerson[];
  /** Who they may be. */
  users: { id: string; name: string; email: string }[];
}

/** `GET /store-people` (criteria 1, 2, 7, 12). */
export async function storePeople(tx: Tx, a: AiActor, workspaceId: string): Promise<StorePeople> {
  const store = await getStore(tx, a, workspaceId);
  if (!store) return { storeId: null, people: [], users: [] };
  const members = await tx
    .select({ id: users.id, name: users.name, email: users.email })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspaceId))
    .orderBy(asc(users.name), asc(users.id));
  const kept = await tx
    .select()
    .from(storePanelUsers)
    .where(
      and(
        eq(storePanelUsers.storeId, store.id),
        sql`${storePanelUsers.seenAt} >= ${siteSince(store.id)}`,
      ),
    );
  const sold = new Map((await sellers(tx, store.id)).map((s) => [s.id, s]));
  const rows = new Map<string, PanelUserRow | null>(kept.map((k) => [k.personId, k]));
  for (const id of sold.keys()) if (!rows.has(id)) rows.set(id, null);

  const people: StorePerson[] = [];
  for (const [id, k] of rows) {
    const s = sold.get(id);
    const name = k?.name ?? s?.name;
    if (!name) continue;
    const user = members.find((m) => m.id === k?.userId);
    const state = k?.nobody ? 'nobody' : user ? 'linked' : 'waiting';
    const left = k?.active === false;
    // nothing of theirs is missing here, and nothing more will come
    if (left && state === 'waiting' && !s) continue;
    people.push({
      id,
      name,
      email: k?.email ?? null,
      left,
      sales: s?.sales ?? 0,
      state,
      user: user ? { id: user.id, name: user.name } : null,
    });
  }
  const last = (p: StorePerson) => (p.state === 'waiting' ? 0 : 1);
  people.sort(
    (p, q) => last(p) - last(q) || p.name.localeCompare(q.name) || p.id.localeCompare(q.id),
  );
  return { storeId: store.id, people, users: members };
}

/** A sale made in the store's panel by somebody it names, since this store is the one connected. */
const madeThere = (storeId: string) =>
  and(
    eq(storeRequests.storeId, storeId),
    eq(storeRequests.kind, 'create'),
    sql`${storeRequests.requestedById} is not null`,
    sql`${storeRequests.createdAt} >= ${siteSince(storeId)}`,
  );

const sellers = (tx: Tx, storeId: string) =>
  tx
    .select({
      id: sql<string>`${storeRequests.requestedById}`,
      name: sql<string>`(array_agg(${storeRequests.requestedBy} order by ${storeRequests.createdAt} desc))[1]`,
      sales: sql<number>`count(*)::int`,
    })
    .from(storeRequests)
    .where(madeThere(storeId))
    .groupBy(storeRequests.requestedById);

/** Whose a new sale is (criterion 3). The caller holds the contacts of the workspace. */
export async function sellerOf(
  tx: Tx,
  s: Pick<StoreRow, 'id' | 'workspaceId'>,
  personId: string | null,
): Promise<string | null> {
  if (personId === null) return null;
  const [r] = await tx
    .select({ userId: storePanelUsers.userId })
    .from(storePanelUsers)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.userId, storePanelUsers.userId),
        eq(workspaceMembers.workspaceId, s.workspaceId),
      ),
    )
    .where(
      and(
        eq(storePanelUsers.storeId, s.id),
        eq(storePanelUsers.personId, personId),
        eq(storePanelUsers.nobody, false),
        sql`${storePanelUsers.seenAt} >= ${siteSince(s.id)}`,
      ),
    );
  return r?.userId ?? null;
}

// ------------------------------------------------------------------ the link

/** Its people start from nothing when the address moves, also when an id repeats (criterion 2). */
const forgetOtherStore = (tx: Tx, storeId: string) =>
  tx
    .delete(storePanelUsers)
    .where(
      and(eq(storePanelUsers.storeId, storeId), lt(storePanelUsers.seenAt, siteSince(storeId))),
    );

/** `PUT /stores/:id/people` (criteria 4, 5): `userId` null says that they do not use this panel. */
export async function linkStorePerson(
  tx: Tx,
  a: AiActor & AuditActor,
  storeId: string,
  input: { personId: string; userId: string | null },
): Promise<{ workspaceId: string; sales: number }> {
  const s = await lockOwnStore(tx, a, storeId, 'share');
  const { workspaceId } = s;
  const { personId, userId } = input;
  await lockContacts(tx, workspaceId);
  await forgetOtherStore(tx, storeId);
  const [old] = await tx
    .select()
    .from(storePanelUsers)
    .where(and(eq(storePanelUsers.storeId, storeId), eq(storePanelUsers.personId, personId)));
  const seller = (await sellers(tx, storeId)).find((p) => p.id === personId);
  const person = old?.name ?? seller?.name;
  if (!person) throw new InboxError(404, 'not_found');
  if (userId) await checkOwner(tx, workspaceId, userId);
  const choice = { userId, nobody: userId === null };
  await tx
    .insert(storePanelUsers)
    .values({ workspaceId, storeId, personId, ...choice })
    .onConflictDoUpdate({
      target: [storePanelUsers.storeId, storePanelUsers.personId],
      set: choice,
    });
  const sales = await giveSales(tx, a, s, personId, old?.userId ?? null, userId);
  if (!old || old.userId !== userId || old.nobody !== choice.nobody) {
    await auditLink(tx, a, s, person, userId);
  }
  return { workspaceId, sales };
}

async function auditLink(
  tx: Tx,
  by: AuditActor,
  s: StoreRow,
  person: string,
  userId: string | null,
  byEmail = false,
) {
  await audit(tx, by, {
    workspaceId: s.workspaceId,
    action: 'store.person',
    targetType: 'store',
    targetId: s.id,
    detail: { person, user: await nameOf(tx, userId), ...(byEmail ? { byEmail } : {}) },
  });
}

async function nameOf(tx: Tx, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return u?.name ?? null;
}

/**
 * The sales a person made there follow their link (criterion 5): the ones without an owner, and the ones
 * of the user they had before, while that one still works here. How many changed.
 */
async function giveSales(
  tx: Tx,
  by: AuditActor,
  s: StoreRow,
  personId: string,
  before: string | null,
  to: string | null,
): Promise<number> {
  const { workspaceId } = s;
  const [stays] = before
    ? await tx
        .select({ id: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, before)),
        )
    : [];
  const made = tx
    .select({ id: storeRequests.dealId })
    .from(storeRequests)
    .where(and(madeThere(s.id), eq(storeRequests.requestedById, personId)));
  const found = await tx
    .select({ id: deals.id, ownerUserId: deals.ownerUserId })
    .from(deals)
    .where(
      and(
        eq(deals.workspaceId, workspaceId),
        inArray(deals.id, made),
        or(isNull(deals.ownerUserId), stays ? eq(deals.ownerUserId, stays.id) : undefined),
        sql`${deals.ownerUserId} is distinct from ${to}::uuid`,
      ),
    )
    .orderBy(asc(deals.id))
    .for('update');
  if (found.length === 0) return 0;
  // read after the lock: a choice that was being saved is in the history by now
  const chosen = await tx
    .selectDistinct({ id: auditLog.targetId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.workspaceId, workspaceId),
        eq(auditLog.action, 'deal.update'),
        inArray(
          auditLog.targetId,
          found.map((d) => d.id),
        ),
        sql`${auditLog.detail} #> '{changes,owner}' is not null`,
      ),
    );
  const byHand = new Set(chosen.map((c) => c.id));
  const moved = found.filter((d) => !byHand.has(d.id));
  if (moved.length === 0) return 0;
  await tx
    .update(deals)
    .set({ ownerUserId: to, updatedAt: new Date() })
    .where(
      inArray(
        deals.id,
        moved.map((d) => d.id),
      ),
    );
  const [was, is] = [await nameOf(tx, before), await nameOf(tx, to)];
  await tx.insert(auditLog).values(
    moved.map((d) => ({
      workspaceId,
      actorUserId: by.id,
      actorName: by.name,
      action: 'deal.store_owner',
      targetType: 'deal',
      targetId: d.id,
      detail: { from: d.ownerUserId ? was : null, to: is },
    })),
  );
  return moved.length;
}

// ------------------------------------------------------------------ the store's list (S3)

/** Between two readings that nobody asked for (criterion 15). */
const TEAM_EVERY_MS = 60 * 60_000;

/** Stores whose team is to be read now, over every tenant; ids only. */
export async function storesToReadTeam(db: Db): Promise<StoreRef[]> {
  const rows = await db.execute<{ workspace_id: string; store_id: string }>(
    sql`select workspace_id, store_id from stores_to_read_team()`,
  );
  return [...rows].map((r) => ({ workspaceId: r.workspace_id, storeId: r.store_id }));
}

/**
 * Takes a store for one reading of its team; null when it is off, not due, or somebody has it. The next one
 * is set before the store answers, so what it tells meanwhile (`askTeam`) is read again.
 */
export async function claimTeam(
  tx: Tx,
  cipher: AuthCipher,
  storeId: string,
): Promise<StoreToRead | null> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(
      and(
        eq(stores.id, storeId),
        eq(stores.active, true),
        lte(stores.teamDueAt, sql`clock_timestamp()`),
      ),
    )
    .for('no key update', { skipLocked: true });
  if (!s) return null;
  await tx
    .update(stores)
    .set({ teamDueAt: later(TEAM_EVERY_MS) })
    .where(eq(stores.id, s.id));
  return toRead(tx, cipher, s);
}

/** The store says that its team changed (criterion 16). False when a reading waits already: it will see it. */
export async function askTeam(tx: Tx, storeId: string): Promise<boolean> {
  const asked = await tx
    .update(stores)
    .set({ teamDueAt: sql`clock_timestamp()` })
    .where(and(eq(stores.id, storeId), gt(stores.teamDueAt, sql`clock_timestamp()`)))
    .returning({ id: stores.id });
  return asked.length > 0;
}

/**
 * Keeps a good list of the store's team and links by e-mail who has nobody yet (criteria 10, 11). Whether
 * anything changed; a list of a connection that is over is dropped. Null, when the store gave no good list,
 * only gives linked people the sales they miss.
 */
export async function keepStoreTeam(
  tx: Tx,
  read: Pick<StoreToRead, 'id' | 'revision'>,
  team: readonly TeamPerson[] | null,
): Promise<boolean> {
  const [s] = await tx.select().from(stores).where(eq(stores.id, read.id)).for('share');
  if (!s || s.revision !== read.revision) return false;
  await lockContacts(tx, s.workspaceId);
  if (team === null) return (await giveMissed(tx, s)) > 0;
  await forgetOtherStore(tx, s.id);
  const old = new Map(
    (await tx.select().from(storePanelUsers).where(eq(storePanelUsers.storeId, s.id))).map((r) => [
      r.personId,
      r,
    ]),
  );
  const news = team.filter((p) => {
    const o = old.get(p.id);
    return !o || o.name !== p.name || o.email !== p.email || o.active !== p.active;
  });
  if (news.length > 0) {
    await tx
      .insert(storePanelUsers)
      .values(
        news.map(({ id: personId, name, email, active }) => ({
          workspaceId: s.workspaceId,
          storeId: s.id,
          personId,
          name,
          email,
          active,
        })),
      )
      .onConflictDoUpdate({
        target: [storePanelUsers.storeId, storePanelUsers.personId],
        set: {
          name: sql`excluded.name`,
          email: sql`excluded.email`,
          active: sql`excluded.active`,
        },
      });
  }
  const linked = await linkByEmail(tx, s);
  const given = await giveMissed(tx, s);
  return news.length > 0 || linked > 0 || given > 0;
}

/** Nobody of the team did it. */
const byStore = (s: StoreRow): AuditActor => ({ id: null, name: storeLabel(s) });

async function linkByEmail(tx: Tx, s: StoreRow): Promise<number> {
  const rows = await tx
    .select({
      id: storePanelUsers.id,
      person: storePanelUsers.name,
      userId: users.id,
    })
    .from(storePanelUsers)
    .innerJoin(users, sql`lower(${users.email}) = lower(${storePanelUsers.email})`)
    .innerJoin(
      workspaceMembers,
      and(eq(workspaceMembers.userId, users.id), eq(workspaceMembers.workspaceId, s.workspaceId)),
    )
    .where(
      and(
        eq(storePanelUsers.storeId, s.id),
        isNull(storePanelUsers.userId),
        eq(storePanelUsers.nobody, false),
        // an e-mail that somebody left may be another person's now: an admin says whose it is
        sql`not exists (select 1 from ${storePanelUsers} o
          where o.store_id = ${s.id} and o.user_id = ${users.id})`,
      ),
    )
    .orderBy(sql`${storePanelUsers.active} desc nulls last`, asc(storePanelUsers.personId));
  const taken = new Set<string>();
  for (const r of rows) {
    if (taken.has(r.userId)) continue;
    taken.add(r.userId);
    await tx.update(storePanelUsers).set({ userId: r.userId }).where(eq(storePanelUsers.id, r.id));
    await auditLink(tx, byStore(s), s, r.person ?? '', r.userId, true);
  }
  return taken.size;
}

/** Sales without an owner whose person is linked: just now, or made while another version ran. */
async function giveMissed(tx: Tx, s: StoreRow): Promise<number> {
  const rows = await tx
    .selectDistinct({ personId: storePanelUsers.personId, userId: storePanelUsers.userId })
    .from(storePanelUsers)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.userId, storePanelUsers.userId),
        eq(workspaceMembers.workspaceId, s.workspaceId),
      ),
    )
    .innerJoin(
      storeRequests,
      and(madeThere(s.id), eq(storeRequests.requestedById, storePanelUsers.personId)),
    )
    .innerJoin(deals, and(eq(deals.id, storeRequests.dealId), isNull(deals.ownerUserId)))
    .where(
      and(eq(storePanelUsers.storeId, s.id), sql`${storePanelUsers.seenAt} >= ${siteSince(s.id)}`),
    );
  let n = 0;
  for (const r of rows) n += await giveSales(tx, byStore(s), s, r.personId, null, r.userId);
  return n;
}
