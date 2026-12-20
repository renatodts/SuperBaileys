import {
  PROCESSED_PINGS_KEY,
  QUEUES,
  type SystemPing,
  systemPingSchema,
} from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

/**
 * Handles a `system.ping`: validates it and records its id as processed. An invalid payload
 * fails the job without retries (UnrecoverableError).
 */
export async function processSystemJob(redis: Redis, data: unknown): Promise<SystemPing> {
  const parsed = systemPingSchema.safeParse(data);
  if (!parsed.success) {
    throw new UnrecoverableError(
      `invalid system job payload: ${parsed.error.issues.length} issue(s)`,
    );
  }
  await redis.sadd(PROCESSED_PINGS_KEY, parsed.data.id);
  return parsed.data;
}

export function startSystemWorker(redis: Redis, options: { prefix?: string } = {}): Worker {
  return new Worker(QUEUES.system, (job: Job) => processSystemJob(redis, job.data), {
    connection: redis.duplicate(),
    prefix: options.prefix,
    concurrency: 4,
  });
}
