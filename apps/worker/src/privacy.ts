import {
  claimFiles,
  companiesWithFilesDue,
  type Db,
  FILES_AT_ONCE,
  filesDeleted,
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

// Files whose rows were erased (88-privacy criterion 13, AD-108). The database says which are due; each is
// deleted twice, an hour apart. Logs company ids and counts: a key names a contact or a message.

export interface PrivacyOptions {
  redis: Redis;
  store: Pick<MediaStore, 'delete'>;
  prefix?: string | undefined;
  everyMs?: number;
  onError?: ((companyId: string, err: unknown) => void) | undefined;
}

export interface PrivacyResult {
  deleted: number;
  failed: number;
}

/** One sweep over every company with files to delete. One that failed is due again in five minutes. */
export async function processPrivacy(
  db: Db,
  data: unknown,
  o: Pick<PrivacyOptions, 'store' | 'onError'>,
): Promise<PrivacyResult> {
  if (!privacySchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid privacy.sweep payload');
  }
  const total: PrivacyResult = { deleted: 0, failed: 0 };
  for (const { agencyId, companyId } of await companiesWithFilesDue(db)) {
    const ctx = { agencyId, companyIds: [companyId] };
    try {
      for (;;) {
        const keys = await withTenant(db, ctx, (tx) => claimFiles(tx, companyId));
        const results = await Promise.allSettled(keys.map((key) => o.store.delete(key)));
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
