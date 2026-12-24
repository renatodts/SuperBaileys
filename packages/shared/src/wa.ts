import { randomUUID } from 'node:crypto';
import { type ConnectionOptions, Queue } from 'bullmq';
import { z } from 'zod';
import { forOldReaders, ofWorkspace } from './legacy-names.js';
import { waPollSchema, waSpecialSchema } from './special.js';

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
  /** Group messages: same contract as `wa-inbound`, own lane so chatter never delays 1:1 (AD-043). */
  groupInbound: 'wa-group-inbound',
  /** Group metadata and participant changes (24-wa-groups door 3, AD-043). */
  groupUpdate: 'wa-group-update',
} as const;

/** `<digits>@g.us` or the older `<digits>-<digits>@g.us`. */
export const GROUP_JID_RE = /^\d+(-\d+)?@g\.us$/;
export const isGroupJid = (jid: string | null | undefined): jid is string =>
  !!jid && GROUP_JID_RE.test(jid);
/** Most mentions one message may carry: WhatsApp's group size limit. */
export const MAX_MENTIONS = 1024;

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
  workspaceId: uuid,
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

export const waSessionStatusSchema = ofWorkspace(
  z.object({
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
  }),
);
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

export const waInboundSchema = ofWorkspace(
  z.object({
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
    /** Menus, polls, contact cards (AD-081); a bad one parses as absent, never drops the message. */
    special: waSpecialSchema.optional().catch(undefined),
    quotedId: z.string().optional(),
    /** WhatsApp's forwarding score (14-forwarded); a bad value parses as absent, never drops the message. */
    forwardingScore: z.number().int().positive().optional().catch(undefined),
    /** True when WhatsApp delivered it in the offline batch (upsert type `append`). */
    offline: z.boolean(),
    /** Group messages only (24-wa-groups): who wrote it, as WhatsApp addresses them. */
    sender: z
      .object({
        jid: z.string().min(1),
        altJid: z.string().optional(),
        pushName: z.string().optional(),
      })
      .optional(),
    /** JIDs the message mentions (`contextInfo.mentionedJid`). */
    mentions: z.array(z.string().min(1)).max(MAX_MENTIONS).optional(),
    /** The message mentions the business number. */
    mentionsMe: z.boolean().optional(),
    /** The message mentions everyone. */
    mentionAll: z.boolean().optional(),
    /** The message quotes a message of the business number. */
    repliesToMe: z.boolean().optional(),
    /** Author of the quoted message (`contextInfo.participant`). */
    quotedParticipant: z.string().optional(),
    /** `fromMe` only: the Business app sent it by itself, a greeting or away message (AD-086). */
    automatic: z.boolean().optional().catch(undefined),
  }),
);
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
  /** Someone voted in a poll (62-special-messages door 3). */
  'poll_vote',
] as const;

export const waMessageUpdateSchema = ofWorkspace(
  z.object({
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
    /** `edited`: the new structure of a special message. */
    special: waSpecialSchema.optional().catch(undefined),
    vote: z
      .object({
        /** `me` (the business), `contact` (the customer of a one-to-one chat) or a group member's id. */
        voter: z.string().min(1),
        /** A group member's other id (phone or LID). */
        voterAlt: z.string().min(1).optional(),
        /** SHA-256 (hex) of each chosen option's name; empty when the vote was removed. */
        hashes: z.array(z.string().length(64)).max(100),
        at: iso,
      })
      .optional(),
    media: z
      .object({
        status: z.enum(['stored', 'failed']),
        key: z.string().min(1).optional(),
        size: z.number().int().nonnegative().optional(),
        reason: z.string().optional(),
        /** `at` of the fetch job: a failure never touches a later request (AD-077). */
        askedAt: z.string().datetime().optional(),
      })
      .optional(),
  }),
);
export type WaMessageUpdate = z.infer<typeof waMessageUpdateSchema>;

/** Digits of a phone number, a user JID (phone or LID) or a group JID. Broadcasts are refused. */
export const waRecipientSchema = z
  .string()
  .regex(/^(\d{8,15}|\d{8,15}@s\.whatsapp\.net|\d+@lid|\d+(-\d+)?@g\.us)$/, 'invalid_recipient');

