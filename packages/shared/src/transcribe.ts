import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { forOldReaders, ofWorkspace } from './legacy-names.js';

// Audio transcription (27-audio-transcription door 2, AD-046): one job per attempt on its own
// queue, consumed by the worker; the attempt in the id lets "Try again" queue again while a
// failed job of the earlier attempt is still kept (break H1).

export const TRANSCRIBE_QUEUE = 'transcribe';

/** 3 attempts from 10 s, failed kept a day (AD-011); the consumer retries a timeout once. */
export const TRANSCRIBE_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 86_400 },
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
} as const;

const uuid = z.string().uuid();

export const transcribeSchema = ofWorkspace(
  z
    .object({
      type: z.literal('transcribe'),
      workspaceId: uuid,
      messageId: uuid,
      attempt: uuid,
    })
    .strict(),
);
export type TranscribeJob = z.infer<typeof transcribeSchema>;

/** No `:` in the id (BullMQ refuses it). */
export const transcribeJobId = (job: Pick<TranscribeJob, 'messageId' | 'attempt'>) =>
  `transcribe-${job.messageId}-${job.attempt}`;

export async function enqueueTranscription(
  connection: ConnectionOptions,
  job: Omit<TranscribeJob, 'type'>,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed = transcribeSchema.parse({ type: 'transcribe', ...job });
  const queue = new Queue(TRANSCRIBE_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...TRANSCRIBE_JOB_OPTIONS,
      jobId: transcribeJobId(parsed),
    });
  } finally {
    await queue.close();
  }
}
