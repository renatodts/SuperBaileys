import {
  applyRetention,
  claimFiles,
  companiesWithFilesDue,
  companiesWithRetentionDue,
  type Db,
  FILES_AT_ONCE,
  filesDeleted,
  type RetentionDone,
  withTenant,
} from '@superbaileys/db';
import {
  type MediaStore,
  PRIVACY_QUEUE,
  privacySchema,
  schedulePrivacy,
} from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

// Files whose rows were erased (93-privacy criterion 13, AD-113), then what each company no longer keeps (S6), whose files go in the next
// sweep. The database says which are due; each file is deleted twice, an hour apart. Logs company ids and counts: a key names a contact or a message.

export interface PrivacyOptions {
  redis: Redis;
  /** Null without object storage: there are no files, and the rest is still deleted. */
  store: Pick<MediaStore, 'delete'> | null;
  prefix?: string | undefined;
  everyMs?: number;
  onError?: ((companyId: string, err: unknown) => void) | undefined;
  onRetention?: ((companyId: string, done: RetentionDone) => void) | undefined;
}

export interface PrivacyResult {
  deleted: number;
  failed: number;
}

/** One sweep over every company. A file that failed is due again in five minutes. */
export async function processPrivacy(
  db: Db,
  data: unknown,
  o: Pick<PrivacyOptions, 'store' | 'onError' | 'onRetention'>,
): Promise<PrivacyResult> {
  if (!privacySchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid privacy.sweep payload');
  }
  const total: PrivacyResult = { deleted: 0, failed: 0 };
  // files of who was erased first: nobody else's long day delays them
  const { store } = o;
  for (const { agencyId, companyId } of store ? await companiesWithFilesDue(db) : []) {
    const ctx = { agencyId, companyIds: [companyId] };
    try {
      for (;;) {
        const keys = await withTenant(db, ctx, (tx) => claimFiles(tx, companyId));
        const results = await Promise.allSettled(keys.map((key) => store?.delete(key)));
        const done = keys.filter((_, i) => results[i]?.status === 'fulfilled');
        await withTenant(db, ctx, (tx) => filesDeleted(tx, done));
        total.deleted += done.length;
        total.failed += keys.length - done.length;
        const failure = results.find((r) => r.status === 'rejected');
        if (failure) o.onError?.(companyId, failure.reason);
        if (keys.length < FILES_AT_ONCE || failure) break;
      }
    } catch (err) {
      total.failed += 1;
      o.onError?.(companyId, err);
    }
  }
  for (const of of await companiesWithRetentionDue(db)) {
    const failed = (err: unknown) => {
      total.failed += 1;
      o.onError?.(of.companyId, err);
    };
    try {
      const done = await applyRetention(db, of, { onError: failed });
      if (done.messages || done.contacts || done.failed) o.onRetention?.(of.companyId, done);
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
