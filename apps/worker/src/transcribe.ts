import { type AiClient, AiError, createAiClient, parsePrivateHosts } from '@superbaileys/ai';
import {
  type AuthCipher,
  applyTranscription,
  type Db,
  prepareTranscription,
  type TranscribeJobRef,
  type TranscriptionResult,
} from '@superbaileys/db';
import {
  type MediaStore,
  TRANSCRIBE_QUEUE,
  takeSlot,
  transcribeSchema,
} from '@superbaileys/shared';
import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { conversationEvent, type RealtimeSink } from './wa.js';

// Audio transcription jobs (27-audio-transcription, AD-046): read the stored file, call the
// company's connection, write the transcript once. Logs carry ids, codes and counts only.

/** Calls per company in flight (criterion 15). */
export const TRANSCRIBE_IN_FLIGHT_PER_COMPANY = 2;
export const TRANSCRIBE_BUSY_RETRY_MS = 3_000;
/** One provider call never waits longer than this (criterion 12). */
export const TRANSCRIBE_TIMEOUT_MS = 60_000;
// above the slowest call plus the file read
const SLOT_LIFETIME_MS = 150_000;
const slotsKey = (companyId: string) => `transcribe:slots:${companyId}`;

export interface TranscribeOptions {
  redis: Redis;
  client: AiClient;
  cipher: AuthCipher;
  store: MediaStore;
  realtime?: RealtimeSink;
  prefix?: string | undefined;
  now?: () => number;
}

export type TranscribeStatus = 'busy' | 'skip' | 'done' | 'failed' | 'retry';

export interface TranscribeOutcome {
  status: TranscribeStatus;
  code?: string;
  seconds?: number;
  durationMs?: number;
}

/** Codes worth another attempt; a timeout only once (criterion 12, break H5). */
export function retryable(code: string, status: number | undefined, attemptsMade: number): boolean {
  if (code === 'ai_timeout') return attemptsMade < 1;
  if (code === 'ai_unreachable' || code === 'ai_rate_limited') return true;
  return code === 'ai_provider_error' && (status === undefined || status >= 500);
}

export function createTranscribeClient(privateHostsEnv: string, timeoutMs: number): AiClient {
  return createAiClient({
    privateHosts: parsePrivateHosts(privateHostsEnv),
    timeoutMs: Math.min(timeoutMs, TRANSCRIBE_TIMEOUT_MS),
  });
}

/**
 * One `transcribe` job. `attemptsMade` is BullMQ's count of earlier failed runs; on a retryable
 * failure before the last attempt the job throws so BullMQ tries again, the transcript stays pending.
 */
export async function processTranscribe(
  db: Db,
  data: unknown,
  options: TranscribeOptions,
  attempts: { made: number; max: number } = { made: 0, max: 1 },
): Promise<TranscribeOutcome> {
  const parsed = transcribeSchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid transcribe payload');
  const job: TranscribeJobRef = parsed.data;
  const release = await takeSlot(
    options.redis,
    slotsKey(job.companyId),
    TRANSCRIBE_IN_FLIGHT_PER_COMPANY,
    SLOT_LIFETIME_MS,
  );
  if (!release) return { status: 'busy' };
  try {
    const prepared = await prepareTranscription(db, options.cipher, job);
    if (prepared.kind === 'skip') return { status: 'skip' };
    if (prepared.kind === 'failed') {
      await publish(options, prepared.changed);
      return { status: 'failed', code: prepared.reason };
    }
    const meta = {
      connectionId: prepared.connectionId,
      model: prepared.model,
      seconds: prepared.seconds,
      durationMs: 0,
    };
    const file = await options.store.get(prepared.key);
    if (!file) {
      const changed = await applyTranscription(
        db,
        job,
        { error: 'media_not_stored', noCall: true },
        meta,
      );
      if (changed) await publish(options, changed);
      return { status: 'failed', code: 'media_not_stored' };
    }
    const now = options.now ?? Date.now;
    const started = now();
    let result: TranscriptionResult;
    try {
      result = await options.client.transcribe(prepared.conn, {
        model: prepared.model,
        file,
        fileName: prepared.fileName,
        mimetype: prepared.mimetype,
      });
    } catch (err) {
      const e = err instanceof AiError ? err : new AiError('ai_unreachable');
      meta.durationMs = now() - started;
      const last = attempts.made + 1 >= attempts.max;
      if (!last && retryable(e.code, e.status, e.code === 'ai_timeout' ? attempts.made : 0)) {
        return { status: 'retry', code: e.code, durationMs: meta.durationMs };
      }
      result = { error: e.code, billed: e.code === 'ai_timeout' };
    }
    meta.durationMs = now() - started;
    const changed = await applyTranscription(db, job, result, meta);
    if (changed) await publish(options, changed);
    if ('error' in result)
      return { status: 'failed', code: result.error, durationMs: meta.durationMs };
    return { status: 'done', seconds: meta.seconds, durationMs: meta.durationMs };
  } finally {
    await release();
  }
}

async function publish(
  options: TranscribeOptions,
  changed: { agencyId: string; companyId: string; conversationId: string },
): Promise<void> {
  if (!options.realtime) return;
  await options.realtime(conversationEvent(changed, 'message')).catch(() => undefined);
}

/** A transient failure to hand back to BullMQ's backoff. */
export class TranscribeRetry extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'TranscribeRetry';
  }
}

/** The `transcribe` consumer; a busy company's job goes back to delayed (criterion 15). */
export function startTranscribeWorker(
  db: Db,
  options: TranscribeOptions & { concurrency?: number },
): Worker {
  return new Worker(
    TRANSCRIBE_QUEUE,
    async (j: Job, token?: string) => {
      const r = await processTranscribe(db, j.data, options, {
        made: j.attemptsMade,
        max: j.opts.attempts ?? 1,
      });
      if (r.status === 'busy') {
        await j.moveToDelayed(Date.now() + TRANSCRIBE_BUSY_RETRY_MS, token);
        throw new DelayedError();
      }
      if (r.status === 'retry') throw new TranscribeRetry(r.code ?? 'ai_unreachable');
      return r;
    },
    {
      connection: options.redis.duplicate(),
      prefix: options.prefix,
      concurrency: options.concurrency ?? 4,
    },
  );
}
