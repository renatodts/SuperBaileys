import { createHash } from 'node:crypto';
import { and, desc, eq, gt, inArray, lt, or, type SQL, sql } from 'drizzle-orm';
import type { AiActor } from './ai.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import {
  contacts,
  dealSales,
  deals,
  messages,
  storeContacts,
  storeEvents,
  storeMessages,
  stores,
} from './schema.js';
import { requestOrdersCheck } from './store-check.js';
import { CONTACTS, MESSAGES, type Outbox, SALES, TRY_NOW, unsettled } from './store-outbox.js';
import { lockOwnStore, NO_HOLD, type StoreToRead } from './stores.js';

// What went to a store and came from it, for the page of events (73-store-check S2 and S3, AD-093). A
// row has ids, order numbers and codes: never a name, a phone, an amount, a link or a text of the
// store. What can be tried again is read from the outboxes at the moment it is shown.

export const EVENTS_PAGE = 50;
const KEPT_DAYS = 30;

export type StoreEventType =
  | 'sale.won'
  | 'sale.lost'
  | 'contact.changed'
  | 'contact.deleted'
  | 'order.changed'
  | 'message.refused'
  | 'sale.requested'
  | 'sale.loss_requested'
  | 'message.requested'
  | 'message.changed'
  | 'changes.refused'
  | 'orders.check';
export type StoreEventResult = 'done' | 'known' | 'refused' | 'failed';

export interface StoreEventInput {
  direction: 'out' | 'in';
  /** The message: every attempt of it writes the same row. */
  key: string;
  type: StoreEventType;
  result: StoreEventResult;
  recordId?: string | null | undefined;
  number?: number | null | undefined;
  version?: number | null | undefined;
  /** A code of ours, never a text of the store. */
  code?: string | null | undefined;
  /** The place of a problem as the store named it; kept only in the form of one. */
  field?: string | null | undefined;
  byCheck?: boolean | undefined;
  /** Said instead of counted. */
  count?: number | undefined;
}

export interface EventOf {
  agencyId: string;
  companyId: string;
  storeId: string;
}

/** `data.items.0.variantId`; anything else a store calls a field may be somebody's data. */
export const cleanField = (field: string | null | undefined) =>
  field && field.length <= 100 && /^[A-Za-z_]+(\.([A-Za-z_]+|\d{1,4}))*$/.test(field)
    ? field
    : null;

const again = {
  result: sql`excluded.result`,
  code: sql`excluded.code`,
  field: sql`excluded.field`,
  version: sql`coalesce(excluded.version, ${storeEvents.version})`,
  number: sql`coalesce(excluded.number, ${storeEvents.number})`,
  at: sql`excluded.at`,
};
/** What already ended well stays as it ended (criterion 11). */
const open = sql`${storeEvents.result} not in ('done', 'known')`;
const target = [storeEvents.storeId, storeEvents.direction, storeEvents.key];

/** Writes an attempt of a message, over the one before it. */
export async function writeEvent(tx: Tx, of: EventOf, e: StoreEventInput): Promise<void> {
  await tx
    .insert(storeEvents)
    .values({
      ...of,
      direction: e.direction,
      key: e.key,
      type: e.type,
      result: e.result,
      recordId: e.recordId ?? null,
      number: e.number ?? null,
      version: e.version ?? null,
      code: e.code ?? null,
      field: cleanField(e.field),
      byCheck: e.byCheck ?? false,
      count: e.count ?? 1,
    })
    .onConflictDoUpdate({
      target,
      set: { ...again, count: e.count ?? sql`${storeEvents.count} + 1` },
      setWhere: open,
    });
}

/** What the worker knows of a message it sent. */
export interface SentMessage {
  type: 'sale.won' | 'sale.lost' | 'contact.changed' | 'contact.deleted' | 'message.changed';
  recordId: string;
  version: number;
  messageId: string;
}

export type SentResult =
  | { ok: true; applied: boolean }
  | { ok: false; refused: true; code: string; field: string | null }
  | { ok: false; refused: false; code: string };

/** The answer to a message, in the transaction that settles it (criterion 12). */
export const noteSent = (tx: Tx, of: EventOf, m: SentMessage, r: SentResult): Promise<void> =>
  writeEvent(tx, of, {
    direction: 'out',
    key: m.messageId,
    type: m.type,
    recordId: m.recordId,
    version: m.version,
    ...(r.ok
      ? { result: r.applied ? 'done' : 'known' }
      : {
          result: r.refused ? 'refused' : 'failed',
          code: r.code,
          field: r.refused ? r.field : null,
        }),
  });

