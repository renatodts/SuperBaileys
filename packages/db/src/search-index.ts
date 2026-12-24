import postgres from 'postgres';
import { SEARCH_PATH } from './client.js';

/** Arbitrary constant: one process at a time builds the index. */
const SEARCH_INDEX_LOCK_KEY = 7_302_118_004;
export const SEARCH_INDEX = 'messages_search_idx';

export type SearchIndexResult =
  | 'built'
  | 'ready'
  /** Another process is building it. */
  | 'busy';

/**
 * Builds the index of the search of messages (125-inbox-search criterion 23, AD-146). It is not in a
 * migration because `runMigrations` holds every table locked, and a million messages take half a minute:
 * here reads and writes go on. What a stopped build left behind is thrown away first.
 */
export async function ensureSearchIndex(ownerUrl: string): Promise<SearchIndexResult> {
  const sql = postgres(ownerUrl, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: SEARCH_PATH },
  });
  try {
    const [lock] = await sql`select pg_try_advisory_lock(${SEARCH_INDEX_LOCK_KEY}) as mine`;
    if (!lock?.mine) return 'busy';
    const [index] = await sql`
      select indisvalid as valid from pg_index
      where indexrelid = to_regclass(${`public.${SEARCH_INDEX}`})`;
    if (index?.valid) return 'ready';
    if (index) await sql.unsafe(`DROP INDEX CONCURRENTLY public.${SEARCH_INDEX}`);
    await sql.unsafe(`CREATE INDEX CONCURRENTLY ${SEARCH_INDEX} ON public.messages
      USING gin (public.message_search(workspace_id, text, payload))
      WHERE deleted_at IS NULL AND kind <> 'event'`);
    return 'built';
  } finally {
    // the lock goes with the connection
    await sql.end({ timeout: 5 });
  }
}
