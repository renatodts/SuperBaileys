import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { audit } from './accounts.js';
import { notAutomatic } from './automatic.js';
import { activeRun, endRunsWhere } from './bot.js';
import { SAY_OVERDUE_MS } from './bot-say.js';
import type { Db, Tx } from './client.js';
import { assertCanManage, assertMember, CONTROL_CHARS } from './contacts.js';
import { entryAfterMove } from './department-bot.js';
import {
  type Actor,
  type Changed,
  canAct,
  changed,
  history,
  InboxError,
  listWorkspaceAssignees,
  lockInboxConversation,
  roleOf,
  setOwner,
} from './inbox.js';
import {
  botAgents,
  botRuns,
  conversations,
  departmentMembers,
  departments,
  users,
  waNumbers,
  workspaceMembers,
  workspaces,
} from './schema.js';
import { withTenant } from './tenant.js';
import { isKept } from './wa.js';

// Departments of a workspace and their round-robin (58-inbox-queues, AD-076). A department is
// a filter, never a permission: it changes nothing in who sees or takes a conversation.

export const DEPARTMENTS_PER_WORKSPACE = 50;
export const DEPARTMENT_NAME_MAX = 60;
export const DEPARTMENT_MEMBERS_MAX = 500;
export const MAX_OPEN_DEFAULT = 20;
export const MAX_OPEN_LIMIT = 200;
/** The bot has this long to look at a customer message before a person gets it (criterion 13). */
export const BOT_LOOK_MS = 15_000;
/** Not opened by its owner for this long, it goes back to the department (criterion 20). */
export const UNOPENED_MS = 5 * 60_000;
/** Nobody gets one more while holding this many they have not opened (criterion 22). */
export const UNOPENED_MAX = 3;

export interface DepartmentView {
  id: string;
  workspaceId: string;
  name: string;
  autoAssign: boolean;
  maxOpen: number;
  members: { id: string; name: string }[];
  /** `bot`: the number's own, which the department's goes before (75-queue-bot criterion 13). */
  numbers: { id: string; label: string; bot?: string }[];
  /** The flow that answers who is in it (75-queue-bot). */
  bot: {
    id: string;
    name: string;
    active: boolean;
    entryMode: (typeof botAgents.$inferSelect)['entryMode'];
    entryMinutes: number | null;
  } | null;
  /** Flows that send conversations here, by name; only when one workspace is asked for. */
  flows?: string[];
  /** The person asking works in it. */
  mine: boolean;
  /** They are at its open limit, so round-robin gives them nothing (criterion 23). */
  full: boolean;
}

export interface DepartmentInput {
  name: string;
  autoAssign: boolean;
  maxOpen: number;
  memberIds: string[];
  /** The flow linked to it, or null for none; absent changes nothing. */
  botAgentId?: string | null | undefined;
}

const bad = () => new InboxError(400, 'invalid_department');

function cleanName(raw: string): string {
  const v = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (v.length < 1 || v.length > DEPARTMENT_NAME_MAX || CONTROL_CHARS.test(v)) throw bad();
  return v;
}

function cleanMax(v: number): number {
  if (!Number.isInteger(v) || v < 1 || v > MAX_OPEN_LIMIT) throw bad();
  return v;
}

/** Whether `queue_members` still works in the workspace: a member of it (criterion 10). */
const worksThere = sql`exists (select 1 from ${workspaceMembers} cm where cm.workspace_id = ${departmentMembers.workspaceId} and cm.user_id = ${departmentMembers.userId})`;

const openOf = (tx: Tx, userId: string, workspaceIds: string[]) =>
  tx
    .select({ workspaceId: conversations.workspaceId, n: count() })
    .from(conversations)
    .where(
      and(
        inArray(conversations.workspaceId, workspaceIds),
        eq(conversations.status, 'open'),
        eq(conversations.ownerUserId, userId),
      ),
    )
    .groupBy(conversations.workspaceId);