// ------------------------------------------------------------------ what the store sends

/** A message with a good signature (criterion 11): its own row, and the store was heard. */
export async function noteReceived(
  tx: Tx,
  of: EventOf,
  messageId: string,
  e: Omit<StoreEventInput, 'direction' | 'key' | 'type'> & { type?: StoreEventType | undefined },
): Promise<void> {
  await writeEvent(tx, of, {
    ...e,
    direction: 'in',
    // the store chose the id: what it is made of is not kept
    key: `message:${createHash('sha256').update(messageId).digest('hex')}`,
    type: e.type ?? 'order.changed',
  });
  if (e.result === 'done' || e.result === 'known') {
    await tx
      .update(stores)
      .set({ heardAt: sql`clock_timestamp()` })
      .where(eq(stores.id, of.storeId));
  }
}

/** Somebody who did not prove to be the store: one row for each reason and hour (criterion 11). */
export const noteStranger = (
  tx: Tx,
  of: EventOf,
  type: 'message.refused' | 'changes.refused',
  code: string,
): Promise<void> =>
  writeEvent(tx, of, {
    direction: 'in',
    key: `${type}:${code}:${new Date().toISOString().slice(0, 13)}`,
    type,
    result: 'refused',
    code,
  });

/** Deletes what is older than 30 days, of every tenant; how many went. */
export async function purgeStoreEvents(db: Db): Promise<number> {
  const [r] = await db.execute<{ n: number }>(sql`select purge_store_events() as n`);
  return r?.n ?? 0;
}

// ------------------------------------------------------------------ the page

type RecordKind = 'deal' | 'contact' | 'conversation';

export interface StoreEventView {
  id: string;
  at: string;
  direction: 'out' | 'in';
  type: StoreEventType;
  byCheck: boolean;
  /** `exists`: it can be opened. */
  record: { kind: RecordKind; id: string; exists: boolean } | null;
  number: number | null;
  version: number | null;
  result: StoreEventResult;
  code: string | null;
  field: string | null;
  count: number;
  /** What became of a message that failed; null for the others. */
  now: 'waiting' | 'given_up' | 'replaced' | 'off' | null;
  nextAt: string | null;
  canRetry: boolean;
}

export interface StoreEventPage {
  store: { id: string; name: string | null } | null;
  items: StoreEventView[];
  nextCursor: string | null;
}

type EventRow = typeof storeEvents.$inferSelect;
type StoreRow = typeof stores.$inferSelect;

function cursorOf(cursor: string): { at: string; id: string } {
  const m =
    /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?\+00)_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
  if (!m?.[1] || !m[2] || Number.isNaN(Date.parse(m[1].replace(' ', 'T').replace('+00', 'Z')))) {
    throw new InboxError(400, 'invalid_request');
  }
  return { at: m[1], id: m[2] };
}

const lastDays = gt(storeEvents.at, sql`clock_timestamp() - ${KEPT_DAYS} * interval '1 day'`);

