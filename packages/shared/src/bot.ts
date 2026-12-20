import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';

// Bot jobs (11-bot door 2, AD-032): delayed work of the worker on its own queue.

export const BOT_QUEUE = 'bot-events';

/** Idempotent consumers: a failure is retried a few times, kept a day. */
export const BOT_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 86_400 },
  attempts: 3,
  backoff: { type: 'exponential', delay: 2_000 },
} as const;

const uuid = z.string().uuid();
const iso = z.string().datetime();

/** `after_minutes`: enter if nobody answered the trigger message (criterion 32). */
export const botTimeoutSchema = z
  .object({
    type: z.literal('bot.timeout'),
    agencyId: uuid,
    companyId: uuid,
    conversationId: uuid,
    messageId: uuid,
    at: iso,
  })
  .strict();
export type BotTimeout = z.infer<typeof botTimeoutSchema>;

/** A run with no customer answer since `turn` hands off (criterion 41). */
export const botIdleSchema = z
  .object({
    type: z.literal('bot.idle'),
    agencyId: uuid,
    companyId: uuid,
    conversationId: uuid,
    runId: uuid,
    turn: z.number().int().min(0),
    at: iso,
  })
  .strict();
export type BotIdle = z.infer<typeof botIdleSchema>;

export const botJobId = (job: BotTimeout | BotIdle) =>
  job.type === 'bot.timeout' ? `bot-timeout-${job.messageId}` : `bot-idle-${job.runId}-${job.turn}`;

/** Adds a delayed bot job; the job id dedupes a repeat (a retried inbound job). */
export async function enqueueBotJob(
  connection: ConnectionOptions,
  job: BotTimeout | BotIdle,
  delayMs: number,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed =
    job.type === 'bot.timeout' ? botTimeoutSchema.parse(job) : botIdleSchema.parse(job);
  const queue = new Queue(BOT_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, parsed, {
      ...BOT_JOB_OPTIONS,
      jobId: botJobId(parsed),
      delay: Math.max(0, delayMs),
    });
  } finally {
    await queue.close();
  }
}

// "Chat com IA" turns (14-ai-step door 3, AD-036): the model call runs on its own queue, outside
// the inbox consumer, and applies its answer only if the run is still on `turn`.

export const BOT_AI_QUEUE = 'bot-ai';
/** Wait after a customer message before the AI answers (criterion 12). */
export const BOT_AI_DEBOUNCE_MS = 4_000;

export const botAiSchema = z
  .object({
    type: z.literal('bot.ai'),
    agencyId: uuid,
    companyId: uuid,
    conversationId: uuid,
    runId: uuid,
    turn: z.number().int().min(0),
    at: iso,
  })
  .strict();
export type BotAi = z.infer<typeof botAiSchema>;

/** No `:` in the id: BullMQ refuses it (break C1). */
export const botAiJobId = (job: Pick<BotAi, 'runId' | 'turn'>) => `bot-ai-${job.runId}-${job.turn}`;

/** Adds an AI turn; the job id dedupes a retried inbound job (criterion 13). */
export async function enqueueBotAi(
  connection: ConnectionOptions,
  job: BotAi,
  delayMs: number,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed = botAiSchema.parse(job);
  const queue = new Queue(BOT_AI_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, parsed, {
      ...BOT_JOB_OPTIONS,
      jobId: botAiJobId(parsed),
      delay: Math.max(0, delayMs),
    });
  } finally {
    await queue.close();
  }
}
