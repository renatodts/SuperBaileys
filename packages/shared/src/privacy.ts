import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { WA_QUEUES, waSendQueueName } from './wa.js';

// Work left by an erasure (93-privacy doors 3 and 4, AD-113): files to delete from storage. Which files
// are due is in the database (`file_deletions`); a job only says "look now".

export const PRIVACY_QUEUE = 'privacy';
export const PRIVACY_EVERY_MS = 60_000;

export const privacySchema = z.object({ type: z.literal('privacy.sweep') }).strict();

interface QueueOptions {
  prefix?: string | undefined;
}

async function withQueue<T>(
  name: string,
  connection: ConnectionOptions,
  options: QueueOptions,
  use: (queue: Queue) => Promise<T>,
): Promise<T> {
  const queue = new Queue(name, {
    connection,
    ...(options.prefix ? { prefix: options.prefix } : {}),
  });
  try {
    return await use(queue);
  } finally {
    await queue.close();
  }
}

/** One sweep a minute, however many workers start: the scheduler has one id. */
export async function schedulePrivacy(
  connection: ConnectionOptions,
  options: QueueOptions & { everyMs?: number } = {},
): Promise<void> {
  await withQueue(PRIVACY_QUEUE, connection, options, (queue) =>
    queue.upsertJobScheduler(
      'sweep',
      { every: options.everyMs ?? PRIVACY_EVERY_MS },
      {
        name: 'privacy.sweep',
        data: { type: 'privacy.sweep' },
        // the next sweep is the retry
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      },
    ),
  );
}

/** Somebody was erased: delete the files now, instead of at the next sweep. */
export async function hintPrivacy(
  connection: ConnectionOptions,
  options: QueueOptions = {},
): Promise<void> {
  await withQueue(PRIVACY_QUEUE, connection, options, (queue) =>
    queue.add(
      'privacy.sweep',
      { type: 'privacy.sweep' },
      { attempts: 1, removeOnComplete: true, removeOnFail: true },
    ),
  );
}

/**
 * Messages whose conversation is gone never leave, and their text leaves Redis (criterion 6). One that is
 * being sent at this moment cannot be stopped. Returns how many jobs were removed.
 */
export async function removeSends(
  connection: ConnectionOptions,
  sends: { numberId: string; clientMessageId: string }[],
  options: QueueOptions = {},
): Promise<number> {
  const byNumber = new Map<string, string[]>();
  for (const s of sends) {
    byNumber.set(s.numberId, [...(byNumber.get(s.numberId) ?? []), s.clientMessageId]);
  }
  let removed = 0;
  const drop = (name: string, ids: string[]) =>
    withQueue(name, connection, options, async (queue) => {
      for (const id of ids) removed += await queue.remove(id);
    });
  for (const [numberId, ids] of byNumber) {
    await drop(waSendQueueName(numberId), ids);
    await drop(
      WA_QUEUES.sendExpiry,
      ids.map((id) => `exp-${id}`),
    );
  }
  return removed;
}
