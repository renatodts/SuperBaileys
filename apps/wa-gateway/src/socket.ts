import makeWASocket, {
  type AnyMessageContent,
  type AuthenticationState,
  type BaileysEventMap,
  type BinaryNode,
  Browsers,
  decryptMessageAddon,
  type GroupMetadata,
  type MiscMessageGenerationOptions,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  type ReconnectPolicy,
  type WAMessage,
  type WAMessageKey,
} from 'baileys';
import type { Logger } from 'pino';
import type { PollVote } from './normalize.js';
import { type StanzaNote, StanzaNotes } from './stanza.js';

/** The part of a Baileys socket the gateway uses; tests replace it with a fake. */
export interface SocketLike {
  ev: {
    on<E extends keyof BaileysEventMap>(
      event: E,
      listener: (arg: BaileysEventMap[E]) => void,
    ): void;
  };
  readonly status: string;
  connect(): Promise<void>;
  destroy(error?: Error): Promise<void>;
  logout(msg?: string): Promise<void>;
  requestPairingCode(phoneNumber: string): Promise<string>;
  sendMessage(
    jid: string,
    content: AnyMessageContent,
    options?: MiscMessageGenerationOptions,
  ): Promise<WAMessage | undefined>;
  /** Asks the business's phone to upload an expired media file again (04-inbox-media criterion 6). */
  updateMediaMessage(message: WAMessage): Promise<WAMessage>;
  /**
   * Reads a vote in a poll (62-special-messages criterion 15), or null when its poll is unknown.
   * Not from `messages.update`: Baileys keeps only the last of several votes in one buffer.
   */
  pollVote(message: WAMessage): Promise<PollVote | null>;
  /** What the stanza of a recent message said around its content (67-automatic-replies). */
  stanzaOf(id: string): StanzaNote | undefined;
  /** Sends read receipts (07-read-receipts criterion 11); never changes presence. */
  readMessages(keys: WAMessageKey[]): Promise<void>;
  /** A chat state in one chat (43-bot-typing criterion 13). */
  sendPresenceUpdate(state: 'composing' | 'paused', jid: string): Promise<void>;
  /** Asks for one person's presence (57-inbox-replies): their chat states need the number online. */
  presenceSubscribe(jid: string): Promise<void>;
  /**
   * The LID Baileys knows for a phone JID, or null (AD-068): WhatsApp shows a chat state sent
   * to the phone JID nowhere, only one sent to the contact's LID (tested 2026-12-21).
   */
  lidOf(jid: string): Promise<string | null>;
  /**
   * The phone JIDs Baileys already knows for these LIDs (68-contact-names), from its key store:
   * never a request to WhatsApp. An unknown LID is absent.
   */
  phonesOfLids(lids: string[]): Promise<Map<string, string>>;
  /**
   * Reads the phone's whole address book again (68-contact-names criterion 6); it arrives as
   * `contacts.upsert`. False when WhatsApp did not send it: Baileys only logs why.
   */
  readAddressBook(): Promise<boolean>;
  /**
   * WhatsApp's own ids of a phone (51-http-integrations door 6): null when it has no account.
   * Throws when WhatsApp did not answer.
   */
  lookupPhone(phone: string): Promise<{ jid: string; lid: string | null } | null>;
  /**
   * Where the photo this person shows can be downloaded, for a short time (61-crm-tools S4): null
   * when there is none. Throws when it is hidden (`saysNoPhoto`) or WhatsApp did not answer.
   */
  photoAddress(jid: string): Promise<string | null>;
  /**
   * The number-wide presence, used only by the online keeper (AD-068, src/online.ts).
   * Throws when Baileys would ignore it (no push name yet), so the keeper fails closed.
   */
  setOnline(state: 'available' | 'unavailable'): Promise<void>;
  /**
   * The number's own privacy settings (AD-068): `force` asks WhatsApp again instead of the copy
   * Baileys read when the socket opened. Only `last` and `online` are kept.
   */
  privacy(force: boolean): Promise<{ last?: string; online?: string }>;
  /** Every group the number is in (24-wa-groups criterion 10). */
  groupFetchAllParticipating(): Promise<Record<string, GroupMetadata>>;
  /** One group's metadata (24-wa-groups criterion 11). */
  groupMetadata(jid: string): Promise<GroupMetadata>;
  /** Asks the business's phone for older messages of one chat (26-history-sync criterion 11). */
  fetchMessageHistory(
    count: number,
    oldestKey: WAMessageKey,
    oldestTimestampMs: number,
  ): Promise<string>;
}

