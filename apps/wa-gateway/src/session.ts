import { randomUUID } from 'node:crypto';
import type { Logger } from '@superbaileys/config';
import {
  type AuthCipher,
  AuthKeyUnreadableError,
  type Db,
  lacksContactNames,
  lidsWithoutPhone,
  markContactNamesRead,
  mediaStateOf,
  stopAtVersion,
} from '@superbaileys/db';
import {
  answerQuestion,
  type BotHook,
  isGroupJid,
  publishRealtime,
  receivedMediaKey,
  toRecipientJid,
  videoThumbKey,
  WA_ASK_WAIT_MS,
  WA_HISTORY_KEYS,
  WA_KEYS,
  WA_LOOKUP_MAX_AGE_MS,
  WA_PAIR_TTL_S,
  WA_PHOTO_WAIT_MS,
  WA_PRESENCE_MAX_AGE_MS,
  WA_PRESENCE_WATCH_MS,
  WA_QR_TTL_S,
  WA_READ_MAX_AGE_MS,
  WA_SENT_TTL_S,
  type WaAskAnswer,
  type WaHistoryFetch,
  type WaInbound,
  type WaMediaFetch,
  type WaPhotoAnswer,
  type WaSend,
  type WaSessionStatus,
  waAskQueueName,
  waAskSchema,
  waHistoryFetchSchema,
  waHistoryQueueName,
  waLookupQueueName,
  waLookupSchema,
  waMediaFetchSchema,
  waMediaQueueName,
  waPhotoQueueName,
  waPhotoSchema,
  waPresenceQueueName,
  waPresenceSchema,
  waPresenceWatchSchema,
  waReadQueueName,
  waReadSchema,
  waSendQueueName,
  waSendRefSchema,
  waSendSchema,
} from '@superbaileys/shared';
import {
  type AnyMessageContent,
  type Contact,
  jidDecode,
  normalizeMessageContent,
  type ReconnectPolicy,
  type WAMessage,
} from 'baileys';
import {
  type ConnectionOptions,
  DelayedError,
  type Job,
  Queue,
  UnrecoverableError,
  Worker,
} from 'bullmq';
import type { Redis } from 'ioredis';
import {
  isPaired,
  type PostgresAuthState,
  usePostgresAuthState,
  wipeAuthKeys,
} from './auth-store.js';
import { allOf, GroupCache, participantsEventOf, patchOf, snapshotOf } from './groups.js';
import {
  answerOf,
  askedOf,
  batchesOf,
  type ChatHistory,
  chatsOf,
  DEFAULT_HISTORY_OPTIONS,
  type HistoryChat,
  type HistoryOptions,
  HistoryPacer,
  historyRequestLog,
  PendingAnswers,
  requestJids,
} from './history.js';
import { type LockTimings, SessionLock } from './lock.js';
import {
  type GatewayMedia,
  isGone,
  MediaTooLargeError,
  REUPLOAD_TIMEOUT_MS,
  withTimeout,
} from './media.js';
import { lidsToResolve, namesOf } from './names.js';
import {
  bareJid,
  isPollVote,
  type NumberContext,
  type SelfIds,
  toInbound,
  toPollVote,
  toReaction,
  toUpdates,
} from './normalize.js';
import { OnlineKeeper } from './online.js';
import { saysNoPhoto, storePhoto } from './photo.js';
import { type CloseOutcome, decideOnClose } from './policy.js';
import type { Publisher } from './publisher.js';
import type { SocketFactory, SocketLike } from './socket.js';
import { type TypingEvent, TypingWatches } from './typing.js';

export interface SessionDeps {
  db: Db;
  cipher: AuthCipher;
  /** General Redis connection (QR, pairing and send-dedupe keys). */
  redis: Redis;
  /** Dedicated lock connection: command timeout, no offline queue (AD-009). */
  lockRedis: Redis;
  /** BullMQ connection for the number's send queue. */
  queueConnection: ConnectionOptions;
  /** BullMQ key prefix (tests isolate themselves with one). */
  queuePrefix?: string;
  publisher: Publisher;
  socketFactory: SocketFactory;
  gatewayId: string;
  logger: Logger;
  sendPerMinute: number;
  heartbeatMs?: number;
  /** Online keeper timings for bot typing (AD-068); defaults 30 s idle, 2 min cap. */
  online?: { idleMs?: number; capMs?: number; backoffMs?: number };
  /** How long one typing watch holds (57-inbox-replies); tests shorten it. */
  typingWatchMs?: number;
  lockTimings?: Partial<LockTimings>;
  /** S3 store, downloader and caps for inbox media (04-inbox-media); absent, no media work. */
  media?: GatewayMedia;
  /** Tests only: who downloads a contact's photo (61-crm-tools S4). */
  photo?: { fetch?: typeof fetch; timeoutMs?: number };
  /** History sync caps and pacing (26-history-sync); defaults when absent. */
  history?: Partial<HistoryOptions>;
  /** How long a session is open before stored contacts are completed (68-contact-names). */
  completeNamesAfterMs?: number;
  /** How long a logout waits for a linked number that is not connected (125-remove-number). */
  unlinkWaitMs?: number;
}

export interface NumberTarget {
  id: string;
  workspaceId: string;
  desiredState: 'running' | 'logout';
  desiredVersion: number;
}

export const HEARTBEAT_MS = 30_000;
/** The first sync of a new link settles first (68-contact-names criterion 6). */
export const COMPLETE_NAMES_AFTER_MS = 60_000;
/** A logout deletes the credentials after this, whether WhatsApp could be told or not (125, AD-146). */
export const UNLINK_CONNECT_MS = 30_000;
/** Extra life of a history pending key, so a re-run between two asks never asks a third time. */
const PENDING_GRACE_MS = 10_000;

/** Phone digits from a creds `me.id` such as `5511999998888:12@s.whatsapp.net`. */
export const phoneOf = (jid: string | undefined): string | undefined => {
  const user = jid ? jidDecode(jid)?.user : undefined;
  return user && /^\d+$/.test(user) ? user : undefined;
};

/**
 * One WhatsApp number held by this gateway: its lock, its Baileys socket, its credentials in
 * Postgres and its send queue. Every way it ends calls `onEnded` exactly once.
 */
export class Session {
  readonly token = randomUUID();
  private lock: SessionLock;
  private sock: SocketLike | undefined;
  /** Group metadata of this session (24-wa-groups criteria 10, 11); never stored. */
  private readonly groups = new GroupCache();
  private auth: PostgresAuthState | undefined;
  private sendWorker: Worker | undefined;
  private sendWorkerRunning = false;
  private mediaWorker: Worker | undefined;
  private readWorker: Worker | undefined;
  private presenceWorker: Worker | undefined;
  /** Chats an attendant is looking at, watched for the customer typing (57-inbox-replies). */
  private readonly typing = new TypingWatches();
  private historyWorker: Worker | undefined;
  private lookupWorker: Worker | undefined;
  /** Questions of the api (61-crm-tools door 4). */
  private askWorkers: Worker[] = [];
  /** On-demand requests waiting for their answer (26-history-sync criterion 18). */
  private readonly pendingHistory = new PendingAnswers();
  /**
   * Bumped by every teardown. A history job compares it with the value it started under, so a
   * request cut by a teardown is handed back to the queue instead of being reported as unanswered.
   */
  private historyEpoch = 0;
  /** False once an operator stop or a logout began: cut requests then end as `timeout`. */
  private handBackHistory = true;
  /** The history job running now, so a teardown can let it settle before closing its worker. */
  private historyInFlight: Promise<void> | undefined;
  private readonly historyOptions: HistoryOptions;
  private readonly pacer: HistoryPacer;
  /** Settles once the session-open group fetch ended; true when it listed the groups. */
  private groupsListed: Promise<boolean>;
  private settleGroupsListed: (listed: boolean) => void = () => undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private open = false;
  /** The number's online state for bot typing, one per open socket (AD-068). */
  private online: OnlineKeeper | undefined;
  /** The newest chat state taken per chat, by its `at` (AD-078 review: order across 2 workers). */
  private readonly presenceAt = new Map<string, number>();
  /** Stored contacts are completed once per session, not on each reconnect (68, criterion 6). */
  private namesCompleted = false;
  private namesTimer: NodeJS.Timeout | undefined;
  private closedByUs = false;
  private ended = false;
  private pairingRequested = false;
  private started = false;
  /** The logout under way: asked again, it is the same one. */
  private unlinking: Promise<void> | undefined;
  /** Stops waiting for the connection a logout opened. */
  private giveUpUnlink: () => void = () => undefined;
  private readonly log: Logger;
  desiredVersion: number;

