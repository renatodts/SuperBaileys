import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Every connection of this version reads `public` alone. Postgres looks first in a schema named after
 * the role, and there an update keeps the names of the version before (118-workspaces-only).
 */
export const SEARCH_PATH = 'public';

export interface DbHandle {
  db: Db;
  sql: postgres.Sql;
  close: () => Promise<void>;
}

export function createDb(url: string, options: { max?: number } = {}): DbHandle {
  const sql = postgres(url, {
    max: options.max ?? 10,
    onnotice: () => {},
    connection: { search_path: SEARCH_PATH },
  });
  const db = drizzle(sql, { schema });
  return { db, sql, close: () => sql.end({ timeout: 5 }) };
}

/**
 * Waits for the database to accept this connection: on a first boot the api may not have
 * created `superbaileys_app` yet (03-inbox criterion 40). Retries 1, 2, 4, 8, 15, 15 ... s
 * for up to `maxMs`, then throws the last error.
 */
export async function waitForDatabase(
  sql: postgres.Sql,
  options: {
    maxMs?: number;
    onRetry?: (err: unknown, delayMs: number) => void;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<void> {
  const maxMs = options.maxMs ?? 120_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let waited = 0;
  let delay = 1_000;
  for (;;) {
    try {
      await sql`select 1`;
      return;
    } catch (err) {
      if (waited + delay > maxMs) throw err;
      options.onRetry?.(err, delay);
      await sleep(delay);
      waited += delay;
      delay = Math.min(delay * 2, 15_000);
    }
  }
}