export const waSendSchema = ofWorkspace(
  z
    .object({
      type: z.literal('wa.message.send'),
      ...tenant,
      clientMessageId: uuid,
      to: z.string().min(1),
      /**
       * The message, or the caption when `media` is set (then it may be absent): 4096 typed
       * characters and the attendant's signature line (57-inbox-replies).
       */
      text: z.string().min(1).max(4200).optional(),
      quotedId: z.string().optional(),
      /** The quoted message as WhatsApp must show it (03-inbox door 7); wins over `quotedId`. */
      quoted: z
        .object({
          id: z.string().min(1),
          fromMe: z.boolean(),
          text: z.string().max(4096),
          /** In a group: the quoted message's author (24-wa-groups criterion 18). */
          participant: z.string().min(1).optional(),
        })
        .optional(),
      /** In a group: the JIDs the text mentions (24-wa-groups door 4). */
      mentions: z.array(z.string().min(1)).max(MAX_MENTIONS).optional(),
      /** A poll to send, without `text`, so a gateway that does not know it reports a failure. */
      poll: waPollSchema.optional(),
      /** A file in S3 to send (04-inbox-media door 3). */
      media: z
        .object({
          key: z.string().min(1),
          kind: z.enum(['image', 'audio', 'document', 'video', 'sticker']),
          mimetype: z.string().min(1),
          fileName: z.string().max(200).optional(),
          ptt: z.boolean().optional(),
          seconds: z.number().int().nonnegative().optional(),
        })
        .optional(),
      expiresAt: iso,
    })
    .refine((m) => m.media !== undefined || m.poll !== undefined || m.text !== undefined, {
      message: 'text_required',
      path: ['text'],
    }),
);
export type WaSend = z.infer<typeof waSendSchema>;

/**
 * What every send job carries, whatever its version (59-inbox-media-v2 criterion 20): enough for a
 * gateway older than the api to report a job it cannot read as `failed`.
 */
export const waSendRefSchema = ofWorkspace(
  z.object({
    numberId: uuid,
    workspaceId: uuid,
    clientMessageId: uuid,
  }),
);

export const waSendExpirySchema = ofWorkspace(
  z.object({
    type: z.literal('wa.message.expire'),
    ...tenant,
    clientMessageId: uuid,
  }),
);
export type WaSendExpiry = z.infer<typeof waSendExpirySchema>;

/** Phone digits or user JID -> the JID Baileys sends to; null when it is not a valid recipient. */
export function toRecipientJid(to: string): string | null {
  if (!waRecipientSchema.safeParse(to).success) return null;
  return /^\d+$/.test(to) ? `${to}@s.whatsapp.net` : to;
}

export interface EnqueueSendInput {
  numberId: string;
  workspaceId: string;
  to: string;
  /** Required unless `media` or `poll` is set; with `media` it is the caption. */
  text?: string;
  poll?: WaSend['poll'];
  media?: WaSend['media'];
  quotedId?: string;
  quoted?: { id: string; fromMe: boolean; text: string; participant?: string };
  mentions?: string[];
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
    workspaceId: input.workspaceId,
    at: now.toISOString(),
    clientMessageId: input.clientMessageId ?? randomUUID(),
    to: input.to,
    text: input.text,
    media: input.media,
    ...(input.poll ? { poll: input.poll } : {}),
    quotedId: input.quotedId ?? input.quoted?.id,
    quoted: input.quoted,
    ...(input.mentions?.length ? { mentions: input.mentions } : {}),
    expiresAt: expiresAt.toISOString(),
  });
  const send = new Queue(waSendQueueName(job.numberId), { connection, prefix });
  const expiry = new Queue(WA_QUEUES.sendExpiry, { connection, prefix });
  try {
    await send.add(job.type, await forOldReaders(job), {
      ...WA_JOB_OPTIONS,
      jobId: job.clientMessageId,
      ...(input.priority ? { priority: input.priority } : {}),
    });
    const expire: WaSendExpiry = {
      type: 'wa.message.expire',
      numberId: job.numberId,
      workspaceId: job.workspaceId,
      at: job.at,
      clientMessageId: job.clientMessageId,
    };
    await expiry.add(expire.type, await forOldReaders(expire), {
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

export const waReadSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.message.read'),
    ...tenant,
    keys: z
      .array(
        z
          .object({
            chatJid: z.string().regex(/^(\d+@s\.whatsapp\.net|\d+@lid|\d+(-\d+)?@g\.us)$/),
            waMessageId: z.string().min(1),
            /** The author, required in a group (24-wa-groups criterion 21). */
            participant: z.string().min(1).optional(),
          })
          .refine((k) => !isGroupJid(k.chatJid) || !!k.participant, {
            message: 'participant_required',
          }),
      )
      .min(1)
      .max(100),
  }),
);
export type WaRead = z.infer<typeof waReadSchema>;

