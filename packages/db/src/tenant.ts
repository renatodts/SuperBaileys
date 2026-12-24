import { sql } from 'drizzle-orm';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { Db, Tx } from './client.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TenantContext {
  /** The workspaces the caller may see and change; with none, no row of any. */
  workspaceIds: readonly string[];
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
  for (const id of ctx.workspaceIds) {
    if (!UUID.test(id)) throw new Error('withTenant: workspaceIds must be uuids');
  }
  const ids = ctx.workspaceIds.join(',');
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