export interface SocketOptions {
  auth: AuthenticationState;
  reconnect: ReconnectPolicy;
  logger: Logger;
  /** The session's group cache, so a group send does not query WhatsApp each time (criterion 10). */
  cachedGroupMetadata?: (jid: string) => Promise<GroupMetadata | undefined>;
}

export type SocketFactory = (options: SocketOptions) => SocketLike;

/** An id without the device part: `5511...:3@lid` is `5511...@lid`. */
const bare = (jid: string) => jid.replace(/:\d+@/, '@');

/** `SocketLike.phonesOfLids` over Baileys' own store of pairs. */
export async function phonesOfLids(
  sock: {
    signalRepository: {
      lidMapping: {
        getPNsForLIDs(lids: string[]): Promise<{ lid: string; pn: string }[] | null>;
      };
    };
  },
  lids: string[],
): Promise<Map<string, string>> {
  const pairs = lids.length > 0 ? await sock.signalRepository.lidMapping.getPNsForLIDs(lids) : null;
  return new Map((pairs ?? []).map((p) => [bare(p.lid), bare(p.pn)]));
}

/** The app state collection that holds the address book. */
const ADDRESS_BOOK = 'critical_unblock_low' as const;

/**
 * `SocketLike.readAddressBook`: without a stored version WhatsApp sends the whole collection. The
 * version is dropped under Baileys' own lock, so a sync that is running cannot put it back.
 */
export async function readAddressBook(sock: {
  authState: Pick<AuthenticationState, 'keys'>;
  appStatePatchMutex: { mutex<T>(key: string, task: () => Promise<T> | T): Promise<T> };
  resyncAppState(collections: readonly (typeof ADDRESS_BOOK)[], initial: boolean): Promise<void>;
}): Promise<boolean> {
  const { keys } = sock.authState;
  await sock.appStatePatchMutex.mutex(ADDRESS_BOOK, async () => {
    await keys.set({ 'app-state-sync-version': { [ADDRESS_BOOK]: null } });
  });
  await sock.resyncAppState([ADDRESS_BOOK], false);
  const read = await keys.get('app-state-sync-version', [ADDRESS_BOOK]);
  return !!read[ADDRESS_BOOK]?.version;
}

/** `SocketLike.lookupPhone` over the two Baileys calls it needs. */
export async function lookupPhone(
  sock: {
    onWhatsApp(phone: string): Promise<{ jid: string; exists: boolean }[] | undefined>;
    signalRepository: { lidMapping: { getLIDForPN(jid: string): Promise<string | null> } };
  },
  phone: string,
): Promise<{ jid: string; lid: string | null } | null> {
  const found = await sock.onWhatsApp(phone);
  if (!found) throw new Error('no answer');
  const hit = found.find((f) => f.exists);
  if (!hit) return null;
  const lid = await sock.signalRepository.lidMapping.getLIDForPN(hit.jid).catch(() => null);
  return { jid: bare(hit.jid), lid: lid ? bare(lid) : null };
}

