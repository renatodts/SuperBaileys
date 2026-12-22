import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';

// The daily look for tags that are alike (64-tag-suggestions door 4).

export const TAG_SIMILAR_QUEUE = 'tag-similar';
export const TAG_SIMILAR_EVERY_MS = 24 * 60 * 60_000;

export const tagSimilarSchema = z.object({ type: z.literal('tag.similar') }).strict();

/** One sweep a day, however many workers start: the scheduler has one id. */
export async function scheduleTagSimilar(
  connection: ConnectionOptions,
  options: { prefix?: string | undefined; everyMs?: number } = {},
): Promise<void> {
  const queue = new Queue(TAG_SIMILAR_QUEUE, {
    connection,
    ...(options.prefix ? { prefix: options.prefix } : {}),
  });
  try {
    await queue.upsertJobScheduler(
      'sweep',
      { every: options.everyMs ?? TAG_SIMILAR_EVERY_MS },
      {
        name: 'tag.similar',
        data: { type: 'tag.similar' },
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: true,
          removeOnFail: { age: 86_400 },
        },
      },
    );
  } finally {
    await queue.close();
  }
}
