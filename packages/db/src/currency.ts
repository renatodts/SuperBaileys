import { type Currency, isCurrency } from '@superbaileys/bot-engine';
import { count, eq, sql } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { instanceSettings, stores } from './schema.js';

// The currency of the installation (103-platform-currency, AD-121). Stored amounts are numbers in
// hundredths with no currency of their own: a change converts nothing.

/** What the stores' contract speaks (AD-088). */
const STORE_CURRENCY: Currency = 'BRL';

const CURRENCY_LOCK = 7302118005;

export async function getCurrency(db: Db | Tx): Promise<Currency> {
  const [row] = await db
    .select({ currency: instanceSettings.currency })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, 1));
  return isCurrency(row?.currency) ? row.currency : 'BRL';
}

/** Stores turned on in the whole installation. Owner connection: a tenant sees only its own. */
export async function storesOn(tx: Tx): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(stores).where(eq(stores.active, true));
  return r?.n ?? 0;
}

/** Owner connection. 409 `currency_store` while a store is on (criterion 5). */
export async function setCurrency(tx: Tx, actor: AuditActor, currency: Currency): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${CURRENCY_LOCK})`);
  const from = await getCurrency(tx);
  if (from === currency) return;
  if (currency !== STORE_CURRENCY && (await storesOn(tx)) > 0) {
    throw new InboxError(409, 'currency_store');
  }
  await tx
    .insert(instanceSettings)
    .values({ id: 1, currency })
    .onConflictDoUpdate({ target: instanceSettings.id, set: { currency, updatedAt: new Date() } });
  await audit(tx, actor, {
    agencyId: null,
    action: 'instance.currency_changed',
    targetType: 'instance',
    detail: { from, to: currency },
  });
}

/** Before a store is turned on, and before any row lock: a change of currency waits for it. */
export async function assertStoreCurrency(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${CURRENCY_LOCK})`);
  if ((await getCurrency(tx)) !== STORE_CURRENCY) throw new InboxError(409, 'store_needs_brl');
}
