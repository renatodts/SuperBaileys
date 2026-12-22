import {
  cleanText,
  isGroupJid,
  MAX_MENTIONS,
  storable,
  type WaInbound,
  type WaMessageUpdate,
} from '@superbaileys/shared';
import {
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  type WAMessage,
  type WAMessageKey,
  type WAMessageUpdate,
} from 'baileys';
import { readSpecial } from './special.js';

export interface NumberContext {
  numberId: string;
  agencyId: string;
  companyId: string;
}

/** One-to-one chats: status broadcasts, broadcast lists and newsletters are out of scope. */
export function isDirectChat(jid: string | null | undefined): jid is string {
  if (!jid) return false;
  if (isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) return false;
  return !!(isPnUser(jid) || isLidUser(jid));
}

/** A one-to-one chat or a group (24-wa-groups criterion 2). */
export function isSupportedChat(jid: string | null | undefined): jid is string {
  return isDirectChat(jid) || isGroupJid(jid);
}

/** The business number's own ids, to tell a mention or a reply to it (criterion 16). */
export interface SelfIds {
  jid?: string | undefined;
  lid?: string | undefined;
}

/** A user JID without its device suffix (`123:4@lid` -> `123@lid`). */
export function bareJid(jid: string | null | undefined): string | undefined {
  if (!jid) return undefined;
  try {
    return jidNormalizedUser(jid) || undefined;
  } catch {
    return undefined;
  }
}

export function isSelf(self: SelfIds | undefined, jid: string | null | undefined): boolean {
  const j = bareJid(jid);
  if (!j || !self) return false;
  return j === bareJid(self.jid) || j === bareJid(self.lid);
}

const toNumber = (v: unknown): number | undefined => {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && v !== null && 'toNumber' in v) {
    return (v as { toNumber: () => number }).toNumber();
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const b64 = (v: Uint8Array | null | undefined) =>
  v ? Buffer.from(v).toString('base64') : undefined;

const clean = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;

/** Every string of an event as Postgres takes it: one bad name must not lose the message (62, 9). */
function storableAll<T>(v: T): T {
  if (typeof v === 'string') return storable(v) as T;
  if (Array.isArray(v)) return v.map(storableAll) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, storableAll(x)])) as T;
  }
  return v;
}

/** Content types that are not a message a person reads: protocol, reactions, addons, key exchange. */
const NOT_A_MESSAGE = new Set<string>([
  'protocolMessage',
  'reactionMessage',
  'senderKeyDistributionMessage',
  'pollUpdateMessage',
  'encReactionMessage',
  'encEventResponseMessage',
  'keepInChatMessage',
  'messageContextInfo',
  // edits and other changes newer clients send encrypted: never a message of their own
  'secretEncryptedMessage',
  // an album's header (its photos come on their own), pins, comments, and key or history exchange
  // (62-special-messages criterion 8)
  'albumMessage',
  'pinInChatMessage',
  'encCommentMessage',
  'pollAddOptionMessage',
  'scheduledCallEditMessage',
  'stickerSyncRmrMessage',
  'messageHistoryBundle',
  'messageHistoryNotice',
  'fastRatchetKeySenderKeyDistributionMessage',
]);

/**
 * The carrier of an edit (`editedMessage`, or a `protocolMessage` of type MESSAGE_EDIT) is not a
 * new message: the edit reaches the inbox as `wa.message.update` `edited` (03-inbox criterion 41;
 * a real phone produced a ghost inbound of kind `other` on 2026-12-20).
 */
function isEditCarrier(m: proto.IMessage | null | undefined): boolean {
  if (!m) return false;
  if (m.editedMessage) return true;
  const type = m.protocolMessage?.type;
  return type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;
}

/** What a message says, whatever its type (62-special-messages): new messages and edits read it. */
interface Content
  extends Pick<WaInbound, 'kind' | 'text' | 'caption' | 'media' | 'location' | 'special'> {
  contextInfo: proto.IContextInfo | null | undefined;
}