/** `GET /store-events` (criterion 14). */
export async function listStoreEvents(
  tx: Tx,
  a: AiActor,
  companyId: string,
  q: { failed?: boolean; cursor?: string | undefined; limit?: number | undefined } = {},
): Promise<StoreEventPage> {
  const role = a.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
  const limit = Math.min(EVENTS_PAGE, Math.max(1, q.limit ?? EVENTS_PAGE));
  const from = q.cursor === undefined ? null : cursorOf(q.cursor);
  const [store] = await tx.select().from(stores).where(eq(stores.companyId, companyId));
  const rows = await tx
    .select({
      e: storeEvents,
      // the exact instant: a date of JavaScript drops the microseconds
      exact: sql<string>`to_char(${storeEvents.at} at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'`,
    })
    .from(storeEvents)
    .where(
      and(
        eq(storeEvents.companyId, companyId),
        lastDays,
        ...(q.failed ? [inArray(storeEvents.result, ['refused', 'failed'])] : []),
        ...(from
          ? [
              or(
                lt(storeEvents.at, sql`${from.at}::timestamptz`),
                and(eq(storeEvents.at, sql`${from.at}::timestamptz`), lt(storeEvents.id, from.id)),
              ),
            ]
          : []),
      ),
    )
    .orderBy(desc(storeEvents.at), desc(storeEvents.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page.at(-1) : undefined;
  return {
    store: store ? { id: store.id, name: store.storeName } : null,
    items: await toViews(
      tx,
      page.map((r) => r.e),
      store,
    ),
    nextCursor: last ? Buffer.from(`${last.exact}_${last.e.id}`).toString('base64url') : null,
  };
}

const BOXES = { deal: SALES, contact: CONTACTS, conversation: MESSAGES } as const;
/** What a row is about; a message the store asked for is opened in its conversation. */
const kindOf = (type: string): RecordKind | null =>
  type.startsWith('sale.')
    ? 'deal'
    : type.startsWith('contact.')
      ? 'contact'
      : type === 'message.requested' || type === 'message.changed'
        ? 'conversation'
        : null;

async function toViews(
  tx: Tx,
  rows: EventRow[],
  store: StoreRow | undefined,
): Promise<StoreEventView[]> {
  const idsOf = (kind: string) => [
    ...new Set(rows.flatMap((r) => (r.recordId && kindOf(r.type) === kind ? [r.recordId] : []))),
  ];
  /** Where each record is opened. */
  const here = new Map<string, string>();
  const waiting = new Map<string, { nextAt: Date | null }>();
  for (const [kind, table, box] of [
    ['deal', deals, SALES],
    ['contact', contacts, CONTACTS],
  ] as const) {
    const ids = idsOf(kind);
    if (ids.length === 0) continue;
    const found = await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids));
    for (const r of found) here.set(r.id, r.id);
    const due = await tx
      .select({ messageId: box.table.messageId, nextAt: box.table.nextAt })
      .from(box.table)
      .where(and(inArray(box.key, ids), stillWaits(box, store?.id)));
    for (const r of due) waiting.set(r.messageId, r);
  }
  const asked = idsOf('conversation');
  if (asked.length > 0) {
    const found = await tx
      .select({ id: storeMessages.id, conversationId: messages.conversationId })
      .from(storeMessages)
      .innerJoin(messages, eq(messages.id, storeMessages.chatMessageId))
      .where(inArray(storeMessages.id, asked));
    for (const r of found) here.set(r.id, r.conversationId);
    const due = await tx
      .select({ messageId: storeMessages.messageId, nextAt: storeMessages.nextAt })
      .from(storeMessages)
      .where(and(inArray(storeMessages.id, asked), stillWaits(MESSAGES, store?.id)));
    for (const r of due) waiting.set(r.messageId, r);
  }
  return rows.map((r) => {
    const kind = kindOf(r.type);
    const mine = store?.id === r.storeId;
    let state: Pick<StoreEventView, 'now' | 'nextAt' | 'canRetry'> = {
      now: null,
      nextAt: null,
      canRetry: false,
    };
    if (r.result === 'failed' && kind && r.direction === 'out')
      state = messageNow(waiting.get(r.key), store, kind);
    if (r.result === 'failed' && r.type === 'orders.check') {
      const current = mine && store.active && store.ordersRunId === r.key;
      state = {
        now: current ? 'waiting' : 'replaced',
        nextAt: current ? store.ordersDueAt.toISOString() : null,
        canRetry: current,
      };
    }
    return {
      id: r.id,
      at: r.at.toISOString(),
      direction: r.direction as 'out' | 'in',
      type: r.type as StoreEventType,
      byCheck: r.byCheck,
      record:
        r.recordId && kind
          ? { kind, id: here.get(r.recordId) ?? r.recordId, exists: here.has(r.recordId) }
          : null,
      number: r.number,
      version: r.version,
      result: r.result as StoreEventResult,
      code: r.code,
      field: r.field,
      count: r.count,
      ...state,
    };
  });
}

/** A version of the store as it is now that nobody settled: a newer one has another message id. */
const stillWaits = (box: Outbox, storeId: string | undefined): SQL | undefined =>
  and(
    storeId ? eq(box.table.storeId, storeId) : sql`false`,
    unsettled(box.table),
    sql`${box.table.startedAt} >= (select s.site_since from stores s where s.id = ${box.table.storeId})`,
  );

/** Whether messages of this kind go to the store now. */
const tells = (s: StoreRow, kind: RecordKind) =>
  s.active && (kind === 'conversation' ? s.tellMessagesSince !== null : s.sending);

