import {
  applyRetention,
  claimFiles,
  type Db,
  FILES_AT_ONCE,
  filesDeleted,
  type RetentionDone,
  withTenant,
  workspacesWithFilesDue,
  workspacesWithRetentionDue,
} from '@superbaileys/db';
import {
  type MediaStore,
  PRIVACY_QUEUE,
  privacySchema,
  schedulePrivacy,
} from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { type NumberRemovalOptions, removeNumbers } from './number-removal.js';

// Files whose rows were erased (93-privacy criterion 13, AD-113), then numbers that were removed (128-remove-number, AD-148) and what each
// workspace no longer keeps (S6), whose files go in the next sweep. The database says which are due; each file is deleted twice, an hour apart. Logs workspace ids and counts: a key names a contact or a message.

export interface PrivacyOptions extends NumberRemovalOptions {
  redis: Redis;
  /** Null without object storage: there are no files, and the rest is still deleted. */
  store: Pick<MediaStore, 'delete'> | null;
  everyMs?: number;
  onRetention?: ((workspaceId: string, done: RetentionDone) => void) | undefined;
}

export interface PrivacyResult {
  deleted: number;
  failed: number;
}

/** One sweep over every workspace. A file that failed is due again in five minutes. */
export async function processPrivacy(
  db: Db,
  data: unknown,
  o: Omit<PrivacyOptions, 'everyMs'>,
): Promise<PrivacyResult> {
  if (!privacySchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid privacy.sweep payload');
  }
  const total: PrivacyResult = { deleted: 0, failed: 0 };
  // files of who was erased first: nobody else's long day delays them
  const { store } = o;
  for (const { workspaceId } of store ? await workspacesWithFilesDue(db) : []) {
    const ctx = { workspaceIds: [workspaceId] };
    try {
      for (;;) {
        const keys = await withTenant(db, ctx, (tx) => claimFiles(tx, workspaceId));
        const results = await Promise.allSettled(keys.map((key) => store?.delete(key)));
        const done = keys.filter((_, i) => results[i]?.status === 'fulfilled');
        await withTenant(db, ctx, (tx) => filesDeleted(tx, done));
        total.deleted += done.length;
        total.failed += keys.length - done.length;
        const failure = results.find((r) => r.status === 'rejected');
        if (failure) o.onError?.(workspaceId, failure.reason);
        if (keys.length < FILES_AT_ONCE || failure) break;
      }
    } catch (err) {
      total.failed += 1;
      o.onError?.(workspaceId, err);
    }
  }
  total.failed += await removeNumbers(db, o);
  for (const of of await workspacesWithRetentionDue(db)) {
    const failed = (err: unknown) => {
      total.failed += 1;
      o.onError?.(of.workspaceId, err);
    };
    try {
      const done = await applyRetention(db, of, { onError: failed });
      if (done.messages || done.contacts || done.failed) o.onRetention?.(of.workspaceId, done);
    } catch (err) {
      failed(err);
    }
  }
  return total;
}

export async function startPrivacyWorker(
  db: Db,
  o: PrivacyOptions,
): Promise<Worker<unknown, PrivacyResult>> {
  await schedulePrivacy(o.redis, o);
  return new Worker<unknown, PrivacyResult>(
    PRIVACY_QUEUE,
    (job: Job) => processPrivacy(db, job.data, o),
    { connection: o.redis.duplicate(), prefix: o.prefix, concurrency: 1 },
  );
}
