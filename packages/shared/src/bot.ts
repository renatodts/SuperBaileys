import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { forOldReaders, ofWorkspace } from './legacy-names.js';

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
export const botTimeoutSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.timeout'),
      workspaceId: uuid,
      conversationId: uuid,
      messageId: uuid,
      at: iso,
    })
    .strict(),
);
export type BotTimeout = z.infer<typeof botTimeoutSchema>;

/** A run with no customer answer since `turn` hands off (criterion 41). */
export const botIdleSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.idle'),
      workspaceId: uuid,
      conversationId: uuid,
      runId: uuid,
      turn: z.number().int().min(0),
      at: iso,
    })
    .strict(),
);
export type BotIdle = z.infer<typeof botIdleSchema>;

/**
 * "Simulate an attendant" (43-bot-typing door 2, AD-059): one step of a planned bot message, `typing`
 * (a presence update; `n` numbers the refreshes) or `send`.
 */
export const botSaySchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.say'),
      workspaceId: uuid,
      conversationId: uuid,
      messageId: uuid,
      step: z.enum(['typing', 'send']),
      n: z.number().int().min(0).max(20).optional(),
      at: iso,
    })
    .strict(),
);
export type BotSay = z.infer<typeof botSaySchema>;

/** The bot of a department starts on a conversation that got into it at `enteredAt` (75-queue-bot). */
export const botEnterSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.enter'),
      workspaceId: uuid,
      conversationId: uuid,
      enteredAt: iso,
      at: iso,
    })
    .strict(),
);
export type BotEnter = z.infer<typeof botEnterSchema>;

export type BotJob = BotTimeout | BotIdle | BotSay | BotEnter;

export const botJobId = (job: BotJob) =>
  job.type === 'bot.timeout'
    ? `bot-timeout-${job.messageId}`
    : job.type === 'bot.say'
      ? `bot-say-${job.messageId}-${job.step}${job.n ? `-${job.n}` : ''}`
      : job.type === 'bot.enter'
        ? `bot-enter-${job.conversationId}-${Date.parse(job.enteredAt)}`
        : `bot-idle-${job.runId}-${job.turn}`;

const parseBotJob = (job: BotJob) =>
  job.type === 'bot.timeout'
    ? botTimeoutSchema.parse(job)
    : job.type === 'bot.say'
      ? botSaySchema.parse(job)
      : job.type === 'bot.enter'
        ? botEnterSchema.parse(job)
        : botIdleSchema.parse(job);

/** Adds a delayed bot job; the job id dedupes a repeat (a retried inbound job). */
export async function enqueueBotJob(
  connection: ConnectionOptions,
  job: BotJob,
  delayMs: number,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed = parseBotJob(job);
  const queue = new Queue(BOT_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...BOT_JOB_OPTIONS,
      jobId: botJobId(parsed),
      // the next sweep asks again: a failed one must not hold its id for a day
      ...(parsed.type === 'bot.enter' ? { removeOnFail: true } : {}),
      delay: Math.max(0, delayMs),
    });
  } finally {
    await queue.close();
  }
}

// "AI chat" turns (16-ai-step door 3, AD-036): the model call runs on its own queue, outside
// the inbox consumer, and applies its answer only if the run is still on `turn`.

export const BOT_AI_QUEUE = 'bot-ai';
/** Wait after a customer message before the AI answers (criterion 12). */
export const BOT_AI_DEBOUNCE_MS = 4_000;

export const botAiSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.ai'),
      workspaceId: uuid,
      conversationId: uuid,
      runId: uuid,
      turn: z.number().int().min(0),
      at: iso,
    })
    .strict(),
);
export type BotAi = z.infer<typeof botAiSchema>;

/** No `:` in the id: BullMQ refuses it (break C1). */
export const botAiJobId = (job: Pick<BotAi, 'runId' | 'turn'>) => `bot-ai-${job.runId}-${job.turn}`;

/**
 * "HTTP request" turns (51-http-integrations door 2): the call to the other system runs on its
 * own queue, outside the inbox consumer, and is applied only if the run is still on `turn`.
 */
export const BOT_HTTP_QUEUE = 'bot-http';

export const botHttpSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.http'),
      workspaceId: uuid,
      conversationId: uuid,
      runId: uuid,
      turn: z.number().int().min(0),
      at: iso,
    })
    .strict(),
);
export type BotHttp = z.infer<typeof botHttpSchema>;

export const botHttpJobId = (job: Pick<BotHttp, 'runId' | 'turn'>) =>
  `bot-http-${job.runId}-${job.turn}`;

/** Adds an HTTP turn; the job id dedupes a turn queued again after a crash (criterion 16). */
export async function enqueueBotHttp(
  connection: ConnectionOptions,
  job: BotHttp,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed = botHttpSchema.parse(job);
  const queue = new Queue(BOT_HTTP_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...BOT_JOB_OPTIONS,
      jobId: botHttpJobId(parsed),
    });
  } finally {
    await queue.close();
  }
}

