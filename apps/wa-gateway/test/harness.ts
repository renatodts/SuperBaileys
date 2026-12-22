import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Boom } from '@hapi/boom';
import { createLogger } from '@superbaileys/config';
import {
  createAuthCipher,
  createDb,
  createWaNumber,
  type DbHandle,
  schema,
  setDesiredState,
  type WaNumber,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  type BotHook,
  type WaContactName,
  type WaGroupUpdate,
  type WaHistoryBatch,
  type WaInbound,
  type WaMessageUpdate,
  type WaSessionStatus,
  waContactNameSchema,
  waGroupUpdateSchema,
  waHistoryBatchSchema,
  waInboundSchema,
  waMessageUpdateSchema,
  waSessionStatusSchema,
} from '@superbaileys/shared';
import type {
  AnyMessageContent,
  Contact,
  GroupMetadata,
  ReconnectPolicy,
  WAMessage,
  WAMessageKey,
} from 'baileys';
import { Redis } from 'ioredis';
import { redisReady } from '../src/lock.js';
import type { PollVote } from '../src/normalize.js';
import type { Publisher } from '../src/publisher.js';
import type { SessionDeps } from '../src/session.js';
import type { SocketFactory, SocketLike, SocketOptions } from '../src/socket.js';
import type { StanzaNote } from '../src/stanza.js';

export const REDIS_URL =
  process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
export const APP_SECRET = 'test-app-secret-0123456789-0123456789';

/** A stand-in for the Baileys socket: same events, driven by the test. */
export class FakeSocket implements SocketLike {
  static instances: FakeSocket[] = [];
  readonly ev = new EventEmitter();
  status = 'idle';
  connects = 0;
  destroyed = false;
  loggedOut = false;
  pairingPhones: string[] = [];
  sent: {
    jid: string;
    content: AnyMessageContent;
    quotedId?: string;
    quoted?: { fromMe: boolean; text: string };
    quotedParticipant?: string;
  }[] = [];
  failNextSend = false;
  /** Read receipts sent (07-read-receipts); `failNextRead` makes the next one throw. */
  reads: WAMessageKey[][] = [];
  failNextRead = false;
  /** Stanza notes by message id (67-automatic-replies). */
  stanzas = new Map<string, StanzaNote>();
  stanzaOf(id: string): StanzaNote | undefined {
    return this.stanzas.get(id);
  }
  private seq = 0;

  constructor(readonly options: SocketOptions) {
    FakeSocket.instances.push(this);
  }

  get reconnect(): ReconnectPolicy {
    return this.options.reconnect;
  }

  async connect(): Promise<void> {
    this.connects++;
    this.status = 'connecting';
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.status = 'destroyed';
  }

  async logout(): Promise<void> {
    this.loggedOut = true;
    this.close(401, 'local');
  }

  async requestPairingCode(phone: string): Promise<string> {
    this.pairingPhones.push(phone);
    this.options.auth.creds.me = { id: `${phone}@s.whatsapp.net`, name: '~' };
    this.ev.emit('creds.update', { me: this.options.auth.creds.me });
    return 'ABCD1234';
  }