  constructor(
    readonly target: NumberTarget,
    private readonly deps: SessionDeps,
    private readonly onEnded: (s: Session) => void,
  ) {
    this.desiredVersion = target.desiredVersion;
    this.historyOptions = { ...DEFAULT_HISTORY_OPTIONS, ...deps.history };
    this.pacer = new HistoryPacer(deps.redis, this.historyOptions);
    // The limits the progress block shows (28-history-progress criterion 10).
    deps.redis
      .set(
        WA_HISTORY_KEYS.limits,
        JSON.stringify({
          perHour: this.historyOptions.perHour,
          intervalMs: this.historyOptions.intervalMs,
        }),
      )
      .catch(() => {
        // display only: the api falls back to the defaults
      });
    this.groupsListed = new Promise((resolve) => {
      this.settleGroupsListed = resolve;
    });
    this.log = deps.logger.child({ numberId: target.id, sessionToken: this.token });
    this.lock = new SessionLock(
      deps.lockRedis,
      target.id,
      `${deps.gatewayId}:${this.token}`,
      () => void this.onLockLost(),
      deps.lockTimings,
    );
  }

  get isOpen(): boolean {
    return this.open;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  /** Takes the lock and starts. False when another gateway holds the number. */
  async start(): Promise<boolean> {
    if (!(await this.lock.acquire())) return false;
    if (this.ended) {
      // stopped while it asked for the lock
      await this.lock.release();
      return true;
    }
    this.started = true;
    await this.publish('connecting', { sessionStart: true });
    // Every await below can outlast the lock (Redis stall): stop if it was lost meanwhile.
    if (this.ended) return true;
    if (this.target.desiredState === 'logout') {
      await this.logout();
      return true;
    }
    try {
      this.auth = await usePostgresAuthState(this.deps.db, this.deps.cipher, this.target);
    } catch (err) {
      if (err instanceof AuthKeyUnreadableError) {
        this.log.warn('stored credentials cannot be decrypted; number must be linked again');
        await this.finish({ status: 'disconnected', reason: 'auth_unreadable', park: true });
        return true;
      }
      await this.finish({ status: 'disconnected', reason: 'start_failed', park: false });
      throw err;
    }
    // Never create a socket without holding the lock (Must never: two copies of one session).
    if (this.ended || !this.lock.isHeld()) return true;
    this.createSocket();
    return true;
  }

  private createSocket(): void {
    const auth = this.auth as PostgresAuthState;
    const reconnect: ReconnectPolicy = (ctx) => {
      const outcome = decideOnClose({
        statusCode: ctx.statusCode,
        attempt: ctx.attempt,
        paired: isPaired(auth.state.creds),
        closedByUs: this.closedByUs || this.ended,
      });
      if (outcome.kind === 'reconnect') {
        void this.publish('reconnecting', {
          attempt: ctx.attempt,
          reason: String(ctx.statusCode ?? 'transport'),
        });
        return outcome.delayMs;
      }
      setImmediate(() => void this.onFinalClose(outcome));
      return false;
    };
    const sock = this.deps.socketFactory({
      auth: auth.state,
      reconnect,
      logger: this.deps.logger,
      cachedGroupMetadata: async (jid) => this.groups.get(jid),
    });
    this.sock = sock;
    const ctx = {
      numberId: this.target.id,
      workspaceId: this.target.workspaceId,
    };

    sock.ev.on('creds.update', () => {
      auth.saveCreds().catch((err) => this.log.error({ err }, 'saving creds failed'));
    });
    sock.ev.on('connection.update', (u) => {
      if (u.qr) void this.onQr(u.qr);
      if (u.connection === 'open') void this.onOpen();
      if (u.connection === 'close') this.onClose();
    });
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      for (const m of messages) {
        if (isPollVote(m)) {
          void this.onPollVote(ctx, m);
          continue;
        }
        const event = toInbound(ctx, m, type, new Date(), this.self());
        if (!event) continue;
        if (event.fromMe) this.noteOwn(sock, event, m);
        if (event.sender) {
          // Mentions that cover every other participant are "everyone" too (criterion 16).
          const others = this.groups
            .participantIds(event.chatJid)
            .filter((j) => j !== event.sender?.jid && j !== event.sender?.altJid);
          const mentioned = new Set(event.mentions ?? []);
          if (!event.mentionAll && others.length > 1 && others.every((j) => mentioned.has(j))) {
            event.mentionAll = true;
          }
          if (!this.groups.has(event.chatJid)) void this.fetchGroup(event.chatJid);
        }
        this.deps.publisher
          .inbound(event)
          .catch((err) => this.log.error({ err }, 'publish inbound failed'));
      }
    });
    sock.ev.on('messaging-history.set', (set) => {
      void this.onHistory(set.messages, set.chats, set.contacts ?? []).catch((err) =>
        this.log.error({ err: { message: (err as Error).message } }, 'history set failed'),
      );
    });
    // The phone's address book: whole on a new link, then one person at a time (68-contact-names).
    // `contacts.update` only repeats the name of each live message, which ingest stores already.
    sock.ev.on('contacts.upsert', (list) => {
      void this.publishNames(list);
    });
    sock.ev.on('presence.update', (u) => {
      const event = this.typing.update(u);
      if (event) this.publishTyping(event);
    });
    sock.ev.on('groups.upsert', (list) => {
      for (const meta of list) {
        this.groups.set(meta);
        this.publishGroup(snapshotOf(ctx, meta, this.self()));
      }
    });
    sock.ev.on('groups.update', (list) => {
      for (const u of list) {
        this.groups.patch(u);
        const event = patchOf(ctx, u);
        if (event) this.publishGroup(event);
      }
    });
    sock.ev.on('group-participants.update', (ev) => {
      const event = participantsEventOf(ctx, ev, this.self());
      if (!event) return;
      if (event.self === 'removed') this.groups.delete(ev.id);
      else this.groups.participants(ev);
      this.publishGroup(event);
      // Added back, or promoted/demoted: refresh the whole group (criterion 31).
      if (event.self === 'added') void this.fetchGroup(ev.id);
    });
    sock.ev.on('messages.update', (updates) => {
      for (const u of updates) {
        for (const event of toUpdates(ctx, u)) {
          this.deps.publisher
            .update(event)
            .catch((err) => this.log.error({ err }, 'publish update failed'));
        }
      }
    });
    sock.ev.on('messages.reaction', (reactions) => {
      for (const r of reactions) {
        const event = toReaction(ctx, r);
        if (event)
          this.deps.publisher
            .update(event)
            .catch((err) => this.log.error({ err }, 'publish reaction failed'));
      }
    });

    this.sendWorker = new Worker(
      waSendQueueName(this.target.id),
      (job, token) => this.processSend(job, token),
      {
        connection: this.deps.queueConnection,
        prefix: this.deps.queuePrefix,
        autorun: false,
        concurrency: 1,
        limiter: { max: this.deps.sendPerMinute, duration: 60_000 },
      },
    );
    this.sendWorker.on('error', (err) => this.log.warn({ err }, 'send worker error'));

    if (this.deps.media) {
      // Fetches need no open socket (only a re-upload does), so they run from the start.
      this.mediaWorker = new Worker(
        waMediaQueueName(this.target.id),
        (job) => this.processMedia(job),
        {
          connection: this.deps.queueConnection,
          prefix: this.deps.queuePrefix,
          concurrency: 1,
        },
      );
      this.mediaWorker.on('error', (err) => this.log.warn({ err }, 'media worker error'));
    }

    // Read receipts (07-read-receipts): their own queue, outside the send limiter (criterion 12).
    this.readWorker = new Worker(
      waReadQueueName(this.target.id),
      (job, token) => this.processRead(job, token),
      { connection: this.deps.queueConnection, prefix: this.deps.queuePrefix, concurrency: 1 },
    );
    this.readWorker.on('error', (err) => this.log.warn({ err }, 'read worker error'));