/**
 * A request a webhook accepted (51-http-integrations door 7), on its own queue so a burst never
 * delays typed messages. `found` is the gateway's answer about a phone never seen before;
 * `late` closes a call whose lookup never came back.
 */
export const BOT_HOOKS_QUEUE = 'bot-hooks';

export const botHookSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.hook'),
      workspaceId: uuid,
      callId: uuid,
      found: z
        .union([
          z
            .object({ jid: z.string().max(60).nullable(), lid: z.string().max(60).nullable() })
            .strict(),
          z.object({ failed: z.literal(true) }).strict(),
        ])
        .optional(),
      late: z.literal(true).optional(),
      at: iso,
    })
    .strict(),
);
export type BotHook = z.infer<typeof botHookSchema>;

export const botHookJobId = (job: Pick<BotHook, 'callId' | 'found' | 'late'>) =>
  `bot-hook-${job.callId}${job.found ? '-found' : job.late ? '-late' : ''}`;

/** Adds a webhook call; the job id dedupes a repeat. */
export async function enqueueBotHook(
  connection: ConnectionOptions,
  job: Omit<BotHook, 'type' | 'at'>,
  options: { prefix?: string | undefined; delayMs?: number } = {},
): Promise<void> {
  const parsed = botHookSchema.parse({ type: 'bot.hook', ...job, at: new Date().toISOString() });
  const queue = new Queue(BOT_HOOKS_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...BOT_JOB_OPTIONS,
      // the content is in the database: a failed job keeps ids only, and its id is free again
      removeOnFail: true,
      jobId: botHookJobId(parsed),
      delay: Math.max(0, options.delayMs ?? 0),
    });
  } finally {
    await queue.close();
  }
}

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
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...BOT_JOB_OPTIONS,
      jobId: botAiJobId(parsed),
      delay: Math.max(0, delayMs),
    });
  } finally {
    await queue.close();
  }
}

/**
 * The summary of a service a bot closed by itself (134-continuous-bot, AD-153), on `bot-ai`, whose
 * consumer calls models. Ids only: the messages are read when it runs.
 */
export const botSummarySchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.summary'),
      workspaceId: uuid,
      conversationId: uuid,
      runId: uuid,
      at: iso,
    })
    .strict(),
);
export type BotSummary = z.infer<typeof botSummarySchema>;

export const botSummaryJobId = (job: Pick<BotSummary, 'runId'>) => `bot-summary-${job.runId}`;

/** Adds the summary of one closed run; the job id dedupes a repeat. */
export async function enqueueBotSummary(
  connection: ConnectionOptions,
  job: BotSummary,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed = botSummarySchema.parse(job);
  const queue = new Queue(BOT_AI_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...BOT_JOB_OPTIONS,
      jobId: botSummaryJobId(parsed),
    });
  } finally {
    await queue.close();
  }
}

/**
 * Deferred MCP writes of a committed planned turn (56-bot-reevaluate criterion 12), on the
 * `bot-ai` queue whose consumer holds the MCP options. The run's write ledger keeps a retry from
 * repeating a call. `entry` is the offered tool as the turn saw it (ids and names, no secrets).
 */
export const botMcpSchema = ofWorkspace(
  z
    .object({
      type: z.literal('bot.mcp'),
      workspaceId: uuid,
      conversationId: uuid,
      runId: uuid,
      turn: z.number().int().min(0),
      turnId: z.string().min(1).max(200),
      flowName: z.string().max(200),
      aiAgentName: z.string().max(200),
      calls: z
        .array(
          z.object({
            entry: z.object({
              modelName: z.string(),
              serverId: uuid,
              global: z.boolean(),
              serverName: z.string(),
              tool: z.string(),
              readOnly: z.boolean(),
              label: z.string(),
              // the name of v0.1.0, whose worker reads this job and stores the entry in a run's state
              dailyPerCompany: z.number().int().nullable(),
              runMode: z.enum(['now', 'after_send']),
            }),
            args: z.record(z.string(), z.unknown()),
          }),
        )
        .min(1)
        .max(20),
      at: iso,
    })
    .strict(),
);
export type BotMcp = z.infer<typeof botMcpSchema>;

export const botMcpJobId = (job: Pick<BotMcp, 'runId' | 'turnId'>) =>
  `bot-mcp-${job.runId}-${job.turnId}`;

/** Adds the deferred MCP writes of one turn; the job id dedupes a retried commit. */
export async function enqueueBotMcp(
  connection: ConnectionOptions,
  job: BotMcp,
  options: { prefix?: string | undefined } = {},
): Promise<void> {
  const parsed = botMcpSchema.parse(job);
  const queue = new Queue(BOT_AI_QUEUE, { connection, prefix: options.prefix });
  try {
    await queue.add(parsed.type, await forOldReaders(parsed), {
      ...BOT_JOB_OPTIONS,
      jobId: botMcpJobId(parsed),
    });
  } finally {
    await queue.close();
  }
}