  async sendMessage(
    jid: string,
    content: AnyMessageContent,
    options?: { quoted?: WAMessage },
  ): Promise<WAMessage | undefined> {
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error('boom');
    }
    this.sent.push({
      jid,
      content,
      quotedId: options?.quoted?.key.id ?? undefined,
      ...(options?.quoted?.key.participant
        ? { quotedParticipant: options.quoted.key.participant }
        : {}),
      ...(options?.quoted?.message?.conversation
        ? {
            quoted: {
              fromMe: !!options.quoted.key.fromMe,
              text: options.quoted.message.conversation,
            },
          }
        : {}),
    });
    this.seq++;
    return { key: { id: `WAMSG${this.seq}`, remoteJid: jid, fromMe: true } } as WAMessage;
  }

  /** Chat states sent (43-bot-typing). */
  presences: { state: string; jid: string }[] = [];
  /** Every presence in order, chat states and number-wide ones (AD-068). */
  wire: string[] = [];
  async sendPresenceUpdate(state: 'composing' | 'paused', jid: string): Promise<void> {
    this.presences.push({ state, jid });
    this.wire.push(state);
  }

  /** Presence subscriptions (57-inbox-replies). */
  subscribed: string[] = [];
  async presenceSubscribe(jid: string): Promise<void> {
    this.subscribed.push(jid);
  }

  /** LIDs Baileys knows by phone JID (AD-068). */
  lids: Record<string, string> = {};
  async lidOf(jid: string): Promise<string | null> {
    return this.lids[jid] ?? null;
  }

  /** Number-wide presences sent (AD-068); `failNextOnline` makes the next one throw. */
  online: string[] = [];
  failNextOnline = false;
  async setOnline(state: 'available' | 'unavailable'): Promise<void> {
    if (this.failNextOnline) {
      this.failNextOnline = false;
      throw new Error('online boom');
    }
    this.online.push(state);
    this.wire.push(state);
  }

  /** The number's privacy (AD-068); `null` answers as if WhatsApp did not reply. */
  privacySettings: { last?: string; online?: string } | null = { last: 'all', online: 'all' };
  privacyReads: boolean[] = [];
  async privacy(force: boolean): Promise<{ last?: string; online?: string }> {
    this.privacyReads.push(force);
    if (!this.privacySettings) throw new Error('privacy boom');
    return this.privacySettings;
  }

  /** Phones WhatsApp knows (51-http-integrations); `null` answers as if it did not reply. */
  accounts: Record<string, { jid: string; lid: string | null }> | null = {};
  lookups: string[] = [];
  async lookupPhone(phone: string) {
    this.lookups.push(phone);
    if (!this.accounts) throw new Error('no answer');
    return this.accounts[phone] ?? null;
  }

  /** Phones Baileys knows by LID, and the address book reads (68-contact-names). */
  phones: Record<string, string> = {};
  addressBookReads = 0;
  /** What `readAddressBook` answers; its contacts arrive as `contacts.upsert`. */
  addressBook: Contact[] | null = [];
  async phonesOfLids(lids: string[]) {
    return new Map(lids.flatMap((l) => (this.phones[l] ? [[l, this.phones[l]] as const] : [])));
  }
  async readAddressBook() {
    this.addressBookReads++;
    if (!this.addressBook) return false;
    if (this.addressBook.length > 0) this.ev.emit('contacts.upsert', this.addressBook);
    return true;
  }

  /** Votes `pollVote` reads, by the vote's message id (62-special-messages). */
  votes: Record<string, PollVote> = {};
  async pollVote(message: WAMessage): Promise<PollVote | null> {
    return this.votes[message.key.id ?? ''] ?? null;
  }

  /** Photo addresses by id (61-crm-tools); an Error is thrown as Baileys does. */
  photos: Record<string, string | null | Error> = {};
  photosAsked: string[] = [];
  async photoAddress(jid: string) {
    this.photosAsked.push(jid);
    const p = this.photos[jid] ?? null;
    if (p instanceof Error) throw p;
    return p;
  }

  async readMessages(keys: WAMessageKey[]): Promise<void> {
    if (this.failNextRead) {
      this.failNextRead = false;
      throw new Error('read boom');
    }
    this.reads.push(keys);
  }

  /** Groups the fake number is in (24-wa-groups); `failGroupFetch` makes the next fetch throw. */
  groups: Record<string, GroupMetadata> = {};
  groupFetches = 0;
  /** On-demand history requests (26-history-sync); `failNextHistory` makes the next one throw. */
  historyRequests: { count: number; key: WAMessageKey; timestampMs: number }[] = [];
  failNextHistory = false;
  async fetchMessageHistory(
    count: number,
    key: WAMessageKey,
    timestampMs: number,
  ): Promise<string> {
    this.historyRequests.push({ count, key, timestampMs });
    if (this.failNextHistory) {
      this.failNextHistory = false;
      throw new Error('history request refused');
    }
    return `req-${this.historyRequests.length}`;
  }

  groupMetadataCalls: string[] = [];
  failGroupFetch = false;

  async groupFetchAllParticipating(): Promise<Record<string, GroupMetadata>> {
    this.groupFetches++;
    if (this.failGroupFetch) {
      this.failGroupFetch = false;
      throw new Error('fetch boom');
    }
    return this.groups;
  }

  async groupMetadata(jid: string): Promise<GroupMetadata> {
    this.groupMetadataCalls.push(jid);
    const g = this.groups[jid];
    if (!g) throw new Error('item-not-found');
    return g;
  }

  /** What a re-upload request answers: a new directPath, `hang` (never answers) or `fail`. */
  reupload: string | 'hang' | 'fail' = 'hang';
  reuploads: WAMessage[] = [];

  async updateMediaMessage(message: WAMessage): Promise<WAMessage> {
    this.reuploads.push(message);
    if (this.reupload === 'hang') return new Promise<WAMessage>(() => undefined);
    if (this.reupload === 'fail') throw new Error('reupload failed');
    const content = message.message as Record<string, Record<string, unknown>>;
    const field = Object.keys(content)[0] as string;
    return {
      ...message,
      message: { [field]: { ...content[field], directPath: this.reupload } },
    } as WAMessage;
  }

  showQr(qr = 'QR-CODE-1'): void {
    this.ev.emit('connection.update', { qr });
  }

  /** The phone scanned: WhatsApp sets `account` (pair-success), then the socket opens. */
  open(me = '5511999998888:7@s.whatsapp.net'): void {
    const creds = this.options.auth.creds;
    creds.me = { id: me, name: 'Loja' };
    creds.account = creds.account ?? {
      details: Buffer.from('dev'),
      accountSignature: Buffer.from('sig'),
    };
    creds.registered = true;
    this.ev.emit('creds.update', { me: creds.me, account: creds.account });
    this.status = 'open';
    this.ev.emit('connection.update', { connection: 'open' });
  }

  /** Closes the connection the way Baileys does, then asks the reconnect policy. */
  close(
    statusCode: number | undefined,
    initiatedBy: 'server' | 'local' | 'transport' = 'server',
    attempt = 1,
  ): number | false {
    this.status = 'closed';
    const error = statusCode ? new Boom('closed', { statusCode }) : new Error('socket hang up');
    this.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error, date: new Date(), initiatedBy },
    });
    const delay = this.reconnect({
      error,
      statusCode,
      initiatedBy,
      attempt,
      isLoggedIn: !!this.options.auth.creds.me?.id,
    });
    if (delay !== false) this.status = 'reconnecting';
    return delay;
  }

  emit(event: string, arg: unknown): void {
    this.ev.emit(event, arg);
  }
}

