import {
  applyContactNames,
  applyGroupUpdate,
  applyMediaResult,
  applyMessageUpdate,
  applyWaStatus,
  autoTranscription,
  BOT_SEND_PRIORITY,
  type BotOutcome,
  botOnEnter,
  botOnIdle,
  botOnInbound,
  botOnTimeout,
  botSayStep,
  type Changed,
  type Db,
  ingestHistoryBatch,
  ingestInbound,
  isFetchedKindName,
  markSayQueued,
  mediaMaxBytes,
  mediaStateOf,
  type PersonKeys,
  type ReadReceipts,
  touchLastMessage,
  typingMoments,
} from '@superbaileys/db';
import {
  BOT_QUEUE,
  type BotSay,
  botEnterSchema,
  botIdleSchema,
  botSaySchema,
  botTimeoutSchema,
  DEFAULT_MEDIA_MAX_MB,
  enqueueBotAi,
  enqueueBotHttp,
  enqueueBotJob,
  enqueueBotMcp,
  enqueueMediaFetch,
  enqueuePresence,
  enqueueRead,
  enqueueSend,
  enqueueTranscription,
  MEDIA_QUEUES,
  mediaJobId,
  publishRealtime,
  type RealtimeEvent,
  WA_CONTACT_NAMES_QUEUE,
  WA_HISTORY_INBOUND_QUEUE,
  WA_JOB_OPTIONS,
  WA_QUEUES,
  type WaMessageUpdate,
  waContactNamesSchema,
  waGroupUpdateSchema,
  waHistoryBatchSchema,
  waInboundSchema,
  waMediaExpirySchema,
  waMediaQueueName,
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

export const conversationEvent = (c: Changed, kind: 'conversation' | 'message'): RealtimeEvent => ({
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
  media?: MediaOptions,
): Promise<Changed | null> {
  const e = parse(waInboundSchema, data, 'wa.message.inbound');
  await touchLastMessage(
    db,
    { id: e.numberId, agencyId: e.agencyId, companyId: e.companyId },
    new Date(e.at),
  );
  const changed = await ingestInbound(db, e, {
    personKeys: media?.personKeys,
    mediaMaxBytes: mediaMaxBytes(media?.maxMb ?? DEFAULT_MEDIA_MAX_MB),
  });
  // Queue the file's fetch while the row is pending, also on a retry or repeat, so an enqueue
  // lost after the commit is recovered; the job ids dedupe (04-inbox-media criterion 1, break H2).
  if (media && isFetchedKindName(e.kind) && e.media?.mediaKey && e.media.directPath) {
    const ref = {
      agencyId: e.agencyId,
      companyId: e.companyId,
      numberId: e.numberId,
      waMessageId: e.waMessageId,
    };
    const state = await mediaStateOf(db, ref);
    if (state?.status === 'pending' && !state.deleted) {
      await enqueueMediaFetch(
        media.connection,
        {
          type: 'wa.media.fetch',
          ...ref,
          at: e.at,
          chatJid: e.chatJid,
          fromMe: e.fromMe,
          // In a group the re-upload request needs the author (24-wa-groups criterion 29).
          ...(e.sender ? { participant: e.sender.jid } : {}),
          kind: e.kind as 'image' | 'audio' | 'video' | 'document' | 'sticker',
          directPath: e.media.directPath,
          mediaKey: e.media.mediaKey,
          ...(e.media.mimetype ? { mimetype: e.media.mimetype } : {}),
          ...(e.media.fileName ? { fileName: e.media.fileName } : {}),
          ...(e.media.fileLength !== undefined ? { fileLength: e.media.fileLength } : {}),
        },
        media.prefix ? { prefix: media.prefix } : {},
      );
    }
  }
  if (changed && realtime) await realtime(conversationEvent(changed, 'message'));
  // The bot's turn, on every attempt: a retry re-queues what a crash left pending (11-bot 19).
  // It needs the queue connection, which the worker always passes with `media`.
  if (media) {
    const outcome = await botOnInbound(db, {
      agencyId: e.agencyId,
      companyId: e.companyId,
      numberId: e.numberId,
      waMessageId: e.waMessageId,
      offline: e.offline,
    });
    await deliverBot(outcome, { connection: media.connection, prefix: media.prefix, realtime });
  }
  return changed;
}

/**
 * `wa.history.batch` -> messages synced from WhatsApp's history, stored quietly, and the request
 * state of an on-demand answer (26-history-sync criteria 5-9, 15, 16, 18; AD-045). Never the bot
 * (criterion 7) and never a media fetch: synced files wait for "Baixar" (criterion 10).
 * Idempotent: a retry stores nothing twice.
 */
export async function processWaHistory(
  db: Db,
  data: unknown,
  realtime?: RealtimeSink,
  media?: Pick<MediaOptions, 'maxMb' | 'personKeys'>,
): Promise<Changed[]> {
  const e = parse(waHistoryBatchSchema, data, 'wa.history.batch');
  const changed = await ingestHistoryBatch(db, e, {
    personKeys: media?.personKeys,
    mediaMaxBytes: mediaMaxBytes(media?.maxMb ?? DEFAULT_MEDIA_MAX_MB),
  });
  if (realtime) {
    for (const c of changed) await realtime(conversationEvent(c, 'message'));
    // The number's sync progress moved (28-history-progress criterion 7): ids only.
    if (changed.length > 0) {
      await realtime({
        agencyId: e.agencyId,
        companyId: e.companyId,
        kind: 'history',
        numberId: e.numberId,
      });
    }
  }
  return changed;
}

/**
 * `wa.contact.names` -> names and phones of contacts WhatsApp sends apart from messages
 * (68-contact-names, AD-087). One realtime event per batch, without an id, as after an import.
 */
export async function processWaContactNames(
  db: Db,
  data: unknown,
  realtime?: RealtimeSink,
  personKeys?: PersonKeys,
): Promise<number> {
  const e = parse(waContactNamesSchema, data, 'wa.contact.names');
  const changed = await applyContactNames(db, e, { personKeys });
  if (changed > 0) {
    await realtime?.({ agencyId: e.agencyId, companyId: e.companyId, kind: 'contact' });
  }
  return changed;
}

/**
 * `wa.group.update` -> group metadata and participants (24-wa-groups criteria 12, 31-33), then a
 * realtime `conversation` event for each group conversation it changed (criterion 23). Idempotent.
 */
export async function processWaGroupUpdate(
  db: Db,
  data: unknown,
  realtime?: RealtimeSink,
  personKeys?: PersonKeys,
): Promise<Changed[]> {
  const e = parse(waGroupUpdateSchema, data, 'wa.group.update');
  const changed = await applyGroupUpdate(db, e, { personKeys });
  if (realtime) for (const c of changed) await realtime(conversationEvent(c, 'conversation'));
  return changed;
}

/** Whether an earlier attempt of this job failed or its worker died (a stalled job). */
export const wasRetried = (job: Pick<Job, 'attemptsMade' | 'stalledCounter'>) =>
  job.attemptsMade > 0 || (job.stalledCounter ?? 0) > 0;

export interface BotDeliveryOptions {
  connection: ConnectionOptions;
  prefix?: string | undefined;
  realtime?: RealtimeSink | undefined;
}

/**
 * After the bot's transaction committed: queue its messages (priority below attendants',
 * criterion 42), its delayed jobs, and the realtime events (11-bot criteria 7, 32, 41).
 */
export async function deliverBot(outcome: BotOutcome, options: BotDeliveryOptions): Promise<void> {
  const prefix = options.prefix ? { prefix: options.prefix } : {};
  const at = new Date().toISOString();
  await queueBotRead(outcome.read, options);
  for (const s of outcome.sends) {
    if (s.say) {
      await scheduleSay(s, s.say, options);
      continue;
    }
    const { say: _none, ...send } = s;
    await enqueueSend(options.connection, { ...send, priority: BOT_SEND_PRIORITY }, prefix);
  }
  const t = outcome.changed;
  const timeout = outcome.schedule.timeout;
  if (timeout) {
    await enqueueBotJob(
      options.connection,
      {
        type: 'bot.timeout',
        agencyId: timeout.agencyId,
        companyId: timeout.companyId,
        conversationId: timeout.conversationId,
        messageId: timeout.messageId,
        at,
      },
      timeout.delayMs,
      options,
    );
  }
  const idle = outcome.schedule.idle;
  if (idle) {
    await enqueueBotJob(
      options.connection,
      {
        type: 'bot.idle',
        agencyId: idle.agencyId,
        companyId: idle.companyId,
        conversationId: idle.conversationId,
        runId: idle.runId,
        turn: idle.turn,
        at,
      },
      idle.delayMs,
      options,
    );
  }
  const ai = outcome.schedule.ai;
  if (ai) {
    await enqueueBotAi(
      options.connection,
      {
        type: 'bot.ai',
        agencyId: ai.agencyId,
        companyId: ai.companyId,
        conversationId: ai.conversationId,
        runId: ai.runId,
        turn: ai.turn,
        at,
      },
      ai.delayMs,
      options,
    );
  }
  if (outcome.schedule.mcp) {
    await enqueueBotMcp(
      options.connection,
      { type: 'bot.mcp', ...outcome.schedule.mcp, at },
      prefix,
    );
  }
  if (outcome.schedule.http) {
    await enqueueBotHttp(
      options.connection,
      { type: 'bot.http', ...outcome.schedule.http, at },
      options,
    );
  }
  if (options.realtime) {
    if (t) await options.realtime(conversationEvent(t, 'message'));
    if (outcome.contactId && t) {
      await options.realtime({
        agencyId: t.agencyId,
        companyId: t.companyId,
        kind: 'contact',
        contactId: outcome.contactId,
      });
    }
    // the board and the contact's deals refresh live (57-flow-deal-step criterion 5)
    for (const d of outcome.deals ?? []) {
      if (!t) break;
      await options.realtime({
        agencyId: t.agencyId,
        companyId: t.companyId,
        kind: 'deal',
        dealId: d.dealId,
        contactId: d.contactId,
      });
    }
  }
}

/**
 * A planned message (43-bot-typing criterion 5): `bot.say` typing at `typingAt` and every 8 s
 * while more than 10 s remain, and `send` at `dueAt`. Job ids dedupe a re-plan of a retry.
 */
async function scheduleSay(
  s: BotOutcome['sends'][number],
  say: NonNullable<BotOutcome['sends'][number]['say']>,
  options: BotDeliveryOptions,
): Promise<void> {
  const now = Date.now();
  const base = {
    type: 'bot.say' as const,
    agencyId: s.agencyId,
    companyId: s.companyId,
    conversationId: say.conversationId,
    messageId: say.messageId,
    at: new Date(now).toISOString(),
  };
  const due = new Date(say.dueAt);
  const moments = typingMoments({ typingAt: new Date(say.typingAt), dueAt: due });
  for (const [n, m] of moments.entries()) {
    if (m.getTime() < now && n < moments.length - 1) continue;
    await enqueueBotJob(
      options.connection,
      { ...base, step: 'typing', ...(n ? { n } : {}) },
      m.getTime() - now,
      options,
    );
  }
  await enqueueBotJob(options.connection, { ...base, step: 'send' }, due.getTime() - now, options);
}

/**
 * The bot's read receipts (AD-074), queued before its typing or message. Already stamped, so a
 * failure costs only the blue ticks, never the reply: it is swallowed here.
 */
async function queueBotRead(
  read: ReadReceipts | null | undefined,
  options: BotDeliveryOptions,
): Promise<void> {
  if (!read) return;
  try {
    await enqueueRead(
      options.connection,
      {
        numberId: read.numberId,
        agencyId: read.agencyId,
        companyId: read.companyId,
        keys: read.keys,
      },
      options.prefix ? { prefix: options.prefix } : {},
    );
  } catch {
    // the reply goes on without the ticks; the rows stay stamped (AD-074)
  }
}

/**
 * `bot.say` (43-bot-typing criteria 7, 8, 10-12): the guard runs under the conversation lock; a
 * send is queued with the message's `clientMessageId` first and marked after, so a crash between
 * the two re-queues the same id (AD-011) instead of losing the message.
 */
export async function processBotSay(
  db: Db,
  job: BotSay,
  options: BotDeliveryOptions,
): Promise<string> {
  const outcome = await botSayStep(db, job);
  const prefix = options.prefix ? { prefix: options.prefix } : {};
  if (outcome.kind === 'presence' || outcome.kind === 'send') {
    await queueBotRead(outcome.read, options);
  }
  if (outcome.kind === 'presence') {
    await enqueuePresence(
      options.connection,
      {
        numberId: outcome.presence.numberId,
        agencyId: outcome.presence.agencyId,
        companyId: outcome.presence.companyId,
        to: outcome.presence.to,
        state: 'composing',
      },
      prefix,
    );
  } else if (outcome.kind === 'send') {
    // claimed (and the turn committed) under the lock before this (56-bot-reevaluate criterion 2)
    await enqueueSend(options.connection, { ...outcome.send, priority: BOT_SEND_PRIORITY }, prefix);
    if (outcome.outcome) await deliverBot(outcome.outcome, options);
  }
  if ((outcome.kind === 'send' || outcome.kind === 'cancelled') && options.realtime) {
    await options.realtime(conversationEvent(outcome.changed, 'message'));
  }
  return outcome.kind;
}

/**
 * `bot-events` jobs: `bot.timeout` (criterion 32), `bot.idle` (criterion 41), `bot.say` and
 * `bot.enter`, a queue's bot starting (75-queue-bot).
 */
export async function processBotJob(
  db: Db,
  data: unknown,
  options: BotDeliveryOptions & { retried?: boolean },
): Promise<BotOutcome> {
  const type = (data as { type?: string } | null)?.type;
  if (type === 'bot.say') {
    await processBotSay(db, parse(botSaySchema, data, 'bot.say'), options);
    return { sends: [], schedule: {}, changed: null, contactId: null };
  }
  const outcome =
    type === 'bot.idle'
      ? await botOnIdle(db, parse(botIdleSchema, data, 'bot.idle'))
      : type === 'bot.enter'
        ? await botOnEnter(db, parse(botEnterSchema, data, 'bot.enter'), new Date(), {
            retried: options.retried === true,
          })
        : await botOnTimeout(db, parse(botTimeoutSchema, data, 'bot.timeout'), new Date(), {
            retried: options.retried === true,
          });
  await deliverBot(outcome, options);
  return outcome;
}

export interface MediaOptions {
  connection: ConnectionOptions;
  prefix?: string | undefined;
  /** `WA_MEDIA_MAX_MB` (criterion 4). */
  maxMb?: number;
  /** Knows who was erased (93-privacy, AD-113). */
  personKeys?: PersonKeys | undefined;
}

/**
 * `wa.media.expire` (criterion 24): a file still pending when its request expires (24 h, or 15 min
 * when a person asked; a later request is left alone) is failed `expired` and its
 * waiting fetch job removed, whoever holds the number. Returns whether it changed a message.
 */
export async function processMediaExpiry(
  db: Db,
  connection: ConnectionOptions,
  data: unknown,
  options: { prefix?: string | undefined; realtime?: RealtimeSink } = {},
): Promise<boolean> {
  const e = parse(waMediaExpirySchema, data, 'wa.media.expire');
  const ref = {
    agencyId: e.agencyId,
    companyId: e.companyId,
    numberId: e.numberId,
    waMessageId: e.waMessageId,
  };
  const queue = new Queue(waMediaQueueName(e.numberId), { connection, prefix: options.prefix });
  try {
    const job = await queue.getJob(mediaJobId(e.numberId, e.waMessageId, e.attempt));
    if (job && WAITING_STATES.has(await job.getState())) await job.remove().catch(() => undefined);
  } finally {
    await queue.close();
  }
  const result = await applyMediaResult(db, {
    ...ref,
    status: 'failed',
    reason: 'expired',
    requestedBy: e.at,
  });
  if (result && result !== 'missing') {
    if (options.realtime) await options.realtime(conversationEvent(result, 'message'));
    return true;
  }
  return false;
}

/**
 * `wa.message.update` -> the stored message (03-inbox criteria 20, 21). An update for a message
 * not stored yet throws `MessageNotStoredYet` so the queue retries it, except on the last
 * attempt, where it is dropped (`isLastAttempt`).
 */
export async function processWaUpdate(
  db: Db,
  data: unknown,
  options: {
    realtime?: RealtimeSink;
    isLastAttempt?: boolean;
    /** Knows who was erased (93-privacy, AD-113). */
    personKeys?: PersonKeys | undefined;
    /** 27-audio-transcription criterion 3: where to queue the transcript of a stored audio. */
    transcribe?: { connection: ConnectionOptions; prefix?: string | undefined };
  } = {},
): Promise<WaMessageUpdate> {
  const e = parse(waMessageUpdateSchema, data, 'wa.message.update');
  if (e.change === 'sent') {
    await touchLastMessage(
      db,
      { id: e.numberId, agencyId: e.agencyId, companyId: e.companyId },
      new Date(e.at),
    );
  }
  const change = e.change;
  const mediaResult =
    change === 'media' && e.media
      ? await applyMediaResult(db, {
          agencyId: e.agencyId,
          companyId: e.companyId,
          numberId: e.numberId,
          waMessageId: e.waMessageId ?? '',
          status: e.media.status,
          key: e.media.key,
          size: e.media.size,
          reason: e.media.reason,
          requestedBy: e.media.askedAt,
        })
      : null;
  const result =
    change === 'media' ? mediaResult : await applyMessageUpdate(db, { ...e, change }, options);
  if (result === 'missing') {
    if (!options.isLastAttempt) throw new MessageNotStoredYet();
  } else if (result) {
    // a stored audio may start its transcript; the message is committed, so a lost enqueue
    // leaves it `pending` until it reads as stale and "Tentar de novo" appears (criterion 16)
    if (mediaResult && mediaResult !== 'missing' && mediaResult.stored && options.transcribe) {
      const job = await autoTranscription(db, mediaResult);
      if (job) {
        await enqueueTranscription(options.transcribe.connection, job, {
          prefix: options.transcribe.prefix,
        });
      }
    }
    if (options.realtime) {
      await options.realtime(conversationEvent(result, 'message'));
      const { agencyId, companyId, dealId } = result as Changed;
      if (dealId) await options.realtime({ agencyId, companyId, kind: 'deal', dealId });
    }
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
  options: {
    prefix?: string;
    realtime?: RealtimeSink;
    mediaMaxMb?: number;
    personKeys?: PersonKeys;
  } = {},
): Worker[] {
  const connection = redis.duplicate();
  const common = { connection, prefix: options.prefix };
  const realtime = options.realtime ?? redisRealtime(redis);
  const lastAttempt = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  const media: MediaOptions = {
    connection: redis,
    prefix: options.prefix,
    ...(options.mediaMaxMb ? { maxMb: options.mediaMaxMb } : {}),
    personKeys: options.personKeys,
  };
  return [
    new Worker(WA_QUEUES.sessionStatus, (job: Job) => processWaStatus(db, job.data, realtime), {
      ...common,
      // in order, so a session's events apply in the order the gateway published them
      concurrency: 1,
    }),
    // Inbox consumers run one job at a time: order inside a conversation without BullMQ groups
    // (AD-013, AD-005).
    new Worker(WA_QUEUES.inbound, (job: Job) => processWaInbound(db, job.data, realtime, media), {
      ...common,
      concurrency: 1,
    }),
    // Group messages: same consumer, own lane, so chatter never delays one-to-one (AD-043).
    new Worker(
      WA_QUEUES.groupInbound,
      (job: Job) => processWaInbound(db, job.data, realtime, media),
      { ...common, concurrency: 1 },
    ),
    // History: own lane, one batch at a time, so a first sync never delays live messages
    // (26-history-sync criterion 2).
    new Worker(
      WA_HISTORY_INBOUND_QUEUE,
      (job: Job) => processWaHistory(db, job.data, realtime, media),
      { ...common, concurrency: 1 },
    ),
    // Names: own lane, so an address book of thousands never delays a message.
    new Worker(
      WA_CONTACT_NAMES_QUEUE,
      (job: Job) => processWaContactNames(db, job.data, realtime, options.personKeys),
      { ...common, concurrency: 1 },
    ),
    new Worker(
      WA_QUEUES.groupUpdate,
      (job: Job) => processWaGroupUpdate(db, job.data, realtime, options.personKeys),
      {
        ...common,
        concurrency: 1,
      },
    ),
    new Worker(
      WA_QUEUES.messageUpdate,
      (job: Job) =>
        processWaUpdate(db, job.data, {
          realtime,
          isLastAttempt: lastAttempt(job),
          personKeys: options.personKeys,
          transcribe: { connection: redis, prefix: options.prefix },
        }),
      { ...common, concurrency: 1 },
    ),
    new Worker(
      WA_QUEUES.sendExpiry,
      (job: Job) => processWaSendExpiry(redis, job.data, options.prefix),
      { ...common, concurrency: 2 },
    ),
    new Worker(
      BOT_QUEUE,
      (job: Job) =>
        processBotJob(db, job.data, {
          connection: redis,
          prefix: options.prefix,
          realtime,
          retried: wasRetried(job),
        }),
      { ...common, concurrency: 1 },
    ),
    new Worker(
      MEDIA_QUEUES.expiry,
      (job: Job) => processMediaExpiry(db, redis, job.data, { prefix: options.prefix, realtime }),
      { ...common, concurrency: 1 },
    ),
  ];
}
