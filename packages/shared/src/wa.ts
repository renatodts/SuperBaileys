import { randomUUID } from 'node:crypto';
import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';

/**
 * WhatsApp event contracts (AD-011). The gateway only translates WhatsApp into these events and
 * these events into WhatsApp; every rule about what is stored lives in the worker.
 * BullMQ forbids `:` in queue names, hence dashes.
 */
export const WA_QUEUES = {
  sessionStatus: 'wa-session-status',
  inbound: 'wa-inbound',
  messageUpdate: 'wa-message-update',
  sendExpiry: 'wa-send-expiry',
} as const;

/** One send queue per number, consumed only by the gateway holding the number's lock. */
export const waSendQueueName = (numberId: string) => `wa-send-${numberId}`;

/** Redis keys and channels shared by the gateway, worker and CLI (AD-009). */
export const WA_KEYS = {
  control: 'wa:control',
  lock: (numberId: string) => `wa:lock:${numberId}`,
  qr: (numberId: string) => `wa:qr:${numberId}`,
  pairRequest: (numberId: string) => `wa:pair:${numberId}`,
  pairCode: (numberId: string) => `wa:pair-code:${numberId}`,
  sent: (clientMessageId: string) => `wa:sent:${clientMessageId}`,
} as const;

export const WA_QR_TTL_S = 60;
export const WA_PAIR_TTL_S = 300;
export const WA_SENT_TTL_S = 7 * 24 * 3600;
export const WA_SEND_EXPIRY_MS = 24 * 3600 * 1000;

/** Every WhatsApp job: gone from Redis once done, kept a day when it fails (criterion 25). */
export const WA_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 86_400 },
  attempts: 1,
} as const;

/**
 * Inbound messages and message updates (AD-014): the job is the only copy of a customer's
 * message, so a failure is retried (8 attempts, 2 s doubling) and kept a week. Consumers are
 * idempotent (03-inbox criteria 9, 10, 20, 38).
 */
export const WA_EVENT_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 7 * 86_400 },
  attempts: 8,
  backoff: { type: 'exponential', delay: 2_000 },
} as const;

const uuid = z.string().uuid();
const iso = z.string().datetime();

const tenant = {
  numberId: uuid,
  agencyId: uuid,
  companyId: uuid,
  at: iso,
};

export const WA_SESSION_STATUSES = [
  'connecting',
  'qr',
  'pairing_code',
  'connected',
  'reconnecting',
  'disconnected',
  'logged_out',
  'forbidden',
  'qr_expired',
  'heartbeat',
] as const;

export const waSessionStatusSchema = z.object({
  type: z.literal('wa.session.status'),
  ...tenant,
  sessionToken: z.string().min(8),
  sessionStart: z.boolean(),
  gatewayId: z.string().min(1),
  status: z.enum(WA_SESSION_STATUSES),
  reason: z.string().optional(),
  qr: z.string().optional(),
  pairingCode: z.string().optional(),
  phone: z.string().regex(/^\d+$/).optional(),
  attempt: z.number().int().optional(),
});
export type WaSessionStatus = z.infer<typeof waSessionStatusSchema>;

export const WA_MESSAGE_KINDS = [
  'text',
  'image',
  'audio',
  'video',
  'document',
  'sticker',
  'location',
  'contact',
  'other',
] as const;

export const waInboundSchema = z.object({
  type: z.literal('wa.message.inbound'),
  ...tenant,
  waMessageId: z.string().min(1),
  chatJid: z.string().min(1),
  chatJidAlt: z.string().optional(),
  fromMe: z.boolean(),
  pushName: z.string().optional(),
  /** WhatsApp's message time, seconds since epoch. */
  timestamp: z.number().int().nonnegative(),
  kind: z.enum(WA_MESSAGE_KINDS),
  text: z.string().optional(),
  caption: z.string().optional(),
  media: z
    .object({
      mimetype: z.string().optional(),
      fileName: z.string().optional(),
      fileLength: z.number().nonnegative().optional(),
      seconds: z.number().nonnegative().optional(),
      ptt: z.boolean().optional(),
      directPath: z.string().optional(),
      mediaKey: z.string().optional(),
    })
    .optional(),
  location: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
  quotedId: z.string().optional(),
  /** WhatsApp's forwarding score (14-forwarded); a bad value parses as absent, never drops the message. */
  forwardingScore: z.number().int().positive().optional().catch(undefined),
  /** True when WhatsApp delivered it in the offline batch (upsert type `append`). */
  offline: z.boolean(),
});
export type WaInbound = z.infer<typeof waInboundSchema>;

