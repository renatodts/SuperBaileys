import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';

// Sending won deals to the workspaces' stores (70-store-sale-link door 5). What must be sent is in the
// database (`deal_sales`); a job only says "look now".

export const STORE_SEND_QUEUE = 'store-send';
export const STORE_SEND_EVERY_MS = 10_000;

export const storeSendSchema = z.object({ type: z.literal('store.send') }).strict();

interface QueueOptions {
  prefix?: string | undefined;
}

async function withQueue<T>(
  connection: ConnectionOptions,
  options: QueueOptions,
  use: (queue: Queue) => Promise<T>,
): Promise<T> {
  const queue = new Queue(STORE_SEND_QUEUE, {
    connection,
    ...(options.prefix ? { prefix: options.prefix } : {}),
  });
  try {
    return await use(queue);
  } finally {
    await queue.close();
  }
}

/** One sweep every 10 s, however many workers start: the scheduler has one id. */
export async function scheduleStoreSend(
  connection: ConnectionOptions,
  options: QueueOptions & { everyMs?: number } = {},
): Promise<void> {
  await withQueue(connection, options, (queue) =>
    queue.upsertJobScheduler(
      'sweep',
      { every: options.everyMs ?? STORE_SEND_EVERY_MS },
      {
        name: 'store.send',
        data: { type: 'store.send' },
        // the next sweep is the retry
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      },
    ),
  );
}

/** Something was just written to be sent: look now, instead of at the next sweep. */
export async function hintStoreSend(
  connection: ConnectionOptions,
  options: QueueOptions = {},
): Promise<void> {
  await withQueue(connection, options, (queue) =>
    queue.add(
      'store.send',
      { type: 'store.send' },
      { attempts: 1, removeOnComplete: true, removeOnFail: true },
    ),
  );
}
