import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import { filesOf, keepFilesToDelete } from './erasure.js';
import { type Actor, InboxError, type InboxTenant } from './inbox.js';
import {
  botAgents,
  botRuns,
  botWebhooks,
  contacts,
  conversations,
  departments,
  mergedRecords,
  messages,
  stores,
  waNumbers,
} from './schema.js';
import { withTenant } from './tenant.js';
import { isKept } from './wa.js';

// Removing a WhatsApp number with everything said on it (127-remove-number, AD-147). The request hides the number
// and stops what uses it (`requestNumberRemoval`); the worker then empties it in batches (`emptyNumber`) and
// deletes its row (`finishNumberRemoval`) once the gateway logged out of WhatsApp or `UNLINK_WAIT_MS` is over.
// Contacts and deals stay. Locks: conversations by id, then the number, as everywhere else.

/** How long the row waits for the gateway to tell WhatsApp. */
export const UNLINK_WAIT_MS = 2 * 60_000;
export const REMOVAL_MESSAGES_AT_ONCE = 2_000;
const CONVERSATIONS_AT_ONCE = 100;
/** One sweep works on one number this long; the next goes on. */
export const REMOVAL_BUDGET_MS = 20_000;

export interface NumberRemovalCounts {
  conversations: number;
  /** Waiting or with somebody. */
  open: number;
  messages: number;
  files: number;
}

export interface NumberRemovalPreview {
  label: string;
  phone: string | null;
  counts: NumberRemovalCounts;
  uses: {
    bot: string | null;
    department: string | null;
    webhooks: { name: string; flow: string }[];
    /** The store's messages leave by it when a contact has no conversation. */
    store: boolean;
  };
}

type NumberRow = typeof waNumbers.$inferSelect;

async function manageable(tx: Tx, actor: Actor, id: string, lock = false): Promise<NumberRow> {
  const query = tx
    .select()
    .from(waNumbers)
    .where(and(eq(waNumbers.id, id), isKept));
  const [n] = await (lock ? query.for('no key update') : query);
  if (!n) throw new InboxError(404, 'not_found');
  assertCanManage(actor, n.workspaceId);
  return n;
}

async function countsOf(tx: Tx, id: string): Promise<NumberRemovalCounts> {
  const [r] = await tx.execute<Record<keyof NumberRemovalCounts, number>>(sql`
    with mine as (select v.id, v.status from conversations v where v.wa_number_id = ${id}::uuid),
    said as (
      select count(*) filter (where m.kind <> 'event') as messages,
        count(*) filter (where m.payload -> 'media' ->> 'key' is not null) as files
      from messages m where m.conversation_id in (select mine.id from mine))
    select (select count(*) from mine)::int as conversations,
      (select count(*) from mine where status <> 'resolved')::int as open,
      said.messages::int as messages, said.files::int as files from said`);
  if (!r) throw new Error('removal counts returned nothing');
  return { ...r };
}

/** `GET /numbers/:id/removal` (criterion 1): what goes, and what stops working. */
export async function previewNumberRemoval(
  tx: Tx,
  actor: Actor,
  id: string,
): Promise<NumberRemovalPreview> {
  const n = await manageable(tx, actor, id);
  const [uses] = await tx
    .select({ bot: botAgents.name, department: departments.name })
    .from(waNumbers)
    .leftJoin(botAgents, eq(botAgents.id, waNumbers.botAgentId))
    .leftJoin(departments, eq(departments.id, waNumbers.departmentId))
    .where(eq(waNumbers.id, id));
  const webhooks = await tx
    .select({ name: botWebhooks.name, flow: botAgents.name })
    .from(botWebhooks)
    .innerJoin(botAgents, eq(botAgents.id, botWebhooks.agentId))
    .where(eq(botWebhooks.waNumberId, id))
    .orderBy(asc(botAgents.name), asc(botWebhooks.name));
  const [store] = await tx
    .select({ id: stores.id })
    .from(stores)
    .where(and(eq(stores.defaultNumberId, id), stores.active))
    .limit(1);
  return {
    label: n.label,
    phone: n.phone,
    counts: await countsOf(tx, id),
    uses: {
      bot: uses?.bot ?? null,
      department: uses?.department ?? null,
      webhooks,
      store: !!store,
    },
  };
}