function readContent(content: proto.IMessage): Content {
  let kind: WaInbound['kind'] = 'other';
  let text: string | undefined;
  let caption: string | undefined;
  let media: WaInbound['media'];
  let location: WaInbound['location'];
  let special: WaInbound['special'];
  let contextInfo: proto.IContextInfo | null | undefined;

  const mediaOf = (m: {
    mimetype?: string | null;
    fileName?: string | null;
    fileLength?: unknown;
    seconds?: number | null;
    ptt?: boolean | null;
    directPath?: string | null;
    mediaKey?: Uint8Array | null;
  }) =>
    clean({
      mimetype: m.mimetype ?? undefined,
      fileName: m.fileName ?? undefined,
      fileLength: toNumber(m.fileLength),
      seconds: m.seconds ?? undefined,
      ptt: m.ptt ?? undefined,
      directPath: m.directPath ?? undefined,
      mediaKey: b64(m.mediaKey),
    });

  const type = getContentType(content);
  switch (type) {
    case 'conversation':
      kind = 'text';
      text = content.conversation ?? '';
      break;
    case 'extendedTextMessage':
      kind = 'text';
      text = content.extendedTextMessage?.text ?? '';
      contextInfo = content.extendedTextMessage?.contextInfo;
      break;
    case 'imageMessage': {
      const m = content.imageMessage as proto.Message.IImageMessage;
      kind = 'image';
      caption = m.caption ?? undefined;
      media = mediaOf(m);
      contextInfo = m.contextInfo;
      break;
    }
    case 'videoMessage':
    case 'ptvMessage': {
      const m = (content.videoMessage ?? content.ptvMessage) as proto.Message.IVideoMessage;
      kind = 'video';
      caption = m.caption ?? undefined;
      media = mediaOf(m);
      contextInfo = m.contextInfo;
      break;
    }
    case 'audioMessage': {
      const m = content.audioMessage as proto.Message.IAudioMessage;
      kind = 'audio';
      media = mediaOf(m);
      contextInfo = m.contextInfo;
      break;
    }
    case 'documentMessage': {
      const m = content.documentMessage as proto.Message.IDocumentMessage;
      kind = 'document';
      caption = m.caption ?? undefined;
      media = mediaOf(m);
      contextInfo = m.contextInfo;
      break;
    }
    case 'stickerMessage': {
      const m = content.stickerMessage as proto.Message.IStickerMessage;
      kind = 'sticker';
      media = mediaOf(m);
      contextInfo = m.contextInfo;
      break;
    }
    case 'locationMessage':
    case 'liveLocationMessage': {
      const m = (content.locationMessage ??
        content.liveLocationMessage ??
        {}) as proto.Message.ILocationMessage & proto.Message.ILiveLocationMessage;
      const at = { latitude: m.degreesLatitude ?? 0, longitude: m.degreesLongitude ?? 0 };
      const real = Number.isFinite(at.latitude) && Number.isFinite(at.longitude);
      if (real) location = at;
      // the place, or what the person wrote on a live location (62 criterion 6)
      text =
        [m.name, m.address, m.caption ?? m.comment]
          .map((t) => cleanText(t, 300))
          .filter(Boolean)
          .join('\n') || undefined;
      kind = real ? 'location' : text ? 'text' : 'other';
      contextInfo = m.contextInfo;
      break;
    }
    case undefined:
      break;
    default: {
      const s = readSpecial(type, content);
      if (!s) break;
      const file = s.file && readContent(s.file);
      if (file?.media) {
        kind = file.kind;
        media = file.media;
        caption = s.text;
      } else {
        text = s.text;
        if (type === 'contactMessage' || type === 'contactsArrayMessage') kind = 'contact';
        else if (text) kind = 'text';
      }
      special = s.special;
      contextInfo = s.contextInfo;
    }
  }
  return { kind, text, caption, media, location, special, contextInfo };
}

/** The same, for a message nobody could read: it is stored as unsupported, never lost (62, 9). */
function safeContent(content: proto.IMessage): Content {
  try {
    return readContent(content);
  } catch {
    return {
      kind: 'other',
      text: undefined,
      caption: undefined,
      media: undefined,
      location: undefined,
      special: undefined,
      contextInfo: undefined,
    };
  }
}

/** Opens the containers Baileys does not (62 criterion 8): `{someMessage: {message: ...}}`. */
function unwrap(message: proto.IMessage | null | undefined): proto.IMessage | undefined {
  let content = normalizeMessageContent(message);
  for (let i = 0; i < 5 && content; i++) {
    if (isEditCarrier(content)) return content;
    const type = getContentType(content);
    const inner = type && (content[type] as { message?: unknown } | null | undefined)?.message;
    if (!inner || typeof inner !== 'object') return content;
    const opened = normalizeMessageContent(inner as proto.IMessage);
    // an empty container is still a message: it is stored as unsupported
    if (!getContentType(opened)) return content;
    content = opened;
  }
  return content;
}

