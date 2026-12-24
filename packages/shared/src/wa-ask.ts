import { createHash } from 'node:crypto';
import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { forOldReaders, ofWorkspace } from './legacy-names.js';

// One-off questions of the api to the gateway that holds a number (61-crm-tools door 4, AD-080):
// is this phone on WhatsApp, and which photo does this contact show. The api waits for the answer
// in Redis; a question older than that wait is dropped, so nothing is asked for nobody.

/** The Redis commands these need (ioredis' `Redis` fits). */
export interface AskRedis {
  set(key: string, value: string, unit: 'EX', seconds: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
  eval(script: string, keys: number, ...args: (string | number)[]): Promise<unknown>;
}

const uuid = z.string().uuid();
const question = {
  numberId: uuid,
  workspaceId: uuid,
  askId: uuid,
  at: z.string().datetime(),
};

/** A queue for each kind, consumed only by the lock holder: photos never hold up a person. */
export const waAskQueueName = (numberId: string) => `wa-ask-${numberId}`;
export const waPhotoQueueName = (numberId: string) => `wa-photo-${numberId}`;

export const WA_ASK_WAIT_MS = 12_000;
export const WA_PHOTO_WAIT_MS = 30_000;
const ANSWER_TTL_S = 60;
const POLL_MS = 150;

export const waAskSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.ask'),
    ...question,
    phone: z.string().regex(/^\d{8,15}$/),
  }),
);
export type WaAsk = z.infer<typeof waAskSchema>;

export const waPhotoSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.photo'),
    ...question,
    jid: z.string().regex(/^(\d{8,15}@s\.whatsapp\.net|\d+@lid)$/),
    /** Where the picture goes in object storage. */
    key: z.string().min(1).max(200),
  }),
);
export type WaPhoto = z.infer<typeof waPhotoSchema>;

export const waAskAnswerSchema = z.union([
  z.object({ jid: z.string().nullable(), lid: z.string().nullable() }).strict(),
  z.object({ failed: z.literal(true) }).strict(),
]);
export type WaAskAnswer = z.infer<typeof waAskAnswerSchema>;

export const waPhotoAnswerSchema = z.object({ photo: z.enum(['stored', 'none', 'failed']) });
export type WaPhotoAnswer = z.infer<typeof waPhotoAnswerSchema>;

const answerKey = (askId: string) => `wa:answer:${askId}`;

/** The gateway's side: leaves the answer for the api that waits. */
export async function answerQuestion(
  redis: AskRedis,
  askId: string,
  answer: WaAskAnswer | WaPhotoAnswer,
): Promise<void> {
  await redis.set(answerKey(askId), JSON.stringify(answer), 'EX', ANSWER_TTL_S);
}

async function ask<T>(
  redis: AskRedis,
  job: WaAsk | WaPhoto,
  answer: z.ZodType<T>,
  options: { prefix?: string | undefined; waitMs: number; signal?: AbortSignal | undefined },
): Promise<T | null> {
  const name = job.type === 'wa.ask' ? waAskQueueName : waPhotoQueueName;
  const queue = new Queue(name(job.numberId), {
    connection: redis as unknown as ConnectionOptions,
    prefix: options.prefix,
  });
  try {
    await queue.add(job.type, await forOldReaders(job), {
      jobId: `ask-${job.askId}`,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    });
    const until = Date.now() + options.waitMs;
    while (Date.now() < until && !options.signal?.aborted) {
      const raw = await redis.getdel(answerKey(job.askId));
      if (raw) return answer.parse(JSON.parse(raw));
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    await queue.remove(`ask-${job.askId}`).catch(() => undefined);
    return null;
  } finally {
    await queue.close();
  }
}

type Input<T> = Omit<T, 'type' | 'at'>;
interface AskOptions {
  prefix?: string | undefined;
  waitMs?: number | undefined;
  /** Stops waiting, as when nobody answers. */
  signal?: AbortSignal | undefined;
}

/** Whether a phone is on WhatsApp and under which ids; null when nobody answered in time. */
export const askLookup = (redis: AskRedis, input: Input<WaAsk>, options: AskOptions = {}) =>
  ask(
    redis,
    waAskSchema.parse({ type: 'wa.ask', ...input, at: new Date().toISOString() }),
    waAskAnswerSchema,
    { ...options, waitMs: options.waitMs ?? WA_ASK_WAIT_MS },
  );

/** Has the gateway store the photo a contact shows; null when nobody answered in time. */
export const askPhoto = (redis: AskRedis, input: Input<WaPhoto>, options: AskOptions = {}) =>
  ask(
    redis,
    waPhotoSchema.parse({ type: 'wa.photo', ...input, at: new Date().toISOString() }),
    waPhotoAnswerSchema,
    { ...options, waitMs: options.waitMs ?? WA_PHOTO_WAIT_MS },
  );

/** Phones not known to WhatsApp looked up per number and day, and photos asked for. */
export const LOOKUPS_PER_DAY = 50;
export const PHOTOS_PER_DAY = 300;

const TAKE = `
if redis.call('sismember', KEYS[1], ARGV[1]) == 1 then return 1 end
if redis.call('scard', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('sadd', KEYS[1], ARGV[1])
redis.call('expire', KEYS[1], 172800)
return 1`;

const dayOf = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);

/**
 * Takes one of the number's questions of the day; false when none is left. The same subject asked
 * again counts once, and only its hash is kept (61-crm-tools criteria 6, 13).
 */
export async function takeQuestion(
  redis: AskRedis,
  kind: 'lookup' | 'photo',
  numberId: string,
  subject: string,
  options: { max?: number; now?: Date } = {},
): Promise<boolean> {
  const max = options.max ?? (kind === 'lookup' ? LOOKUPS_PER_DAY : PHOTOS_PER_DAY);
  const key = `wa:asked:${kind}:${numberId}:${dayOf(options.now ?? new Date())}`;
  const hash = createHash('sha256').update(`${numberId}:${subject}`).digest('hex');
  return (await redis.eval(TAKE, 1, key, hash, max)) === 1;
}