/** `POST /numbers/:id/removal` (criteria 2 to 5). `seen` is what the dialog named. */
export async function requestNumberRemoval(
  tx: Tx,
  actor: Actor,
  id: string,
  seen: { label: string; phone: string | null },
): Promise<InboxTenant & { counts: NumberRemovalCounts }> {
  await manageable(tx, actor, id);
  // before the locks: counting reads every message, and what arrives meanwhile does not matter
  const counts = await countsOf(tx, id);
  const held = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.waNumberId, id))
    .orderBy(asc(conversations.id))
    .for('update');
  const n = await manageable(tx, actor, id, true);
  if (n.label !== seen.label || n.phone !== seen.phone) throw new InboxError(409, 'number_changed');
  const { workspaceId } = n;

  await tx
    .update(waNumbers)
    .set({
      removingAt: sql`clock_timestamp()`,
      desiredState: 'logout',
      desiredVersion: sql`${waNumbers.desiredVersion} + 1`,
      botAgentId: null,
      botLinkedAt: null,
      departmentId: null,
      updatedAt: new Date(),
    })
    .where(eq(waNumbers.id, id));
  await tx.update(stores).set({ defaultNumberId: null }).where(eq(stores.defaultNumberId, id));
  await tx.delete(botWebhooks).where(eq(botWebhooks.waNumberId, id));
  if (held.length > 0) {
    // no bot turn, department bot or round-robin goes on with them; a turn under way finds no run
    const mine = tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.waNumberId, id));
    await tx.delete(botRuns).where(inArray(botRuns.conversationId, mine));
    await tx
      .update(conversations)
      .set({
        status: 'resolved',
        ownerType: 'none',
        ownerUserId: null,
        botOff: true,
        departmentId: null,
        departmentBotAt: null,
        autoAssignedAt: null,
        autoAssignedHold: null,
      })
      .where(eq(conversations.waNumberId, id));
  }
  await audit(tx, actor, {
    workspaceId,
    action: 'number.removed',
    targetType: 'number',
    targetId: id,
    detail: { label: n.label, last4: n.phone?.slice(-4) ?? null, ...counts },
  });
  return { workspaceId, counts };
}

export interface NumberToRemove extends InboxTenant {
  numberId: string;
}

/** Of every workspace, archived too: ids only. */
export async function numbersToRemove(db: { execute: Tx['execute'] }): Promise<NumberToRemove[]> {
  const rows = await db.execute<{ id: string; workspace_id: string }>(
    sql`select id, workspace_id from wa_numbers_to_remove()`,
  );
  return rows.map((r) => ({ numberId: r.id, workspaceId: r.workspace_id }));
}

export interface EmptiedBatch {
  /** Nothing is left of its conversations. */
  empty: boolean;
  messages: number;
  /** Conversations that are gone. */
  conversations: number;
  /** Messages that were waiting to leave: their jobs go after the commit. */
  sends: { numberId: string; clientMessageId: string }[];
}

/**
 * Messages whose job was taken out of the send queue surely never left (criterion 7): said at once, as a later sweep
 * no longer knows it.
 */
export async function failUnsent(
  db: Db,
  { workspaceId, numberId }: NumberToRemove,
  clientMessageIds: readonly string[],
): Promise<void> {
  if (clientMessageIds.length === 0) return;
  await withTenant(db, { workspaceIds: [workspaceId] }, (tx) =>
    tx
      .update(messages)
      .set({ status: 'failed', failureReason: 'logged_out' })
      .where(
        and(
          inArray(messages.clientMessageId, [...clientMessageIds]),
          eq(messages.waNumberId, numberId),
          eq(messages.status, 'pending'),
        ),
      ),
  );
}

/**
 * One batch of what was said on the number (criteria 6, 9). The store hears `unknown` of a message that is still
 * waiting: it may have left.
 */