function messageNow(
  m: { nextAt: Date | null } | undefined,
  store: StoreRow | undefined,
  kind: RecordKind,
): Pick<StoreEventView, 'now' | 'nextAt' | 'canRetry'> {
  if (!m || !store) return { now: 'replaced', nextAt: null, canRetry: false };
  if (!tells(store, kind)) return { now: 'off', nextAt: null, canRetry: false };
  if (m.nextAt === null) return { now: 'given_up', nextAt: null, canRetry: true };
  const waits = [m.nextAt, store.holdUntil, kind === 'contact' ? store.contactsHoldUntil : null];
  const next = Math.max(...waits.map((d) => d?.getTime() ?? 0));
  return { now: 'waiting', nextAt: new Date(next).toISOString(), canRetry: true };
}

/**
 * "Try again" of one event (criterion 15): the message is due now, and nobody waits for the store any
 * more. `check` when it was one: another worker looks at it.
 */
export async function retryStoreEvent(
  tx: Tx,
  a: AiActor,
  id: string,
): Promise<EventOf & { check: boolean }> {
  const [e] = await tx
    .select()
    .from(storeEvents)
    .where(and(eq(storeEvents.id, id), lastDays));
  const role = e && a.roleIn(e.companyId);
  if (!e || !role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
  const cannot = () => new InboxError(409, 'cannot_retry');
  const kind = e.direction === 'out' ? kindOf(e.type) : null;
  const isCheck = e.type === 'orders.check';
  if (e.result !== 'failed' || !(kind || isCheck)) throw cannot();
  const [here] = await tx.select().from(stores).where(eq(stores.id, e.storeId));
  if (!here) throw cannot();
  const of = { agencyId: e.agencyId, companyId: e.companyId, storeId: e.storeId };
  if (isCheck) {
    if (here.active && here.ordersRunId !== e.key) throw cannot();
    await requestOrdersCheck(tx, a, e.storeId);
    return { ...of, check: true };
  }
  const s = await lockOwnStore(tx, a, e.storeId);
  if (!kind || !tells(s, kind)) throw new InboxError(409, 'store_off');
  const box = BOXES[kind];
  const due = await tx
    .update(box.table)
    .set(TRY_NOW)
    .where(
      and(eq(box.key, e.recordId ?? ''), eq(box.table.messageId, e.key), stillWaits(box, s.id)),
    )
    .returning({ id: box.key });
  if (due.length === 0) throw cannot();
  await tx.update(stores).set(NO_HOLD).where(eq(stores.id, s.id));
  return { ...of, check: false };
}

// ------------------------------------------------------------------ the whole store waits

/**
 * Messages that were due and stay because the store failed: nobody tried each of them, and each has to
 * say why it did not go (criterion 9). The caller holds the store.
 */
export async function noteWaiting(
  tx: Tx,
  store: Pick<StoreToRead, 'id'>,
  code: string,
  which: 'sales' | 'contacts' | 'messages',
): Promise<void> {
  const [table, id, type, may] =
    which === 'sales'
      ? [
          dealSales,
          sql`t.deal_id`,
          sql`case when t.won then 'sale.won' else 'sale.lost' end`,
          sql`(t.won or t.tried_at is not null)`,
        ]
      : which === 'messages'
        ? [
            storeMessages,
            sql`t.id`,
            sql`'message.changed'`,
            sql`t.started_at >= s.tell_messages_since`,
          ]
        : [
            storeContacts,
            sql`t.contact_id`,
            sql`case when t.deleted then 'contact.deleted' else 'contact.changed' end`,
            sql`(t.tried_at is not null
            or (not t.deleted and store_contact_fits(t.contact_id, t.store_id)))`,
          ];
  await tx.execute(sql`
    insert into store_events as e
      (agency_id, company_id, store_id, direction, key, type, record_id, version, result, code)
    select t.agency_id, t.company_id, t.store_id, 'out', t.message_id::text, ${type}, ${id}, t.version,
      'failed', ${code}
    from ${table} t join stores s on s.id = t.store_id
    where t.store_id = ${store.id}::uuid and t.settled_version < t.version
      and t.next_at <= clock_timestamp() and t.started_at >= s.site_since and ${may}
    order by ${id}
    on conflict (store_id, direction, key) do update set
      result = excluded.result, code = excluded.code, field = null, count = e.count + 1,
      at = excluded.at
    where e.result not in ('done', 'known')`);
}