    // "typing…" of a planned bot message (43-bot-typing criterion 13): own queue, no limiter.
    this.presenceWorker = new Worker(
      waPresenceQueueName(this.target.id),
      (job) => this.processPresence(job),
      { connection: this.deps.queueConnection, prefix: this.deps.queuePrefix, concurrency: 2 },
    );
    this.presenceWorker.on('error', (err) => this.log.warn({ err }, 'presence worker error'));

    // On-demand history (26-history-sync): one request at a time, paced by `HistoryPacer`.
    this.historyWorker = new Worker(
      waHistoryQueueName(this.target.id),
      (job, token) => {
        const run = this.processHistory(job, token);
        this.historyInFlight = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
      { connection: this.deps.queueConnection, prefix: this.deps.queuePrefix, concurrency: 1 },
    );
    this.historyWorker.on('error', (err) => this.log.warn({ err }, 'history worker error'));

    // Whether a phone is on WhatsApp, for a webhook (51-http-integrations door 6): one at a time.
    this.lookupWorker = new Worker(
      waLookupQueueName(this.target.id),
      (job, token) => this.processLookup(job, token),
      { connection: this.deps.queueConnection, prefix: this.deps.queuePrefix, concurrency: 1 },
    );
    this.lookupWorker.on('error', (err) => this.log.warn({ err }, 'lookup worker error'));

    // What a person in the panel waits for (61-crm-tools door 4): a queue for each question.
    for (const [name, process] of [
      [waAskQueueName(this.target.id), (job: Job) => this.processAsk(job)],
      [waPhotoQueueName(this.target.id), (job: Job) => this.processPhoto(job)],
    ] as const) {
      const worker = new Worker(name, process, {
        connection: this.deps.queueConnection,
        prefix: this.deps.queuePrefix,
        concurrency: 1,
      });
      worker.on('error', (err) => this.log.warn({ err }, 'ask worker error'));
      this.askWorkers.push(worker);
    }

    sock.connect().catch(() => {
      // the reconnect policy above decides what a failed connect means
    });
  }

  private async onQr(qr: string): Promise<void> {
    if (this.ended || this.pairingRequested) return;
    if (await this.maybeRequestPairing()) return;
    await this.deps.redis.set(WA_KEYS.qr(this.target.id), qr, 'EX', WA_QR_TTL_S);
    // the session may have ended while the QR was being stored: never leave a dead QR behind
    if (this.ended) {
      await this.deps.redis.del(WA_KEYS.qr(this.target.id));
      return;
    }
    await this.publish('qr', { qr });
  }

  /** Called on a nudge too: a pairing request can arrive while the QR is already showing. */
  async maybeRequestPairing(): Promise<boolean> {
    if (this.ended || !this.sock || this.pairingRequested || this.open) return false;
    if (!this.auth || isPaired(this.auth.state.creds)) return false;
    const raw = await this.deps.redis.get(WA_KEYS.pairRequest(this.target.id));
    if (!raw) return false;
    const phone = (JSON.parse(raw) as { phone?: string }).phone;
    if (!phone) return false;
    this.pairingRequested = true;
    await this.deps.redis.del(WA_KEYS.pairRequest(this.target.id), WA_KEYS.qr(this.target.id));
    try {
      const code = await this.sock.requestPairingCode(phone);
      await this.deps.redis.set(WA_KEYS.pairCode(this.target.id), code, 'EX', WA_PAIR_TTL_S);
      await this.publish('pairing_code', { pairingCode: code });
    } catch (err) {
      this.pairingRequested = false;
      this.log.warn({ err }, 'pairing code request failed');
    }
    return true;
  }

  /** The business number's own ids (criterion 16). */
  private self(): SelfIds | undefined {
    const me = this.auth?.state.creds.me;
    if (!me) return undefined;
    return { jid: bareJid(me.id), lid: bareJid(me.lid ?? undefined) };
  }

  private publishGroup(event: Parameters<Publisher['group']>[0]): void {
    this.deps.publisher
      .group(event)
      .catch((err) => this.log.error({ err, kind: event.kind }, 'publish group update failed'));
  }

  private groupCtx() {
    return {
      numberId: this.target.id,
      workspaceId: this.target.workspaceId,
    };
  }

  /** One group's metadata, at most once an hour per group (criteria 11, 31). */
  private async fetchGroup(jid: string): Promise<void> {
    if (!this.open || !this.sock || !this.groups.mayFetch(jid)) return;
    try {
      const meta = await this.sock.groupMetadata(jid);
      this.groups.set(meta);
      this.publishGroup(snapshotOf(this.groupCtx(), meta, this.self()));
    } catch (err) {
      this.log.warn({ err: { message: (err as Error).message } }, 'group metadata fetch failed');
    }
  }

  /** Every group once per session open (criteria 10, 32). */
  private async fetchAllGroups(): Promise<void> {
    if (!this.sock) return;
    try {
      const all = await this.sock.groupFetchAllParticipating();
      const ctx = this.groupCtx();
      const metas = Object.values(all);
      for (const meta of metas) {
        this.groups.set(meta);
        this.groups.mayFetch(meta.id);
        this.publishGroup(snapshotOf(ctx, meta, this.self()));
      }
      this.publishGroup(
        allOf(
          ctx,
          metas.map((m) => m.id),
        ),
      );
      this.log.info({ groups: metas.length }, 'groups fetched');
      this.settleGroupsListed(true);
    } catch (err) {
      this.log.warn({ err: { message: (err as Error).message } }, 'groups fetch failed');
      this.settleGroupsListed(false);
    }
  }

  /** The phones Baileys knows for these LIDs; none when its store cannot be read. */
  private async phonesOf(lids: string[]): Promise<Map<string, string>> {
    if (lids.length === 0 || !this.sock) return new Map();
    try {
      return await this.sock.phonesOfLids(lids);
    } catch (err) {
      this.log.warn({ err: { message: (err as Error).message } }, 'reading phones of ids failed');
      return new Map();
    }
  }

  /** Names WhatsApp sent for one-to-one contacts (68-contact-names criterion 1); never throws. */
  private async publishNames(list: Contact[], phones?: Map<string, string>): Promise<void> {
    try {
      const known = phones ?? (await this.phonesOf(lidsToResolve([], [], list)));
      const entries = namesOf(list, known, this.self());
      if (entries.length === 0) return;
      await this.deps.publisher.names(this.groupCtx(), entries);
      this.log.info({ names: entries.length }, 'contact names published');
    } catch (err) {
      this.log.error({ err: { message: (err as Error).message } }, 'publish names failed');
    }
  }

  /** Completes the contacts stored before (68-contact-names criteria 6, 7), once per session. */
  private async completeNames(): Promise<void> {
    if (!this.open || !this.sock || this.namesCompleted) return;
    this.namesCompleted = true;
    const { db } = this.deps;
    try {
      if (await lacksContactNames(db, this.target)) {
        const read = await this.sock.readAddressBook();
        if (read) await markContactNamesRead(db, this.target);
        this.log.info({ read }, 'address book read');
      }
      // after the address book, which brings pairs of its own
      const phones = await this.phonesOf(await lidsWithoutPhone(db, this.target));
      const entries = [...phones].map(([waId, altId]) => ({ waId, altId }));
      if (entries.length > 0) await this.deps.publisher.names(this.groupCtx(), entries);
      this.log.info({ phones: entries.length }, 'contacts completed');
    } catch (err) {
      this.log.warn({ err: { message: (err as Error).message } }, 'completing contacts failed');
    }
  }

  private async onOpen(): Promise<void> {
    if (this.ended) return;
    this.open = true;
    if (!this.namesCompleted) {
      clearTimeout(this.namesTimer);
      this.namesTimer = setTimeout(
        () => void this.completeNames(),
        this.deps.completeNamesAfterMs ?? COMPLETE_NAMES_AFTER_MS,
      );
      this.namesTimer.unref();
    }
    this.startOnlineKeeper();
    void this.fetchAllGroups();
    await this.deps.redis.del(WA_KEYS.qr(this.target.id), WA_KEYS.pairCode(this.target.id));
    const phone = phoneOf(this.auth?.state.creds.me?.id);
    await this.publish('connected', phone ? { phone } : {});
    if (!this.heartbeat) {
      this.heartbeat = setInterval(() => {
        if (this.open && !this.ended) void this.publish('heartbeat');
      }, this.deps.heartbeatMs ?? HEARTBEAT_MS);
      this.heartbeat.unref();
    }
    const worker = this.sendWorker;
    if (worker) {
      if (!this.sendWorkerRunning) {
        this.sendWorkerRunning = true;
        worker.run().catch((err) => this.log.warn({ err }, 'send worker stopped'));
      } else {
        worker.resume();
      }
    }
  }

