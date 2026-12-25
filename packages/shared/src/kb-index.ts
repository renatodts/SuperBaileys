import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';

// Preparing the knowledge base for its search (132-knowledge-by-meaning, AD-152): what is due is in the
// database; a job only says "look now".

export const KB_INDEX_QUEUE = 'kb-index';
export const KB_INDEX_EVERY_MS = 60_000;

export const kbIndexSchema = z.object({ type: z.literal('kb.index') }).strict();

interface QueueOptions {
  prefix?: string | undefined;
}

async function withQueue<T>(
  connection: ConnectionOptions,
  options: QueueOptions,
  use: (queue: Queue) => Promise<T>,
): Promise<T> {
  const queue = new Queue(KB_INDEX_QUEUE, {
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
export const scheduleKbIndex = (
  connection: ConnectionOptions,
  options: QueueOptions & { everyMs?: number } = {},
) =>
  withQueue(connection, options, (queue) =>
    queue.upsertJobScheduler(
      'sweep',
      { every: options.everyMs ?? KB_INDEX_EVERY_MS },
      {
        name: 'kb.index',
        data: { type: 'kb.index' },
        // the next sweep is the retry
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      },
    ),
  );

/** A document or the choice of a connection was saved: now, instead of at the next sweep. */
export const hintKbIndex = (connection: ConnectionOptions, options: QueueOptions = {}) =>
  withQueue(connection, options, (queue) =>
    queue.add(
      'kb.index',
      { type: 'kb.index' },
      { attempts: 1, removeOnComplete: true, removeOnFail: true },
    ),
  );
