import { and, asc, count, eq, inArray, isNotNull, lte, ne, notInArray, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { notAutomatic } from './automatic.js';
import { SAY_OVERDUE_MS } from './bot-say.js';
import type { Db, Tx } from './client.js';
import { assertCanManage, assertMember, CONTROL_CHARS } from './contacts.js';
import {
  type Actor,
  type Changed,
  canAct,
  changed,
  history,
  InboxError,
  listCompanyAssignees,
  lockInboxConversation,
  roleOf,
  setOwner,
} from './inbox.js';
import {
  agencyMembers,
  botAgents,
  companies,
  companyMembers,
  conversations,
  queueMembers,
  queues,
  users,
  waNumbers,
} from './schema.js';
import { withTenant } from './tenant.js';

// Queues or departments of a company and their round-robin (58-inbox-queues, AD-076). A queue is
// a filter, never a permission: it changes nothing in who sees or takes a conversation.

export const QUEUES_PER_COMPANY = 50;
export const QUEUE_NAME_MAX = 60;
export const QUEUE_MEMBERS_MAX = 500;
export const MAX_OPEN_DEFAULT = 20;
export const MAX_OPEN_LIMIT = 200;
/** The bot has this long to look at a customer message before a person gets it (criterion 13). */
export const BOT_LOOK_MS = 15_000;
/** Not opened by its owner for this long, it goes back to the queue (criterion 20). */
export const UNOPENED_MS = 5 * 60_000;
/** Nobody gets one more while holding this many they have not opened (criterion 22). */
export const UNOPENED_MAX = 3;

export interface QueueView {
  id: string;
  companyId: string;
  name: string;
  autoAssign: boolean;
  maxOpen: number;
  members: { id: string; name: string }[];
  numbers: { id: string; label: string }[];
  /** Flows that send conversations here, by name; only when one company is asked for. */
  flows?: string[];
  /** The person asking works in it. */
  mine: boolean;
  /** They are at its open limit, so round-robin gives them nothing (criterion 23). */
  full: boolean;
}

export interface QueueInput {
  name: string;
  autoAssign: boolean;
  maxOpen: number;
  memberIds: string[];
}

const bad = () => new InboxError(400, 'invalid_queue');

function cleanName(raw: string): string {
  const v = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (v.length < 1 || v.length > QUEUE_NAME_MAX || CONTROL_CHARS.test(v)) throw bad();
  return v;
}

function cleanMax(v: number): number {
  if (!Number.isInteger(v) || v < 1 || v > MAX_OPEN_LIMIT) throw bad();
  return v;
}

/** Whether `queue_members` still works in the company: a member of it or a master (criterion 10). */
const worksThere = sql`(exists (select 1 from ${companyMembers} cm where cm.company_id = ${queueMembers.companyId} and cm.user_id = ${queueMembers.userId})
  or exists (select 1 from ${agencyMembers} am where am.agency_id = ${queueMembers.agencyId} and am.user_id = ${queueMembers.userId}))`;

const openOf = (tx: Tx, userId: string, companyIds: string[]) =>
  tx
    .select({ companyId: conversations.companyId, n: count() })
    .from(conversations)
    .where(
      and(
        inArray(conversations.companyId, companyIds),
        eq(conversations.status, 'open'),
        eq(conversations.ownerUserId, userId),
      ),
    )
    .groupBy(conversations.companyId);

/** `GET /queues`: of one company, or of every company the person sees; by name. */
export async function listQueues(
  tx: Tx,
  actor: Actor,
  companyId?: string,
  only?: string,
): Promise<QueueView[]> {
  if (companyId) assertMember(actor, companyId);
  const rows = (
    await tx
      .select()
      .from(queues)
      .where(
        and(
          ...(companyId ? [eq(queues.companyId, companyId)] : []),
          ...(only ? [eq(queues.id, only)] : []),
        ),
      )
      .orderBy(asc(sql`lower(${queues.name})`), asc(queues.id))
  ).filter((q) => actor.roleIn(q.companyId));
  if (rows.length === 0) return [];
  const ids = rows.map((q) => q.id);
  const members = await tx
    .select({ queueId: queueMembers.queueId, id: users.id, name: users.name })
    .from(queueMembers)
    .innerJoin(users, eq(users.id, queueMembers.userId))
    .where(and(inArray(queueMembers.queueId, ids), worksThere));
  members.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const numbers = await tx
    .select({ queueId: waNumbers.queueId, id: waNumbers.id, label: waNumbers.label })
    .from(waNumbers)
    .where(inArray(waNumbers.queueId, ids))
    .orderBy(asc(waNumbers.label), asc(waNumbers.id));
  const open = new Map(
    (await openOf(tx, actor.id, [...new Set(rows.map((q) => q.companyId))])).map((r) => [
      r.companyId,
      Number(r.n),
    ]),
  );
  // the delete question names them (74-flow-queue-step criterion 14)
  const bots = companyId
    ? await tx
        .select({ name: botAgents.name, flow: botAgents.flow })
        .from(botAgents)
        .where(eq(botAgents.companyId, companyId))
        .orderBy(asc(sql`lower(${botAgents.name})`), asc(botAgents.id))
    : null;
  const sendsTo = (flow: unknown, queueId: string) =>
    Object.values((flow as { steps?: Record<string, { queueId?: string }> }).steps ?? {}).some(
      (s) => s.queueId === queueId,
    );
  return rows.map((q) => {
    const people = members.filter((m) => m.queueId === q.id).map(({ id, name }) => ({ id, name }));
    const mine = people.some((p) => p.id === actor.id);
    return {
      id: q.id,
      companyId: q.companyId,
      name: q.name,
      autoAssign: q.autoAssign,
      maxOpen: q.maxOpen,
      members: people,
      numbers: numbers.filter((n) => n.queueId === q.id).map(({ id, label }) => ({ id, label })),
      ...(bots ? { flows: bots.filter((b) => sendsTo(b.flow, q.id)).map((b) => b.name) } : {}),
      mine,
      full: mine && q.autoAssign && (open.get(q.companyId) ?? 0) >= q.maxOpen,
    };
  });
}

/** Who an admin may put in a queue of the company. */
export async function queueAssignees(tx: Tx, actor: Actor, companyId: string) {
  assertCanManage(actor, companyId);
  return listCompanyAssignees(tx, companyId);
}

async function lockCompany(tx: Tx, companyId: string) {
  const [co] = await tx
    .select({ id: companies.id, agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for('update');
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

async function assertFree(tx: Tx, companyId: string, name: string, except?: string) {
  const [taken] = await tx
    .select({ id: queues.id })
    .from(queues)
    .where(
      and(
        eq(queues.companyId, companyId),
        sql`lower(${queues.name}) = lower(${name})`,
        ...(except ? [ne(queues.id, except)] : []),
      ),
    );
  if (taken) throw new InboxError(409, 'name_taken');
}

/** Sets who works in the queue; who stays keeps their turn. Returns the names. */
async function setMembers(
  tx: Tx,
  q: { id: string; agencyId: string; companyId: string },
  memberIds: string[],
): Promise<string[]> {
  const wanted = [...new Set(memberIds)];
  if (wanted.length > QUEUE_MEMBERS_MAX) throw bad();
  const people = new Map((await listCompanyAssignees(tx, q.companyId)).map((p) => [p.id, p.name]));
  if (wanted.some((u) => !people.has(u))) throw new InboxError(422, 'invalid_assignee');
  await tx
    .delete(queueMembers)
    .where(
      and(
        eq(queueMembers.queueId, q.id),
        ...(wanted.length ? [notInArray(queueMembers.userId, wanted)] : []),
      ),
    );
  if (wanted.length) {
    await tx
      .insert(queueMembers)
      .values(
        wanted.map((userId) => ({
          queueId: q.id,
          userId,
          agencyId: q.agencyId,
          companyId: q.companyId,
        })),
      )
      .onConflictDoNothing();
  }
  return wanted.map((u) => people.get(u) as string).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

async function auditQueue(
  tx: Tx,
  actor: Actor,
  q: typeof queues.$inferSelect,
  action: string,
  detail: Record<string, unknown> = {},
) {
  await audit(tx, actor, {
    agencyId: q.agencyId,
    companyId: q.companyId,
    action,
    targetType: 'queue',
    targetId: q.id,
    detail: { name: q.name, ...detail },
  });
}

const one = async (tx: Tx, actor: Actor, q: { id: string; companyId: string }) => {
  const [view] = await listQueues(tx, actor, q.companyId, q.id);
  if (!view) throw new InboxError(404, 'not_found');
  return view;
};

export async function createQueue(
  tx: Tx,
  actor: Actor,
  input: QueueInput & { companyId: string },
): Promise<QueueView> {
  assertCanManage(actor, input.companyId);
  const name = cleanName(input.name);
  const maxOpen = cleanMax(input.maxOpen);
  const co = await lockCompany(tx, input.companyId);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(queues)
    .where(eq(queues.companyId, co.id));
  if (Number(n) >= QUEUES_PER_COMPANY) throw new InboxError(409, 'limit_reached');
  await assertFree(tx, co.id, name);
  const [q] = await tx
    .insert(queues)
    .values({
      agencyId: co.agencyId,
      companyId: co.id,
      name,
      autoAssign: input.autoAssign,
      maxOpen,
    })
    .returning();
  if (!q) throw new Error('queue not stored');
  const members = await setMembers(tx, q, input.memberIds);
  await auditQueue(tx, actor, q, 'queue.created', { members });
  return one(tx, actor, q);
}

async function ownQueue(tx: Tx, actor: Actor, id: string) {
  const [seen] = await tx.select().from(queues).where(eq(queues.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertCanManage(actor, seen.companyId);
  // names and members of one company change one at a time
  await lockCompany(tx, seen.companyId);
  const [q] = await tx.select().from(queues).where(eq(queues.id, id));
  if (!q) throw new InboxError(404, 'not_found');
  return q;
}

/** By id: two people may share a name. */
const sameIds = (ids: string[], people: { id: string }[]) => {
  const wanted = new Set(ids);
  return wanted.size === people.length && people.every((p) => wanted.has(p.id));
};

export async function updateQueue(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: { [K in keyof QueueInput]?: QueueInput[K] | undefined },
): Promise<QueueView> {
  const q = await ownQueue(tx, actor, id);
  const name = patch.name === undefined ? q.name : cleanName(patch.name);
  const maxOpen = patch.maxOpen === undefined ? q.maxOpen : cleanMax(patch.maxOpen);
  const autoAssign = patch.autoAssign ?? q.autoAssign;
  const before = await one(tx, actor, q);
  if (name !== q.name) await assertFree(tx, q.companyId, name, id);
  const members = patch.memberIds ? await setMembers(tx, q, patch.memberIds) : null;
  const changes: string[] = [];
  if (name !== q.name) changes.push('name');
  if (autoAssign !== q.autoAssign) changes.push('autoAssign');
  if (maxOpen !== q.maxOpen) changes.push('maxOpen');
  if (members && !sameIds(patch.memberIds ?? [], before.members)) {
    changes.push('members');
  }
  if (changes.length === 0) return before;
  const [saved] = await tx
    .update(queues)
    .set({ name, maxOpen, autoAssign, updatedAt: new Date() })
    .where(eq(queues.id, id))
    .returning();
  if (!saved) throw new InboxError(404, 'not_found');
  await auditQueue(tx, actor, saved, 'queue.updated', {
    changes,
    ...(name !== q.name ? { from: q.name } : {}),
    ...(members ? { members } : {}),
  });
  return one(tx, actor, saved);
}

/** Its conversations and numbers stay, with no queue (criterion 4). */
export async function deleteQueue(tx: Tx, actor: Actor, id: string): Promise<void> {
  const q = await ownQueue(tx, actor, id);
  // conversations first, in one order: every other path locks them before the queue
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.queueId, id))
    .orderBy(asc(conversations.id))
    .for('update');
  await tx.update(conversations).set({ queueId: null }).where(eq(conversations.queueId, id));
  await tx.delete(queues).where(eq(queues.id, id));
  await auditQueue(tx, actor, q, 'queue.deleted');
}

/** The queue as a target of a number or a conversation of `companyId`; 422 otherwise. */
async function targetQueue(tx: Tx, companyId: string, queueId: string) {
  const [q] = await tx
    .select()
    .from(queues)
    .where(and(eq(queues.id, queueId), eq(queues.companyId, companyId)));
  if (!q) throw new InboxError(422, 'invalid_queue');
  return q;
}

/** `PATCH /numbers/:id {queueId}` (criterion 3). */
export async function setNumberQueue(tx: Tx, actor: Actor, id: string, queueId: string | null) {
  const [n] = await tx.select().from(waNumbers).where(eq(waNumbers.id, id)).for('update');
  if (!n) throw new InboxError(404, 'not_found');
  assertCanManage(actor, n.companyId);
  const q = queueId ? await targetQueue(tx, n.companyId, queueId) : null;
  if (n.queueId !== queueId) {
    await tx.update(waNumbers).set({ queueId, updatedAt: new Date() }).where(eq(waNumbers.id, id));
    await audit(tx, actor, {
      agencyId: n.agencyId,
      companyId: n.companyId,
      action: 'number.queue',
      targetType: 'number',
      targetId: id,
      detail: { label: n.label, queueName: q?.name ?? null },
    });
  }
  return { agencyId: n.agencyId, companyId: n.companyId, changed: n.queueId !== queueId };
}

/**
 * "Transferir" to a queue (criterion 5): waiting there with no owner, and the bot held until a
 * person resolves it.
 */
export async function moveToQueue(
  tx: Tx,
  id: string,
  actor: Actor,
  queueId: string,
): Promise<Changed> {
  const c = await lockInboxConversation(tx, id);
  const can = canAct(c, actor.id, roleOf(actor, c.companyId));
  if (c.status === 'resolved') throw new InboxError(409, 'already_resolved');
  if (!can.queue) throw new InboxError(403, 'forbidden');
  const q = await targetQueue(tx, c.companyId, queueId);
  if (c.status === 'waiting' && c.queueId === q.id) return changed(c);
  await setOwner(tx, id, {
    status: 'waiting',
    ownerType: 'none',
    ownerUserId: null,
    queueId: q.id,
  });
  // after `setOwner`, which reads the hold as it was
  await tx
    .update(conversations)
    .set({ botHold: true, queueHold: true })
    .where(eq(conversations.id, id));
  await history(tx, c, actor, 'queue', undefined, q.name);
  return changed(c);
}

/** The owner has the conversation on screen: it is theirs, not to be taken back (criterion 20). */
export async function openedByOwner(tx: Tx, id: string, userId: string): Promise<void> {
  await tx
    .update(conversations)
    .set({ autoAssignedAt: null, autoAssignedHold: null })
    .where(
      and(
        eq(conversations.id, id),
        eq(conversations.ownerUserId, userId),
        isNotNull(conversations.autoAssignedAt),
      ),
    );
}

export async function setReceivingPreference(db: Db | Tx, userId: string, on: boolean) {
  await db.update(users).set({ receiving: on }).where(eq(users.id, userId));
}

export async function getReceivingPreference(db: Db | Tx, userId: string): Promise<boolean> {
  const [u] = await db.select({ on: users.receiving }).from(users).where(eq(users.id, userId));
  return u?.on ?? true;
}

// ---------------------------------------------------------------------------------------------
// Worker: the round-robin sweep (S2).

/** Active companies with something to hand out or to take back, by agency; ids only (door 2). */
export async function queuesToDistribute(
  db: Db,
): Promise<{ agencyId: string; companyIds: string[] }[]> {
  const rows = await db.execute<{ agency_id: string; company_id: string }>(
    sql`select agency_id, company_id from queues_to_distribute()`,
  );
  const byAgency = new Map<string, string[]>();
  for (const r of rows) {
    byAgency.set(r.agency_id, [...(byAgency.get(r.agency_id) ?? []), r.company_id]);
  }
  return [...byAgency].map(([agencyId, companyIds]) => ({ agencyId, companyIds }));
}

export interface Distributed {
  changed: Changed[];
  assigned: number;
  returned: number;
  failed: number;
}

const waitingFree = sql`c.status = 'waiting' and c.owner_type = 'none' and c.group_id is null`;

/**
 * One sweep of an agency (criteria 9-15, 19-22): takes back what nobody opened, then gives free
 * conversations to available people, one transaction each. `companyIds` is every company of the
 * agency from `queuesToDistribute`, together, because a person who works in several has one turn
 * and one count of unopened conversations. `online` is who is using the panel right now. What
 * fails is told to `onError` and the rest goes on; the next sweep tries again.
 */
export async function distributeAgency(
  appDb: Db,
  t: { agencyId: string; companyIds: string[] },
  online: string[],
  options: { now?: Date; onError?: ((companyId: string, err: unknown) => void) | undefined } = {},
): Promise<Distributed> {
  const now = options.now ?? new Date();
  const scope = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(appDb, t, fn);
  const out: Distributed = { changed: [], assigned: 0, returned: 0, failed: 0 };
  const guard = async (companyId: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      out.failed += 1;
      options.onError?.(companyId, err);
    }
  };

  const late = new Date(now.getTime() - UNOPENED_MS);
  const unopened = await scope((tx) =>
    tx
      .select({ id: conversations.id, companyId: conversations.companyId })
      .from(conversations)
      .where(
        and(
          inArray(conversations.companyId, t.companyIds),
          lte(conversations.autoAssignedAt, late),
        ),
      )
      .orderBy(asc(conversations.id)),
  );
  for (const u of unopened) {
    await guard(u.companyId, async () => {
      const back = await scope((tx) => takeBack(tx, u.id, late));
      if (!back) return;
      out.changed.push(back);
      out.returned += 1;
    });
  }
  if (online.length === 0) return out;

  const waiting = await scope((tx) =>
    tx.execute<{ id: string; company_id: string }>(sql`
      select q.id, q.company_id from ${queues} q
      join ${conversations} c on c.queue_id = q.id and ${waitingFree}
      where q.auto_assign
      group by q.id order by min(c.last_message_at), q.id`),
  );
  // one conversation per person per sweep, whatever the queue or company (criterion 22)
  const served: string[] = [];
  for (const q of [...waiting]) {
    await guard(q.company_id, async () => {
      for (;;) {
        const at = new Date(now.getTime() + served.length);
        const free = online.filter((u) => !served.includes(u));
        const given = await scope((tx) => giveNext(tx, q.id, free, now, at));
        if (!given) return;
        served.push(given.userId);
        out.changed.push(given.changed);
        out.assigned += 1;
      }
    });
  }
  return out;
}

/** Back to its queue, with the bot as it was before the assignment (criterion 20). */
async function takeBack(tx: Tx, id: string, late: Date): Promise<Changed | null> {
  const [c] = await tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, id),
        eq(conversations.status, 'open'),
        eq(conversations.ownerType, 'user'),
        lte(conversations.autoAssignedAt, late),
      ),
    )
    .for('update', { skipLocked: true });
  if (!c) return null;
  const [person] = c.ownerUserId
    ? await tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.id, c.ownerUserId))
    : [];
  const [q] = c.queueId
    ? await tx.select({ name: queues.name }).from(queues).where(eq(queues.id, c.queueId))
    : [];
  await setOwner(tx, id, { status: 'waiting', ownerType: 'none', ownerUserId: null });
  if (c.autoAssignedHold) {
    await tx.update(conversations).set({ botHold: true }).where(eq(conversations.id, id));
  }
  await history(tx, c, null, 'unattended', person, q?.name);
  return changed(c);
}

