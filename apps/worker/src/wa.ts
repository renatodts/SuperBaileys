import {
  applyMessageUpdate,
  applyWaStatus,
  type Changed,
  type Db,
  ingestInbound,
  touchLastMessage,
} from '@superbaileys/db';
import {
  publishRealtime,
  type RealtimeEvent,
  WA_JOB_OPTIONS,
  WA_QUEUES,
  type WaMessageUpdate,
  waInboundSchema,
  waMessageUpdateSchema,
  waSendExpirySchema,
  waSendQueueName,
  waSessionStatusSchema,
} from '@superbaileys/shared';
import { type ConnectionOptions, type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { z } from 'zod';

/** Anything that can publish realtime events (AD-016); tests pass a recorder. */
export type RealtimeSink = (event: RealtimeEvent) => Promise<void>;

export const redisRealtime =
  (redis: Redis): RealtimeSink =>
  (event) =>
    publishRealtime(redis, event);

const conversationEvent = (c: Changed, kind: 'conversation' | 'message'): RealtimeEvent => ({
  agencyId: c.agencyId,
  companyId: c.companyId,
  conversationId: c.conversationId,
  kind,
});

/** Thrown to have BullMQ retry an update whose message is not stored yet (break H2). */
export class MessageNotStoredYet extends Error {
  constructor() {
    super('message not stored yet');
  }
}

function parse<S extends z.ZodType>(schema: S, data: unknown, name: string): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    // Invalid payloads fail once, without retries (criterion 25).
    throw new UnrecoverableError(`invalid ${name} payload: ${parsed.error.issues.length} issue(s)`);
  }
  return parsed.data;
}

/** `wa.session.status` -> the number's row (criteria 4, 24). Returns whether a row changed. */
export async function processWaStatus(
  db: Db,
  data: unknown,
  realtime?: RealtimeSink,
): Promise<boolean> {
  const e = parse(waSessionStatusSchema, data, 'wa.session.status');
  const changed = await applyWaStatus(db, {
    numberId: e.numberId,
    agencyId: e.agencyId,
    companyId: e.companyId,
    sessionToken: e.sessionToken,
    sessionStart: e.sessionStart,
    gatewayId: e.gatewayId,
    status: e.status,
    reason: e.reason,
    phone: e.phone,
    at: new Date(e.at),
  });
  // Panels refetch the number list; heartbeats alone do not change what they show.
  if (changed && e.status !== 'heartbeat' && realtime) {
    await realtime({
      agencyId: e.agencyId,
      companyId: e.companyId,
      kind: 'number',
      numberId: e.numberId,
    });
  }
  return changed;
}

/**
 * `wa.message.inbound` -> contact, conversation and message (03-inbox criteria 9-11, 22), then a
 * realtime event; also bumps the number's `last_message_at`. Idempotent: a retry (AD-014) or a
 * repeat stores nothing twice. Returns the conversation, or null when nothing changed.
 */
export async function processWaInbound(
  db: Db,
  data: unknown,
  realtime?: RealtimeSink,
): Promise<Changed | null> {
  const e = parse(waInboundSchema, data, 'wa.message.inbound');
  await touchLastMessage(
    db,
    { id: e.numberId, agencyId: e.agencyId, companyId: e.companyId },
    new Date(e.at),
  );
  const changed = await ingestInbound(db, e);
  if (changed && realtime) await realtime(conversationEvent(changed, 'message'));
  return changed;
}

/**
 * `wa.message.update` -> the stored message (03-inbox criteria 20, 21). An update for a message
 * not stored yet throws `MessageNotStoredYet` so the queue retries it, except on the last
 * attempt, where it is dropped (`isLastAttempt`).
 */
export async function processWaUpdate(
  db: Db,
  data: unknown,
  options: { realtime?: RealtimeSink; isLastAttempt?: boolean } = {},
): Promise<WaMessageUpdate> {
  const e = parse(waMessageUpdateSchema, data, 'wa.message.update');
  if (e.change === 'sent') {
    await touchLastMessage(
      db,
      { id: e.numberId, agencyId: e.agencyId, companyId: e.companyId },
      new Date(e.at),
    );
  }
  const result = await applyMessageUpdate(db, e);
  if (result === 'missing') {
    if (!options.isLastAttempt) throw new MessageNotStoredYet();
  } else if (result && options.realtime) {
    await options.realtime(conversationEvent(result, 'message'));
  }
  return e;
}

const WAITING_STATES = new Set(['waiting', 'delayed', 'prioritized', 'waiting-children']);

/**
 * `wa.message.expire`: removes the send job if it is still waiting and reports it `failed`
 * `expired`, whether or not a gateway holds the number (criterion 21). Returns whether it expired one.
 */
export async function processWaSendExpiry(
  connection: ConnectionOptions,
  data: unknown,
  prefix?: string,
): Promise<boolean> {
  const e = parse(waSendExpirySchema, data, 'wa.message.expire');
  const send = new Queue(waSendQueueName(e.numberId), { connection, prefix });
  const updates = new Queue(WA_QUEUES.messageUpdate, { connection, prefix });
  try {
    const job = await send.getJob(e.clientMessageId);
    if (!job) return false;
    const state = await job.getState();
    if (!WAITING_STATES.has(state)) return false;
    try {
      await job.remove();
    } catch {
      return false; // picked up meanwhile: the gateway decides
    }
    const update: WaMessageUpdate = waMessageUpdateSchema.parse({
      type: 'wa.message.update',
      numberId: e.numberId,
      agencyId: e.agencyId,
      companyId: e.companyId,
      at: new Date().toISOString(),
      change: 'failed',
      reason: 'expired',
      clientMessageId: e.clientMessageId,
    });
    await updates.add(update.type, update, WA_JOB_OPTIONS);
    return true;
  } finally {
    await Promise.all([send.close(), updates.close()]);
  }
}

/** Starts the worker's consumers of the gateway's events. */
export function startWaWorkers(
  redis: Redis,
  db: Db,
  options: { prefix?: string; realtime?: RealtimeSink } = {},
): Worker[] {
  const connection = redis.duplicate();
  const common = { connection, prefix: options.prefix };
  const realtime = options.realtime ?? redisRealtime(redis);
  const lastAttempt = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  return [
    new Worker(WA_QUEUES.sessionStatus, (job: Job) => processWaStatus(db, job.data, realtime), {
      ...common,
      // in order, so a session's events apply in the order the gateway published them
      concurrency: 1,
    }),
    // Inbox consumers run one job at a time: order inside a conversation without BullMQ groups
    // (AD-013, AD-005).
    new Worker(WA_QUEUES.inbound, (job: Job) => processWaInbound(db, job.data, realtime), {
      ...common,
      concurrency: 1,
    }),
    new Worker(
      WA_QUEUES.messageUpdate,
      (job: Job) => processWaUpdate(db, job.data, { realtime, isLastAttempt: lastAttempt(job) }),
      { ...common, concurrency: 1 },
    ),
    new Worker(
      WA_QUEUES.sendExpiry,
      (job: Job) => processWaSendExpiry(redis, job.data, options.prefix),
      { ...common, concurrency: 2 },
    ),
  ];
}