/** `GET /departments`: of one workspace, or of every workspace the person sees; by name. */
export async function listDepartments(
  tx: Tx,
  actor: Actor,
  workspaceId?: string,
  only?: string,
): Promise<DepartmentView[]> {
  if (workspaceId) assertMember(actor, workspaceId);
  const rows = (
    await tx
      .select()
      .from(departments)
      .where(
        and(
          ...(workspaceId ? [eq(departments.workspaceId, workspaceId)] : []),
          ...(only ? [eq(departments.id, only)] : []),
        ),
      )
      .orderBy(asc(sql`lower(${departments.name})`), asc(departments.id))
  ).filter((q) => actor.roleIn(q.workspaceId));
  if (rows.length === 0) return [];
  const ids = rows.map((q) => q.id);
  const members = await tx
    .select({ departmentId: departmentMembers.departmentId, id: users.id, name: users.name })
    .from(departmentMembers)
    .innerJoin(users, eq(users.id, departmentMembers.userId))
    .where(and(inArray(departmentMembers.departmentId, ids), worksThere));
  members.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  const numbers = await tx
    .select({
      departmentId: waNumbers.departmentId,
      id: waNumbers.id,
      label: waNumbers.label,
      bot: botAgents.name,
    })
    .from(waNumbers)
    .leftJoin(botAgents, eq(botAgents.id, waNumbers.botAgentId))
    .where(inArray(waNumbers.departmentId, ids))
    .orderBy(asc(waNumbers.label), asc(waNumbers.id));
  const linked = rows.flatMap((q) => (q.botAgentId ? [q.botAgentId] : []));
  const own = linked.length
    ? await tx
        .select({
          id: botAgents.id,
          name: botAgents.name,
          active: botAgents.active,
          entryMode: botAgents.entryMode,
          entryMinutes: botAgents.entryMinutes,
        })
        .from(botAgents)
        .where(inArray(botAgents.id, linked))
    : [];
  const open = new Map(
    (await openOf(tx, actor.id, [...new Set(rows.map((q) => q.workspaceId))])).map((r) => [
      r.workspaceId,
      Number(r.n),
    ]),
  );
  // the delete question names them (74-flow-queue-step criterion 13)
  const bots = workspaceId
    ? await tx
        .select({ name: botAgents.name, flow: botAgents.flow })
        .from(botAgents)
        .where(eq(botAgents.workspaceId, workspaceId))
        .orderBy(asc(sql`lower(${botAgents.name})`), asc(botAgents.id))
    : null;
  const sendsTo = (flow: unknown, departmentId: string) =>
    Object.values((flow as { steps?: Record<string, { departmentId?: string }> }).steps ?? {}).some(
      (s) => s.departmentId === departmentId,
    );
  return rows.map((q) => {
    const people = members
      .filter((m) => m.departmentId === q.id)
      .map(({ id, name }) => ({ id, name }));
    const mine = people.some((p) => p.id === actor.id);
    return {
      id: q.id,
      workspaceId: q.workspaceId,
      name: q.name,
      autoAssign: q.autoAssign,
      maxOpen: q.maxOpen,
      members: people,
      numbers: numbers
        .filter((n) => n.departmentId === q.id)
        .map(({ id, label, bot }) => ({ id, label, ...(bot ? { bot } : {}) })),
      bot: own.find((b) => b.id === q.botAgentId) ?? null,
      ...(bots ? { flows: bots.filter((b) => sendsTo(b.flow, q.id)).map((b) => b.name) } : {}),
      mine,
      full: mine && q.autoAssign && (open.get(q.workspaceId) ?? 0) >= q.maxOpen,
    };
  });
}

/** Who an admin may put in a department of the workspace. */
export async function departmentAssignees(tx: Tx, actor: Actor, workspaceId: string) {
  assertCanManage(actor, workspaceId);
  return listWorkspaceAssignees(tx, workspaceId);
}