/** `SocketLike.pollVote`: opens a vote with the secret Baileys kept from its poll. */
export async function readPollVote(
  message: WAMessage,
  deps: Parameters<typeof decryptMessageAddon>[1],
): Promise<PollVote | null> {
  const read = await decryptMessageAddon(
    { key: message.key, message: message.message, messageTimestamp: message.messageTimestamp },
    deps,
  );
  if (!read.ok || read.kind !== 'pollVote' || !read.targetKey.id) return null;
  const at = normalizeMessageContent(message.message)?.pollUpdateMessage?.senderTimestampMs;
  return {
    pollId: read.targetKey.id,
    pollFromMe: !!read.targetKey.fromMe,
    hashes: (read.message.selectedOptions ?? []).map((h) => Buffer.from(h).toString('hex')),
    atMs: Number(at ?? 0) || undefined,
  };
}

/** The real Baileys socket (AD-012: Baileys is imported only inside apps/wa-gateway). */
export const baileysSocketFactory: SocketFactory = ({
  auth,
  reconnect,
  logger,
  cachedGroupMetadata,
}) => {
  const baileysLogger = logger.child({ lib: 'baileys' });
  baileysLogger.level = 'warn';
  const sock = makeWASocket({
    auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, baileysLogger) },
    logger: baileysLogger,
    autoConnect: false,
    reconnect,
    // Own sends are reported as `wa.message.update` `sent`, never echoed as inbound (AD-011).
    emitOwnEvents: false,
    // Never the full history sync: older messages come on demand, paced (AD-045).
    syncFullHistory: false,
    markOnlineOnConnect: false,
    browser: Browsers.ubuntu('Chrome'),
    ...(cachedGroupMetadata ? { cachedGroupMetadata } : {}),
  });
  const stanzas = new StanzaNotes();
  // Runs as the stanza arrives; Baileys awaits the decryption before `messages.upsert`.
  sock.ws.on('CB:message', (node: BinaryNode) => stanzas.note(node));
  return {
    ev: sock.ev,
    get status() {
      return String((sock as unknown as { status?: string }).status ?? 'unknown');
    },
    connect: () => sock.connect(),
    destroy: (error) => sock.destroy(error),
    logout: (msg) => sock.logout(msg),
    requestPairingCode: (phone) => sock.requestPairingCode(phone),
    sendMessage: (jid, content, options) => sock.sendMessage(jid, content, options),
    updateMediaMessage: (message) => sock.updateMediaMessage(message),
    pollVote: async (message) =>
      auth.creds.me
        ? readPollVote(message, {
            me: { id: auth.creds.me.id, lid: auth.creds.me.lid },
            // secrets live in the key store; the gateway keeps no messages
            getParent: async () => undefined,
            getStoredParent: (key) => sock.messageSecretStore.get(key),
            lidMapping: sock.signalRepository.lidMapping,
            logger: baileysLogger,
          })
        : null,
    stanzaOf: (id) => stanzas.of(id),
    readMessages: (keys) => sock.readMessages(keys),
    sendPresenceUpdate: (state, jid) => sock.sendPresenceUpdate(state, jid),
    presenceSubscribe: (jid) => sock.presenceSubscribe(jid),
    lidOf: async (jid) => (await sock.signalRepository.lidMapping.getLIDForPN(jid)) ?? null,
    lookupPhone: (phone) => lookupPhone(sock, phone),
    phonesOfLids: (lids) => phonesOfLids(sock, lids),
    readAddressBook: () => readAddressBook(sock),
    photoAddress: async (jid) => (await sock.profilePictureUrl(jid, 'image', 10_000)) ?? null,
    setOnline: async (state) => {
      // Baileys only logs and returns without a push name: report it instead.
      if (!auth.creds.me?.name) throw new Error('no push name');
      await sock.sendPresenceUpdate(state);
    },
    privacy: async (force) => {
      const p = await sock.fetchPrivacySettings(force);
      return { last: p.last, online: p.online };
    },
    groupFetchAllParticipating: () => sock.groupFetchAllParticipating(),
    groupMetadata: (jid) => sock.groupMetadata(jid),
    fetchMessageHistory: (count, key, ts) => sock.fetchMessageHistory(count, key, ts),
  };
};