export const WA_MESSAGE_CHANGES = [
  'sent',
  'delivered',
  'read',
  'played',
  'failed',
  'edited',
  'deleted',
  'reaction',
  /** The gateway stored (or failed to store) a received file (04-inbox-media door 2). */
  'media',
] as const;

export const waMessageUpdateSchema = z.object({
  type: z.literal('wa.message.update'),
  ...tenant,
  /** Absent only for a send that failed before WhatsApp gave it an id. */
  waMessageId: z.string().optional(),
  chatJid: z.string().optional(),
  fromMe: z.boolean().optional(),
  change: z.enum(WA_MESSAGE_CHANGES),
  text: z.string().optional(),
  emoji: z.string().optional(),
  reactorJid: z.string().optional(),
  reason: z.string().optional(),
  clientMessageId: uuid.optional(),
  media: z
    .object({
      status: z.enum(['stored', 'failed']),
      key: z.string().min(1).optional(),
      size: z.number().int().nonnegative().optional(),
      reason: z.string().optional(),
    })
    .optional(),
});
export type WaMessageUpdate = z.infer<typeof waMessageUpdateSchema>;

/** Digits of a phone number, or a user JID (phone or LID). Groups and broadcasts are refused. */
export const waRecipientSchema = z
  .string()
  .regex(/^(\d{8,15}|\d{8,15}@s\.whatsapp\.net|\d+@lid)$/, 'invalid_recipient');

export const waSendSchema = z
  .object({
    type: z.literal('wa.message.send'),
    ...tenant,
    clientMessageId: uuid,
    to: z.string().min(1),
    /** The message, or the caption when `media` is set (then it may be absent). */
    text: z.string().min(1).max(4096).optional(),
    quotedId: z.string().optional(),
    /** The quoted message as WhatsApp must show it (03-inbox door 7); wins over `quotedId`. */
    quoted: z
      .object({ id: z.string().min(1), fromMe: z.boolean(), text: z.string().max(4096) })
      .optional(),
    /** A file in S3 to send (04-inbox-media door 3). */
    media: z
      .object({
        key: z.string().min(1),
        kind: z.enum(['image', 'audio', 'document']),
        mimetype: z.string().min(1),
        fileName: z.string().max(200).optional(),
        ptt: z.boolean().optional(),
        seconds: z.number().int().nonnegative().optional(),
      })
      .optional(),
    expiresAt: iso,
  })
  .refine((m) => m.media !== undefined || m.text !== undefined, {
    message: 'text_required',
    path: ['text'],
  });
export type WaSend = z.infer<typeof waSendSchema>;

export const waSendExpirySchema = z.object({
  type: z.literal('wa.message.expire'),
  ...tenant,
  clientMessageId: uuid,
});
export type WaSendExpiry = z.infer<typeof waSendExpirySchema>;

/** Phone digits or user JID -> the JID Baileys sends to; null when it is not a valid recipient. */
export function toRecipientJid(to: string): string | null {
  if (!waRecipientSchema.safeParse(to).success) return null;
  return /^\d+$/.test(to) ? `${to}@s.whatsapp.net` : to;
}

export interface EnqueueSendInput {
  numberId: string;
  agencyId: string;
  companyId: string;
  to: string;
  /** Required unless `media` is set; then it is the caption. */
  text?: string;
  media?: WaSend['media'];
  quotedId?: string;
  quoted?: { id: string; fromMe: boolean; text: string };
  clientMessageId?: string;
  /** Defaults to 24 hours from now (criterion 21). */
  expiresAt?: Date;
  /**
   * BullMQ priority on the number's send queue: bot messages pass 10, so a waiting attendant
   * reply (no priority) goes first (11-bot criterion 42).
   */
  priority?: number;
}

