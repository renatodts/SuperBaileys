import { applyWaStatus, type Db, touchLastMessage } from '@superbaileys/db';
import {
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

function parse<S extends z.ZodType>(schema: S, data: unknown, name: string): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    // Invalid payloads fail once, without retries (criterion 25).
    throw new UnrecoverableError(`invalid ${name} payload: ${parsed.error.issues.length} issue(s)`);
  }
  return parsed.data;
}

/** `wa.session.status` -> the number's row (criteria 4, 24). Returns whether a row changed. */
export async function processWaStatus(db: Db, data: unknown): Promise<boolean> {
  const e = parse(waSessionStatusSchema, data, 'wa.session.status');
  return applyWaStatus(db, {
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
}

/** `wa.message.inbound` -> `last_message_at` (criterion 22). Messages are stored by the inbox milestone. */
export async function processWaInbound(db: Db, data: unknown): Promise<void> {
  const e = parse(waInboundSchema, data, 'wa.message.inbound');
  await touchLastMessage(
    db,
    { id: e.numberId, agencyId: e.agencyId, companyId: e.companyId },
    new Date(e.at),
  );
}

/** `wa.message.update`: a `sent` counts as the number's last message; the rest is the inbox's. */
export async function processWaUpdate(db: Db, data: unknown): Promise<WaMessageUpdate> {
  const e = parse(waMessageUpdateSchema, data, 'wa.message.update');
  if (e.change === 'sent') {
    await touchLastMessage(
      db,
      { id: e.numberId, agencyId: e.agencyId, companyId: e.companyId },
      new Date(e.at),
    );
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
export function startWaWorkers(redis: Redis, db: Db, options: { prefix?: string } = {}): Worker[] {
  const connection = redis.duplicate();
  const common = { connection, prefix: options.prefix };
  return [
    new Worker(WA_QUEUES.sessionStatus, (job: Job) => processWaStatus(db, job.data), {
      ...common,
      // in order, so a session's events apply in the order the gateway published them
      concurrency: 1,
    }),
    new Worker(WA_QUEUES.inbound, (job: Job) => processWaInbound(db, job.data), {
      ...common,
      concurrency: 4,
    }),
    new Worker(WA_QUEUES.messageUpdate, (job: Job) => processWaUpdate(db, job.data), {
      ...common,
      concurrency: 4,
    }),
    new Worker(
      WA_QUEUES.sendExpiry,
      (job: Job) => processWaSendExpiry(redis, job.data, options.prefix),
      { ...common, concurrency: 2 },
    ),
  ];
}
