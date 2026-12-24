import { eq, sql } from 'drizzle-orm';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { Db, Tx } from './client.js';
import { companies } from './schema.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TenantContext {
  /** The workspaces the caller may see and change; with none, no row of any. */
  companyIds: readonly string[];
}

/**
 * Runs `fn` in a transaction scoped to a set of workspaces. The setting is transaction-local, so it
 * never leaks to another request on the same pooled connection. Row level security (AD-003) filters
 * every tenant table by it. `app.agency_id` and `app.company_ids` are v0.1.0's, and stay unset here.
 */
export async function withTenant<T>(
  db: Db,
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
  options?: PgTransactionConfig,
): Promise<T> {
  for (const id of ctx.companyIds) {
    if (!UUID.test(id)) throw new Error('withTenant: companyIds must be uuids');
  }
  const ids = ctx.companyIds.join(',');
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_ids', ${ids}, true)`);
    return fn(tx);
  }, options);
}

/**
 * Instance-level work (super-admin, bootstrap) on the owner connection, which is not subject to
 * row level security. Never pass a runtime (`DATABASE_URL`) handle here.
 */
export function withSystem<T>(ownerDb: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return ownerDb.transaction(fn);
}

/** The organization a company came from. Its rows still carry it, for v0.1.0 (118-workspaces-only). */
export async function agencyOfCompany(tx: Tx, companyId: string): Promise<string> {
  const [c] = await tx
    .select({ agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!c) throw new Error('no such company in the scope');
  return c.agencyId;
}
