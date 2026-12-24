import { type Db, refreshSimilarTags, workspacesWithTags } from '@superbaileys/db';
import { scheduleTagSimilar, TAG_SIMILAR_QUEUE, tagSimilarSchema } from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { RealtimeSink } from './wa.js';

// Once a day, stores which tags of each workspace look alike (64-tag-suggestions criterion 11).
// It only suggests: joining is an admin's action. Logs counts and workspace ids only.

export interface TagSimilarOptions {
  redis: Redis;
  realtime: RealtimeSink;
  prefix?: string | undefined;
  everyMs?: number;
  /** A workspace that failed: the others still get theirs, and the next sweep tries it again. */
  onError?: ((workspaceId: string, err: unknown) => void) | undefined;
}

export async function processTagSimilar(
  db: Db,
  data: unknown,
  options: Pick<TagSimilarOptions, 'realtime' | 'onError'>,
): Promise<{ workspaces: number; changed: number; failed: number }> {
  if (!tagSimilarSchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid tag.similar payload');
  }
  const total = { workspaces: 0, changed: 0, failed: 0 };
  for (const t of await workspacesWithTags(db)) {
    total.workspaces += 1;
    try {
      if (!(await refreshSimilarTags(db, t))) continue;
      total.changed += 1;
      await options.realtime({ ...t, kind: 'contact' }).catch(() => undefined);
    } catch (err) {
      total.failed += 1;
      options.onError?.(t.workspaceId, err);
    }
  }
  return total;
}

export async function startTagSimilarWorker(db: Db, options: TagSimilarOptions): Promise<Worker> {
  await scheduleTagSimilar(options.redis, options);
  return new Worker(TAG_SIMILAR_QUEUE, (job: Job) => processTagSimilar(db, job.data, options), {
    connection: options.redis.duplicate(),
    prefix: options.prefix,
    concurrency: 1,
  });
}
