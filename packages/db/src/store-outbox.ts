import { and, eq, lt, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Tx } from './client.js';
import { InboxError } from './inbox.js';
import { dealSales, storeContacts, storeMessages } from './schema.js';

// What the outboxes to a store share (70-store-sale-link criteria 14-16, 72-store-contacts criterion 11,
// 78-store-messages criterion 8): a row that is its own message, tried until its newest version is settled.

/** Longer than one request to the store can take (70 criterion 16). */
export const LEASE_MS = 2 * 60_000;
/** After this long failing, a message waits for a person (70 criterion 14). */
export const SALE_GIVE_UP_MS = 3 * 24 * 60 * 60_000;

/** 1, 2, 4... up to 60 minutes. */
export const saleBackoffMs = (attempts: number) =>
  Math.min(60, 2 ** Math.max(0, Math.min(attempts, 10) - 1)) * 60_000;

export const later = (ms: number) => sql`clock_timestamp() + ${ms} * interval '1 millisecond'`;

/** The tables name their queue columns alike; only the key differs. */
export interface Outbox {
  table: typeof dealSales;
  key: typeof dealSales.dealId;
}
export const SALES: Outbox = { table: dealSales, key: dealSales.dealId };
export const CONTACTS: Outbox = {
  table: storeContacts as unknown as typeof dealSales,
  key: storeContacts.contactId as unknown as typeof dealSales.dealId,
};
export const MESSAGES: Outbox = {
  table: storeMessages as unknown as typeof dealSales,
  key: storeMessages.id as unknown as typeof dealSales.dealId,
};

export const unsettled = (t: Record<'version' | 'settledVersion', AnyPgColumn>) =>
  lt(t.settledVersion, t.version);
export const givesUp = (t: { failingSince: AnyPgColumn }): SQL =>
  sql`${t.failingSince} < clock_timestamp() - ${SALE_GIVE_UP_MS} * interval '1 millisecond'`;

export const TRY_NOW = {
  nextAt: sql`clock_timestamp()`,
  attempts: 0,
  failingSince: null,
  code: null,
  field: null,
} as const;

export type SaleFailure =
  /** The store will never take this version: it waits for a change (70 criterion 15). */
  { refused: true; code: string; field: string | null } | { refused: false; code: string };

/** An attempt that did not work (70 criteria 14, 15). A version that changed meanwhile is untouched. */
export async function failMessage(
  tx: Tx,
  { table, key }: Outbox,
  m: { id: string; version: number; messageId: string },
  f: SaleFailure,
): Promise<void> {
  const mine = and(
    eq(key, m.id),
    eq(table.version, m.version),
    eq(table.messageId, m.messageId),
    unsettled(table),
  );
  if (f.refused) {
    await tx
      .update(table)
      .set({
        settledVersion: m.version,
        attempts: 0,
        failingSince: null,
        code: f.code,
        field: f.field,
      })
      .where(mine);
    return;
  }
  const [r] = await tx.select({ attempts: table.attempts }).from(table).where(mine).for('update');
  if (!r) return;
  const attempts = r.attempts + 1;
  await tx
    .update(table)
    .set({
      attempts,
      code: f.code,
      field: null,
      failingSince: sql`coalesce(${table.failingSince}, clock_timestamp())`,
      nextAt: sql`case when ${givesUp(table)} then null else ${later(saleBackoffMs(attempts))} end`,
    })
    .where(eq(key, m.id));
}

/** One deadline for every lock: each gets what is left of it. */
export async function patience(tx: Tx, until: number): Promise<void> {
  const left = Math.ceil(until - Date.now());
  if (left <= 0) throw new InboxError(503, 'busy');
  await tx.execute(sql`select set_config('lock_timeout', ${`${left}ms`}, true)`);
}
