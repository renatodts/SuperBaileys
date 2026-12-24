import { setTimeout as wait } from 'node:timers/promises';
import type { Logger } from '@superbaileys/config';
import type { SearchIndexResult } from '@superbaileys/db';

const MINUTE = 60_000;
/** Between one try and the next; the last one repeats (125-inbox-search criterion 23). */
export const SEARCH_INDEX_PAUSES_MS = [MINUTE, 5 * MINUTE, 15 * MINUTE, 60 * MINUTE];

/**
 * Builds the index of the search in the background, while the api answers. A failure, or another process
 * that is building it, is tried again until the index is there.
 */
export async function keepSearchIndex(
  build: () => Promise<SearchIndexResult>,
  logger: Pick<Logger, 'info' | 'warn'>,
  signal: AbortSignal,
  pauses: readonly number[] = SEARCH_INDEX_PAUSES_MS,
): Promise<void> {
  for (let i = 0; !signal.aborted; i++) {
    try {
      const result = await build();
      if (result === 'built') logger.info('search index built');
      if (result !== 'busy') return;
    } catch (err) {
      logger.warn({ code: (err as { code?: string }).code ?? 'unknown' }, 'search index failed');
    }
    await wait(pauses[Math.min(i, pauses.length - 1)], undefined, { signal, ref: false }).catch(
      () => undefined,
    );
  }
}
