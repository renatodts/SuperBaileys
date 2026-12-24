import {
  type Db,
  emptyNumber,
  finishNumberRemoval,
  type NumberToRemove,
  numbersToRemove,
  REMOVAL_BUDGET_MS,
} from '@superbaileys/db';
import { forgetNumber, publishRealtime, removeSends, takeWaitingSends } from '@superbaileys/shared';
import type { Redis } from 'ioredis';

// Numbers somebody removed (125-remove-number, AD-146): what was said on them, then the row. Each sweep goes on from
// where the last one stopped. Logs ids and counts only.

export interface NumberRemovalDone {
  messages: number;
  conversations: number;
  /** The row is deleted. */
  gone: boolean;
  /** The gateway ended the session; without it the device may still be on the phone. */
  told: boolean;
}

export interface NumberRemovalOptions {
  redis: Redis;
  prefix?: string | undefined;
  /** One number's share of a sweep. */
  budgetMs?: number | undefined;
  /** How long the row waits for the gateway. */
  waitMs?: number | undefined;
  onError?: ((workspaceId: string, err: unknown) => void) | undefined;
  onRemoval?: ((of: NumberToRemove, done: NumberRemovalDone) => void) | undefined;
}

async function removeOne(
  db: Db,
  of: NumberToRemove,
  o: NumberRemovalOptions,
): Promise<NumberRemovalDone> {
  const { workspaceId, numberId } = of;
  const queues = { prefix: o.prefix };
  const until = Date.now() + (o.budgetMs ?? REMOVAL_BUDGET_MS);
  const done: NumberRemovalDone = { messages: 0, conversations: 0, gone: false, told: false };
  const unsent = await takeWaitingSends(o.redis, numberId, queues);
  let over = false;
  while (!over) {
    const batch = await emptyNumber(db, of, { unsent });
    done.messages += batch.messages;
    done.conversations += batch.conversations;
    await removeSends(o.redis, batch.sends, queues);
    if (batch.empty) {
      const { state, told } = await finishNumberRemoval(db, of, { waitMs: o.waitMs });
      done.gone = state === 'gone';
      done.told = told;
      if (state !== 'refilled') break;
    }
    over = Date.now() >= until;
  }
  if (done.conversations > 0) await publishRealtime(o.redis, { workspaceId, kind: 'conversation' });
  if (done.gone) {
    await forgetNumber(o.redis, numberId, queues);
    await publishRealtime(o.redis, { workspaceId, kind: 'number', numberId });
  }
  return done;
}

/** One pass over every number being removed. Returns how many failed: the next pass tries them again. */
export async function removeNumbers(db: Db, o: NumberRemovalOptions): Promise<number> {
  let failed = 0;
  for (const of of await numbersToRemove(db)) {
    try {
      const done = await removeOne(db, of, o);
      if (done.messages || done.conversations || done.gone) o.onRemoval?.(of, done);
    } catch (err) {
      failed += 1;
      o.onError?.(of.workspaceId, err);
    }
  }
  return failed;
}
