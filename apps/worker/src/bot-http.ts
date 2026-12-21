import { type HttpAnswer, parsePrivateHosts, sendHttp } from '@superbaileys/ai';
import { type AuthCipher, applyHttpTurn, type Db, prepareHttpTurn } from '@superbaileys/db';
import { BOT_HTTP_QUEUE, type BotHttp, botHttpSchema, takeSlot } from '@superbaileys/shared';
import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { wasRetried } from './bot-ai.js';
import { type BotDeliveryOptions, deliverBot } from './wa.js';

// The "Requisição HTTP" turn (51-http-integrations criteria 10, 12, 16, 17): the only place of the
// worker that calls a system a company typed. The result is applied by `applyHttpTurn`, which
// re-checks the run under lock.

/** Calls in flight per company, so one slow system never holds every company's calls. */
export const HTTP_IN_FLIGHT_PER_COMPANY = 5;
/** Calls per minute per company; above it the flow takes "Deu erro" (criterion 17). */
export const HTTP_PER_MINUTE = 60;
export const HTTP_BUSY_RETRY_MS = 1_000;
const HTTP_SLOT_LIFETIME_MS = 60_000;

export interface BotHttpOptions extends BotDeliveryOptions {
  redis: Redis;
  cipher: AuthCipher;
  privateHostsEnv: string;
  /** Tests only: the call pointed at a local server. */
  send?: typeof sendHttp;
  retried?: boolean;
}

export type BotHttpStatus = 'busy' | 'skip' | 'done' | 'ok' | 'error';

async function withinMinute(redis: Redis, companyId: string): Promise<boolean> {
  const key = `bot-http:minute:${companyId}:${Math.floor(Date.now() / 60_000)}`;
  const [[, n] = [null, 0]] = (await redis.multi().incr(key).expire(key, 120).exec()) ?? [];
  return Number(n) <= HTTP_PER_MINUTE;
}

/** One `bot.http` job. Logs and returns codes only: no address, body or value (criterion 34). */
export async function processBotHttp(
  db: Db,
  data: unknown,
  options: BotHttpOptions,
): Promise<{ status: BotHttpStatus; http?: number; code?: string; ms?: number }> {
  const parsed = botHttpSchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid bot.http payload');
  const ref: BotHttp = parsed.data;
  const release = await takeSlot(
    options.redis,
    `bot-http:slots:${ref.companyId}`,
    HTTP_IN_FLIGHT_PER_COMPANY,
    HTTP_SLOT_LIFETIME_MS,
  );
  if (!release) return { status: 'busy' };
  try {
    const prepared = await prepareHttpTurn(db, options.cipher, ref, {
      retried: options.retried === true,
    });
    if (prepared.kind === 'skip') return { status: 'skip' };
    if (prepared.kind === 'done') {
      await deliverBot(prepared.outcome, options);
      return { status: 'done' };
    }
    const failed = (code: string): Omit<HttpAnswer, 'code'> & { code: string } => ({
      ok: false,
      code,
      text: '',
      durationMs: 0,
    });
    const answer =
      prepared.kind === 'refused'
        ? failed(prepared.code)
        : !(await withinMinute(options.redis, ref.companyId))
          ? failed('http_rate')
          : await (options.send ?? sendHttp)(prepared.request, prepared.auth, {
              privateHosts: parsePrivateHosts(options.privateHostsEnv),
            });
    await deliverBot(await applyHttpTurn(db, ref, prepared.stepId, answer), options);
    return {
      status: answer.ok ? 'ok' : 'error',
      ...(answer.status !== undefined ? { http: answer.status } : {}),
      ...(answer.code ? { code: answer.code } : {}),
      ms: answer.durationMs,
    };
  } finally {
    await release();
  }
}

/** The `bot-http` consumer; a busy company's job goes back to delayed. */
export function startBotHttpWorker(
  db: Db,
  options: BotHttpOptions & { concurrency?: number },
): Worker {
  return new Worker(
    BOT_HTTP_QUEUE,
    async (job: Job, token?: string) => {
      const r = await processBotHttp(db, job.data, { ...options, retried: wasRetried(job) });
      if (r.status === 'busy') {
        await job.moveToDelayed(Date.now() + HTTP_BUSY_RETRY_MS, token);
        throw new DelayedError();
      }
      return r;
    },
    {
      connection: options.redis.duplicate(),
      prefix: options.prefix,
      concurrency: options.concurrency ?? 20,
    },
  );
}