export interface EnqueueReadInput {
  numberId: string;
  workspaceId: string;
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
    workspaceId: input.workspaceId,
    at: (options.now ?? new Date()).toISOString(),
    keys: input.keys,
  });
  const queue = new Queue(waReadQueueName(job.numberId), { connection, prefix: options.prefix });
  try {
    await queue.add(job.type, await forOldReaders(job), {
      ...WA_READ_JOB_OPTIONS,
      jobId: randomUUID(),
    });
  } finally {
    await queue.close();
  }
  return job;
}

// ---------------------------------------------------------------------------------------------
// Group metadata (24-wa-groups door 3, AD-043).

export const waGroupParticipantSchema = z.object({
  jid: z.string().min(1),
  altJid: z.string().optional(),
  admin: z.enum(['member', 'admin', 'superadmin']).optional(),
});

export const WA_GROUP_UPDATE_KINDS = ['snapshot', 'patch', 'participants', 'all'] as const;

export const waGroupUpdateSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.group.update'),
    ...tenant,
    kind: z.enum(WA_GROUP_UPDATE_KINDS),
    /** Every kind but `all`. */
    groupJid: z.string().regex(GROUP_JID_RE).optional(),
    /** `all`: every group the number is in, from the session-open fetch (criterion 32). */
    groupJids: z.array(z.string().regex(GROUP_JID_RE)).max(10_000).optional(),
    subject: z.string().max(200).optional(),
    description: z.string().max(4096).optional(),
    announce: z.boolean().optional(),
    restrict: z.boolean().optional(),
    size: z.number().int().nonnegative().optional(),
    selfAdmin: z.boolean().optional(),
    participants: z
      .array(waGroupParticipantSchema)
      .max(MAX_MENTIONS * 2)
      .optional(),
    action: z.enum(['add', 'remove', 'promote', 'demote', 'modify']).optional(),
    /** The business number itself was added, removed, promoted or demoted (criterion 31). */
    self: z.enum(['added', 'removed', 'promoted', 'demoted']).optional(),
  }),
);
export type WaGroupUpdate = z.infer<typeof waGroupUpdateSchema>;

// ---------------------------------------------------------------------------------------------
// History sync (26-history-sync door 2, AD-045).

/** One on-demand history queue per number, consumed only by the lock holder (criterion 11). */
export const waHistoryQueueName = (numberId: string) => `wa-history-${numberId}`;

/** History batches: own lane, so a big first sync never delays live messages (criterion 2). */
export const WA_HISTORY_INBOUND_QUEUE = 'wa-history-inbound';

/** Messages one on-demand request asks for, and most messages one batch carries. */
export const WA_HISTORY_PAGE = 50;

/** Redis keys of the history pacing (criteria 12, 13, 17). */
export const WA_HISTORY_KEYS = {
  /** Sorted set of request times (ms) of one number in the last hour. */
  requests: (numberId: string) => `wa:history:${numberId}`,
  /** When one conversation's request went out (ms), for a re-run job (criterion 17). */
  pending: (conversationId: string) => `wa:history-pending:${conversationId}`,
  /** The pacing wait of a number's next request, `{until, capped, cap}`, TTL = the wait (AD-047). */
  wait: (numberId: string) => `wa:history-wait:${numberId}`,
  /** The gateway's pacing limits, `{perHour, intervalMs}`, for the progress block (AD-047). */
  limits: 'wa:history-limits',
} as const;

/** The pacing defaults (`WA_HISTORY_PER_HOUR`, `WA_HISTORY_INTERVAL_S`) when no gateway wrote its own. */
export const WA_HISTORY_DEFAULT_LIMITS = { perHour: 40, intervalMs: 15_000 } as const;

/** The job id of one conversation's on-demand request (criterion 14). */
export const waHistoryJobId = (conversationId: string) => `hist-${conversationId}`;

/**
 * Which of these conversations still have their request job in the number's queue (waiting,
 * delayed or running), so a request held by the pacing past 60 min is not read as failed
 * (28-history-progress criterion 5). Read only.
 */
export async function historyJobsQueued(
  connection: ConnectionOptions,
  numberId: string,
  conversationIds: string[],
  options: { prefix?: string } = {},
): Promise<Set<string>> {
  const out = new Set<string>();
  if (conversationIds.length === 0) return out;
  const queue = new Queue(waHistoryQueueName(numberId), { connection, prefix: options.prefix });
  try {
    for (const id of conversationIds) {
      if (await queue.getJob(waHistoryJobId(id))) out.add(id);
    }
  } finally {
    await queue.close();
  }
  return out;
}

