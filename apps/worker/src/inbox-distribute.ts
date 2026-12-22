import { type Db, distributeAgency, queueEntriesDue, queuesToDistribute } from '@superbaileys/db';
import {
  enqueueBotJob,
  INBOX_DISTRIBUTE_QUEUE,
  inboxDistributeSchema,
  panelOnline,
  scheduleInboxDistribute,
} from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { conversationEvent, type RealtimeSink } from './wa.js';

// The round-robin of the inbox queues (58-inbox-queues S2): every 10 s, hands free conversations
// to who is using the panel and takes back what nobody opened. Before that, it asks the bots of
// queues to start on what got into them (75-queue-bot). Logs counts and ids only.

export interface DistributeOptions {
  redis: Redis;
  realtime: RealtimeSink;
  prefix?: string | undefined;
  everyMs?: number;
  /** A company that failed: the others still get theirs, and the next sweep tries it again. */
  onError?: ((companyId: string, err: unknown) => void) | undefined;
}

export async function processInboxDistribute(
  db: Db,
  data: unknown,
  options: DistributeOptions,
): Promise<{ assigned: number; returned: number; failed: number; bots: number }> {
  if (!inboxDistributeSchema.safeParse(data).success) {
    throw new UnrecoverableError('invalid inbox.distribute payload');
  }
  const total = { assigned: 0, returned: 0, failed: 0, bots: 0 };
  try {
    const at = new Date();
    const entries = await queueEntriesDue(db, at, (companyId, err) => {
      total.failed += 1;
      options.onError?.(companyId, err);
    });
    for (const e of entries) {
      const job = { type: 'bot.enter' as const, ...e, at: at.toISOString() };
      await enqueueBotJob(options.redis, job, 0, { prefix: options.prefix });
      total.bots += 1;
    }
  } catch (err) {
    // people still get their conversations; the next sweep asks the bots again
    total.failed += 1;
    options.onError?.('', err);
  }
  for (const t of await queuesToDistribute(db)) {
    try {
      const online = await panelOnline(options.redis, t.agencyId);
      const r = await distributeAgency(db, t, online, { onError: options.onError });
      total.assigned += r.assigned;
      total.returned += r.returned;
      total.failed += r.failed;
      for (const c of r.changed) {
        // stored already: a lost event only delays what the screen shows
        await options.realtime(conversationEvent(c, 'conversation')).catch(() => undefined);
      }
    } catch (err) {
      total.failed += 1;
      options.onError?.(t.companyIds.join(','), err);
    }
  }
  return total;
}

export async function startInboxDistributeWorker(
  db: Db,
  options: DistributeOptions,
): Promise<Worker> {
  await scheduleInboxDistribute(options.redis, options);
  return new Worker(
    INBOX_DISTRIBUTE_QUEUE,
    (job: Job) => processInboxDistribute(db, job.data, options),
    { connection: options.redis.duplicate(), prefix: options.prefix, concurrency: 1 },
  );
}
