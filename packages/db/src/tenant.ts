import { sql } from 'drizzle-orm';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { Db, Tx } from './client.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TenantContext {
  agencyId: string;
  /** Companies the caller may see: a list, or '*' for every company of the agency (master). */
  companyIds: readonly string[] | '*';
}

/**
 * Runs `fn` in a transaction scoped to one agency and a set of its companies. The settings are
 * transaction-local, so they never leak to another request on the same pooled connection.
 * Row level security (AD-003) filters every tenant table by them.
 */
export async function withTenant<T>(
  db: Db,
  ctx: TenantContext,
  fn: (tx: Tx) => Promise<T>,
  options?: PgTransactionConfig,
): Promise<T> {
  if (!UUID.test(ctx.agencyId)) throw new Error('withTenant: agencyId must be a uuid');
  let companies = '*';
  if (ctx.companyIds !== '*') {
    for (const id of ctx.companyIds) {
      if (!UUID.test(id)) throw new Error('withTenant: companyIds must be uuids');
    }
    companies = ctx.companyIds.join(',');
  }
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.agency_id', ${ctx.agencyId}, true), set_config('app.company_ids', ${companies}, true)`,
    );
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