  private onClose(): void {
    this.open = false;
    this.typing.clear();
    // The socket is gone, so WhatsApp already sees the number offline.
    void this.online?.close(false);
    this.online = undefined;
    if (this.sendWorkerRunning && this.sendWorker && !this.sendWorker.isPaused()) {
      void this.sendWorker.pause(true).catch(() => undefined);
    }
  }

  /**
   * A fresh keeper per open socket. It marks the number `unavailable` first, so a crash or a
   * restart while online never leaves it online (AD-068).
   */
  private startOnlineKeeper(): void {
    void this.online?.close(false);
    const sock = this.sock;
    if (!sock) return;
    const keeper = new OnlineKeeper({
      send: (state) => sock.setOnline(state),
      log: (msg, reason) => this.log.info({ reason }, msg),
      ...this.deps.online,
    });
    this.online = keeper;
    void keeper.offline('connect');
    // the number's online privacy, in the log at each connect for support (values only, AD-006);
    // it does not stop "typing…", which WhatsApp shows even with the online hidden
    sock.privacy(false).then(
      (p) => this.log.info({ online: p.online ?? null, last: p.last ?? null }, 'privacy'),
      () => this.log.info({ online: null, last: null }, 'privacy unknown'),
    );
  }

  /** Teardown: `unavailable` while the socket still works, bounded so a stop never hangs. */
  private async closeOnline(socketUsable: boolean): Promise<void> {
    const keeper = this.online;
    this.online = undefined;
    if (!keeper) return;
    await Promise.race([
      keeper.close(socketUsable),
      new Promise((r) => setTimeout(r, 1_000).unref()),
    ]);
  }

  /**
   * Marks what the Business app sent by itself (AD-086). The log shows how WhatsApp delivered a
   * message of the phone, names only, to check the mark on a real phone (67 criterion 2).
   */
  private noteOwn(sock: SocketLike, event: WaInbound, m: WAMessage): void {
    const stanza = sock.stanzaOf(event.waMessageId);
    if (stanza?.automatic) event.automatic = true;
    if (event.sender) return;
    this.log.info(
      {
        waMessageId: event.waMessageId,
        automatic: !!stanza?.automatic,
        stanza: stanza?.shape ?? 'none',
        content: Object.keys(m.message ?? {}),
      },
      'phone message',
    );
  }

  /** A vote in a poll, sent or received (62-special-messages criterion 15). */
  private async onPollVote(ctx: NumberContext, m: WAMessage): Promise<void> {
    try {
      const vote = await this.sock?.pollVote(m);
      const event = vote && toPollVote(ctx, m, vote);
      if (event) await this.deps.publisher.update(event);
      else this.log.debug({ waMessageId: m.key.id }, 'poll vote not read');
    } catch (err) {
      this.log.warn({ err: { message: (err as Error).message } }, 'poll vote failed');
    }
  }

  private async processSend(job: Job, token?: string): Promise<void> {
    const parsed = waSendSchema.safeParse(job.data);
    if (!parsed.success) {
      // A job newer than this gateway (59-inbox-media-v2 criterion 20): say it failed, or the
      // message would read as "sending" forever.
      const ref = waSendRefSchema.safeParse(job.data);
      if (!ref.success) throw new UnrecoverableError('invalid wa.message.send payload');
      this.log.warn({ clientMessageId: ref.data.clientMessageId }, 'send job not understood');
      return this.deps.publisher.update({
        type: 'wa.message.update',
        numberId: ref.data.numberId,
        workspaceId: ref.data.workspaceId,
        clientMessageId: ref.data.clientMessageId,
        at: new Date().toISOString(),
        change: 'failed',
        reason: 'unsupported_message',
      });
    }
    const m = parsed.data;
    const base = {
      numberId: m.numberId,
      workspaceId: m.workspaceId,
      clientMessageId: m.clientMessageId,
    };
    const failed = (reason: string) =>
      this.deps.publisher.update({
        type: 'wa.message.update',
        ...base,
        at: new Date().toISOString(),
        change: 'failed',
        reason,
      });
    const jid = toRecipientJid(m.to);
    if (!jid) return failed('invalid_recipient');
    const key = WA_KEYS.sent(m.clientMessageId);
    // A repeat of a message already sent reports `sent` again, even after its expiry (criterion 20).
    const alreadySent = await this.deps.redis.get(key);
    if (alreadySent && alreadySent !== 'pending') {
      return this.deps.publisher.update({
        type: 'wa.message.update',
        ...base,
        at: new Date().toISOString(),
        change: 'sent',
        waMessageId: alreadySent,
        chatJid: jid,
        fromMe: true,
      });
    }
    if (Date.parse(m.expiresAt) <= Date.now()) return failed('expired');
    if (!this.open || !this.sock) {
      // not connected right now: wait for the reconnect instead of failing
      await job.moveToDelayed(Date.now() + 5_000, token);
      throw new DelayedError();
    }
    const claimed = await this.deps.redis.set(key, 'pending', 'EX', WA_SENT_TTL_S, 'NX');
    if (claimed !== 'OK') {
      const previous = await this.deps.redis.get(key);
      if (previous && previous !== 'pending') {
        return this.deps.publisher.update({
          type: 'wa.message.update',
          ...base,
          at: new Date().toISOString(),
          change: 'sent',
          waMessageId: previous,
          chatJid: jid,
          fromMe: true,
        });
      }
      return failed('send_interrupted');
    }
    let content: AnyMessageContent;
    if (m.media) {
      const file = await this.readSendMedia(m.media.key);
      if (!file) {
        await this.deps.redis.del(key);
        return failed('media_missing');
      }
      // A video without its thumbnail still goes, only without the preview (criterion 10).
      const thumb =
        m.media.kind === 'video' ? await this.readSendMedia(videoThumbKey(m.media.key)) : null;
      content = sendContent(m, file, thumb);
    } else if (m.poll) {
      content = {
        poll: {
          name: m.poll.question,
          values: m.poll.options,
          // 0 is "any number of choices"
          selectableCount: m.poll.multiple ? 0 : 1,
        },
      };
    } else {
      content = { text: m.text ?? '' };
    }
    if (m.mentions?.length) {
      // Mentions of a group message (24-wa-groups criterion 17); Baileys puts them in contextInfo.
      (content as { mentions?: string[] }).mentions = m.mentions;
    }
    let waMessageId: string | undefined;
    try {
      const sent = await this.sock.sendMessage(
        jid,
        content,
        m.quoted
          ? {
              // WhatsApp shows the quote from this content and attributes it by `fromMe` (03-inbox door 7).
              quoted: {
                key: {
                  remoteJid: jid,
                  id: m.quoted.id,
                  fromMe: m.quoted.fromMe,
                  // In a group, the quoted message's author (criterion 18).
                  ...(m.quoted.participant ? { participant: m.quoted.participant } : {}),
                },
                message: { conversation: m.quoted.text },
              },
            }
          : m.quotedId
            ? {
                quoted: {
                  key: { remoteJid: jid, id: m.quotedId, fromMe: false },
                  message: { conversation: '' },
                },
              }
            : undefined,
      );
      waMessageId = sent?.key.id ?? undefined;
    } catch (err) {
      this.log.warn({ err, clientMessageId: m.clientMessageId }, 'send failed');
      return failed('send_error');
    }
    if (!waMessageId) return failed('send_error');
    await this.deps.redis.set(key, waMessageId, 'EX', WA_SENT_TTL_S);
    await this.deps.publisher.update({
      type: 'wa.message.update',
      ...base,
      at: new Date().toISOString(),
      change: 'sent',
      waMessageId,
      chatJid: jid,
      fromMe: true,
    });
  }

