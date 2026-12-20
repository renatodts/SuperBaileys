import { type AiClient, AiError, createAiClient, parsePrivateHosts } from '@superbaileys/ai';
import { readAiAnswer } from '@superbaileys/bot-engine';
import {
  type AiResult,
  type AuthCipher,
  applyAiTurn,
  type BotOutcome,
  type Db,
  prepareAiTurn,
  recordBotUsage,
} from '@superbaileys/db';
import { BOT_AI_QUEUE, type BotAi, botAiSchema } from '@superbaileys/shared';
import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { type BotDeliveryOptions, deliverBot } from './wa.js';

// The "Chat com IA" turn (16-ai-step, AD-036): the only place of the worker that calls a model
// (criterion 22). The answer is applied by `applyAiTurn`, which re-checks the run under lock.

/** AI turns in flight per company (criterion 20b, break H4). */
export const AI_IN_FLIGHT_PER_COMPANY = 2;
export const AI_BUSY_RETRY_MS = 3_000;
/** A bot call never waits longer than this (criterion 20b). */
export const AI_BOT_TIMEOUT_MS = 30_000;
/** Model calls in one turn: one retry on a failure, one on an empty answer (criterion 18). */
export const AI_CALLS_PER_TURN = 3;
export const AI_RETRY_DELAY_MS = 2_000;

export interface BotAiOptions extends BotDeliveryOptions {
  redis: Redis;
  client: AiClient;
  cipher: AuthCipher;
  retryDelayMs?: number;
}

export type BotAiStatus = 'busy' | 'skip' | 'done' | 'reply' | 'route' | 'error';

/** The client of bot turns: the same guard as the api, a 30 s ceiling (criterion 20b). */
export function createBotAiClient(privateHostsEnv: string, timeoutMs: number): AiClient {
  return createAiClient({
    privateHosts: parsePrivateHosts(privateHostsEnv),
    timeoutMs: Math.min(timeoutMs, AI_BOT_TIMEOUT_MS),
  });
}

const busyKey = (companyId: string) => `bot-ai:busy:${companyId}`;

/** Takes one of the company's AI slots, or null when it has 2 in flight. */
async function takeSlot(redis: Redis, companyId: string): Promise<(() => Promise<void>) | null> {
  const key = busyKey(companyId);
  const n = await redis.incr(key);
  await redis.expire(key, 120);
  if (n > AI_IN_FLIGHT_PER_COMPANY) {
    await redis.decr(key);
    return null;
  }
  return async () => {
    await redis.decr(key);
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One `bot.ai` job. Logs and returns codes only, never prompt or reply text (criterion 22). */
export async function processBotAi(
  db: Db,
  data: unknown,
  options: BotAiOptions,
): Promise<{ status: BotAiStatus; calls: number; tokens: number; code?: string }> {
  const parsed = botAiSchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid bot.ai payload');
  const ref: BotAi = parsed.data;
  const release = await takeSlot(options.redis, ref.companyId);
  if (!release) return { status: 'busy', calls: 0, tokens: 0 };
  try {
    const prepared = await prepareAiTurn(db, options.cipher, ref);
    if (prepared.kind === 'skip') return { status: 'skip', calls: 0, tokens: 0 };
    if (prepared.kind === 'done') {
      await deliverBot(prepared.outcome, options);
      return { status: 'done', calls: 0, tokens: 0 };
    }
    const call = prepared.call;
    let result: AiResult | null = null;
    let calls = 0;
    let failures = 0;
    let empties = 0;
    let tokens = 0;
    let lastCode = 'empty_answer';
    while (calls < AI_CALLS_PER_TURN && !result) {
      calls += 1;
      const started = Date.now();
      const usage = {
        agencyId: ref.agencyId,
        companyId: ref.companyId,
        aiAgentId: call.aiAgentId,
        connectionId: call.connectionId,
        runId: ref.runId,
        model: call.model,
      };
      try {
        const answer = await options.client.chat(call.conn, {
          model: call.model,
          messages: call.messages,
          ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
          maxTokens: call.maxTokens,
          tools: call.tools,
        });
        tokens += answer.promptTokens + answer.completionTokens;
        await recordBotUsage(db, {
          ...usage,
          promptTokens: answer.promptTokens,
          completionTokens: answer.completionTokens,
          durationMs: Date.now() - started,
          outcome: 'ok',
        });
        const choice = readAiAnswer(call.step, answer);
        if (choice) result = { choice };
        else {
          empties += 1;
          lastCode = 'empty_answer';
          if (empties >= 2) result = { error: 'empty_answer' };
        }
      } catch (err) {
        if (!(err instanceof AiError)) throw err;
        lastCode = err.code;
        await recordBotUsage(db, {
          ...usage,
          promptTokens: 0,
          completionTokens: 0,
          durationMs: Date.now() - started,
          outcome: err.code,
        });
        failures += 1;
        if (failures >= 2) result = { error: err.code };
        else await sleep(options.retryDelayMs ?? AI_RETRY_DELAY_MS);
      }
    }
    const final: AiResult = result ?? { error: lastCode };
    const outcome: BotOutcome = await applyAiTurn(db, ref, call, final);
    await deliverBot(outcome, options);
    if ('error' in final) return { status: 'error', calls, tokens, code: final.error };
    return { status: final.choice.kind === 'reply' ? 'reply' : 'route', calls, tokens };
  } finally {
    await release();
  }
}

/** The `bot-ai` consumer; a busy company's job goes back to delayed (criterion 20b). */
export function startBotAiWorker(db: Db, options: BotAiOptions & { concurrency?: number }): Worker {
  return new Worker(
    BOT_AI_QUEUE,
    async (job: Job, token?: string) => {
      const r = await processBotAi(db, job.data, options);
      if (r.status === 'busy') {
        await job.moveToDelayed(Date.now() + AI_BUSY_RETRY_MS, token);
        throw new DelayedError();
      }
      return r;
    },
    {
      connection: options.redis.duplicate(),
      prefix: options.prefix,
      concurrency: options.concurrency ?? 10,
    },
  );
}