/** A message WhatsApp keeps on the phone reaches us as a stub that names the reason (62, 5). */
const isRestrictedStub = (msg: WAMessage) =>
  !msg.message &&
  msg.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT &&
  ['sender_drop', 'hosted'].includes(msg.messageStubParameters?.[1] ?? '');

/**
 * Turns one `messages.upsert` message into a `wa.message.inbound` event (criterion 22), or null
 * when it is not a one-to-one message someone reads.
 */
export function toInbound(
  ctx: NumberContext,
  msg: WAMessage,
  upsertType: string,
  now = new Date(),
  self?: SelfIds,
): WaInbound | null {
  const key = msg.key;
  if (!key?.id || !isSupportedChat(key.remoteJid)) return null;
  const group = isGroupJid(key.remoteJid);
  // A group message names its author; without one it can't be attributed (criterion 2).
  if (group && !key.fromMe && !key.participant) return null;
  if (isEditCarrier(msg.message)) return null;
  const restricted = isRestrictedStub(msg);
  const content = restricted ? { placeholderMessage: {} } : unwrap(msg.message);
  if (isEditCarrier(content)) return null;
  const type = getContentType(content ?? undefined);
  if (!content || !type || NOT_A_MESSAGE.has(type)) return null;

  const base = {
    type: 'wa.message.inbound' as const,
    ...ctx,
    at: now.toISOString(),
    waMessageId: key.id,
    chatJid: key.remoteJid,
    fromMe: !!key.fromMe,
    timestamp: toNumber(msg.messageTimestamp) ?? Math.floor(now.getTime() / 1000),
    offline: upsertType === 'append',
  };
  const extra: Partial<WaInbound> = clean({
    chatJidAlt: group ? undefined : ((key as WAMessageKey).remoteJidAlt ?? undefined),
    pushName: msg.pushName ?? undefined,
  });
  if (group && key.participant) {
    extra.sender = clean({
      jid: bareJid(key.participant) ?? key.participant,
      altJid: bareJid((key as WAMessageKey).participantAlt) ?? undefined,
      pushName: key.fromMe ? undefined : (msg.pushName ?? undefined),
    });
  }

  const { kind, text, caption, media, location, special, contextInfo } = safeContent(content);

  return storableAll({
    ...base,
    ...extra,
    kind,
    ...clean({
      text,
      caption,
      media: media && Object.keys(media).length > 0 ? media : undefined,
      location,
      special,
      quotedId: contextInfo?.stanzaId ?? undefined,
      forwardingScore: forwardingScoreOf(contextInfo),
    }),
    ...(group ? groupContext(contextInfo, self) : {}),
  });
}

/** Mentions and reply-to of a group message (criterion 16). */
export function groupContext(
  c: proto.IContextInfo | null | undefined,
  self: SelfIds | undefined,
): Partial<WaInbound> {
  const mentions = [
    ...new Set((c?.mentionedJid ?? []).map((j) => bareJid(j) ?? j).filter((j) => !!j)),
  ].slice(0, MAX_MENTIONS);
  const out: Partial<WaInbound> = {};
  if (mentions.length) out.mentions = mentions;
  if (mentions.some((j) => isSelf(self, j))) out.mentionsMe = true;
  if ((c?.nonJidMentions ?? 0) > 0) out.mentionAll = true;
  if (c?.stanzaId && c.participant) {
    out.quotedParticipant = bareJid(c.participant) ?? c.participant;
    if (isSelf(self, c.participant)) out.repliesToMe = true;
  }
  return out;
}

/**
 * How many times WhatsApp says the message was forwarded (14-forwarded criterion 1): its
 * `forwardingScore` when a positive integer, 1 when only `isForwarded` is set, else absent.
 */
export function forwardingScoreOf(c: proto.IContextInfo | null | undefined): number | undefined {
  const score = c?.forwardingScore;
  if (typeof score === 'number' && Number.isInteger(score) && score > 0) return score;
  return c?.isForwarded ? 1 : undefined;
}