export const fakeSocketFactory: SocketFactory = (options) => new FakeSocket(options);

/** Records every event and validates it with the same schema the consumers use (criterion 25). */
export class RecordingPublisher {
  statuses: WaSessionStatus[] = [];
  inbound: WaInbound[] = [];
  updates: WaMessageUpdate[] = [];
  groups: WaGroupUpdate[] = [];
  history: WaHistoryBatch[] = [];

  async status(e: WaSessionStatus) {
    this.statuses.push(waSessionStatusSchema.parse(e));
  }
  async inbound_(e: WaInbound) {
    this.inbound.push(waInboundSchema.parse(e));
  }
  async update(e: WaMessageUpdate) {
    this.updates.push(waMessageUpdateSchema.parse(e));
  }
  async group(e: WaGroupUpdate) {
    this.groups.push(waGroupUpdateSchema.parse(e));
  }
  async history_(e: WaHistoryBatch) {
    this.history.push(waHistoryBatchSchema.parse(e));
  }
  names: (WaContactName & { numberId: string })[] = [];
  async names_(ctx: { numberId: string }, entries: WaContactName[]) {
    for (const e of entries) {
      this.names.push({ ...waContactNameSchema.parse(e), numberId: ctx.numberId });
    }
  }
  hooks: Omit<BotHook, 'type' | 'at'>[] = [];
  async hook(e: Omit<BotHook, 'type' | 'at'>) {
    this.hooks.push(e);
  }
  async close() {}