export async function emptyNumber(
  db: Db,
  { workspaceId, numberId }: NumberToRemove,
  o: { limit?: number } = {},
): Promise<EmptiedBatch> {
  const limit = o.limit ?? REMOVAL_MESSAGES_AT_ONCE;
  return withTenant(db, { workspaceIds: [workspaceId] }, async (tx) => {
    const held = await tx
      .select({
        id: conversations.id,
        contactId: conversations.contactId,
        at: conversations.lastMessageAt,
      })
      .from(conversations)
      .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
      .where(and(eq(conversations.waNumberId, numberId), sql`${waNumbers.removingAt} is not null`))
      .orderBy(asc(conversations.id))
      .limit(CONVERSATIONS_AT_ONCE)
      .for('update', { of: conversations });
    if (held.length === 0) return { empty: true, messages: 0, conversations: 0, sends: [] };
    const ids = held.map((c) => c.id);
    const rows = await tx
      .select({
        id: messages.id,
        status: messages.status,
        clientMessageId: messages.clientMessageId,
        workspaceId: messages.workspaceId,
        waNumberId: messages.waNumberId,
        waMessageId: messages.waMessageId,
        kind: messages.kind,
        direction: messages.direction,
        payload: sql<unknown>`jsonb_build_object('media', ${messages.payload} -> 'media')`,
      })
      .from(messages)
      .where(inArray(messages.conversationId, ids))
      .limit(limit)
      .for('update');
    const waiting = rows.filter((m) => m.status === 'pending');
    if (waiting.length > 0) {
      // a trigger tells the store what became of a message it asked for (AD-098)
      await tx
        .update(messages)
        .set({ status: 'failed', failureReason: 'unknown' })
        .where(
          inArray(
            messages.id,
            waiting.map((m) => m.id),
          ),
        );
    }
    await keepFilesToDelete(tx, { workspaceId }, rows.flatMap(filesOf));
    if (rows.length > 0) {
      await tx.delete(messages).where(
        inArray(
          messages.id,
          rows.map((m) => m.id),
        ),
      );
    }
    const done = rows.length < limit;
    if (done) {
      // when they last talked is a contact's activity: retention must not take them for this (AD-113)
      for (const c of held) {
        if (!c.contactId) continue;
        await tx
          .update(contacts)
          .set({ updatedAt: c.at })
          .where(
            and(
              eq(contacts.id, c.contactId),
              sql`${contacts.updatedAt} < ${c.at.toISOString()}::timestamptz`,
            ),
          );
      }
      await tx.delete(mergedRecords).where(inArray(mergedRecords.newId, ids));
      await tx.delete(conversations).where(inArray(conversations.id, ids));
    }
    return {
      empty: false,
      messages: rows.length,
      conversations: done ? ids.length : 0,
      sends: waiting.flatMap((m) =>
        m.clientMessageId ? [{ numberId, clientMessageId: m.clientMessageId }] : [],
      ),
    };
  });
}

/**
 * Deletes the row, with its credentials, groups and names (criteria 6, 8). `waiting`: WhatsApp may still be told;
 * `refilled`: a message that was being stored came in, so it is emptied again. `forget` clears what is outside the
 * database first: if it fails the row stays, and the next sweep does both.
 */
export async function finishNumberRemoval(
  db: Db,
  { workspaceId, numberId }: NumberToRemove,
  o: { waitMs?: number | undefined; forget?: () => Promise<void> } = {},
): Promise<{ state: 'gone' | 'waiting' | 'refilled'; told: boolean }> {
  return withTenant(db, { workspaceIds: [workspaceId] }, async (tx) => {
    const [n] = await tx
      .select({
        desiredState: waNumbers.desiredState,
        status: waNumbers.status,
        late: sql<boolean>`${waNumbers.removingAt} <= clock_timestamp() - ${`${o.waitMs ?? UNLINK_WAIT_MS} milliseconds`}::interval`,
      })
      .from(waNumbers)
      .where(and(eq(waNumbers.id, numberId), sql`${waNumbers.removingAt} is not null`))
      // whoever is storing something on it holds a key share
      .for('update');
    if (!n) return { state: 'gone', told: false };
    const told = n.desiredState !== 'logout' && n.status === 'logged_out';
    if (n.desiredState === 'logout' && !n.late) return { state: 'waiting', told };
    const [left] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.waNumberId, numberId))
      .limit(1);
    if (left) return { state: 'refilled', told };
    await o.forget?.();
    await tx.delete(waNumbers).where(eq(waNumbers.id, numberId));
    return { state: 'gone', told };
  });
}