async function lockWorkspace(tx: Tx, workspaceId: string) {
  const [co] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    // NO KEY: enough for one change at a time, and rows that reference the workspace do not wait for
    // it, so a bot turn never deadlocks with a department being saved (75-queue-bot Shape 7)
    .for('no key update');
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

async function assertFree(tx: Tx, workspaceId: string, name: string, except?: string) {
  const [taken] = await tx
    .select({ id: departments.id })
    .from(departments)
    .where(
      and(
        eq(departments.workspaceId, workspaceId),
        sql`lower(${departments.name}) = lower(${name})`,
        ...(except ? [ne(departments.id, except)] : []),
      ),
    );
  if (taken) throw new InboxError(409, 'name_taken');
}

/** Sets who works in the department; who stays keeps their turn. Returns the names. */
async function setMembers(
  tx: Tx,
  q: { id: string; workspaceId: string },
  memberIds: string[],
): Promise<string[]> {
  const wanted = [...new Set(memberIds)];
  if (wanted.length > DEPARTMENT_MEMBERS_MAX) throw bad();
  const people = new Map(
    (await listWorkspaceAssignees(tx, q.workspaceId)).map((p) => [p.id, p.name]),
  );
  if (wanted.some((u) => !people.has(u))) throw new InboxError(422, 'invalid_assignee');
  await tx
    .delete(departmentMembers)
    .where(
      and(
        eq(departmentMembers.departmentId, q.id),
        ...(wanted.length ? [notInArray(departmentMembers.userId, wanted)] : []),
      ),
    );
  if (wanted.length) {
    await tx
      .insert(departmentMembers)
      .values(
        wanted.map((userId) => ({
          departmentId: q.id,
          userId,
          workspaceId: q.workspaceId,
        })),
      )
      .onConflictDoNothing();
  }
  return wanted.map((u) => people.get(u) as string).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

async function auditDepartment(
  tx: Tx,
  actor: Actor,
  q: typeof departments.$inferSelect,
  action: string,
  detail: Record<string, unknown> = {},
) {
  await audit(tx, actor, {
    workspaceId: q.workspaceId,
    action,
    targetType: 'department',
    targetId: q.id,
    detail: { name: q.name, ...detail },
  });
}

const one = async (tx: Tx, actor: Actor, q: { id: string; workspaceId: string }) => {
  const [view] = await listDepartments(tx, actor, q.workspaceId, q.id);
  if (!view) throw new InboxError(404, 'not_found');
  return view;
};

/** The flow a department may have: one of its workspace, locked so it is not deleted meanwhile. */
async function linkable(tx: Tx, workspaceId: string, agentId: string) {
  const [a] = await tx
    .select({ id: botAgents.id, name: botAgents.name, kind: botAgents.kind })
    .from(botAgents)
    .where(and(eq(botAgents.id, agentId), eq(botAgents.workspaceId, workspaceId)))
    .for('update');
  if (a?.kind !== 'flow') throw new InboxError(422, 'invalid_agent');
  return a;
}

export async function createDepartment(
  tx: Tx,
  actor: Actor,
  input: DepartmentInput & { workspaceId: string },
): Promise<DepartmentView> {
  assertCanManage(actor, input.workspaceId);
  const name = cleanName(input.name);
  const maxOpen = cleanMax(input.maxOpen);
  const co = await lockWorkspace(tx, input.workspaceId);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(departments)
    .where(eq(departments.workspaceId, co.id));
  if (Number(n) >= DEPARTMENTS_PER_WORKSPACE) throw new InboxError(409, 'limit_reached');
  await assertFree(tx, co.id, name);
  const bot = input.botAgentId ? await linkable(tx, co.id, input.botAgentId) : null;
  const [q] = await tx
    .insert(departments)
    .values({
      workspaceId: co.id,
      name,
      autoAssign: input.autoAssign,
      maxOpen,
      ...(bot ? { botAgentId: bot.id, botLinkedAt: new Date() } : {}),
    })
    .returning();
  if (!q) throw new Error('department not stored');
  const members = await setMembers(tx, q, input.memberIds);
  await auditDepartment(tx, actor, q, 'department.created', {
    members,
    ...(bot ? { bot: bot.name } : {}),
  });
  return one(tx, actor, q);
}

async function ownDepartment(tx: Tx, actor: Actor, id: string) {
  const [seen] = await tx.select().from(departments).where(eq(departments.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertCanManage(actor, seen.workspaceId);
  // names and members of one workspace change one at a time
  await lockWorkspace(tx, seen.workspaceId);
  const [q] = await tx.select().from(departments).where(eq(departments.id, id));
  if (!q) throw new InboxError(404, 'not_found');
  return q;
}

/** By id: two people may share a name. */
const sameIds = (ids: string[], people: { id: string }[]) => {
  const wanted = new Set(ids);
  return wanted.size === people.length && people.every((p) => wanted.has(p.id));
};

export async function updateDepartment(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: { [K in keyof DepartmentInput]?: DepartmentInput[K] | undefined },
): Promise<{ department: DepartmentView; conversations: Changed[] }> {
  const q = await ownDepartment(tx, actor, id);
  const name = patch.name === undefined ? q.name : cleanName(patch.name);
  const maxOpen = patch.maxOpen === undefined ? q.maxOpen : cleanMax(patch.maxOpen);
  const autoAssign = patch.autoAssign ?? q.autoAssign;
  const before = await one(tx, actor, q);
  if (name !== q.name) await assertFree(tx, q.workspaceId, name, id);
  // the flow, then its conversations, then the department: the order of `setNumberBot` (AD-069)
  const newBot = patch.botAgentId !== undefined && patch.botAgentId !== q.botAgentId;
  const bot =
    newBot && patch.botAgentId ? await linkable(tx, q.workspaceId, patch.botAgentId) : null;
  const ended = newBot && q.botAgentId ? await endRunsWhere(tx, { departmentId: q.id }) : [];
  const members = patch.memberIds ? await setMembers(tx, q, patch.memberIds) : null;
  const changes: string[] = [];
  if (name !== q.name) changes.push('name');
  if (autoAssign !== q.autoAssign) changes.push('autoAssign');
  if (maxOpen !== q.maxOpen) changes.push('maxOpen');
  if (members && !sameIds(patch.memberIds ?? [], before.members)) {
    changes.push('members');
  }
  if (newBot) changes.push('bot');
  if (changes.length === 0) return { department: before, conversations: [] };
  const [saved] = await tx
    .update(departments)
    .set({
      name,
      maxOpen,
      autoAssign,
      updatedAt: new Date(),
      ...(newBot ? { botAgentId: bot?.id ?? null, botLinkedAt: bot ? new Date() : null } : {}),
    })
    .where(eq(departments.id, id))
    .returning();
  if (!saved) throw new InboxError(404, 'not_found');
  await auditDepartment(tx, actor, saved, 'department.updated', {
    changes,
    ...(name !== q.name ? { from: q.name } : {}),
    ...(members ? { members } : {}),
    ...(newBot ? { bot: bot?.name ?? null } : {}),
  });
  return { department: await one(tx, actor, saved), conversations: ended };
}

/**
 * Its conversations and numbers stay, with no department (criterion 4); its bot's runs end and who
 * waited for that bot waits for a person (75-queue-bot criterion 4).
 */
export async function deleteDepartment(tx: Tx, actor: Actor, id: string): Promise<Changed[]> {
  const q = await ownDepartment(tx, actor, id);
  // conversations first, in one order: every other path locks them before the department
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      or(
        eq(conversations.departmentId, id),
        inArray(
          conversations.id,
          tx
            .select({ id: botRuns.conversationId })
            .from(botRuns)
            .where(and(eq(botRuns.departmentId, id), isNull(botRuns.endedAt))),
        ),
      ),
    )
    .orderBy(asc(conversations.id))
    .for('update');
  const ended = await endRunsWhere(tx, { departmentId: id });
  const entry = isNotNull(conversations.departmentBotAt);
  await tx
    .update(conversations)
    .set({
      departmentId: null,
      departmentBotAt: null,
      botHold: sql`${conversations.botHold} or ${entry}`,
      autoAssignedHold: sql`case when ${conversations.autoAssignedAt} is null then null else ${conversations.autoAssignedHold} or ${entry} end`,
    })
    .where(eq(conversations.departmentId, id));
  await tx.delete(departments).where(eq(departments.id, id));
  await auditDepartment(tx, actor, q, 'department.deleted');
  return ended;
}

/** The department as a target of a number or a conversation of `workspaceId`; 422 otherwise. */
async function targetDepartment(tx: Tx, workspaceId: string, departmentId: string) {
  const [q] = await tx
    .select()
    .from(departments)
    .where(and(eq(departments.id, departmentId), eq(departments.workspaceId, workspaceId)));
  if (!q) throw new InboxError(422, 'invalid_department');
  return q;
}

/** `PATCH /numbers/:id {departmentId}` (criterion 3). */
export async function setNumberDepartment(
  tx: Tx,
  actor: Actor,
  id: string,
  departmentId: string | null,
) {
  const [n] = await tx
    .select()
    .from(waNumbers)
    .where(and(eq(waNumbers.id, id), isKept))
    .for('update');
  if (!n) throw new InboxError(404, 'not_found');
  assertCanManage(actor, n.workspaceId);
  const q = departmentId ? await targetDepartment(tx, n.workspaceId, departmentId) : null;
  if (n.departmentId !== departmentId) {
    await tx
      .update(waNumbers)
      .set({ departmentId, updatedAt: new Date() })
      .where(eq(waNumbers.id, id));
    await audit(tx, actor, {
      workspaceId: n.workspaceId,
      action: 'number.department',
      targetType: 'number',
      targetId: id,
      detail: { label: n.label, departmentName: q?.name ?? null },
    });
  }
  return { workspaceId: n.workspaceId, changed: n.departmentId !== departmentId };
}

/**
 * "Transfer" to a department (criterion 5): waiting there with no owner, and the bot held until a
 * person resolves it. The department's own bot, if it has one, starts (75-queue-bot criterion 5).
 */
export async function moveToDepartment(
  tx: Tx,
  id: string,
  actor: Actor,
  departmentId: string,
): Promise<Changed> {
  const c = await lockInboxConversation(tx, id);
  const can = canAct(c, actor.id, roleOf(actor, c.workspaceId));
  if (c.status === 'resolved') throw new InboxError(409, 'already_resolved');
  if (!can.department) throw new InboxError(403, 'forbidden');
  const q = await targetDepartment(tx, c.workspaceId, departmentId);
  if (c.status === 'waiting' && c.departmentId === q.id) return changed(c);
  const entry = await entryAfterMove(tx, c, await activeRun(tx, id), q.id);
  await setOwner(tx, id, {
    status: 'waiting',
    ownerType: 'none',
    ownerUserId: null,
    departmentId: q.id,
  });
  // after `setOwner`, which reads the hold as it was
  await tx
    .update(conversations)
    .set({ botHold: !entry, departmentHold: true, departmentBotAt: entry ? new Date() : null })
    .where(eq(conversations.id, id));
  await history(tx, c, actor, 'department', undefined, q.name);
  return changed(c);
}

/** The owner has the conversation on screen: it is theirs, not to be taken back (criterion 20). */
export async function openedByOwner(tx: Tx, id: string, userId: string): Promise<void> {
  await tx
    .update(conversations)
    .set({ autoAssignedAt: null, autoAssignedHold: null, departmentBotAt: null })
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

/** Active workspaces with something to hand out or to take back (door 2). */
export async function departmentsToDistribute(db: Db): Promise<string[]> {
  const rows = await db.execute<{ workspace_id: string }>(
    sql`select workspace_id from queues_to_distribute()`,
  );
  return rows.map((r) => r.workspace_id);
}

export interface Distributed {
  changed: Changed[];
  assigned: number;
  returned: number;
  failed: number;
}

const waitingFree = sql`c.status = 'waiting' and c.owner_type = 'none' and c.group_id is null`;

/**
 * One sweep (criteria 9-15, 19-22): takes back what nobody opened, then gives free conversations to
 * available people, one transaction each. `workspaceIds` is every workspace from `departmentsToDistribute`,
 * together, because a person who works in several has one turn and one count of unopened
 * conversations. `online` is who is using the panel right now. What fails is told to `onError` and the
 * rest goes on; the next sweep tries again.
 */
export async function distributeDepartments(
  appDb: Db,
  t: { workspaceIds: string[] },
  online: string[],
  options: { now?: Date; onError?: ((workspaceId: string, err: unknown) => void) | undefined } = {},
): Promise<Distributed> {
  const now = options.now ?? new Date();
  const scope = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(appDb, t, fn);
  const out: Distributed = { changed: [], assigned: 0, returned: 0, failed: 0 };
  const guard = async (workspaceId: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      out.failed += 1;
      options.onError?.(workspaceId, err);
    }
  };

  const late = new Date(now.getTime() - UNOPENED_MS);
  const unopened = await scope((tx) =>
    tx
      .select({ id: conversations.id, workspaceId: conversations.workspaceId })
      .from(conversations)
      .where(
        and(
          inArray(conversations.workspaceId, t.workspaceIds),
          lte(conversations.autoAssignedAt, late),
        ),
      )
      .orderBy(asc(conversations.id)),
  );
  for (const u of unopened) {
    await guard(u.workspaceId, async () => {
      const back = await scope((tx) => takeBack(tx, u.id, late));
      if (!back) return;
      out.changed.push(back);
      out.returned += 1;
    });
  }
  if (online.length === 0) return out;

  const waiting = await scope((tx) =>
    tx.execute<{ id: string; workspace_id: string }>(sql`
      select q.id, q.workspace_id from ${departments} q
      join ${conversations} c on c.queue_id = q.id and ${waitingFree}
      where q.auto_assign
      group by q.id order by min(c.last_message_at), q.id`),
  );
  // one conversation per person per sweep, whatever the department or workspace (criterion 22)
  const served: string[] = [];
  for (const q of [...waiting]) {
    await guard(q.workspace_id, async () => {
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

/** Back to its department, with the bot as it was before the assignment (criterion 20). */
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
  const [q] = c.departmentId
    ? await tx
        .select({ name: departments.name })
        .from(departments)
        .where(eq(departments.id, c.departmentId))
    : [];
  await setOwner(tx, id, { status: 'waiting', ownerType: 'none', ownerUserId: null });
  if (c.autoAssignedHold) {
    await tx.update(conversations).set({ botHold: true }).where(eq(conversations.id, id));
  } else if (c.departmentBotAt) {
    // the department's bot had not started: it may now (75-queue-bot criterion 7)
    await tx
      .update(conversations)
      .set({ botHold: false, departmentBotAt: c.departmentBotAt })
      .where(eq(conversations.id, id));
  }
  await history(tx, c, null, 'unattended', person, q?.name);
  return changed(c);
}

/** Gives the department's oldest free conversation to the person whose turn it is; null when none. */
async function giveNext(
  tx: Tx,
  departmentId: string,
  online: string[],
  now: Date,
  at: Date,
): Promise<{ changed: Changed; userId: string } | null> {
  if (online.length === 0) return null;
  // two sweeps never read the same turn; `no key` lets customer messages keep coming in
  const [q] = await tx
    .select()
    .from(departments)
    .where(eq(departments.id, departmentId))
    .for('no key update');
  if (!q?.autoAssign) return null;
  const free = await tx
    .select({ id: users.id, name: users.name })
    .from(departmentMembers)
    .innerJoin(users, eq(users.id, departmentMembers.userId))
    .where(
      and(
        eq(departmentMembers.departmentId, departmentId),
        inArray(departmentMembers.userId, online),
        eq(users.receiving, true),
        worksThere,
        sql`(select count(*) from ${conversations} o where o.workspace_id = ${q.workspaceId} and o.status = 'open' and o.owner_user_id = ${departmentMembers.userId}) < ${q.maxOpen}`,
        sql`(select count(*) from ${conversations} o where o.auto_assigned_at is not null and o.owner_user_id = ${departmentMembers.userId}) < ${UNOPENED_MAX}`,
      ),
    )
    .orderBy(sql`${departmentMembers.lastAssignedAt} asc nulls first`, asc(users.id));
  if (free.length === 0) return null;
  const overdue = new Date(now.getTime() - SAY_OVERDUE_MS).toISOString();
  const looked = new Date(now.getTime() - BOT_LOOK_MS).toISOString();
  const [row] = await tx.execute<{ id: string }>(sql`
    select c.id from ${conversations} c
    join ${waNumbers} n on n.id = c.wa_number_id
    where c.queue_id = ${departmentId} and ${waitingFree}
      ${free.length === 1 ? sql`and c.queue_skip_user_id is distinct from ${free[0]?.id}::uuid` : sql``}
      -- the bot looked at the last customer message, or had its time to (criterion 13)
      and ((n.bot_agent_id is null and ${q.botAgentId}::uuid is null) or c.updated_at <= ${looked}::timestamptz or not exists (
        select 1 from messages m
        where m.conversation_id = c.id and m.direction = 'in' and m.bot_turn_at is null
          and m.created_at = (select max(l.created_at) from messages l
            where l.conversation_id = c.id and l.direction = 'in')))
      -- the department's bot has the same time to start (75-queue-bot criterion 12)
      and (c.queue_bot_at is null or c.queue_bot_at <= ${looked}::timestamptz)
      -- the bot's last words leave first; one lost for good holds nothing
      and not exists (
        select 1 from messages m
        where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'bot'
          and m.status = 'pending' and m.payload ? 'botSay'
          and (m.payload->'botSay'->>'dueAt')::timestamptz > ${overdue}::timestamptz)
      -- answered on the business phone (criterion 21); what the store sent answers nobody
      and coalesce((
        select m.author_type <> 'phone' from messages m
        where m.conversation_id = c.id and m.direction <> 'internal' and ${notAutomatic(sql`m.payload`)}
          and not (m.payload ? 'store')
        order by m.created_at desc, m.id desc limit 1), true)
    order by c.last_message_at, c.id
    limit 1 for update of c skip locked`);
  if (!row) return null;
  const c = await lockInboxConversation(tx, row.id);
  const person = free.find((p) => p.id !== c.departmentSkipUserId);
  if (!person) return null;
  await setOwner(tx, c.id, { status: 'open', ownerType: 'user', ownerUserId: person.id });
  await tx
    .update(conversations)
    .set({ autoAssignedAt: at, autoAssignedHold: c.botHold, departmentBotAt: c.departmentBotAt })
    .where(eq(conversations.id, c.id));
  await tx
    .update(departmentMembers)
    .set({ lastAssignedAt: at })
    .where(
      and(
        eq(departmentMembers.departmentId, departmentId),
        eq(departmentMembers.userId, person.id),
      ),
    );
  await history(tx, c, null, 'assign', person, q.name);
  return { changed: changed(c), userId: person.id };
}