/** Job priorities: an attendant's scroll before the admin button (criterion 13). */
export const WA_HISTORY_PRIORITY = { attendant: 1, admin: 10 } as const;

/** Removed when done and when failed, so a new request can reuse the job id (criterion 16). */
export const WA_HISTORY_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: true,
  attempts: 1,
} as const;

export const waHistoryAnchorSchema = z.object({
  waMessageId: z.string().min(1),
  fromMe: z.boolean(),
  timestampMs: z.number().int().nonnegative(),
});
export type WaHistoryAnchor = z.infer<typeof waHistoryAnchorSchema>;

export const waHistoryFetchSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.history.fetch'),
    ...tenant,
    conversationId: uuid,
    chatJid: z.string().min(1),
    /** The other form of the chat (phone jid or lid): an answer may come in either (criterion 18). */
    chatJidAlt: z.string().min(1).optional(),
    anchor: waHistoryAnchorSchema,
    count: z.number().int().positive().max(WA_HISTORY_PAGE),
    source: z.enum(['attendant', 'admin']),
  }),
);
export type WaHistoryFetch = z.infer<typeof waHistoryFetchSchema>;

export const WA_HISTORY_OUTCOMES = ['received', 'empty', 'timeout', 'failed'] as const;

export const waHistoryBatchSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.history.batch'),
    ...tenant,
    chatJid: z.string().min(1),
    /** Set when the batch answers an on-demand request (criteria 15, 16, 18). */
    conversationId: uuid.optional(),
    outcome: z.enum(WA_HISTORY_OUTCOMES).optional(),
    /** The oldest raw item WhatsApp returned for the chat, storable or not (criterion 18). */
    oldest: waHistoryAnchorSchema.optional(),
    messages: z.array(waInboundSchema).max(WA_HISTORY_PAGE),
  }),
);
export type WaHistoryBatch = z.infer<typeof waHistoryBatchSchema>;

// ---------------------------------------------------------------------------------------------
// Names of synced contacts (68-contact-names door 3, AD-087).

/** Names and phones WhatsApp knows: own lane, so an address book never delays messages. */
export const WA_CONTACT_NAMES_QUEUE = 'wa-contact-names';
/** Most entries one job carries. */
export const WA_CONTACT_NAMES_PAGE = 200;
export const WA_CONTACT_NAME_MAX = 120;

const personJid = z.string().regex(/^\d+@(s\.whatsapp\.net|lid)$/);
const personName = z.string().min(1).max(WA_CONTACT_NAME_MAX);

export const waContactNameSchema = z.object({
  waId: personJid,
  /** The same person's id in the other form. */
  altId: personJid.optional(),
  /** As saved on the business's phone. */
  saved: personName.optional(),
  /** As the person calls themselves on WhatsApp. */
  push: personName.optional(),
});
export type WaContactName = z.infer<typeof waContactNameSchema>;

export const waContactNamesSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.contact.names'),
    ...tenant,
    entries: z.array(waContactNameSchema).min(1).max(WA_CONTACT_NAMES_PAGE),
  }),
);
export type WaContactNames = z.infer<typeof waContactNamesSchema>;

/** Queues one conversation's on-demand request; a waiting or running one is not doubled (criterion 14). */
export async function enqueueHistoryFetch(
  connection: ConnectionOptions,
  input: Omit<WaHistoryFetch, 'type' | 'at' | 'count'>,
  options: { now?: Date; prefix?: string } = {},
): Promise<WaHistoryFetch> {
  const job = waHistoryFetchSchema.parse({
    ...input,
    type: 'wa.history.fetch',
    at: (options.now ?? new Date()).toISOString(),
    count: WA_HISTORY_PAGE,
  });
  const queue = new Queue(waHistoryQueueName(job.numberId), {
    connection,
    prefix: options.prefix,
  });
  try {
    await queue.add(job.type, await forOldReaders(job), {
      ...WA_HISTORY_JOB_OPTIONS,
      jobId: waHistoryJobId(job.conversationId),
      priority: WA_HISTORY_PRIORITY[job.source],
    });
  } finally {
    await queue.close();
  }
  return job;
}

// ---------------------------------------------------------------------------------------------
// Presence (43-bot-typing door 3, AD-059): "typing…" in one chat, sent by the number's gateway.