const STATUS_CHANGE: Partial<Record<number, WaMessageUpdate['change']>> = {
  [proto.WebMessageInfo.Status.DELIVERY_ACK]: 'delivered',
  [proto.WebMessageInfo.Status.READ]: 'read',
  [proto.WebMessageInfo.Status.PLAYED]: 'played',
};

/** Turns one `messages.update` entry into delivery/read/played, edit or delete events (criterion 23). */
export function toUpdates(
  ctx: NumberContext,
  u: WAMessageUpdate,
  now = new Date(),
): WaMessageUpdate[] {
  const key = u.key;
  if (!key?.id || !isSupportedChat(key.remoteJid)) return [];
  const base = {
    type: 'wa.message.update' as const,
    ...ctx,
    at: now.toISOString(),
    waMessageId: key.id,
    chatJid: key.remoteJid,
    fromMe: !!key.fromMe,
  };
  const out: WaMessageUpdate[] = [];
  const status = toNumber(u.update.status);
  const change = status === undefined ? undefined : STATUS_CHANGE[status];
  if (change) out.push({ ...base, change });
  const edited = u.update.message?.editedMessage?.message;
  if (edited) {
    const c = unwrap(edited);
    const read = c ? safeContent(c) : undefined;
    const text = read?.text ?? read?.caption;
    // an edit nobody can read leaves the message as it is (62 criterion 11)
    if (text !== undefined || read?.special) {
      out.push({
        ...base,
        change: 'edited',
        ...storableAll(clean({ text, special: read?.special })),
      });
    }
  }
  if (
    u.update.message === null &&
    toNumber(u.update.messageStubType) === proto.WebMessageInfo.StubType.REVOKE
  ) {
    out.push({ ...base, change: 'deleted' });
  }
  return out;
}

/** Turns one `messages.reaction` entry into a reaction event; an empty emoji means removed. */
export function toReaction(
  ctx: NumberContext,
  r: { key: WAMessageKey; reaction: proto.IReaction },
  now = new Date(),
): WaMessageUpdate | null {
  if (!r.key?.id || !isSupportedChat(r.key.remoteJid)) return null;
  // In a group the reactor is the reaction's author, not the chat (criterion 25).
  const reactor = isGroupJid(r.key.remoteJid)
    ? (bareJid(r.reaction.key?.participant) ?? undefined)
    : (r.reaction.key?.remoteJid ?? undefined);
  return {
    type: 'wa.message.update',
    ...ctx,
    at: now.toISOString(),
    waMessageId: r.key.id,
    chatJid: r.key.remoteJid,
    fromMe: !!r.key.fromMe,
    change: 'reaction',
    emoji: r.reaction.text ?? '',
    ...clean({ reactorJid: reactor }),
  };
}

/** A vote as the socket read it: the poll, and the SHA-256 of each chosen option. */
export interface PollVote {
  pollId: string;
  pollFromMe: boolean;
  hashes: string[];
  atMs: number | undefined;
}

/** Whether the message is a vote in a poll (62 criterion 15). */
export const isPollVote = (msg: WAMessage) => !!unwrap(msg.message)?.pollUpdateMessage;

/** Turns a vote into a `poll_vote` update; one voter is one person, whatever id they use. */
export function toPollVote(
  ctx: NumberContext,
  msg: WAMessage,
  vote: PollVote,
  now = new Date(),
): WaMessageUpdate | null {
  const key = msg.key as WAMessageKey;
  if (!isSupportedChat(key?.remoteJid)) return null;
  const member = isGroupJid(key.remoteJid) ? bareJid(key.participant) : 'contact';
  const voter = key.fromMe ? 'me' : member;
  if (!voter) return null;
  const sent = vote.atMs ?? (toNumber(msg.messageTimestamp) ?? 0) * 1000;
  const alt = voter === member && member !== 'contact' ? bareJid(key.participantAlt) : undefined;
  return {
    type: 'wa.message.update',
    ...ctx,
    at: now.toISOString(),
    waMessageId: vote.pollId,
    chatJid: key.remoteJid,
    fromMe: vote.pollFromMe,
    change: 'poll_vote',
    vote: clean({
      voter,
      voterAlt: alt,
      hashes: vote.hashes,
      // a voter's clock ahead of ours must not block their next vote
      at: new Date(sent > 0 ? Math.min(sent, now.getTime()) : now.getTime()).toISOString(),
    }),
  };
}