  asPublisher(): Publisher {
    return {
      status: (e: WaSessionStatus) => this.status(e),
      inbound: (e: WaInbound) => this.inbound_(e),
      update: (e: WaMessageUpdate) => this.update(e),
      group: (e: WaGroupUpdate) => this.group(e),
      history: (e: WaHistoryBatch) => this.history_(e),
      names: (ctx: { numberId: string }, entries: WaContactName[]) => this.names_(ctx, entries),
      hook: (e: Omit<BotHook, 'type' | 'at'>) => this.hook(e),
      close: () => this.close(),
    } as unknown as Publisher;
  }

  statusesOf(numberId: string) {
    return this.statuses.filter((s) => s.numberId === numberId).map((s) => s.status);
  }
}

export interface Harness {
  tdb: TestDatabase;
  owner: DbHandle;
  app: DbHandle;
  redis: Redis;
  lockRedis: Redis;
  prefix: string;
  companyId: string;
  publisher: RecordingPublisher;
  logLines: string[];
  deps: (overrides?: Partial<SessionDeps>) => SessionDeps;
  addNumber: (desired?: 'running' | 'logout' | 'stopped') => Promise<WaNumber>;
  close: () => Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  const tdb = await createTestDatabase();
  const owner = createDb(tdb.ownerUrl, { max: 2 });
  const app = createDb(tdb.appUrl, { max: 4 });
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  const lockRedis = new Redis(REDIS_URL, {
    commandTimeout: 2000,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  await redisReady(lockRedis);
  const prefix = `test-${randomBytes(4).toString('hex')}`;
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'A', slug: `a-${prefix}` })
      .returning();
    if (!a) throw new Error('seed');
    const [c] = await tx.insert(schema.companies).values({ agencyId: a.id, name: 'X' }).returning();
    if (!c) throw new Error('seed');
    return c.id;
  });
  const publisher = new RecordingPublisher();
  const logLines: string[] = [];
  const logger = createLogger('wa-gateway-test', 'debug', {
    write: (line: string) => {
      logLines.push(line);
    },
  } as never);
  const cipher = createAuthCipher(APP_SECRET);
  return {
    tdb,
    owner,
    app,
    redis,
    lockRedis,
    prefix,
    companyId,
    publisher,
    logLines,
    deps: (overrides = {}) => ({
      db: app.db,
      cipher,
      redis,
      lockRedis,
      queueConnection: redis,
      queuePrefix: prefix,
      publisher: publisher.asPublisher(),
      socketFactory: fakeSocketFactory,
      gatewayId: 'gw-test',
      logger,
      sendPerMinute: 20,
      ...overrides,
    }),
    addNumber: async (desired = 'running') => {
      const n = await createWaNumber(owner.db, { companyId, label: 'test' });
      if (!n) throw new Error('number');
      if (desired === 'stopped') return n;
      return (await setDesiredState(owner.db, n.id, desired)) as WaNumber;
    },
    close: async () => {
      redis.disconnect();
      lockRedis.disconnect();
      await app.close();
      await owner.close();
      await tdb.drop();
    },
  };
}

export async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('waitFor timed out');
}

export const targetOf = (n: WaNumber) => ({
  id: n.id,
  agencyId: n.agencyId,
  companyId: n.companyId,
  desiredState: n.desiredState as 'running' | 'logout',
  desiredVersion: n.desiredVersion,
});
