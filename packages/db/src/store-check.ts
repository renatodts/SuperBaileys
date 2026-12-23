import { randomUUID } from 'node:crypto';
import type { ListedOrder } from '@superbaileys/store/contract';
import { and, eq, lte, sql } from 'drizzle-orm';
import type { AiActor } from './ai.js';
import type { Db, Tx } from './client.js';
import type { StoreRef } from './deal-sales.js';
import { InboxError } from './inbox.js';
import type { PersonKeys } from './person-keys.js';
import { stores } from './schema.js';
import { type EventOf, writeEvent } from './store-events.js';
import { type OrderChanged, receiveOrder } from './store-orders.js';
import { later, saleBackoffMs } from './store-outbox.js';
import { lockOwnStore, type StoreToRead, toRead } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// The daily check of a store's orders (73-store-check S1, AD-093): which store is due, the point where
// its reading goes on from, and how it ends. The worker reads the store; an order found is kept by the
// rules of a message (`receiveOrder`), and the point moves only after every order of its page.

/** Longer than one turn of the worker and the page it ends with. */
const LEASE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** A point only goes forward: what it cannot see is found by a reading from the beginning. */
const FULL_EVERY_DAYS = 7;
/** A reading that lasts longer than this does not end (criterion 7). */
const RUN_MAX_MS = 6 * 60 * 60_000;

/** Another address: nothing read of the old one says anything of this one. */
export const NEW_ADDRESS = {
  ordersPoint: null,
  ordersFullAt: null,
  ordersRunId: null,
  ordersRunFound: 0,
  ordersRunFull: false,
  ordersCheckedAt: null,
  ordersFound: 0,
} as const;
/** The connection changed: a wait of the old one ends. */
export const CHECK_NOW = {
  ordersDueAt: sql`clock_timestamp()`,
  ordersAttempts: 0,
  ordersRunSince: null,
  ordersCode: null,
} as const;

/** Stores to check now, over every tenant; ids only. */
export async function storesToCheck(db: Db): Promise<StoreRef[]> {
  const rows = await db.execute<{ agency_id: string; company_id: string; store_id: string }>(
    sql`select agency_id, company_id, store_id from stores_to_check()`,
  );
  return [...rows].map((r) => ({
    agencyId: r.agency_id,
    companyId: r.company_id,
    storeId: r.store_id,
  }));
}

/** One turn of a check. */
export interface OrdersCheck extends EventOf {
  store: StoreToRead;
  runId: string;
  /** Where the next page begins; it moves with every page. */
  point: string | null;
  /** It has been reading for too long to ever end. */
  endless: boolean;
}

/** Takes a store for one turn (criteria 3, 3a); null when it is off, not due, or somebody has it. */
export async function claimCheck(
  tx: Tx,
  cipher: AuthCipher,
  storeId: string,
): Promise<OrdersCheck | null> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(
      and(
        eq(stores.id, storeId),
        eq(stores.active, true),
        lte(stores.ordersDueAt, sql`clock_timestamp()`),
      ),
    )
    .for('no key update', { skipLocked: true });
  if (!s) return null;
  const fresh = s.ordersRunId === null;
  const fullDue =
    s.ordersFullAt === null || s.ordersFullAt.getTime() < Date.now() - FULL_EVERY_DAYS * DAY_MS;
  const runId = s.ordersRunId ?? randomUUID();
  const point = fresh && fullDue ? null : s.ordersPoint;
  await tx
    .update(stores)
    .set({
      ordersDueAt: later(LEASE_MS),
      ordersRunId: runId,
      ordersRunSince: s.ordersRunSince ?? sql`clock_timestamp()`,
      ordersPoint: point,
      ...(fresh ? { ordersRunFound: 0, ordersRunFull: point === null } : {}),
    })
    .where(eq(stores.id, s.id));
  return {
    agencyId: s.agencyId,
    companyId: s.companyId,
    storeId: s.id,
    store: toRead(cipher, s),
    runId,
    point,
    endless: s.ordersRunSince !== null && s.ordersRunSince.getTime() < Date.now() - RUN_MAX_MS,
  };
}

/** The store is still the one that was read, and this turn is still the one that has it. */
const mine = (c: OrdersCheck) =>
  and(
    eq(stores.id, c.storeId),
    eq(stores.revision, c.store.revision),
    eq(stores.active, true),
    eq(stores.ordersRunId, c.runId),
    sql`${stores.ordersPoint} is not distinct from ${c.point}::text`,
  );

/**
 * Keeps one order of a page, with its event (criteria 2, 5); null when it changed nothing. It throws,
 * and the check stops before this page's point, when the order cannot be kept now.
 */