  /**
   * Sends a read receipt (criteria 11, 13, 13a): only `readMessages`, never a presence update;
   * waits for an open socket in 5 s delays; a job older than 24 h is dropped.
   */
  /**
   * A history set (26-history-sync criteria 1, 3, 4, 18): every chat, whatever the set's
   * `syncType`; a chat a request waits for answers it, any other keeps its newest `perChat`
   * messages. Groups the number is not in are skipped once the group list is known.
   */
  private async onHistory(
    messages: WAMessage[],
    chats: HistoryChat[],
    contacts: Contact[],
  ): Promise<void> {
    const now = new Date();
    const ctx = this.groupCtx();
    // A merged first sync carries no pairs: Baileys kept them in its store (68-contact-names).
    const phones = await this.phonesOf(lidsToResolve(messages, chats, contacts));
    await this.publishNames(contacts, phones);
    const list = chatsOf(ctx, messages, chats, now, this.self(), phones);
    const hasGroups = list.some((c) => isGroupJid(c.chatJid));
    const listed = hasGroups
      ? await Promise.race([
          this.groupsListed,
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 30_000).unref()),
        ])
      : false;
    let published = 0;
    for (const chat of list) {
      if (this.pendingHistory.take(chat)) continue;
      if (isGroupJid(chat.chatJid) && listed && !this.groups.has(chat.chatJid)) continue;
      const events = chat.events.slice(0, this.historyOptions.perChat);
      for (const batch of batchesOf(ctx, chat.chatJid, events, now)) {
        await this.deps.publisher.history(batch);
        published += batch.messages.length;
      }
    }
    this.log.info({ chats: list.length, messages: published }, 'history set published');
  }

  /**
   * One `wa.history.fetch` (criteria 11-18): waits for the number's pacing, asks WhatsApp once
   * (once more under the chat's other form when unanswered; never again for a re-run), then publishes the answer, `timeout` or `failed`.
   * A request cut by a teardown or a socket drop is handed back to the queue, unpublished, with
   * the number of forms already asked on the job (47-history-teardown), so its next run never asks
   * a form twice.
   */
  private async processHistory(job: Job, token?: string): Promise<void> {
    const parsed = waHistoryFetchSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.history.fetch payload');
    const f = parsed.data;
    if (!this.open || !this.sock) {
      await job.moveToDelayed(Date.now() + 5_000, token);
      throw new DelayedError();
    }
    const { timeoutMs } = this.historyOptions;
    const epoch = this.historyEpoch;
    const cut = () => this.historyCut(epoch);
    const asked = askedOf(job.data);
    const pendingKey = WA_HISTORY_KEYS.pending(f.conversationId);
    const sentAt = Number(await this.deps.redis.get(pendingKey)) || 0;
    if (cut()) return this.handBack(job, token, asked);
    // A live pending key means WhatsApp was already asked: wait out the rest, never ask again.
    const rerun = sentAt > 0;
    const ctx = this.groupCtx();
    const now = () => new Date();
    const jids = requestJids(f);
    const timedOut = async () => {
      await this.deps.redis.del(pendingKey);
      this.log.info({ conversationId: f.conversationId }, 'history request timed out');
      await this.publishAnswer(ctx, f.chatJid, [], now(), {
        conversationId: f.conversationId,
        outcome: 'timeout',
      });
    };
    // Both forms were asked before a cut and their time is out: nothing is left to ask.
    if (asked >= 2 && !rerun) return timedOut();
    if (!rerun && asked === 0) {
      const wait = await this.pacer.wait(f.numberId, f.source);
      if (wait.ms > 0) {
        // What the progress block shows (28-history-progress criterion 9); read only elsewhere.
        // A short interval wait never replaces a live hourly-cap wait (review F2).
        const value = JSON.stringify({
          until: Date.now() + wait.ms,
          capped: wait.capped,
          cap: wait.cap,
        });
        const key = WA_HISTORY_KEYS.wait(f.numberId);
        await (wait.capped
          ? this.deps.redis.set(key, value, 'PX', wait.ms)
          : this.deps.redis.set(key, value, 'PX', wait.ms, 'NX'));
        await job.moveToDelayed(Date.now() + wait.ms, token);
        throw new DelayedError();
      }
      // A cut while the pacing was read: nothing was asked, so the job just runs again.
      if (cut()) return this.handBack(job, token, 0);
    }
    let chat: ChatHistory | null | 'failed' = null;
    if (rerun || asked === 0) {
      const answer = this.pendingHistory.wait(
        jids,
        rerun ? Math.max(0, timeoutMs - (Date.now() - sentAt)) : timeoutMs,
      );
      // A cut before the wait was registered would not end it: check once it is.
      if (cut()) {
        this.pendingHistory.cancel(jids);
        return this.handBack(job, token, rerun ? asked || 2 : 0);
      }
      if (!rerun) {
        await this.pacer.record(f.numberId);
        // Cut meanwhile: not asked yet, so no pending key (the next run must still ask).
        if (cut()) {
          this.pendingHistory.cancel(jids);
          return this.handBack(job, token, 0);
        }
        // The grace covers the moment between the first wait's end and the other form's ask.
        await this.deps.redis.set(
          pendingKey,
          String(Date.now()),
          'PX',
          timeoutMs + PENDING_GRACE_MS,
        );
        this.log.info(historyRequestLog(f, f.chatJid), 'history requested');
        try {
          await this.sock.fetchMessageHistory(
            f.count,
            { remoteJid: f.chatJid, id: f.anchor.waMessageId, fromMe: f.anchor.fromMe },
            f.anchor.timestampMs,
          );
        } catch (err) {
          this.pendingHistory.cancel(jids);
          await this.deps.redis.del(pendingKey);
          // A socket cut under the ask is not a failed request: run it again.
          if (cut()) return this.handBack(job, token, 0);
          this.log.warn({ err: { message: (err as Error).message } }, 'history request failed');
          await this.publishAnswer(ctx, f.chatJid, [], now(), {
            conversationId: f.conversationId,
            outcome: 'failed',
          });
          return;
        }
      }
      chat = await answer;
    }
    // Forms asked so far: a plain re-run (crash, stall) counts as both, as before this feature.
    const sent = asked > 0 ? asked : rerun ? 2 : 1;
    // A cut ended the wait, not WhatsApp: keep the pending key, so the next run waits out the
    // rest of the timeout and never asks a form again (criterion 17). A real answer still counts.
    if (!chat && cut()) return this.handBack(job, token, sent);
    // The phone may keep a one-to-one chat under its other form (phone number or LID) and then
    // ignores the request: ask once more under that form, inside the same pacing (AD-045).
    if (!chat && sent === 1 && f.chatJidAlt) {
      const alt = await this.askAlt(f, jids, timeoutMs, epoch);
      chat = alt.chat;
      if (!chat && cut()) return this.handBack(job, token, alt.sent ? 2 : 1);
    }
    if (chat === 'failed') {
      await this.deps.redis.del(pendingKey);
      await this.publishAnswer(ctx, f.chatJid, [], now(), {
        conversationId: f.conversationId,
        outcome: 'failed',
      });
      return;
    }
    if (!chat) return timedOut();
    await this.deps.redis.del(pendingKey);
    const a = answerOf(chat, f.anchor);
    this.log.info(
      { conversationId: f.conversationId, items: chat.raw.length, stored: a.events.length },
      'history answer',
    );
    await this.publishAnswer(ctx, chat.chatJid, a.events, now(), {
      conversationId: f.conversationId,
      outcome: a.outcome,
      ...(a.oldest ? { oldest: a.oldest } : {}),
    });
  }

  /**
   * The second and last ask of a request, under the chat's other form, once the pacing allows it
   * now (never a wait: the job is already holding its turn). Null when it is not sent or not
   * answered, `failed` when the ask throws; `sent` says whether the ask went out. The wait starts first, so a late answer to the first
   * ask is still matched, also when the pacing refuses the ask.
   */
  private async askAlt(
    f: WaHistoryFetch,
    jids: string[],
    timeoutMs: number,
    epoch: number,
  ): Promise<{ chat: ChatHistory | null | 'failed'; sent: boolean }> {
    const alt = f.chatJidAlt;
    // `!this.open` also covers an operator stop or a logout, where nothing is handed back.
    const gone = () => this.historyCut(epoch) || !this.open || !this.sock;
    if (!alt || gone()) return { chat: null, sent: false };
    const answer = this.pendingHistory.wait(jids, timeoutMs);
    if ((await this.pacer.waitMs(f.numberId, f.source)) > 0 || gone()) {
      this.pendingHistory.cancel(jids);
      return { chat: await answer, sent: false };
    }
    await this.pacer.record(f.numberId);
    if (gone() || !this.sock) {
      this.pendingHistory.cancel(jids);
      return { chat: await answer, sent: false };
    }
    await this.deps.redis.set(
      WA_HISTORY_KEYS.pending(f.conversationId),
      String(Date.now()),
      'PX',
      timeoutMs,
    );
    this.log.info(historyRequestLog(f, alt), 'history requested under the other form');
    try {
      await this.sock.fetchMessageHistory(
        f.count,
        { remoteJid: alt, id: f.anchor.waMessageId, fromMe: f.anchor.fromMe },
        f.anchor.timestampMs,
      );
    } catch (err) {
      this.pendingHistory.cancel(jids);
      if (this.historyCut(epoch)) return { chat: null, sent: true };
      this.log.warn({ err: { message: (err as Error).message } }, 'history request failed');
      return { chat: 'failed', sent: true };
    }
    return { chat: await answer, sent: true };
  }

  /**
   * True when a history job started under `epoch` was cut: a teardown ran since (gateway
   * shutdown, lock lost, dead socket) or the socket dropped and reconnects. An operator stop or a
   * logout keeps the old behaviour: the request ends as `timeout`.
   */
  private historyCut(epoch: number): boolean {
    if (!this.handBackHistory) return false;
    return epoch !== this.historyEpoch || !this.open;
  }

  /**
   * Gives a cut history job back to the queue, unpublished, with the forms already asked: the
   * next open of this number (or the gateway that takes the lock) runs it again. When the queue
   * cannot be reached the job stays active and BullMQ's stalled check brings it back.
   */
  private async handBack(job: Job, token: string | undefined, asked: number): Promise<never> {
    this.log.info({ jobId: job.id, asked }, 'history request handed back after a cut');
    await job
      .updateData({ ...(job.data as object), asked })
      .then(() => job.moveToDelayed(Date.now() + this.historyOptions.handBackMs, token))
      .catch((err: Error) =>
        // The job stays active; BullMQ's stalled check brings it back.
        this.log.warn({ jobId: job.id, err: { message: err.message } }, 'history hand-back failed'),
      );
    throw new DelayedError();
  }

  private async publishAnswer(
    ctx: ReturnType<Session['groupCtx']>,
    chatJid: string,
    events: Parameters<typeof batchesOf>[2],
    now: Date,
    answer: Parameters<typeof batchesOf>[4],
  ): Promise<void> {
    for (const batch of batchesOf(ctx, chatJid, events, now, answer)) {
      await this.deps.publisher.history(batch);
    }
  }

  /**
   * A chat state for one chat (43-bot-typing criterion 13). WhatsApp shows `composing` only while
   * the number is `available`, so the online keeper marks it online first and offline again soon
   * after (AD-068). A stale or undeliverable one is dropped: "typing" after the fact is worse
   * than none; so is one the keeper refused (the message itself still goes).
   */
  private async processPresence(job: Job): Promise<void> {
    if ((job.data as { type?: unknown } | null)?.type === 'wa.presence.watch') {
      return this.processWatch(job);
    }
    const parsed = waPresenceSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.presence payload');
    const p = parsed.data;
    const jid = toRecipientJid(p.to);
    if (
      !jid ||
      Date.now() - Date.parse(p.at) > WA_PRESENCE_MAX_AGE_MS ||
      !this.open ||
      !this.sock
    ) {
      const reason = !jid ? 'bad_recipient' : !this.open || !this.sock ? 'not_open' : 'stale';
      this.log.info({ jobId: job.id, reason }, 'presence dropped');
      return;
    }
    // two jobs run at once and `composing` waits for the online keeper: a chat state older than
    // the last one taken for the same chat never goes out after it (AD-078 review)
    const at = Date.parse(p.at);
    if (at < (this.presenceAt.get(jid) ?? 0)) {
      this.log.info({ jobId: job.id, reason: 'superseded' }, 'presence dropped');
      return;
    }
    if (this.presenceAt.size > 1_000) this.presenceAt.clear();
    this.presenceAt.set(jid, at);
    if (p.state === 'composing' && !(await this.online?.touch())) {
      this.log.info({ jobId: job.id, reason: 'offline' }, 'presence dropped');
      return;
    }
    if (this.presenceAt.get(jid) !== at) {
      this.log.info({ jobId: job.id, reason: 'superseded' }, 'presence dropped');
      return;
    }
    try {
      // a one-to-one chat state reaches the phone only through the contact's LID (AD-068);
      // without a known LID it still goes to the phone JID
      const to = jid.endsWith('@s.whatsapp.net') ? ((await this.lidOf(jid)) ?? jid) : jid;
      await this.sock.sendPresenceUpdate(p.state, to);
    } catch (err) {
      this.log.info({ err: { message: (err as Error).message } }, 'presence failed');
    }
  }

  /**
   * Watches one chat for the customer typing while an attendant looks at it: online for the time of
   * the watch, one subscription per watch (57-inbox-replies criteria 19-24). A failure drops it;
   * the open conversation asks again in 20 s.
   */
  private async processWatch(job: Job): Promise<void> {
    const parsed = waPresenceWatchSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.presence.watch payload');
    const w = parsed.data;
    const sock = this.sock;
    const stale = Date.now() - Date.parse(w.at) > WA_PRESENCE_MAX_AGE_MS;
    if (stale || !this.open || !sock) return;
    const held = await this.online?.hold(this.deps.typingWatchMs ?? WA_PRESENCE_WATCH_MS);
    if (!held) {
      this.log.info({ jobId: job.id, reason: 'offline' }, 'typing watch dropped');
      return;
    }
    const jids = await this.withLids(w.jids);
    const isNew = this.typing.watch(
      w.conversationId,
      jids,
      this.deps.typingWatchMs ?? WA_PRESENCE_WATCH_MS,
    );
    if (!isNew) return;
    for (const jid of jids) {
      try {
        await sock.presenceSubscribe(jid);
      } catch {
        this.log.info({ jobId: job.id }, 'presence subscribe failed');
      }
    }
  }

  /** Chat states travel on the contact's LID (AD-068), which the panel may not know yet. */
  private async withLids(jids: string[]): Promise<string[]> {
    const all = new Set(jids);
    for (const jid of jids) {
      const lid = jid.endsWith('@s.whatsapp.net') ? bareJid(await this.lidOf(jid)) : null;
      if (lid) all.add(lid);
    }
    return [...all];
  }

  private publishTyping(event: TypingEvent): void {
    publishRealtime(this.deps.redis, {
      workspaceId: this.target.workspaceId,
      kind: 'typing',
      ...event,
    }).catch(() => this.log.info({}, 'publish typing failed'));
  }

  /** The contact's LID for a chat state, or null; a failed lookup never stops the typing. */
  private async lidOf(jid: string): Promise<string | null> {
    try {
      return (await this.sock?.lidOf(jid)) ?? null;
    } catch {
      return null;
    }
  }

  /** Answers through `bot-hooks`; the phone is never logged (51-http-integrations criterion 34). */
  private async processLookup(job: Job, token?: string): Promise<void> {
    const parsed = waLookupSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.lookup payload');
    const l = parsed.data;
    // the worker closes a call this old by itself
    if (Date.now() - Date.parse(l.at) > WA_LOOKUP_MAX_AGE_MS) return;
    if (!this.open || !this.sock) {
      await job.moveToDelayed(Date.now() + 5_000, token);
      throw new DelayedError();
    }
    let found: BotHook['found'];
    try {
      found = (await this.sock.lookupPhone(l.phone)) ?? { jid: null, lid: null };
    } catch {
      this.log.info({ callId: l.callId }, 'number lookup failed');
      found = { failed: true };
    }
    await this.deps.publisher.hook({
      workspaceId: l.workspaceId,
      callId: l.callId,
      found,
    });
  }

  /** Is this phone on WhatsApp (61-crm-tools criterion 4); the phone is never logged. */
  private async processAsk(job: Job): Promise<void> {
    const parsed = waAskSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.ask payload');
    const q = parsed.data;
    if (Date.now() - Date.parse(q.at) > WA_ASK_WAIT_MS) return;
    let answer: WaAskAnswer = { failed: true };
    if (this.open && this.sock) {
      try {
        answer = (await withTimeout(
          this.sock.lookupPhone(q.phone),
          WA_ASK_WAIT_MS,
          'lookup_timeout',
        )) ?? { jid: null, lid: null };
      } catch {
        this.log.info({ askId: q.askId }, 'phone lookup failed');
      }
    }
    await answerQuestion(this.deps.redis, q.askId, answer);
  }

  /** The contact's photo into object storage (61-crm-tools criteria 13, 15). */
  private async processPhoto(job: Job): Promise<void> {
    const parsed = waPhotoSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.photo payload');
    const q = parsed.data;
    if (Date.now() - Date.parse(q.at) > WA_PHOTO_WAIT_MS) return;
    let photo: WaPhotoAnswer['photo'] = 'failed';
    const store = this.deps.media?.store;
    if (this.open && this.sock && store) {
      try {
        const address = await this.sock.photoAddress(q.jid);
        if (address) await storePhoto(store, q.key, address, this.deps.photo);
        photo = address ? 'stored' : 'none';
      } catch (err) {
        if (saysNoPhoto(err)) photo = 'none';
        // a code of ours only: an error of the fetch or of Baileys may carry the address
        else this.log.info({ askId: q.askId }, 'contact photo failed');
      }
    }
    await answerQuestion(this.deps.redis, q.askId, { photo });
  }

  private async processRead(job: Job, token?: string): Promise<void> {
    const parsed = waReadSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.message.read payload');
    const r = parsed.data;
    if (Date.now() - Date.parse(r.at) > WA_READ_MAX_AGE_MS) {
      this.log.info({ keys: r.keys.length }, 'read receipt dropped: older than 24 h');
      return;
    }
    if (!this.open || !this.sock) {
      await job.moveToDelayed(Date.now() + 5_000, token);
      throw new DelayedError();
    }
    await this.sock.readMessages(
      r.keys.map((k) => ({
        remoteJid: k.chatJid,
        id: k.waMessageId,
        fromMe: false,
        ...(k.participant ? { participant: k.participant } : {}),
      })),
    );
  }

  private async readSendMedia(key: string): Promise<Buffer | null> {
    if (!this.deps.media) return null;
    try {
      return await this.deps.media.store.get(key);
    } catch (err) {
      this.log.warn({ err: { message: (err as Error).message } }, 'reading media to send failed');
      return null;
    }
  }

  /**
   * One `wa.media.fetch` (04-inbox-media criteria 2, 4, 6, 24): skipped when the message is gone,
   * deleted or no longer pending; downloaded (one re-upload request, bounded, on 404/410),
   * stored in S3 and reported. Errors are retried; the last attempt reports `failed`.
   */
  private async processMedia(job: Job): Promise<void> {
    const media = this.deps.media;
    if (!media) return;
    const parsed = waMediaFetchSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid wa.media.fetch payload');
    const f = parsed.data;
    const ref = {
      workspaceId: f.workspaceId,
      numberId: f.numberId,
      waMessageId: f.waMessageId,
    };
    const state = await mediaStateOf(this.deps.db, ref);
    if (!state || state.deleted || state.status !== 'pending') return;
    // asked for again after this job: the newer job does the work (59-inbox-media-v2 criterion 5)
    if (state.requestedAt && Date.parse(f.at) < Date.parse(state.requestedAt)) return;
    const report = (m: {
      status: 'stored' | 'failed';
      key?: string;
      size?: number;
      reason?: string;
    }) =>
      this.deps.publisher.update({
        type: 'wa.message.update',
        numberId: f.numberId,
        workspaceId: f.workspaceId,
        at: new Date().toISOString(),
        waMessageId: f.waMessageId,
        chatJid: f.chatJid,
        fromMe: f.fromMe,
        change: 'media',
        media: { ...m, askedAt: f.at },
      });
    if (f.fileLength !== undefined && f.fileLength > media.maxBytes) {
      return report({ status: 'failed', reason: 'too_large' });
    }
    const isLast = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    try {
      const file = await media.limiter.run(() => this.download(f, media));
      const key = receivedMediaKey(f, f.waMessageId);
      await media.store.put(key, file, f.mimetype ?? 'application/octet-stream');
      this.log.info(
        { waMessageId: f.waMessageId, kind: f.kind, size: file.length },
        'media stored',
      );
      return report({ status: 'stored', key, size: file.length });
    } catch (err) {
      if (err instanceof MediaTooLargeError)
        return report({ status: 'failed', reason: 'too_large' });
      const reason = isGone(err) ? 'expired' : 'download_error';
      this.log.warn(
        { waMessageId: f.waMessageId, kind: f.kind, reason, attempt: job.attemptsMade + 1 },
        'media fetch failed',
      );
      if (isLast) return report({ status: 'failed', reason });
      throw new Error(reason);
    }
  }

  private async download(f: WaMediaFetch, media: GatewayMedia): Promise<Buffer> {
    const input = { kind: f.kind, mediaKey: f.mediaKey, directPath: f.directPath };
    try {
      return await media.download(input, media.maxBytes);
    } catch (err) {
      if (!isGone(err) || !this.open || !this.sock) throw err;
      // The file left WhatsApp's servers: ask the business's phone once, with a deadline (break H1).
      const field = `${f.kind}Message`;
      const request = {
        key: {
          remoteJid: f.chatJid,
          id: f.waMessageId,
          fromMe: f.fromMe,
          ...(f.participant ? { participant: f.participant } : {}),
        },
        message: {
          [field]: {
            mediaKey: Buffer.from(f.mediaKey, 'base64'),
            directPath: f.directPath,
            ...(f.mimetype ? { mimetype: f.mimetype } : {}),
          },
        },
      } as unknown as WAMessage;
      let updated: WAMessage;
      try {
        updated = await withTimeout(
          this.sock.updateMediaMessage(request),
          media.reuploadTimeoutMs ?? REUPLOAD_TIMEOUT_MS,
          'reupload_timeout',
        );
      } catch {
        // the phone did not answer in time: still the file that left WhatsApp (reason `expired`)
        throw err;
      }
      const content = normalizeMessageContent(updated.message) as Record<
        string,
        { directPath?: string | null } | undefined
      > | null;
      const directPath = content?.[field]?.directPath;
      if (!directPath) throw err;
      return media.download({ ...input, directPath }, media.maxBytes);
    }
  }

  /** Every waiting job of the number's send queue fails with `reason` (criterion 21). */
  private async failWaitingSends(reason: string): Promise<void> {
    const queue = new Queue(waSendQueueName(this.target.id), {
      connection: this.deps.queueConnection,
      prefix: this.deps.queuePrefix,
    });
    try {
      const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized', 'waiting-children']);
      for (const job of jobs) {
        // only the ids: a job of a later version is reported too (59-inbox-media-v2 criterion 20)
        const parsed = waSendRefSchema.safeParse(job.data);
        await job.remove().catch(() => undefined);
        if (!parsed.success) continue;
        await this.deps.publisher.update({
          type: 'wa.message.update',
          numberId: this.target.id,
          workspaceId: this.target.workspaceId,
          clientMessageId: parsed.data.clientMessageId,
          at: new Date().toISOString(),
          change: 'failed',
          reason,
        });
      }
    } finally {
      await queue.close();
    }
  }

  private async onFinalClose(outcome: CloseOutcome): Promise<void> {
    if (this.ended || outcome.kind === 'local') return;
    switch (outcome.kind) {
      case 'logged_out':
        await this.wipeIfOwner();
        return this.finish({ status: 'logged_out', reason: outcome.reason, park: true });
      case 'forbidden':
        return this.finish({ status: 'forbidden', reason: outcome.reason, park: true });
      case 'replaced':
        return this.finish({ status: 'disconnected', reason: 'replaced', park: true });
      case 'qr_expired':
        await this.deps.redis.del(WA_KEYS.qr(this.target.id), WA_KEYS.pairCode(this.target.id));
        return this.finish({ status: 'qr_expired', reason: outcome.reason, park: true });
      default:
        return this.finish({ status: 'disconnected', reason: 'closed', park: false });
    }
  }

  /** Operator stop or gateway shutdown: end the socket without logout and keep the keys. */
  async stop(reason: 'stopped' | 'shutdown' | 'closed'): Promise<void> {
    if (this.ended) return;
    // An operator stop ends a request in flight as `timeout`, as before 47-history-teardown.
    if (reason === 'stopped') this.handBackHistory = false;
    this.closedByUs = true;
    await this.finish({ status: 'disconnected', reason, park: false });
  }

  /**
   * `wa logout` and a number somebody removed: tells WhatsApp, so the device leaves the phone, deletes the keys and
   * parks the number (criterion 16). A linked number that is not connected connects first, for at most
   * `UNLINK_CONNECT_MS` (125-remove-number criterion 11).
   */
  logout(): Promise<void> {
    // not started yet: `start()` does it once it holds the lock
    if (this.ended || !this.started) return Promise.resolve();
    this.unlinking ??= this.unlink();
    return this.unlinking;
  }

  private async unlink(): Promise<void> {
    this.handBackHistory = false;
    this.closedByUs = true;
    try {
      if (this.sock && this.open) {
        await this.closeOnline(true);
        await this.sock.logout().catch((err) => this.log.warn({ err }, 'logout call failed'));
      } else {
        await this.connectToUnlink();
      }
      // a gateway that stops leaves it to the next one
      if (this.ended) return;
      await this.wipeIfOwner();
    } catch (err) {
      // the lock goes, so the next pass tries again
      await this.finish({ status: 'disconnected', reason: 'start_failed', park: false });
      throw err;
    }
    await this.finish({ status: 'logged_out', reason: 'requested', park: true });
  }

  /**
   * Opens a connection only to log out: no queue runs and nobody listens to messages, groups or names, so nothing
   * leaves or is stored. A number that was never linked connects nothing (criterion 12).
   */
  private async connectToUnlink(): Promise<void> {
    if (this.sock) {
      // it was reconnecting, with a wait of its own
      const old = this.sock;
      this.sock = undefined;
      await old.destroy().catch(() => undefined);
      await this.teardown();
    }
    try {
      this.auth ??= await usePostgresAuthState(this.deps.db, this.deps.cipher, this.target);
    } catch (err) {
      if (!(err instanceof AuthKeyUnreadableError)) throw err;
      this.log.warn('stored credentials cannot be decrypted; WhatsApp is not told');
      return;
    }
    const { auth } = this;
    if (this.ended || !isPaired(auth.state.creds) || !this.lock.isHeld()) return;
    let over = false;
    let settle: (opened: boolean) => void = () => undefined;
    const waited = new Promise<boolean>((resolve) => {
      settle = (opened) => {
        over = true;
        resolve(opened);
      };
    });
    this.giveUpUnlink = () => settle(false);
    const timer = setTimeout(() => settle(false), this.deps.unlinkWaitMs ?? UNLINK_CONNECT_MS);
    const sock = this.deps.socketFactory({
      auth: auth.state,
      logger: this.deps.logger,
      cachedGroupMetadata: async () => undefined,
      reconnect: (ctx) => {
        const outcome = decideOnClose({
          statusCode: ctx.statusCode,
          attempt: ctx.attempt,
          paired: true,
          closedByUs: over || this.ended,
        });
        if (outcome.kind === 'reconnect') return outcome.delayMs;
        // the phone had removed the device already, or WhatsApp refuses the number
        settle(false);
        return false;
      },
    });
    this.sock = sock;
    sock.ev.on('creds.update', () => {
      auth.saveCreds().catch((err) => this.log.error({ err }, 'saving creds failed'));
    });
    sock.ev.on('connection.update', (u) => {
      if (u.connection === 'open') settle(true);
    });
    sock.connect().catch(() => {
      // the policy above decides
    });
    const opened = await waited;
    clearTimeout(timer);
    if (opened && !this.ended) {
      await sock.logout().catch((err) => this.log.warn({ err }, 'logout call failed'));
    }
    this.log.info({ told: opened }, 'number unlinked');
    await sock.destroy().catch(() => undefined);
  }

  /** Only the lock owner may delete a number's credentials (AD-009). */
  private async wipeIfOwner(): Promise<void> {
    await this.auth?.flush().catch(() => undefined);
    if (!(await this.lock.confirm())) return;
    await wipeAuthKeys(this.deps.db, this.target);
    await this.failWaitingSends('logged_out');
  }

  /** A socket Baileys closed for good without telling the policy (criterion 27). */
  isDead(): boolean {
    if (this.ended || this.unlinking || !this.sock) return false;
    return this.sock.status === 'closed' || this.sock.status === 'destroyed';
  }

  private async onLockLost(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.closedByUs = true;
    this.giveUpUnlink();
    this.log.warn('session lock lost; ending socket');
    // End the socket first, before anything that can wait on I/O (criterion 13).
    const sock = this.sock;
    // Another gateway may hold the number now; its keeper marks it offline on connect.
    void this.closeOnline(false);
    const teardown = this.teardown();
    if (sock) void sock.destroy().catch(() => undefined);
    await this.publish('disconnected', { reason: 'lock_lost' }).catch(() => undefined);
    await teardown;
    this.onEnded(this);
  }

  private async finish(o: {
    status: WaSessionStatus['status'];
    reason: string;
    park: boolean;
  }): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.closedByUs = true;
    this.giveUpUnlink();
    await this.closeOnline(this.open);
    if (this.sock) await this.sock.destroy().catch(() => undefined);
    await this.teardown();
    if (o.park && (await this.lock.confirm())) {
      await stopAtVersion(this.deps.db, this.target, this.desiredVersion).catch((err) =>
        this.log.error({ err }, 'could not park number'),
      );
    }
    await this.auth?.flush().catch(() => undefined);
    await this.publish(o.status, { reason: o.reason }).catch((err) =>
      this.log.error({ err }, 'publish failed'),
    );
    await this.lock.release();
    this.onEnded(this);
  }

  private async teardown(): Promise<void> {
    this.open = false;
    clearTimeout(this.namesTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    const worker = this.sendWorker;
    this.sendWorker = undefined;
    const mediaWorker = this.mediaWorker;
    this.mediaWorker = undefined;
    const readWorker = this.readWorker;
    this.readWorker = undefined;
    const presenceWorker = this.presenceWorker;
    this.presenceWorker = undefined;
    const historyWorker = this.historyWorker;
    this.historyWorker = undefined;
    const lookupWorker = this.lookupWorker;
    this.lookupWorker = undefined;
    const askWorkers = this.askWorkers.splice(0);
    this.historyEpoch += 1;
    this.pendingHistory.clear();
    // Let a cut history job hand itself back while its worker and Redis are still there (bounded).
    const inFlight = this.historyInFlight;
    this.historyInFlight = undefined;
    if (inFlight) await Promise.race([inFlight, new Promise((r) => setTimeout(r, 1_000).unref())]);
    await Promise.all([
      historyWorker?.close(true).catch(() => undefined),
      worker?.close(true).catch(() => undefined),
      mediaWorker?.close(true).catch(() => undefined),
      readWorker?.close(true).catch(() => undefined),
      presenceWorker?.close(true).catch(() => undefined),
      lookupWorker?.close(true).catch(() => undefined),
      ...askWorkers.map((w) => w.close(true).catch(() => undefined)),
    ]);
  }

  private async publish(
    status: WaSessionStatus['status'],
    extra: Partial<
      Pick<WaSessionStatus, 'reason' | 'qr' | 'pairingCode' | 'phone' | 'attempt' | 'sessionStart'>
    > = {},
  ): Promise<void> {
    if (!this.started) return;
    await this.deps.publisher.status({
      type: 'wa.session.status',
      numberId: this.target.id,
      workspaceId: this.target.workspaceId,
      at: new Date().toISOString(),
      sessionToken: this.token,
      gatewayId: this.deps.gatewayId,
      sessionStart: false,
      status,
      ...extra,
    });
  }
}

/** The Baileys content for a send job with a file (04-inbox-media criterion 20, door 3). */
export function sendContent(
  m: WaSend,
  file: Buffer,
  thumb: Buffer | null = null,
): AnyMessageContent {
  const media = m.media;
  if (!media) return { text: m.text ?? '' };
  const caption = m.text ? { caption: m.text } : {};
  switch (media.kind) {
    case 'image':
      return { image: file, mimetype: media.mimetype, ...caption };
    case 'video':
      // With a thumbnail Baileys needs no ffmpeg and reads duration and size from the mp4 itself.
      return {
        video: file,
        mimetype: media.mimetype,
        ...(thumb ? { jpegThumbnail: thumb.toString('base64') } : {}),
        ...caption,
      };
    case 'sticker':
      return { sticker: file, mimetype: media.mimetype };
    case 'audio':
      return {
        audio: file,
        mimetype: media.mimetype,
        ptt: !!media.ptt,
        ...(media.seconds !== undefined ? { seconds: media.seconds } : {}),
      };
    default:
      return {
        document: file,
        mimetype: media.mimetype,
        fileName: media.fileName ?? 'arquivo',
        ...caption,
      };
  }
}
