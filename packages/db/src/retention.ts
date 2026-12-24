import { and, eq, inArray, lt, ne, type SQL, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import {
  type Eraser,
  erase,
  filesOf,
  keepFilesToDelete,
  ordersOf,
  wroteInGroup,
} from './erasure.js';
import { type Actor, groupPreview, InboxError, type InboxTenant } from './inbox.js';
import { lockErasures } from './person-keys.js';
import {
  botRuns,
  botWebhookCalls,
  contacts,
  conversations,
  messages,
  storeOrders,
  workspaces,
} from './schema.js';
import { withTenant } from './tenant.js';

// How long a workspace keeps messages, files and contacts without activity (93-privacy S6, criteria 23 to 26).
// Off until an admin chooses a time. What is deleted here is not remembered: somebody who writes again is a
// new contact, and nothing they send is refused.

export const RETENTION_MONTHS = [3, 6, 12, 24, 36, 60] as const;
export type RetentionMonths = (typeof RETENTION_MONTHS)[number];
/** Between choosing a shorter time and the first deletion. */
export const RETENTION_WAIT_MS = 24 * 60 * 60_000;

const MESSAGES_AT_ONCE = 1000;
const CONTACTS_AT_ONCE = 200;
/** How long one workspace may keep the sweep busy; the rest goes in the next one. */
export const RETENTION_BUDGET_MS = 20_000;

export interface Retention {
  /** Null: kept forever. */
  months: RetentionMonths | null;
  /** While it is ahead, nothing was deleted yet. */
  from: string | null;
}

export interface RetentionPreview {
  messages: number;
  files: number;
  contacts: number;
}

type Row = Pick<typeof workspaces.$inferSelect, 'retentionMonths' | 'retentionFrom'>;

const viewOf = (c: Row): Retention => ({
  months: c.retentionMonths as RetentionMonths | null,
  from: c.retentionFrom?.toISOString() ?? null,
});

const cutoffOf = (months: number, now: Date): Date => {
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
};

async function rowOf(tx: Tx, workspaceId: string, lock = false) {
  const query = tx.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  const [c] = await (lock ? query.for('update') : query);
  if (!c) throw new InboxError(404, 'not_found');
  return c;
}

export async function retentionOf(tx: Tx, workspaceId: string): Promise<Retention> {
  return viewOf(await rowOf(tx, workspaceId));
}

/** Nothing older than this is kept, or null: no time was chosen, or its first day has not passed. */
export async function keptSince(tx: Tx, workspaceId: string, now: Date): Promise<Date | null> {
  const c = await rowOf(tx, workspaceId);
  if (!c.retentionMonths || !c.retentionFrom || c.retentionFrom > now) return null;
  return cutoffOf(c.retentionMonths, now);
}

/** `PUT /workspaces/:id/retention`: a shorter time starts in a day; a longer one, or forever, at once. */
export async function saveRetention(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  months: RetentionMonths | null,
  now = new Date(),
): Promise<Retention> {
  assertCanManage(actor, workspaceId);
  const c = await rowOf(tx, workspaceId, true);
  const was = c.retentionMonths;
  if (was === months) return viewOf(c);
  const running = !!was && !!c.retentionFrom && c.retentionFrom <= now;
  const from =
    months === null
      ? null
      : running && months > was
        ? c.retentionFrom
        : new Date(now.getTime() + RETENTION_WAIT_MS);
  const [saved] = await tx
    .update(workspaces)
    .set({
      retentionMonths: months,
      retentionFrom: from,
      retentionDoneAt: null,
      updatedAt: new Date(),
    })
    .where(eq(workspaces.id, workspaceId))
    .returning();
  if (!saved) throw new InboxError(404, 'not_found');
  if (was && (months === null || months > was)) {
    // what was too old may be asked of the phone again
    await tx
      .update(conversations)
      .set({ historyState: 'idle' })
      .where(
        and(
          eq(conversations.workspaceId, workspaceId),
          eq(conversations.historyState, 'exhausted'),
        ),
      );
  }
  await audit(tx, actor, {
    workspaceId,
    action: 'privacy.retention',
    targetType: 'workspace',
    targetId: workspaceId,
    detail: { from: was, to: months },
  });
  return viewOf(saved);
}

const old = (workspaceId: string, before: Date) =>
  and(
    eq(messages.workspaceId, workspaceId),
    lt(messages.createdAt, before),
    // still waiting to leave
    sql`${messages.status} is distinct from 'pending'`,
  );

/**
 * Contacts with nothing newer than `before` (criterion 26): no message, also in groups, and no change to them or
 * act on them. A deal, an order or an open request keeps them whatever its age, and so does a switch that must
 * still count when they write again. Written as one query, so the number the screen shows is the number that goes;
 * `writers` and `acted` are read once and looked up with `not in`, which hashes them: asked of each contact they take
 * minutes in a big workspace. Neither has nulls.
 */
const idle = (workspaceId: string, before: Date): SQL => sql`
  from ${contacts}
  where ${contacts.workspaceId} = ${workspaceId}::uuid
    and ${contacts.updatedAt} < ${before.toISOString()}::timestamptz
    and ${contacts.createdAt} < ${before.toISOString()}::timestamptz
    and not ${contacts.aiOff} and not ${contacts.botDisabled}
    and not exists (select 1 from conversations v where v.contact_id = ${contacts.id}
      and (v.status = 'open' or v.last_message_at >= ${before.toISOString()}::timestamptz
        or exists (select 1 from messages m where m.conversation_id = v.id
          and (m.created_at >= ${before.toISOString()}::timestamptz or m.status = 'pending'))))
    and not exists (select 1 from deals d where d.contact_id = ${contacts.id})
    and not exists (select 1 from store_orders o where o.contact_id = ${contacts.id})
    and not exists (select 1 from privacy_requests r where r.contact_id = ${contacts.id} and r.outcome is null)
    and ${contacts.id} not in (select a.id from acted a)
    and coalesce(${contacts.jid}, '') not in (select w.id from writers w)
    and coalesce(${contacts.lid}, '') not in (select w.id from writers w)
    and coalesce(${contacts.phone} || '@s.whatsapp.net', '') not in (select w.id from writers w)
    and not exists (select 1 from contact_wa_ids i join writers w on w.id = i.wa_id
      where i.contact_id = ${contacts.id})`;

/** Contacts of the log since then. */
const acted = (workspaceId: string, before: Date): SQL => sql`
  acted as materialized (
    select distinct a.target_id as id from audit_log a
    where a.workspace_id = ${workspaceId}::uuid
      and a.target_type = 'contact' and a.target_id is not null
      and a.created_at >= ${before.toISOString()}::timestamptz)`;

/** Who wrote in the groups since then, by every id: read once for all contacts. */
const writers = (workspaceId: string, before: Date): SQL => sql`
  writers as materialized (
    select distinct s.id from messages m
      join conversations v on v.id = m.conversation_id and v.group_id is not null
      cross join lateral (values (m.payload -> 'sender' ->> 'jid'), (m.payload -> 'sender' ->> 'altJid')) s(id)
    where m.workspace_id = ${workspaceId}::uuid and m.created_at >= ${before.toISOString()}::timestamptz
      and s.id is not null)`;

/** `GET /workspaces/:id/retention/preview` (criterion 24): what this time would delete today. */
export async function previewRetention(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  months: RetentionMonths,
  now = new Date(),
): Promise<RetentionPreview> {
  assertCanManage(actor, workspaceId);
  const before = cutoffOf(months, now);
  const [m] = await tx
    .select({
      messages: sql<number>`count(*)::int`,
      files: sql<number>`(count(*) filter (where ${messages.payload} -> 'media' ->> 'key' is not null))::int`,
    })
    .from(messages)
    .where(old(workspaceId, before));
  const [c] = await tx.execute<{ n: number }>(
    sql`with ${writers(workspaceId, before)}, ${acted(workspaceId, before)} select count(*)::int as n ${idle(workspaceId, before)}`,
  );
  return { messages: m?.messages ?? 0, files: m?.files ?? 0, contacts: c?.n ?? 0 };
}

export async function workspacesWithRetentionDue(db: {
  execute: Tx['execute'];
}): Promise<InboxTenant[]> {
  const rows = await db.execute<{ workspace_id: string }>(
    sql`select workspace_id from workspaces_with_retention_due()`,
  );
  return rows.map((r) => ({ workspaceId: r.workspace_id }));
}

/** Who the audit log names; the panel says it in the reader's language. */
export const RETENTION_ACTOR = 'retention';

export interface RetentionDone extends RetentionPreview {
  conversations: number;
  /** Contacts that could not be erased; the next day tries again. */
  failed: number;
  /** False: the time was up, and there is more. */
  finished: boolean;
}

/**
 * Deletes what is too old in one workspace (criteria 25, 26), in short transactions, and says when it is done. The
 * setting is read again in each one: turning it off stops a sweep that is running.
 */
export async function applyRetention(
  db: Db,
  of: InboxTenant,
  o: { now?: Date; budgetMs?: number; onError?: (err: unknown) => void } = {},
): Promise<RetentionDone> {
  const now = o.now ?? new Date();
  const { workspaceId } = of;
  const until = Date.now() + (o.budgetMs ?? RETENTION_BUDGET_MS);
  const done: RetentionDone = {
    messages: 0,
    files: 0,
    contacts: 0,
    conversations: 0,
    failed: 0,
    finished: false,
  };
  const inTenant = <T>(fn: (tx: Tx, before: Date) => Promise<T>): Promise<T | null> =>
    withTenant(db, { workspaceIds: [workspaceId] }, async (tx) => {
      const before = await keptSince(tx, workspaceId, now);
      return before ? fn(tx, before) : null;
    });
  const late = () => Date.now() >= until;

  // read once: each batch would otherwise walk over the ones already deleted
  const ids = await inTenant((tx, before) =>
    tx
      .select({ id: messages.id })
      .from(messages)
      .where(old(workspaceId, before))
      .orderBy(messages.createdAt)
      .limit(MESSAGES_AT_ONCE * 100),
  );
  if (!ids) return done;
  for (let i = 0; i < ids.length; i += MESSAGES_AT_ONCE) {
    if (late()) return done;
    const batch = ids.slice(i, i + MESSAGES_AT_ONCE).map((m) => m.id);
    const n = await inTenant((tx, before) => deleteMessages(tx, of, batch, before));
    if (!n) return done;
    done.messages += n.messages;
    done.files += n.files;
    done.conversations += n.conversations;
  }
  if (ids.length === MESSAGES_AT_ONCE * 100) return done;

  await inTenant(async (tx, before) => {
    // what a bot was told, and what another system asked to send
    await tx
      .delete(botRuns)
      .where(and(eq(botRuns.workspaceId, workspaceId), lt(botRuns.endedAt, before)));
    await tx
      .update(botWebhookCalls)
      .set({ input: null })
      .where(
        and(
          eq(botWebhookCalls.workspaceId, workspaceId),
          lt(botWebhookCalls.createdAt, before),
          ne(botWebhookCalls.status, 'pending'),
          sql`${botWebhookCalls.input} is not null`,
        ),
      );
  });

  const skipped: string[] = [];
  for (;;) {
    if (late()) return done;
    const people = await inTenant((tx, before) =>
      tx.execute<{ id: string }>(
        sql`with ${writers(workspaceId, before)}, ${acted(workspaceId, before)} select ${contacts.id} as id ${idle(workspaceId, before)}
          and ${contacts.id} <> all(${sql.param(skipped)}::uuid[])
          order by ${contacts.updatedAt} limit ${CONTACTS_AT_ONCE}`,
      ),
    );
    if (!people) return done;
    if (people.length === 0) break;
    for (const { id } of people) {
      if (late()) return done;
      try {
        const gone = await inTenant((tx, before) => eraseIdle(tx, id, before));
        if (gone) done.contacts += 1;
        else skipped.push(id);
      } catch (err) {
        skipped.push(id);
        done.failed += 1;
        o.onError?.(err);
      }
    }
  }
  await inTenant((tx) =>
    tx.update(workspaces).set({ retentionDoneAt: now }).where(eq(workspaces.id, workspaceId)),
  );
  done.finished = true;
  return done;
}

async function deleteMessages(tx: Tx, of: InboxTenant, ids: string[], before: Date) {
  // a conversation may go below: nothing may be written to it meanwhile
  await lockErasures(tx, of.workspaceId, 'exclusive');
  const gone = await tx
    .delete(messages)
    .where(and(old(of.workspaceId, before), inArray(messages.id, ids)))
    .returning();
  const files = gone.flatMap(filesOf);
  await keepFilesToDelete(tx, of, files);
  const touched = [...new Set(gone.map((m) => m.conversationId))];
  if (touched.length === 0) return { messages: 0, files: 0, conversations: 0 };
  const quiet = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(inArray(conversations.id, touched), lt(conversations.lastMessageAt, before)))
    .orderBy(conversations.id)
    .for('update');
  const empty = quiet.length
    ? await tx
        .delete(conversations)
        .where(
          and(
            inArray(
              conversations.id,
              quiet.map((v) => v.id),
            ),
            // a group stays: its members and settings are the workspace's
            sql`${conversations.contactId} is not null`,
            ne(conversations.status, 'open'),
            sql`not exists (select 1 from messages m where m.conversation_id = ${conversations.id})`,
          ),
        )
        .returning({ id: conversations.id })
    : [];
  const left = new Set(empty.map((v) => v.id));
  for (const { id } of quiet) {
    if (left.has(id)) continue;
    await tx
      .update(conversations)
      .set({ lastMessagePreview: await groupPreview(tx, id) })
      .where(eq(conversations.id, id));
  }
  return { messages: gone.length, files: files.length, conversations: empty.length };
}

