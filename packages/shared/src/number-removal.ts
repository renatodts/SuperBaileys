import { type ConnectionOptions, Queue } from 'bullmq';
import { waMediaQueueName } from './media.js';
import {
  WA_HISTORY_KEYS,
  WA_KEYS,
  waHistoryQueueName,
  waLookupQueueName,
  waPresenceQueueName,
  waReadQueueName,
  waSendQueueName,
} from './wa.js';
import { waAskQueueName, waPhotoQueueName } from './wa-ask.js';

// What a removed number leaves in Redis (127-remove-number, AD-147).

interface QueueOptions {
  prefix?: string | undefined;
}

const NUMBER_QUEUES = [
  waSendQueueName,
  waReadQueueName,
  waHistoryQueueName,
  waPresenceQueueName,
  waLookupQueueName,
  waMediaQueueName,
  waAskQueueName,
  waPhotoQueueName,
];

/**
 * Takes the messages that wait to leave by a number out of its queue and returns their client message ids: these
 * surely never left. One that is being sent at this moment stays.
 */
export async function takeWaitingSends(
  connection: ConnectionOptions,
  numberId: string,
  options: QueueOptions = {},
): Promise<string[]> {
  const queue = new Queue(waSendQueueName(numberId), { connection, prefix: options.prefix });
  try {
    const jobs = await queue.getJobs(['waiting', 'prioritized', 'delayed']);
    const taken: string[] = [];
    for (const job of jobs) {
      if (job?.id && (await queue.remove(job.id)) === 1) taken.push(job.id);
    }
    return taken;
  } finally {
    await queue.close();
  }
}

/** Deletes every queue and key of a number whose row is gone. Safe to call again. */
export async function forgetNumber(
  redis: ConnectionOptions & { del(...keys: string[]): Promise<unknown> },
  numberId: string,
  options: QueueOptions = {},
): Promise<void> {
  for (const name of NUMBER_QUEUES) {
    const queue = new Queue(name(numberId), { connection: redis, prefix: options.prefix });
    try {
      await queue.obliterate({ force: true });
    } finally {
      await queue.close();
    }
  }
  await redis.del(
    WA_KEYS.qr(numberId),
    WA_KEYS.pairRequest(numberId),
    WA_KEYS.pairCode(numberId),
    WA_HISTORY_KEYS.requests(numberId),
    WA_HISTORY_KEYS.wait(numberId),
  );
}
