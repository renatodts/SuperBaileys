import {
  type Db,
  failWebhookCall,
  startWebhookCall,
  WEBHOOK_CALL_MAX_AGE_MS,
} from '@superbaileys/db';
import {
  BOT_HOOKS_QUEUE,
  botHookSchema,
  enqueueBotHook,
  enqueueLookup,
} from '@superbaileys/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { type BotDeliveryOptions, deliverBot, wasRetried } from './wa.js';

// Webhook calls (51-http-integrations criteria 26-30): the api stored what the request said; this
// job starts the flow, or asks the number's gateway who the phone is first. Returns and logs
// reasons and ids only, never the phone, the variables or a message (criterion 34).

export interface BotHookOptions extends BotDeliveryOptions {
  retried?: boolean;
}

export async function processBotHook(
  db: Db,
  data: unknown,
  options: BotHookOptions,
): Promise<{ status: 'none' | 'skipped' | 'lookup' | 'started'; reason?: string }> {
  const parsed = botHookSchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid bot.hook payload');
  const { type: _type, at: _at, ...ref } = parsed.data;
  const r = await startWebhookCall(db, ref, { retried: options.retried === true });
  const tenant = { agencyId: ref.agencyId, companyId: ref.companyId, callId: ref.callId };
  if (r.kind === 'lookup') {
    const queue = { prefix: options.prefix };
    // closes the call, and erases what it holds, when the gateway never answers
    await enqueueBotHook(
      options.connection,
      { ...tenant, late: true },
      { ...queue, delayMs: WEBHOOK_CALL_MAX_AGE_MS },
    );
    await enqueueLookup(
      options.connection,
      { ...tenant, numberId: r.numberId, phone: r.phone },
      queue,
    );
  }
  if (r.kind === 'started') await deliverBot(r.outcome, options);
  return { status: r.kind, ...(r.kind === 'skipped' ? { reason: r.reason } : {}) };
}

/** The `bot-hooks` consumer; a call whose every attempt failed is closed as such. */
export function startBotHooksWorker(
  db: Db,
  options: BotHookOptions & { redis: Redis; concurrency?: number },
): Worker {
  const worker = new Worker(
    BOT_HOOKS_QUEUE,
    (job: Job) => processBotHook(db, job.data, { ...options, retried: wasRetried(job) }),
    {
      connection: options.redis.duplicate(),
      prefix: options.prefix,
      concurrency: options.concurrency ?? 5,
    },
  );
  worker.on('failed', (job) => {
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    const ref = botHookSchema.safeParse(job.data);
    if (ref.success) failWebhookCall(db, ref.data).catch(() => undefined);
  });
  return worker;
}