/** Gives the queue's oldest free conversation to the person whose turn it is; null when none. */
async function giveNext(
  tx: Tx,
  queueId: string,
  online: string[],
  now: Date,
  at: Date,
): Promise<{ changed: Changed; userId: string } | null> {
  if (online.length === 0) return null;
  // two sweeps never read the same turn; `no key` lets customer messages keep coming in
  const [q] = await tx.select().from(queues).where(eq(queues.id, queueId)).for('no key update');
  if (!q?.autoAssign) return null;
  const free = await tx
    .select({ id: users.id, name: users.name })
    .from(queueMembers)
    .innerJoin(users, eq(users.id, queueMembers.userId))
    .where(
      and(
        eq(queueMembers.queueId, queueId),
        inArray(queueMembers.userId, online),
        eq(users.receiving, true),
        worksThere,
        sql`(select count(*) from ${conversations} o where o.company_id = ${q.companyId} and o.status = 'open' and o.owner_user_id = ${queueMembers.userId}) < ${q.maxOpen}`,
        sql`(select count(*) from ${conversations} o where o.auto_assigned_at is not null and o.owner_user_id = ${queueMembers.userId}) < ${UNOPENED_MAX}`,
      ),
    )
    .orderBy(sql`${queueMembers.lastAssignedAt} asc nulls first`, asc(users.id));
  if (free.length === 0) return null;
  const overdue = new Date(now.getTime() - SAY_OVERDUE_MS).toISOString();
  const looked = new Date(now.getTime() - BOT_LOOK_MS).toISOString();
  const [row] = await tx.execute<{ id: string }>(sql`
    select c.id from ${conversations} c
    join ${waNumbers} n on n.id = c.wa_number_id
    where c.queue_id = ${queueId} and ${waitingFree}
      ${free.length === 1 ? sql`and c.queue_skip_user_id is distinct from ${free[0]?.id}::uuid` : sql``}
      -- the bot looked at the last customer message, or had its time to (criterion 13)
      and (n.bot_agent_id is null or c.updated_at <= ${looked}::timestamptz or not exists (
        select 1 from messages m
        where m.conversation_id = c.id and m.direction = 'in' and m.bot_turn_at is null
          and m.created_at = (select max(l.created_at) from messages l
            where l.conversation_id = c.id and l.direction = 'in')))
      -- the bot's last words leave first; one lost for good holds nothing
      and not exists (
        select 1 from messages m
        where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'bot'
          and m.status = 'pending' and m.payload ? 'botSay'
          and (m.payload->'botSay'->>'dueAt')::timestamptz > ${overdue}::timestamptz)
      -- answered on the business phone (criterion 21)
      and coalesce((
        select m.author_type <> 'phone' from messages m
        where m.conversation_id = c.id and m.direction <> 'internal' and ${notAutomatic(sql`m.payload`)}
        order by m.created_at desc, m.id desc limit 1), true)
    order by c.last_message_at, c.id
    limit 1 for update of c skip locked`);
  if (!row) return null;
  const c = await lockInboxConversation(tx, row.id);
  const person = free.find((p) => p.id !== c.queueSkipUserId);
  if (!person) return null;
  await setOwner(tx, c.id, { status: 'open', ownerType: 'user', ownerUserId: person.id });
  await tx
    .update(conversations)
    .set({ autoAssignedAt: at, autoAssignedHold: c.botHold })
    .where(eq(conversations.id, c.id));
  await tx
    .update(queueMembers)
    .set({ lastAssignedAt: at })
    .where(and(eq(queueMembers.queueId, queueId), eq(queueMembers.userId, person.id)));
  await history(tx, c, null, 'assign', person, q.name);
  return { changed: changed(c), userId: person.id };
}
