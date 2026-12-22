import type { StoreChange } from '@superbaileys/store/contract';
import { and, asc, eq, getTableColumns, gt, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { buyerMarked, saleEvent } from './deal-sales.js';
import { InboxError } from './inbox.js';
import { contacts, dealSales, storeContacts, stores } from './schema.js';
import { contactEvent, contactView, mayLeave, ofPresentStore, shapeNow } from './store-contacts.js';
import { type TenantContext, withTenant } from './tenant.js';

// What changed in contacts and sales, for the store to read again (72-store-contacts S4, AD-092). A row
// gets its position from the reader, under the store's lock, once it is saved: the reading never skips
// one whose transaction was still open. A new version loses its position and is read again.

/** Entries of one answer: contract. */
export const FEED_PAGE = 100;
/** Rows of each kind that one reading gives a position to. */
const POSITIONS = 500;
/** A point ahead of ours by no more than this is ours, from before a backup was restored. */
const RESTORED_AHEAD = 1_000_000;
/** Above any version told before the backup. */
const RESTORED_VERSIONS = 100_000;

export interface FeedPage {
  changes: StoreChange[];
  /** Given back in `after`, whatever it is: also when there is nothing yet. */
  next: string;
}

/** The point the store gave back; no point is the beginning. */
function pointOf(after: string | undefined): number {
  if (after === undefined || after === '') return 0;
  if (!/^\d{1,15}$/.test(after)) throw new InboxError(400, 'invalid_after');
  return Number(after);
}

/** Everything of the store again, above a point it already has (criterion 15). */
async function listAgain(tx: Tx, storeId: string, position: number): Promise<void> {
  await tx.update(stores).set({ feedPosition: position }).where(eq(stores.id, storeId));
  await tx.update(dealSales).set({ feedPosition: null }).where(eq(dealSales.storeId, storeId));
  await tx
    .update(storeContacts)
    .set({
      version: sql`${storeContacts.version} + ${RESTORED_VERSIONS}::int`,
      messageId: sql`gen_random_uuid()`,
    })
    .where(eq(storeContacts.storeId, storeId));
}

/** Gives a position to what changed since the last reading, oldest change first (criterion 14). */
async function position(tx: Tx, s: typeof stores.$inferSelect): Promise<void> {
  // it leaves inside the sale even when it no longer fits by itself
  const inSale = sql`exists (
    select 1 from deals d join deal_sales r on r.deal_id = d.id
    where d.contact_id = ${storeContacts.contactId} and r.store_id = ${s.id}::uuid
      and r.won and r.feed_position is null and r.started_at >= ${s.siteSince.toISOString()}::timestamptz)`;
  const found = await tx
    .select({
      id: storeContacts.contactId,
      at: storeContacts.changedAt,
      deleted: storeContacts.deleted,
    })
    .from(storeContacts)
    .where(
      and(
        eq(storeContacts.storeId, s.id),
        sql`${storeContacts.feedPosition} is null`,
        ofPresentStore,
        sql`(${mayLeave} or ${inSale})`,
      ),
    )
    .orderBy(asc(storeContacts.changedAt), asc(storeContacts.contactId))
    .limit(POSITIONS)
    .for('update', { skipLocked: true });
  // one being changed right now may be changed by somebody who did not see its row: it comes later
  const quiet = new Set(
    found.length === 0
      ? []
      : (
          await tx
            .select({ id: contacts.id })
            .from(contacts)
            .where(sql`${contacts.id} = any(${idList(found.filter((c) => !c.deleted))}::uuid[])`)
            .for('share', { skipLocked: true })
        ).map((c) => c.id),
  );
  const people = found.filter((c) => c.deleted || quiet.has(c.id));
  if (people.length > 0) {
    await tx.execute(sql`
      update store_contacts t set tried_at = coalesce(t.tried_at, clock_timestamp()),
        shape = coalesce(${shapeNow(s.emailField)}, t.shape)
      where t.contact_id = any(${idList(people)}::uuid[])`);
  }
  // after the contacts: a sale goes only with a contact that is marked as known (criterion 10a)
  const sales = await tx
    .select({ id: dealSales.dealId, at: dealSales.changedAt })
    .from(dealSales)
    .where(
      and(
        eq(dealSales.storeId, s.id),
        sql`${dealSales.feedPosition} is null`,
        sql`${dealSales.startedAt} >= ${s.siteSince.toISOString()}::timestamptz`,
        sql`(${dealSales.won} or ${dealSales.triedAt} is not null)`,
        buyerMarked,
      ),
    )
    .orderBy(asc(dealSales.changedAt), asc(dealSales.dealId))
    .limit(POSITIONS)
    .for('update', { skipLocked: true });
  const all = [...people, ...sales].sort((a, b) => +a.at - +b.at || (a.id < b.id ? -1 : 1));
  if (all.length === 0) return;
  const given = sql`unnest(${idList(all)}::uuid[]) with ordinality as g(id, n)`;
  await tx.execute(sql`
    update store_contacts t set feed_position = ${s.feedPosition}::bigint + g.n
    from ${given} where t.contact_id = g.id`);
  await tx.execute(sql`
    update deal_sales t set feed_position = ${s.feedPosition}::bigint + g.n,
      tried_at = coalesce(t.tried_at, clock_timestamp())
    from ${given} where t.deal_id = g.id`);
  await tx
    .update(stores)
    .set({ feedPosition: s.feedPosition + all.length })
    .where(eq(stores.id, s.id));
}

/** An array of ids as one parameter. */
const idList = (rows: { id: string }[]) => `{${rows.map((r) => r.id).join(',')}}`;

/** Up to a page of entries after a point, each as its record is at this one moment. */
async function pageAfter(tx: Tx, storeId: string, after: number): Promise<FeedPage> {
  const [s] = await tx.select().from(stores).where(eq(stores.id, storeId));
  if (!s?.active || !s.sending) return { changes: [], next: String(after) };
  const people = await tx
    .select({
      ...getTableColumns(storeContacts),
      view: contactView(s.emailField),
      here: contacts.id,
    })
    .from(storeContacts)
    .leftJoin(contacts, eq(contacts.id, storeContacts.contactId))
    .where(
      and(
        eq(storeContacts.storeId, s.id),
        isNotNull(storeContacts.feedPosition),
        gt(storeContacts.feedPosition, after),
        ofPresentStore,
      ),
    )
    .orderBy(asc(storeContacts.feedPosition))
    .limit(FEED_PAGE);
  const sales = await tx
    .select()
    .from(dealSales)
    .where(
      and(
        eq(dealSales.storeId, s.id),
        isNotNull(dealSales.feedPosition),
        gt(dealSales.feedPosition, after),
        sql`${dealSales.startedAt} >= ${s.siteSince.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(dealSales.feedPosition))
    .limit(FEED_PAGE);
  const page = [
    ...people.map((r) => ({
      at: r.feedPosition ?? 0,
      when: r.changedAt,
      event: async () => contactEvent(r, r.here ? r.view : null),
    })),
    ...sales.map((r) => ({
      at: r.feedPosition ?? 0,
      when: r.changedAt,
      event: () => saleEvent(tx, r, s.emailField),
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .slice(0, FEED_PAGE);
  const changes: StoreChange[] = [];
  for (const e of page) changes.push({ ...(await e.event()), timestamp: e.when.toISOString() });
  return { changes, next: String(page.at(-1)?.at ?? after) };
}

/**
 * One reading of the store (criteria 13-18). Listing settles nothing: the message of each record still
 * goes, because only its answer brings a sale its link.
 */
export async function readChanges(
  db: Db,
  ctx: TenantContext,
  storeId: string,
  given: string | undefined,
): Promise<FeedPage> {
  const after = pointOf(given);
  const open = await withTenant(db, ctx, async (tx) => {
    const [s] = await tx.select().from(stores).where(eq(stores.id, storeId)).for('no key update');
    if (!s) return false;
    await tx.update(stores).set({ feedReadAt: sql`clock_timestamp()` }).where(eq(stores.id, s.id));
    if (!s.active || !s.sending) return false;
    if (after > s.feedPosition) {
      if (after > s.feedPosition + RESTORED_AHEAD) throw new InboxError(400, 'invalid_after');
      await listAgain(tx, s.id, after);
      s.feedPosition = after;
    }
    await position(tx, s);
    return true;
  });
  if (!open) return { changes: [], next: String(after) };
  // one moment for the whole page: a version always goes with its own data
  return withTenant(db, ctx, (tx) => pageAfter(tx, storeId, after), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}