async function eraseIdle(tx: Tx, id: string, before: Date): Promise<boolean> {
  const actor: Eraser = { id: null, name: RETENTION_ACTOR, roleIn: () => 'admin' };
  const erased = await erase(tx, actor, id, {
    kind: 'retention',
    check: async (p, shown) => {
      const { workspaceId } = p.contact;
      const [still] = await tx.execute<{ id: string }>(
        // the groups are read below, only where they may be
        sql`with writers as (select null::text as id where false), ${acted(workspaceId, before)}
          select ${contacts.id} as id ${idle(workspaceId, before)} and ${contacts.id} = ${id}::uuid`,
      );
      if (!still) return false;
      // an order that carries their phone would lose its buyer
      const [order] = await tx
        .select({ id: storeOrders.id })
        .from(storeOrders)
        .where(ordersOf(p))
        .limit(1);
      if (order) return false;
      if (p.waIds.length === 0 || shown.length === 0) return true;
      // by every id that is theirs, also one that only a group knows
      const [wrote] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            sql`${messages.id} = any(${sql.param(shown)}::uuid[])`,
            sql`${messages.createdAt} >= ${before.toISOString()}::timestamptz`,
            wroteInGroup(p.waIds),
          ),
        )
        .limit(1);
      return !wrote;
    },
  });
  return !!erased;
}