/**
 * Queues a text for the number's gateway. The job id is the clientMessageId, so a repeat while
 * the job exists is dropped (AD-011); a delayed expiry job lets the worker fail it if it is
 * still waiting at `expiresAt`, whoever holds the number.
 */
export async function enqueueSend(
  connection: ConnectionOptions,
  input: EnqueueSendInput,
  options: { now?: Date; prefix?: string } = {},
): Promise<WaSend> {
  const now = options.now ?? new Date();
  const prefix = options.prefix;
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + WA_SEND_EXPIRY_MS);
  const job = waSendSchema.parse({
    type: 'wa.message.send',
    numberId: input.numberId,
    agencyId: input.agencyId,
    companyId: input.companyId,
    at: now.toISOString(),
    clientMessageId: input.clientMessageId ?? randomUUID(),
    to: input.to,
    text: input.text,
    media: input.media,
    quotedId: input.quotedId ?? input.quoted?.id,
    quoted: input.quoted,
    expiresAt: expiresAt.toISOString(),
  });
  const send = new Queue(waSendQueueName(job.numberId), { connection, prefix });
  const expiry = new Queue(WA_QUEUES.sendExpiry, { connection, prefix });
  try {
    await send.add(job.type, job, {
      ...WA_JOB_OPTIONS,
      jobId: job.clientMessageId,
      ...(input.priority ? { priority: input.priority } : {}),
    });
    const expire: WaSendExpiry = {
      type: 'wa.message.expire',
      numberId: job.numberId,
      agencyId: job.agencyId,
      companyId: job.companyId,
      at: job.at,
      clientMessageId: job.clientMessageId,
    };
    await expiry.add(expire.type, expire, {
      ...WA_JOB_OPTIONS,
      jobId: `exp-${job.clientMessageId}`,
      delay: Math.max(0, expiresAt.getTime() - now.getTime()),
    });
  } finally {
    await Promise.all([send.close(), expiry.close()]);
  }
  return job;
}

// ---------------------------------------------------------------------------------------------
// Read receipts (07-read-receipts door 2, AD-027).

/** One read-receipt queue per number, consumed only by the lock holder, outside the send limiter. */
export const waReadQueueName = (numberId: string) => `wa-read-${numberId}`;

/** A job older than this is dropped without calling WhatsApp (criterion 13). */
export const WA_READ_MAX_AGE_MS = 24 * 3600 * 1000;

export const WA_READ_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 86_400 },
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
} as const;

export const waReadSchema = z.object({
  type: z.literal('wa.message.read'),
  ...tenant,
  keys: z
    .array(
      z.object({
        chatJid: z.string().regex(/^(\d+@s\.whatsapp\.net|\d+@lid)$/),
        waMessageId: z.string().min(1),
      }),
    )
    .min(1)
    .max(100),
});
export type WaRead = z.infer<typeof waReadSchema>;

export interface EnqueueReadInput {
  numberId: string;
  agencyId: string;
  companyId: string;
  keys: WaRead['keys'];
}

/** Queues a read receipt for the number's gateway (criterion 3). */
export async function enqueueRead(
  connection: ConnectionOptions,
  input: EnqueueReadInput,
  options: { now?: Date; prefix?: string } = {},
): Promise<WaRead> {
  const job = waReadSchema.parse({
    type: 'wa.message.read',
    numberId: input.numberId,
    agencyId: input.agencyId,
    companyId: input.companyId,
    at: (options.now ?? new Date()).toISOString(),
    keys: input.keys,
  });
  const queue = new Queue(waReadQueueName(job.numberId), { connection, prefix: options.prefix });
  try {
    await queue.add(job.type, job, { ...WA_READ_JOB_OPTIONS, jobId: randomUUID() });
  } finally {
    await queue.close();
  }
  return job;
}
