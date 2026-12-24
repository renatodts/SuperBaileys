import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';

// The daily check of the orders of the workspaces' stores (73-store-check door 4). Which store is due is
// in the database (`stores`); a job only says "look now".

export const STORE_CHECK_QUEUE = 'store-check';
export const STORE_CHECK_EVERY_MS = 60_000;

export const storeCheckSchema = z.object({ type: z.literal('store.check') }).strict();

interface QueueOptions {
  prefix?: string | undefined;
}

async function withQueue<T>(
  connection: ConnectionOptions,
  options: QueueOptions,
  use: (queue: Queue) => Promise<T>,
): Promise<T> {
  const queue = new Queue(STORE_CHECK_QUEUE, {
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
export async function scheduleStoreCheck(
  connection: ConnectionOptions,
  options: QueueOptions & { everyMs?: number } = {},
): Promise<void> {
  await withQueue(connection, options, (queue) =>
    queue.upsertJobScheduler(
      'sweep',
      { every: options.everyMs ?? STORE_CHECK_EVERY_MS },
      {
        name: 'store.check',
        data: { type: 'store.check' },
        // the next sweep is the retry
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      },
    ),
  );
}

/** Somebody asked for a check: look now, instead of at the next sweep. */
export async function hintStoreCheck(
  connection: ConnectionOptions,
  options: QueueOptions = {},
): Promise<void> {
  await withQueue(connection, options, (queue) =>
    queue.add(
      'store.check',
      { type: 'store.check' },
      { attempts: 1, removeOnComplete: true, removeOnFail: true },
    ),
  );
}