/** One presence queue per number, consumed only by the lock holder, outside the send limiter. */
export const waPresenceQueueName = (numberId: string) => `wa-presence-${numberId}`;

/** A presence job older than this is dropped: "typing" would show after the fact. */
export const WA_PRESENCE_MAX_AGE_MS = 10_000;

export const WA_PRESENCE_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 3_600 },
  attempts: 1,
} as const;

/** Only chat states: never `available`, which would stop the business phone's notifications. */
export const WA_PRESENCE_STATES = ['composing', 'paused'] as const;

export const waPresenceSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.presence'),
    ...tenant,
    to: waRecipientSchema,
    state: z.enum(WA_PRESENCE_STATES),
  }),
);
export type WaPresence = z.infer<typeof waPresenceSchema>;

/**
 * Watch for the customer typing in one chat (57-inbox-replies door 3), on the same queue: sent
 * while an attendant looks at the conversation, and only for a number whose admin switched it on,
 * because the number stays online meanwhile (AD-068).
 */
export const waPresenceWatchSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.presence.watch'),
    ...tenant,
    conversationId: uuid,
    /** The customer's phone and LID addresses: WhatsApp may name the chat by either. */
    jids: z
      .array(z.string().regex(/^(\d{8,15}@s\.whatsapp\.net|\d+@lid)$/))
      .min(1)
      .max(2),
  }),
);
export type WaPresenceWatch = z.infer<typeof waPresenceWatchSchema>;

/** How long one watch holds; the open conversation renews it every 20 s. */
export const WA_PRESENCE_WATCH_MS = 45_000;

// Number lookup (51-http-integrations door 6): whether a phone is on WhatsApp, and under which id.

/** One lookup queue per number, consumed only by the lock holder. */
export const waLookupQueueName = (numberId: string) => `wa-lookup-${numberId}`;

/** A webhook call older than this starts nothing (criterion 27), so its lookup is dropped too. */
export const WA_LOOKUP_MAX_AGE_MS = 10 * 60_000;

export const waLookupSchema = ofWorkspace(
  z.object({
    type: z.literal('wa.lookup'),
    ...tenant,
    callId: uuid,
    phone: z.string().regex(/^\d{8,15}$/),
  }),
);
export type WaLookup = z.infer<typeof waLookupSchema>;

export async function enqueueLookup(
  connection: ConnectionOptions,
  input: Omit<WaLookup, 'type' | 'at'>,
  options: { now?: Date; prefix?: string | undefined } = {},
): Promise<void> {
  const job = waLookupSchema.parse({
    type: 'wa.lookup',
    ...input,
    at: (options.now ?? new Date()).toISOString(),
  });
  const queue = new Queue(waLookupQueueName(job.numberId), { connection, prefix: options.prefix });
  try {
    await queue.add(job.type, await forOldReaders(job), {
      removeOnComplete: true,
      removeOnFail: true,
      jobId: `wa-lookup-${job.callId}`,
    });
  } finally {
    await queue.close();
  }
}

/** Queues a presence update for the number's gateway. */
export async function enqueuePresence(
  connection: ConnectionOptions,
  input: Omit<WaPresence, 'type' | 'at'>,
  options: { now?: Date; prefix?: string | undefined } = {},
): Promise<WaPresence> {
  const job = waPresenceSchema.parse({
    type: 'wa.presence',
    ...input,
    at: (options.now ?? new Date()).toISOString(),
  });
  return addPresence(connection, job, options);
}

/** Queues, or renews, a watch for the customer typing (57-inbox-replies). */
export async function enqueuePresenceWatch(
  connection: ConnectionOptions,
  input: Omit<WaPresenceWatch, 'type' | 'at'>,
  options: { now?: Date; prefix?: string | undefined } = {},
): Promise<WaPresenceWatch> {
  const job = waPresenceWatchSchema.parse({
    type: 'wa.presence.watch',
    ...input,
    at: (options.now ?? new Date()).toISOString(),
  });
  return addPresence(connection, job, options);
}

async function addPresence<T extends WaPresence | WaPresenceWatch>(
  connection: ConnectionOptions,
  job: T,
  options: { prefix?: string | undefined },
): Promise<T> {
  const queue = new Queue(waPresenceQueueName(job.numberId), {
    connection,
    prefix: options.prefix,
  });
  try {
    await queue.add(job.type, await forOldReaders(job), {
      ...WA_PRESENCE_JOB_OPTIONS,
      jobId: randomUUID(),
    });
  } finally {
    await queue.close();
  }
  return job;
}