export async function keepListed(
  tx: Tx,
  c: OrdersCheck,
  listed: ListedOrder,
  test: boolean,
  personKeys?: PersonKeys,
): Promise<OrderChanged | null> {
  const refuse = (number: number | null, code: string, field?: string) =>
    writeEvent(tx, c, {
      direction: 'in',
      key: `listed:${number ?? c.runId}:${code}`,
      type: 'order.changed',
      result: 'refused',
      number,
      code,
      field,
      byCheck: true,
    });
  if (!listed.ok) {
    await refuse(listed.number, 'invalid_order', listed.field);
    return null;
  }
  const { order } = listed;
  if (order.test !== test) {
    await refuse(order.number, 'wrong_environment');
    return null;
  }
  const { id, revision } = c.store;
  const ch = await receiveOrder(
    tx,
    { id, revision, active: true, receiveSecret: null, panelHeard: null },
    order,
    {
      byCheck: true,
      personKeys,
    },
  );
  if (ch) {
    await writeEvent(tx, c, {
      direction: 'in',
      key: `listed:${new URL(c.store.baseUrl).origin}:${order.number}:${order.version}`,
      type: 'order.changed',
      result: 'done',
      number: order.number,
      version: order.version,
      byCheck: true,
    });
  }
  return ch;
}

/** The page is kept: the next one begins at `next`. False when this turn is over (criteria 3, 4). */
export async function savePage(
  tx: Tx,
  c: OrdersCheck,
  next: string | null,
  found: number,
): Promise<boolean> {
  const rows = await tx
    .update(stores)
    .set({
      ordersPoint: next,
      ordersRunFound: sql`${stores.ordersRunFound} + ${found}`,
      ordersDueAt: later(LEASE_MS),
    })
    .where(mine(c))
    .returning({ id: stores.id });
  if (rows.length === 0) return false;
  c.point = next;
  return true;
}

/** The store does not know this point: from the beginning, in the same check (criterion 6). */
export async function startOver(tx: Tx, c: OrdersCheck): Promise<boolean> {
  const rows = await tx
    .update(stores)
    .set({ ordersPoint: null, ordersRunFull: true })
    .where(mine(c))
    .returning({ id: stores.id });
  if (rows.length === 0) return false;
  c.point = null;
  return true;
}

const noteCheck = (tx: Tx, c: OrdersCheck, found: number, code: string | null) =>
  writeEvent(tx, c, {
    direction: 'out',
    key: c.runId,
    type: 'orders.check',
    result: code ? 'failed' : 'done',
    code,
    count: found,
  });

/** Nothing more to read: the next check is in a day. */
export async function endCheck(tx: Tx, c: OrdersCheck): Promise<number | null> {
  const [r] = await tx
    .update(stores)
    .set({
      ordersDueAt: later(DAY_MS),
      ordersAttempts: 0,
      ordersCode: null,
      ordersCheckedAt: sql`clock_timestamp()`,
      ordersFound: sql`${stores.ordersRunFound}`,
      ordersFullAt: sql`case when ${stores.ordersRunFull} then clock_timestamp() else ${stores.ordersFullAt} end`,
      ordersRunId: null,
      ordersRunSince: null,
      ordersRunFound: 0,
      ordersRunFull: false,
    })
    .where(mine(c))
    .returning({ found: stores.ordersFound });
  if (!r) return null;
  await noteCheck(tx, c, r.found, null);
  return r.found;
}

/** The turn is over and the reading is not: the next sweep goes on (criterion 7). */
export async function pauseCheck(tx: Tx, c: OrdersCheck): Promise<void> {
  await tx.update(stores).set({ ordersDueAt: sql`clock_timestamp()` }).where(mine(c));
}

/** It is tried again later, from the same point, as the same check (criterion 6). */
export async function failCheck(tx: Tx, c: OrdersCheck, code: string): Promise<void> {
  const [s] = await tx.select().from(stores).where(mine(c)).for('no key update');
  if (!s) return;
  const attempts = s.ordersAttempts + 1;
  await tx
    .update(stores)
    .set({
      ordersAttempts: attempts,
      ordersCode: code,
      ordersDueAt: later(saleBackoffMs(attempts)),
      ordersRunSince: null,
    })
    .where(eq(stores.id, s.id));
  await noteCheck(tx, c, s.ordersRunFound, code);
}

/** "Check now" (criterion 8). One that is running goes on. */
export async function requestOrdersCheck(tx: Tx, a: AiActor, storeId: string): Promise<StoreRef> {
  const s = await lockOwnStore(tx, a, storeId);
  if (!s.active) throw new InboxError(409, 'store_off');
  if (s.ordersRunSince === null || s.ordersDueAt.getTime() <= Date.now()) {
    await tx
      .update(stores)
      .set({ ordersDueAt: sql`clock_timestamp()`, ordersAttempts: 0 })
      .where(eq(stores.id, s.id));
  }
  return { agencyId: s.agencyId, companyId: s.companyId, storeId: s.id };
}

/** What the card "Orders" says of the check. */
export interface CheckStatus {
  /** The last one that ended well. */
  at: string | null;
  found: number;
  running: boolean;
  /** Why the last try failed, and when it is made again. */
  code: string | null;
  nextAt: string | null;
}

export async function checkStatus(tx: Tx, storeId: string): Promise<CheckStatus | null> {
  const [s] = await tx.select().from(stores).where(eq(stores.id, storeId));
  if (!s) return null;
  return {
    at: s.ordersCheckedAt?.toISOString() ?? null,
    found: s.ordersFound,
    // due and not taken yet counts too: "Check now" answers at once
    running: s.active && (s.ordersRunSince !== null || s.ordersDueAt.getTime() <= Date.now()),
    code: s.ordersCode,
    nextAt: s.active ? s.ordersDueAt.toISOString() : null,
  };
}
