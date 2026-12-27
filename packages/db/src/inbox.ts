import {
  isGroupJid,
  MAX_MENTIONS,
  pollText,
  type WaPoll,
  type WaSpecial,
  waPollSchema,
} from '@superbaileys/shared';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { WorkspaceRole } from './auth.js';
import { isAutomatic } from './automatic.js';
import { endRunForConversationOff, endRunForHuman } from './bot.js';
import { cancelSays } from './bot-say.js';
import type { Db, Tx } from './client.js';
import {
  contactBy,
  contactByForm,
  customerName,
  type Form,
  fillForms,
  formOf,
  idsOf,
  knownNames,
  lidIn,
  nameFrom,
  phoneOf,
  waitForNames,
} from './contact-names.js';
import { photoVersion } from './contact-photo.js';
import {
  ensureGroup,
  type Group,
  groupAutoFetch,
  jidUser,
  type NameBook,
  nameBook,
  participantJids,
  phoneLabel,
  previewMentions,
  type SenderRef,
  touchParticipant,
} from './groups.js';
import { type InboundMedia, initialMediaStatus, type MediaView, mediaView } from './media.js';
import { contactsByWaIds, movedTo } from './merged.js';
import {
  cardIds,
  erasedUntil,
  type PersonKeys,
  withoutCards,
  withoutMentions,
} from './person-keys.js';
import { phoneVariants } from './phone.js';
import {
  botAgents,
  botRuns,
  contacts,
  contactTags,
  conversations,
  departmentMembers,
  departments,
  messages,
  users,
  waGroupParticipants,
  waGroups,
  waNumbers,
  workspaceMembers,
  workspaces,
} from './schema.js';
import { activeSignature, signed, unsigned } from './signature.js';
import {
  applyVote,
  type PollVoteInput,
  type SpecialView,
  type StoredVotes,
  specialView,
  votePreview,
} from './special.js';
import { withTenant } from './tenant.js';
import {
  canTranscribe,
  type TranscriptView,
  transcriptionEnabled,
  transcriptView,
} from './transcription.js';
import { isKept } from './wa.js';

// Rules of the shared inbox (03-inbox). Worker functions take the runtime pool and scope
// themselves to the event's workspace; api functions take a transaction already opened by
// `withTenant` for the caller (AD-018), so RLS hides every other workspace.

export type ConversationStatus = 'waiting' | 'open' | 'resolved';
export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface InboxTenant {
  workspaceId: string;
}

/** What changed, for the realtime event (AD-016). */
export interface Changed extends InboxTenant {
  conversationId: string;
  /** The deal whose link did not leave: its screens say so (92-sales-tabs criterion 11). */
  dealId?: string;
}

const tenantCtx = (t: InboxTenant) => ({ workspaceIds: [t.workspaceId] });

// ---------------------------------------------------------------------------------------------
// Presentation rules that live in the tested layer: preview text and kind labels.

const KIND_LABEL: Record<string, string> = {
  image: '[Imagem]',
  video: '[Vídeo]',
  audio: '[Áudio]',
  document: '[Documento]',
  sticker: '[Figurinha]',
  location: '[Localização]',
  contact: '[Contato]',
  other: '[Mensagem não suportada]',
};

function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface MessageContent {
  kind: string;
  text?: string | null;
  caption?: string | null;
  media?: { fileName?: string; seconds?: number } | null;
  special?: { type: string } | null | undefined;
}

/** One line for a message: its text, else its caption, else a label of its kind (criterion 15). */
export function previewOf(m: MessageContent): string {
  if (m.kind === 'text') return (m.text ?? '').slice(0, 120);
  let label = KIND_LABEL[m.kind] ?? KIND_LABEL.other ?? '';
  if (m.kind === 'audio' && m.media?.seconds !== undefined) {
    label = `[Áudio ${duration(m.media.seconds)}]`;
  }
  if (m.kind === 'document' && m.media?.fileName) label = `${label} ${m.media.fileName}`;
  // seen only on the phone (62-special-messages criterion 5)
  if (m.special?.type === 'phone_only') return '[Veja no celular]';
  if ((m.kind === 'contact' || m.kind === 'location') && m.text) label = `${label} ${m.text}`;
  const extra = m.caption ?? '';
  return (extra ? `${label} ${extra}` : label).slice(0, 120);
}

// ---------------------------------------------------------------------------------------------
// Worker: inbound messages (criteria 9-11, 22).

export interface InboundMessage extends InboxTenant {
  numberId: string;
  waMessageId: string;
  chatJid: string;
  chatJidAlt?: string | undefined;
  fromMe: boolean;
  pushName?: string | undefined;
  timestamp: number;
  kind: string;
  text?: string | undefined;
  caption?: string | undefined;
  media?: Record<string, unknown> | undefined;
  location?: { latitude: number; longitude: number } | undefined;
  /** 62-special-messages: the structure of a menu, poll, event or contact card. */
  special?: WaSpecial | undefined;
  quotedId?: string | undefined;
  /** 14-forwarded: WhatsApp's forwarding score, stored as `payload.forwarded`. */
  forwardingScore?: number | undefined;
  /** 24-wa-groups: the author of a group message. */
  sender?: { jid: string; altJid?: string | undefined; pushName?: string | undefined } | undefined;
  mentions?: string[] | undefined;
  mentionsMe?: boolean | undefined;
  mentionAll?: boolean | undefined;
  repliesToMe?: boolean | undefined;
  quotedParticipant?: string | undefined;
  /** 67-automatic-replies: the Business app sent it by itself, stored as `payload.automatic`. */
  automatic?: boolean | undefined;
}

/**
 * A group message that calls for the business (24-wa-groups criteria 7, 8): it mentions the
 * number, mentions everyone, or replies to a business message. The number's own messages never do.
 */
export function groupWakes(
  e: Pick<InboundMessage, 'fromMe' | 'mentionsMe' | 'mentionAll' | 'repliesToMe'>,
): boolean {
  if (e.fromMe) return false;
  return !!(e.mentionsMe || e.mentionAll || e.repliesToMe);
}

/**
 * The preview of an edited message: in a group, the sender's name first and the mentions by name,
 * as when it arrived (24-wa-groups criterion 5, 44-mention-preview criterion 1).
 */
/** An edited text as typed: the signature line the customer reads is kept out (57 criterion 14). */
async function withoutSignature(tx: Tx, where: SQL | undefined, text: string | undefined) {
  if (text === undefined) return null;
  const [m] = await tx.select({ payload: messages.payload }).from(messages).where(where);
  return unsigned((m?.payload as { signature?: unknown } | undefined)?.signature, text);
}

/**
 * What an edit writes: the text, or the caption of a message with a file, and the structure of a
 * special message, replaced or removed (62-special-messages criterion 11).
 */
async function editedContent(tx: Tx, where: SQL | undefined, e: MessageUpdate) {
  const text = await withoutSignature(tx, where, e.text);
  const [m] = await tx
    .select({ payload: messages.payload })
    .from(messages)
    .where(where)
    .for('update');
  const { special: _old, ...rest } = (m?.payload ?? {}) as Record<string, unknown>;
  const payload = e.special ? { ...rest, special: e.special } : rest;
  return rest.media
    ? { payload: { ...payload, caption: text ?? undefined }, editedAt: new Date() }
    : { payload, text, editedAt: new Date() };
}

/** A vote in a poll (62-special-messages criteria 15, 16). */
async function applyPollVote(
  tx: Tx,
  e: MessageUpdate,
  vote: PollVoteInput,
  where: SQL | undefined,
  now: Date,
): Promise<Changed | 'missing' | null> {
  const [m] = await tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      direction: messages.direction,
      payload: messages.payload,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(where)
    .for('update');
  if (!m) return 'missing';
  const p = m.payload as { special?: WaSpecial; votes?: StoredVotes };
  if (m.deletedAt || p.special?.type !== 'poll') return null;
  const next = applyVote(p.special, p.votes ?? {}, vote);
  if (!next) return null;
  await tx
    .update(messages)
    .set({ payload: sql`${messages.payload} || ${JSON.stringify({ votes: next.votes })}::jsonb` })
    .where(eq(messages.id, m.id));
  const result = { workspaceId: e.workspaceId, conversationId: m.conversationId };
  // Only the customer of a one-to-one chat answers the business with a vote.
  if (vote.voter !== 'contact' || m.direction !== 'out') return result;
  const [c] = await tx
    .select({
      preview: conversations.lastMessagePreview,
      departmentId: waNumbers.departmentId,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .where(eq(conversations.id, m.conversationId))
    .for('update', { of: conversations });
  if (!c) return result;
  const preview = next.options.length
    ? votePreview(next.options)
    : previewOf({ kind: 'text', text: pollText(p.special) });
  if (next.previous) {
    const old = next.previous.options;
    if (old.length && c.preview === votePreview(old)) {
      await tx
        .update(conversations)
        .set({ lastMessagePreview: preview, updatedAt: now })
        .where(eq(conversations.id, m.conversationId));
    }
    return result;
  }
  const at = new Date(vote.at);
  if (!next.options.length || at.getTime() < now.getTime() - HISTORY_WAKE_MS) return result;
  await tx
    .update(conversations)
    .set({
      lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${at.toISOString()}::timestamptz)`,
      lastMessagePreview: sql`case when ${conversations.lastMessageAt} <= ${at.toISOString()}::timestamptz then ${preview} else ${conversations.lastMessagePreview} end`,
      updatedAt: now,
      ...customerWakes(c.departmentId),
    })
    .where(eq(conversations.id, m.conversationId));
  return result;
}

async function editedPreview(
  tx: Tx,
  m: { conversationId: string; direction: string; payload: unknown },
  text: string,
): Promise<string> {
  const [c] = await tx
    .select({ groupId: conversations.groupId })
    .from(conversations)
    .where(eq(conversations.id, m.conversationId));
  if (!c?.groupId) return previewOf({ kind: 'text', text });
  const p = m.payload as { sender?: SenderRef; mentions?: string[] };
  const named = (await previewMentions(tx, c.groupId, text, p.mentions)) ?? text;
  const who =
    m.direction === 'in' && p.sender
      ? (await nameBook(tx, c.groupId, [p.sender], { onlyExtra: true })).nameOf(p.sender)
      : null;
  return (who ? `${who}: ${named}` : previewOf({ kind: 'text', text: named })).slice(0, 120);
}

/** The preview of a group's newest message, when messages of it were erased (93-privacy, AD-113). */
export async function groupPreview(tx: Tx, conversationId: string): Promise<string | null> {
  const [m] = await tx
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), ne(messages.direction, 'internal')))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  if (!m) return null;
  if (m.deletedAt) return 'Mensagem apagada';
  const p = m.payload as Pick<MessageContent, 'caption' | 'media' | 'special'> & {
    signature?: unknown;
  };
  const text = unsigned(p.signature, m.text ?? '');
  return editedPreview(tx, m, previewOf({ ...p, kind: m.kind, text }));
}

/** The name shown before a group message's preview (criterion 5), never written to contacts. */
async function senderLabel(tx: Tx, workspaceId: string, g: Group, e: InboundMessage) {
  const s = e.sender;
  if (!s) return null;
  const ids = [s.jid, ...(s.altJid ? [s.altJid] : [])];
  const [c] = await tx
    .select({ name: contacts.name })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        or(inArray(contacts.jid, ids), inArray(contacts.lid, ids)),
      ),
    )
    .limit(1);
  if (c?.name) return c.name;
  const joined = await contactsByWaIds(tx, workspaceId, ids);
  const joinedName = joined.find((j) => j.contact.name)?.contact.name;
  if (joinedName) return joinedName;
  if (s.pushName) return s.pushName;
  const [p] = await tx
    .select({ name: waGroupParticipants.name })
    .from(waGroupParticipants)
    .where(and(eq(waGroupParticipants.groupId, g.id), eq(waGroupParticipants.jid, s.jid)));
  return p?.name ?? phoneLabel(s.jid) ?? phoneLabel(s.altJid) ?? 'Participante';
}

/** From this score WhatsApp says "Forwarded many times" (14-forwarded criterion 5). */
export const FORWARDED_MANY_SCORE = 5;

/**
 * A contact made in the CRM (CSV import or "New contact") has a phone but no WhatsApp id yet.
 * The first message from that phone, or its Brazilian ninth-digit variant, lands on it; with
 * several such contacts the oldest wins (08-crm criteria 45, 46). Never throws on a match.
 */
async function phoneOnlyContact(tx: Tx, workspaceId: string, ...forms: (Form | null)[]) {
  const jid = forms.find((f) => f?.col === 'jid')?.value;
  const phone = phoneOf(jid);
  if (!phone) return null;
  const [row] = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        inArray(contacts.phone, phoneVariants(phone)),
        isNull(contacts.jid),
        isNull(contacts.lid),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id))
    .limit(1);
  return row ?? null;
}

/**
 * Finds the contact by the addressed form first, then by the alternate one; creates it when
 * neither matches. The missing form is filled from the alternate only when no other contact of
 * the workspace holds it, so a split person never makes a message fail (criterion 9, break C2).
 * On `fromMe` the alternate is the business's own id and is ignored (criterion 22, break H3).
 * What WhatsApp told about the person before (68-contact-names) gives the alternate and the name
 * the message lacks. `givenName` is a name typed by somebody: it comes first.
 */
export async function findOrCreateContact(
  tx: Tx,
  e: Pick<InboundMessage, 'workspaceId' | 'chatJid' | 'chatJidAlt' | 'fromMe' | 'pushName'> & {
    givenName?: string | undefined;
  },
  history = false,
) {
  const primary = formOf(e.chatJid);
  if (!primary) return null;
  // A history chat's alternate comes from WhatsApp's chat record, not from the message, so it is
  // the counterpart's own id even on the business's messages (26-history-sync criterion 4).
  const altCandidate = e.fromMe && !history ? null : formOf(e.chatJidAlt);
  let alt = altCandidate && altCandidate.col !== primary.col ? altCandidate : null;
  const push = !e.fromMe && e.pushName ? e.pushName : null;

  let contact = await contactByForm(tx, e.workspaceId, primary, lidIn([primary, alt]));
  if (!contact && !alt) {
    await waitForNames(tx, e.workspaceId);
    alt = (await knownNames(tx, e.workspaceId, [primary.value])).other(primary);
  }
  if (!contact && alt) contact = await contactByForm(tx, e.workspaceId, alt, lidIn([primary, alt]));
  if (!contact) contact = await phoneOnlyContact(tx, e.workspaceId, primary, alt);
  if (!contact) {
    const jid = primary.col === 'jid' ? primary.value : (alt?.value ?? null);
    const lid = primary.col === 'lid' ? primary.value : (alt?.value ?? null);
    await waitForNames(tx, e.workspaceId);
    const known = await knownNames(tx, e.workspaceId, [primary.value, ...(alt ? [alt.value] : [])]);
    const [created] = await tx
      .insert(contacts)
      .values({
        workspaceId: e.workspaceId,
        ...nameFrom({ given: e.givenName, push }, known),
        phone: phoneOf(jid),
        jid,
        lid,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;
    // Another event created it meanwhile (criterion 10).
    contact =
      (await contactBy(tx, e.workspaceId, primary)) ??
      (alt && (await contactBy(tx, e.workspaceId, alt)));
    if (!contact) throw new Error('contact vanished during upsert');
  }
  let known = await fillForms(tx, contact, [primary, alt]);
  let filled: Partial<typeof contacts.$inferSelect> = {};
  if (!known.name) {
    await waitForNames(tx, e.workspaceId);
    const names = await knownNames(tx, e.workspaceId, idsOf(known));
    // a name typed in the panel during the wait stays
    const [now] = await tx.select().from(contacts).where(eq(contacts.id, known.id)).for('update');
    known = now ?? known;
    const next = nameFrom({ given: e.givenName, push }, names);
    // what is already known of the person's own name stays when nothing newer came
    const pushName = next.pushName ?? known.pushName;
    if (next.name && !known.name) filled = { ...next, pushName, updatedAt: new Date() };
  } else if (push && known.pushName !== push) {
    // what the bot may call them when `name` is the address book's (68 criterion 9)
    filled = { pushName: push };
  }
  if (Object.keys(filled).length > 0) {
    await tx.update(contacts).set(filled).where(eq(contacts.id, known.id));
    known = { ...known, ...filled };
  }
  return known;
}

/** How a message synced from WhatsApp's history is stored (26-history-sync criteria 5, 6, AD-045). */
export interface HistoryMode {
  /** The batch allows this message to wake the conversation: a customer message after the business's last one. */
  mayWake: boolean;
  now: Date;
}

/** A synced customer message wakes a conversation only when this recent (criterion 6). */
export const HISTORY_WAKE_MS = 24 * 3600 * 1000;

/**
 * What news from the customer changes in the conversation: one unread, and a resolved one waits
 * again. A message and the first vote in a poll (62-special-messages criterion 16) share it.
 */
const customerWakes = (departmentId: string | null) => ({
  unreadCount: sql`${conversations.unreadCount} + 1`,
  // A new customer message reopens a resolved conversation (criterion 11).
  status: sql`case when ${conversations.status} = 'resolved' then 'waiting'::conversation_status else ${conversations.status} end`,
  ownerType: sql`case when ${conversations.status} = 'resolved' then 'none'::owner_type else ${conversations.ownerType} end`,
  ownerUserId: sql`case when ${conversations.status} = 'resolved' then null else ${conversations.ownerUserId} end`,
  resolvedAt: sql`case when ${conversations.status} = 'resolved' then null else ${conversations.resolvedAt} end`,
  // A reopened conversation lets the bot answer again (11-bot criterion 14).
  botHold: sql`case when ${conversations.status} = 'resolved' then false else ${conversations.botHold} end`,
  // The number's department on a reopening, or when nobody has it and it has none
  // (58-inbox-queues criterion 3).
  // A department whose own bot closed the service keeps it, so that bot answers again (AD-153);
  // its trigger is stored as `queue`.
  departmentId: sql`case when ${conversations.status} = 'resolved' and not exists (
    select 1 from bot_runs r where r.conversation_id = ${conversations}.id and r.trigger = 'queue'
      and r.state->>'closed' = 'true' and r.ended_at = ${conversations}.resolved_at
  ) then ${departmentId}::uuid when ${conversations.ownerType} <> 'user' then coalesce(${conversations.departmentId}, ${departmentId}::uuid) else ${conversations.departmentId} end`,
  departmentHold: sql`case when ${conversations.status} = 'resolved' then false else ${conversations.departmentHold} end`,
  departmentSkipUserId: sql`case when ${conversations.status} = 'resolved' then null else ${conversations.departmentSkipUserId} end`,
});

/**
 * Stores one `wa.message.inbound` (criteria 9-11, 22). Idempotent on `(number, waMessageId)`.
 * Returns what changed, or null when the number no longer exists or the chat is not 1:1.
 * With `history`, the message comes from WhatsApp's history (26-history-sync): marked
 * `payload.history`, its media waits for "Download", and it changes the conversation's status,
 * owner and unread count only when it is a recent customer message newer than what is stored.
 */
export async function ingestInbound(
  appDb: Db,
  e: InboundMessage,
  options: IngestOptions = {},
): Promise<Changed | null> {
  return withTenant(appDb, tenantCtx(e), (tx) => ingestInboundTx(tx, e, options));
}

export interface IngestOptions {
  mediaMaxBytes?: number;
  history?: HistoryMode;
  /** Knows who was erased (AD-113); without it a workspace with erasures stores nothing more. */
  personKeys?: PersonKeys | undefined;
}

/**
 * The message as it may be stored (93-privacy criterion 10): null when it is of, or in a chat with, somebody
 * who was erased after it was written; without them when a group message only names them.
 */
async function withoutErased(
  tx: Tx,
  e: InboundMessage,
  options: IngestOptions,
): Promise<InboundMessage | null> {
  const isGroup = isGroupJid(e.chatJid);
  // on the business's own messages the alternate id and the sender are the business
  const of = isGroup
    ? e.fromMe
      ? []
      : [e.sender?.jid, e.sender?.altJid]
    : [e.chatJid, e.fromMe && !options.history ? null : e.chatJidAlt];
  const named = isGroup ? [...(e.mentions ?? []), e.quotedParticipant] : [];
  const cards =
    e.special?.type === 'contacts' ? e.special.contacts.flatMap((c) => cardIds(c.phones)) : [];
  const until = await erasedUntil(tx, e.workspaceId, options.personKeys, [
    ...of,
    ...named,
    ...cards,
  ]);
  if (until.size === 0) return e;
  const at = e.timestamp * 1000;
  const gone = new Set(
    [...until].filter(([, erasedAt]) => at <= erasedAt.getTime()).map(([v]) => v),
  );
  if (of.some((v) => v && gone.has(v))) return null;
  if (gone.size === 0) return e;
  return {
    ...e,
    text: e.text && withoutMentions(e.text, gone),
    caption: e.caption && withoutMentions(e.caption, gone),
    mentions: e.mentions?.filter((v) => !gone.has(v)),
    quotedParticipant:
      e.quotedParticipant && gone.has(e.quotedParticipant) ? undefined : e.quotedParticipant,
    ...withoutCards(e.special, gone),
  };
}

export async function ingestInboundTx(
  tx: Tx,
  received: InboundMessage,
  options: IngestOptions,
): Promise<Changed | null> {
  const history = options.history;
  const e = await withoutErased(tx, received, options);
  if (!e) return null;
  const [number] = await tx
    .select({ id: waNumbers.id, departmentId: waNumbers.departmentId })
    .from(waNumbers)
    .where(and(eq(waNumbers.id, e.numberId), isKept))
    // its removal waits for what is being stored, and then deletes it (AD-148)
    .for('key share');
  if (!number) return null;
  const isGroup = isGroupJid(e.chatJid);
  // A group is its own counterpart: never a CRM contact (24-wa-groups criteria 3, 4, 35).
  const group = isGroup
    ? await ensureGroup(tx, { workspaceId: e.workspaceId, numberId: e.numberId }, e.chatJid)
    : null;
  if (isGroup && !e.fromMe && !e.sender) return null;
  const contact = group ? null : await findOrCreateContact(tx, e, !!history);
  if (!group && !contact) return null;
  if (group && e.sender) {
    await touchParticipant(tx, group, {
      jid: e.sender.jid,
      altJid: e.sender.altJid,
      name: e.fromMe ? null : e.sender.pushName,
    });
  }
  const at = new Date(e.timestamp * 1000);
  const liveWakes = group ? groupWakes(e) : !e.fromMe;
  const counterpart = group
    ? eq(conversations.groupId, group.id)
    : eq(conversations.contactId, contact?.id ?? '');
  let wakes = liveWakes;
  if (history) {
    // Only a recent customer message newer than everything stored is news (criteria 5, 6).
    const [prev] = await tx
      .select({ lastMessageAt: conversations.lastMessageAt })
      .from(conversations)
      .where(and(eq(conversations.waNumberId, e.numberId), counterpart));
    wakes =
      liveWakes &&
      history.mayWake &&
      at.getTime() >= history.now.getTime() - HISTORY_WAKE_MS &&
      (!prev || at > prev.lastMessageAt);
  }
  // Mentions read as the conversation shows them, not as raw LID or phone digits (44-mention-preview).
  const basePreview = previewOf({
    kind: e.kind,
    text: group ? await previewMentions(tx, group.id, e.text, e.mentions) : e.text,
    caption: group ? await previewMentions(tx, group.id, e.caption, e.mentions) : e.caption,
    media: e.media as MessageContent['media'],
    special: e.special,
  });
  const who = group && !e.fromMe ? await senderLabel(tx, e.workspaceId, group, e) : null;
  const preview = (who ? `${who}: ${basePreview}` : basePreview).slice(0, 120);

  await tx
    .insert(conversations)
    .values({
      workspaceId: e.workspaceId,
      waNumberId: e.numberId,
      ...(group ? { groupId: group.id } : { contactId: contact?.id }),
      // A chat the business opened from the phone waits for the customer to answer; group
      // chatter starts resolved unless it calls for the business (criterion 7).
      status: wakes ? 'waiting' : 'resolved',
      departmentId: number.departmentId,
      lastMessageAt: at,
      lastMessagePreview: preview,
    })
    .onConflictDoNothing();
  const [conversation] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.waNumberId, e.numberId), counterpart));
  if (!conversation) throw new Error('conversation vanished during upsert');

  const payload: Record<string, unknown> = {};
  // Never a read receipt for it (26-history-sync criterion 8, `unmarkedInbound`).
  if (history) payload.history = true;
  // The chat WhatsApp delivered it on: a read receipt goes back there (07-read-receipts door 1).
  if (!e.fromMe) payload.chatJid = e.chatJid;
  // Its own field for a message of the business: `chatJid` marks what gets a read receipt.
  else if (e.media) payload.mediaChatJid = e.chatJid;
  if (e.caption) payload.caption = e.caption;
  if (e.media) {
    // A fetchable file starts `pending` (or `too_large`); 04-inbox-media criteria 1, 4. In a
    // group, images and stickers download as in a one-to-one chat; other files wait for an
    // attendant's "Download" (24-wa-groups criterion 29, Renato 2026-12-21; AD-043).
    const status = initialMediaStatus(
      e.kind,
      e.media as InboundMedia,
      options.mediaMaxBytes ?? 64 * 1024 * 1024,
    );
    // A synced file waits for "Download" in every chat (26-history-sync criterion 10).
    const groupStatus =
      status === 'pending' && (history || (group && !groupAutoFetch(e.kind)))
        ? 'on_demand'
        : status;
    payload.media = groupStatus ? { ...e.media, status: groupStatus } : e.media;
  }
  if (group) {
    if (e.sender) {
      payload.sender = {
        jid: e.sender.jid,
        ...(e.sender.altJid ? { altJid: e.sender.altJid } : {}),
        ...(!e.fromMe && e.sender.pushName ? { name: e.sender.pushName.slice(0, 100) } : {}),
      };
    }
    if (e.mentions?.length) payload.mentions = e.mentions;
    if (e.mentionsMe) payload.mentionsMe = true;
    if (e.mentionAll) payload.mentionAll = true;
    if (e.repliesToMe) payload.repliesToMe = true;
    if (e.quotedParticipant) payload.quotedParticipant = e.quotedParticipant;
  }
  if (e.location) payload.location = e.location;
  if (e.special) payload.special = e.special;
  if (e.fromMe && e.automatic) payload.automatic = true;
  if (e.quotedId) payload.quotedId = e.quotedId;
  if (e.forwardingScore && e.forwardingScore > 0) payload.forwarded = { score: e.forwardingScore };
  const inserted = await tx
    .insert(messages)
    .values({
      workspaceId: e.workspaceId,
      conversationId: conversation.id,
      waNumberId: e.numberId,
      waMessageId: e.waMessageId,
      direction: e.fromMe ? 'out' : 'in',
      authorType: e.fromMe ? 'phone' : 'contact',
      kind: e.kind,
      text: e.text ?? null,
      payload,
      status: e.fromMe ? 'sent' : null,
      waTimestamp: at,
      createdAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  if (inserted.length === 0) return null; // a repeat: nothing changed

  await tx
    .update(conversations)
    .set({
      lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${at.toISOString()}::timestamptz)`,
      lastMessagePreview: sql`case when ${conversations.lastMessageAt} <= ${at.toISOString()}::timestamptz then ${preview} else ${conversations.lastMessagePreview} end`,
      updatedAt: new Date(),
      ...(e.fromMe || (history && !wakes)
        ? {}
        : !wakes
          ? // Group chatter: counted, but a resolved group stays resolved (criteria 8, 37).
            { unreadCount: sql`${conversations.unreadCount} + 1` }
          : customerWakes(number.departmentId)),
    })
    .where(eq(conversations.id, conversation.id));
  return { workspaceId: e.workspaceId, conversationId: conversation.id };
}

// ---------------------------------------------------------------------------------------------
// Worker: message updates (criteria 20, 21).

export interface MessageUpdate extends InboxTenant {
  numberId: string;
  waMessageId?: string | undefined;
  chatJid?: string | undefined;
  fromMe?: boolean | undefined;
  change:
    | 'sent'
    | 'delivered'
    | 'read'
    | 'played'
    | 'failed'
    | 'edited'
    | 'deleted'
    | 'reaction'
    | 'poll_vote';
  text?: string | undefined;
  emoji?: string | undefined;
  reactorJid?: string | undefined;
  reason?: string | undefined;
  clientMessageId?: string | undefined;
  /** `edited`: the new structure; absent when the edited message has none. */
  special?: WaSpecial | undefined;
  vote?: PollVoteInput | undefined;
  /** When the gateway saw it. */
  at?: string | undefined;
}

/** Status order; `failed` only ever replaces `pending` (criterion 20). */
const RANK: Record<MessageStatus, number> = {
  pending: 0,
  failed: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

const rankSql = sql`case ${messages.status} when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else 0 end`;

function advanceTo(target: Exclude<MessageStatus, 'pending' | 'failed'>) {
  return sql`case when ${rankSql} < ${RANK[target]} then ${target}::message_status else ${messages.status} end`;
}

/**
 * The limit closed the service together with an answer that then failed to leave: the customer still
 * waits, so a person takes it (134-continuous-bot criterion 2).
 */
async function reopenUnanswered(tx: Tx, conversationId: string, runId: string): Promise<void> {
  await tx
    .update(conversations)
    .set({ status: 'waiting', resolvedAt: null, botHold: true, updatedAt: new Date() })
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.status, 'resolved'),
        sql`exists (select 1 from bot_runs r where r.id::text = ${runId}
          and r.end_reason = 'limit' and r.state->>'closed' = 'true'
          and r.ended_at = ${conversations}.resolved_at)`,
      ),
    );
}

/**
 * Applies one `wa.message.update` (criteria 20, 21). Returns what changed; `missing` when it
 * points to a message not stored (yet) - the caller retries it (break H2); null when it needs
 * nothing (a send that has no inbox row, e.g. from the CLI).
 */
export async function applyMessageUpdate(
  appDb: Db,
  e: MessageUpdate,
  options: { personKeys?: PersonKeys | undefined } = {},
): Promise<Changed | 'missing' | null> {
  return withTenant(appDb, tenantCtx(e), async (tx) => {
    if (['edited', 'deleted', 'reaction', 'poll_vote'].includes(e.change)) {
      // whose reaction or vote it is; what somebody erased did before that does not come back (AD-113)
      const who = [e.reactorJid, e.vote?.voter, e.vote?.voterAlt];
      const until = await erasedUntil(tx, e.workspaceId, options.personKeys, who);
      const at = e.vote?.at ?? e.at ?? new Date(0).toISOString();
      if ([...until.values()].some((erasedAt) => new Date(at) <= erasedAt)) return null;
    }
    const done = (rows: { conversationId: string }[]): Changed | null =>
      rows[0] ? { workspaceId: e.workspaceId, conversationId: rows[0].conversationId } : null;
    const ret = { conversationId: messages.conversationId };
    const failed = async (where: SQL | undefined) => {
      const rows = await tx
        .update(messages)
        .set({ status: 'failed', failureReason: e.reason ?? 'unknown' })
        .where(and(where, eq(messages.status, 'pending')))
        .returning({
          ...ret,
          dealId: sql<string | null>`${messages.payload} ->> 'sale'`,
          runId: sql<string | null>`${messages.payload} ->> 'botRunId'`,
        });
      const changed = done(rows);
      if (rows[0]?.runId) await reopenUnanswered(tx, rows[0].conversationId, rows[0].runId);
      const dealId = rows[0]?.dealId;
      return changed && dealId ? { ...changed, dealId } : changed;
    };

    if (e.clientMessageId && (e.change === 'sent' || e.change === 'failed')) {
      const byClient = and(
        eq(messages.clientMessageId, e.clientMessageId),
        eq(messages.waNumberId, e.numberId),
      );
      if (e.change === 'sent') {
        return done(
          await tx
            .update(messages)
            .set({
              waMessageId: sql`coalesce(${messages.waMessageId}, ${e.waMessageId ?? null})`,
              status: advanceTo('sent'),
              failureReason: sql`case when ${rankSql} < 1 then null else ${messages.failureReason} end`,
            })
            .where(byClient)
            .returning(ret),
        );
      }
      return failed(byClient);
    }
    if (!e.waMessageId) return null;
    const byWa = and(eq(messages.waNumberId, e.numberId), eq(messages.waMessageId, e.waMessageId));
    let rows: { conversationId: string }[];
    switch (e.change) {
      case 'sent':
      case 'delivered':
      case 'read':
      case 'played': {
        const target = e.change === 'played' ? 'read' : e.change;
        rows = await tx
          .update(messages)
          .set({ status: advanceTo(target) })
          .where(and(byWa, eq(messages.direction, 'out')))
          .returning(ret);
        if (rows.length === 0) {
          // inbound messages carry no status: a receipt for one is not missing
          const [exists] = await tx.select({ id: messages.id }).from(messages).where(byWa);
          return exists ? null : 'missing';
        }
        return done(rows);
      }
      case 'failed':
        return failed(byWa);
      case 'edited': {
        // an edit applied after the deletion must not bring content back (62 criterion 10)
        const [gone] = await tx
          .select({ deletedAt: messages.deletedAt })
          .from(messages)
          .where(byWa)
          .for('update');
        if (gone?.deletedAt) return null;
        rows = await tx
          .update(messages)
          .set(await editedContent(tx, byWa, e))
          .where(byWa)
          .returning(ret);
        break;
      }
      case 'deleted':
        // deleted for everyone leaves no copy of its transcript (27-audio-transcription Must never)
        // nor of a card's content (62-special-messages criterion 10)
        rows = await tx
          .update(messages)
          .set({
            deletedAt: new Date(),
            payload: sql`${messages.payload} - 'transcript' - 'special' - 'votes'`,
          })
          .where(byWa)
          .returning(ret);
        break;
      case 'reaction': {
        const reactor = e.reactorJid ?? (e.fromMe ? 'me' : (e.chatJid ?? 'unknown'));
        const value = e.emoji
          ? sql`jsonb_set(${messages.payload} || jsonb_build_object('reactions', coalesce(${messages.payload}->'reactions', '{}'::jsonb)), array['reactions', ${reactor}::text], to_jsonb(${e.emoji}::text))`
          : sql`${messages.payload} #- array['reactions', ${reactor}::text]`;
        rows = await tx.update(messages).set({ payload: value }).where(byWa).returning(ret);
        break;
      }
      case 'poll_vote':
        return e.vote ? applyPollVote(tx, e, e.vote, byWa, new Date()) : null;
      default:
        return null;
    }
    if (rows.length === 0) return 'missing';
    if (e.change === 'edited' || e.change === 'deleted') {
      // The list preview must not keep the old or deleted text when it was the latest message.
      const [m] = await tx
        .select({
          conversationId: messages.conversationId,
          createdAt: messages.createdAt,
          direction: messages.direction,
          payload: messages.payload,
        })
        .from(messages)
        .where(byWa);
      if (m) {
        const preview =
          e.change === 'deleted'
            ? 'Mensagem apagada'
            : await editedPreview(
                tx,
                m,
                unsigned((m.payload as { signature?: unknown }).signature, e.text ?? ''),
              );
        await tx
          .update(conversations)
          .set({ lastMessagePreview: preview })
          .where(
            and(
              eq(conversations.id, m.conversationId),
              sql`not exists (select 1 from messages later where later.conversation_id = ${m.conversationId} and later.direction <> 'internal' and later.created_at > ${m.createdAt.toISOString()}::timestamptz)`,
            ),
          );
      }
    }
    return done(rows);
  });
}

// ---------------------------------------------------------------------------------------------
// Api: who may do what (criteria 25-27, 30). Pure, so the rules are tested directly.

export interface OwnerState {
  status: ConversationStatus;
  ownerType: 'none' | 'user' | 'bot';
  ownerUserId: string | null;
}

export interface CanAct {
  take: boolean;
  reply: boolean;
  transfer: boolean;
  release: boolean;
  resolve: boolean;
  /** Move to a department (58-inbox-queues criterion 5). */
  department: boolean;
}

export function canAct(c: OwnerState, me: string, role: WorkspaceRole): CanAct {
  const mine = c.status === 'open' && c.ownerType === 'user' && c.ownerUserId === me;
  const someoneElse = c.status === 'open' && c.ownerType === 'user' && c.ownerUserId !== me;
  const manage = mine || role === 'admin';
  return {
    take: !mine && !someoneElse,
    reply: !someoneElse,
    transfer: c.status === 'open' && manage,
    release: c.status === 'open' && manage,
    resolve: c.status !== 'resolved' && (manage || c.status === 'waiting'),
    department: c.status !== 'resolved' && (manage || !someoneElse),
  };
}

export class InboxError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 416 | 422 | 429 | 503,
    readonly code: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(code);
  }
}

export interface Actor {
  id: string;
  name: string;
  /** Role in the conversation's workspace (masters: admin). */
  roleIn: (workspaceId: string) => WorkspaceRole | null;
}

async function lockConversation(tx: Tx, id: string) {
  const [row] = await tx.select().from(conversations).where(eq(conversations.id, id)).for('update');
  if (!row) throw new InboxError(404, 'not_found');
  await assertKept(tx, row.waNumberId);
  return row;
}

export { lockConversation as lockInboxConversation };

export function roleOf(actor: Actor, workspaceId: string): WorkspaceRole {
  const role = actor.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  return role;
}

export async function ownerName(tx: Tx, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return u?.name ?? null;
}

type HistoryEvent =
  | 'take'
  | 'transfer'
  | 'release'
  | 'resolve'
  | 'bot_on'
  | 'bot_off'
  // 58-inbox-queues: moved to a department; given by round-robin; taken back, nobody opened it
  | 'department'
  | 'assign'
  | 'unattended'
  // 60-contact-merge criterion 11: another conversation of the same person joined this one
  | 'join'
  // 61-crm-tools criterion 3: a person started it from the contact
  | 'start';

export async function history(
  tx: Tx,
  c: typeof conversations.$inferSelect,
  /** Null when the round-robin did it. */
  actor: Actor | null,
  event: HistoryEvent,
  target?: { id: string; name: string },
  departmentName?: string | null,
) {
  await tx.insert(messages).values({
    workspaceId: c.workspaceId,
    conversationId: c.id,
    waNumberId: c.waNumberId,
    direction: 'internal',
    authorType: 'system',
    authorUserId: actor?.id ?? null,
    kind: 'event',
    // the real clock, so two events of one transaction keep their order in the timeline
    createdAt: sql`clock_timestamp()`,
    payload: {
      event,
      ...(actor ? { actorId: actor.id, actorName: actor.name } : {}),
      ...(target ? { targetId: target.id, targetName: target.name } : {}),
      ...(departmentName ? { departmentName } : {}),
    },
  });
}

export const changed = (c: typeof conversations.$inferSelect): Changed => ({
  workspaceId: c.workspaceId,
  conversationId: c.id,
});

/**
 * Every human ownership change goes through here (11-bot criteria 10, 11, 14): an active bot run
 * ends as `human` in the same transaction; a person taking the conversation holds the bot, a
 * release or a resolve lets it come back. Also the round-robin's memory of who had it
 * (58-inbox-queues criteria 15, 20).
 */
export async function setOwner(
  tx: Tx,
  id: string,
  set: Partial<typeof conversations.$inferInsert>,
): Promise<void> {
  // a person moved the conversation: the bot's planned messages never leave, even after its run
  // ended (a handoff farewell; 43-bot-typing criterion 9)
  await cancelSays(tx, id);
  let hold: SQL | boolean | undefined;
  if (set.ownerType === 'user' || set.ownerType === 'none') {
    await endRunForHuman(tx, id);
    // a release lets the bot back in, unless a person moved it to a department (58 criterion 5)
    const release = set.ownerType === 'none' && set.status === 'waiting';
    hold = release ? sql`${conversations.departmentHold}` : set.ownerType === 'user';
    if (set.status === 'resolved') set.departmentHold = false;
    set.autoAssignedAt = null;
    set.autoAssignedHold = null;
    // the department's bot has not started: a person decides from here (75-queue-bot criterion 7)
    set.departmentBotAt = null;
  }
  const skip =
    set.ownerType === 'none' && set.status === 'waiting'
      ? sql`case when ${conversations.ownerType} = 'user' then ${conversations.ownerUserId} else ${conversations.departmentSkipUserId} end`
      : null;
  await tx
    .update(conversations)
    .set({
      ...set,
      ...(hold === undefined ? {} : { botHold: hold }),
      departmentSkipUserId: skip,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, id));
}

/** "Take" / "Reopen" (criterion 25). Taking one's own open conversation is a no-op. */
export async function takeConversation(tx: Tx, id: string, actor: Actor): Promise<Changed> {
  const c = await lockConversation(tx, id);
  const can = canAct(c, actor.id, roleOf(actor, c.workspaceId));
  if (c.status === 'open' && c.ownerType === 'user' && c.ownerUserId === actor.id)
    return changed(c);
  if (!can.take) {
    throw new InboxError(409, 'already_owned', { ownerName: await ownerName(tx, c.ownerUserId) });
  }
  await setOwner(tx, id, {
    status: 'open',
    ownerType: 'user',
    ownerUserId: actor.id,
    resolvedAt: null,
  });
  await history(tx, c, actor, 'take');
  return changed(c);
}

/** Members of the conversation's workspace (criterion 26). */
export async function listAssignees(
  tx: Tx,
  conversationId: string,
): Promise<{ id: string; name: string }[]> {
  const [c] = await tx
    .select({ workspaceId: conversations.workspaceId })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (!c) throw new InboxError(404, 'not_found');
  return listWorkspaceAssignees(tx, c.workspaceId);
}

/**
 * Everyone who can work in a workspace, by name. The inbox transfer list and a deal's owner (09-sales
 * criterion 9) use the same list.
 */
export async function listWorkspaceAssignees(
  tx: Tx,
  workspaceId: string,
): Promise<{ id: string; name: string }[]> {
  const members = await tx
    .select({ id: users.id, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspaceId));
  return members.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function transferConversation(
  tx: Tx,
  id: string,
  actor: Actor,
  targetUserId: string,
): Promise<Changed> {
  const c = await lockConversation(tx, id);
  const can = canAct(c, actor.id, roleOf(actor, c.workspaceId));
  if (c.status !== 'open') throw new InboxError(409, 'not_open');
  if (!can.transfer) throw new InboxError(403, 'forbidden');
  const target = (await listAssignees(tx, id)).find((u) => u.id === targetUserId);
  if (!target) throw new InboxError(422, 'invalid_assignee');
  await setOwner(tx, id, { ownerType: 'user', ownerUserId: target.id });
  await history(tx, c, actor, 'transfer', target);
  return changed(c);
}

export async function releaseConversation(tx: Tx, id: string, actor: Actor): Promise<Changed> {
  const c = await lockConversation(tx, id);
  const can = canAct(c, actor.id, roleOf(actor, c.workspaceId));
  if (c.status !== 'open') throw new InboxError(409, 'not_open');
  if (!can.release) throw new InboxError(403, 'forbidden');
  await setOwner(tx, id, { status: 'waiting', ownerType: 'none', ownerUserId: null });
  await history(tx, c, actor, 'release');
  return changed(c);
}

/**
 * Resolves (criteria 25-27). `bot` is the attendant's answer to "Let the bot answer when the
 * customer comes back?" (12-bot-resolve criteria 2-4, 11): `true` opens the bot's re-entry windows
 * from now, `false` switches the bot off here; absent changes nothing about the bot.
 */
export async function resolveConversation(
  tx: Tx,
  id: string,
  actor: Actor,
  opts: { bot?: boolean } = {},
): Promise<Changed> {
  const c = await lockConversation(tx, id);
  const can = canAct(c, actor.id, roleOf(actor, c.workspaceId));
  if (c.status === 'resolved') throw new InboxError(409, 'already_resolved');
  if (!can.resolve) throw new InboxError(403, 'forbidden');
  await setOwner(tx, id, {
    status: 'resolved',
    ownerType: 'none',
    ownerUserId: null,
    resolvedAt: new Date(),
  });
  await history(tx, c, actor, 'resolve');
  if (opts.bot !== undefined) await writeConversationBot(tx, c, actor, opts.bot);
  return changed(c);
}

/**
 * "Bot in this conversation" (12-bot-resolve criteria 7, 12): any member who sees the conversation.
 * On clears `bot_off` and `bot_hold` and opens the re-entry windows from now; off ends the
 * active run. Switching off what is already off changes nothing; switching on again reopens
 * the windows from now.
 */
export async function setConversationBot(
  tx: Tx,
  id: string,
  actor: Actor,
  on: boolean,
): Promise<Changed & { changed: boolean }> {
  const c = await lockConversation(tx, id);
  roleOf(actor, c.workspaceId);
  // A group's bot is set in the group panel (25-group-bots, AD-044), not by this switch.
  if (c.groupId) throw new InboxError(422, 'group_conversation');
  if (!on && c.botOff) return { ...changed(c), changed: false };
  await writeConversationBot(tx, c, actor, on);
  return { ...changed(c), changed: true };
}

async function writeConversationBot(
  tx: Tx,
  c: typeof conversations.$inferSelect,
  actor: Actor,
  on: boolean,
) {
  if (on) {
    // taken after any run the caller ended, so that run does not close the window (break H3)
    await tx
      .update(conversations)
      .set({
        botOff: false,
        botHold: false,
        botSince: new Date(),
        // what a person decides now wins over an earlier hold (58-inbox-queues)
        departmentHold: false,
        autoAssignedHold: sql`case when ${conversations.autoAssignedAt} is null then null else false end`,
      })
      .where(eq(conversations.id, c.id));
  } else {
    await endRunForConversationOff(tx, c.id);
    await tx
      .update(conversations)
      .set({ botOff: true, departmentBotAt: null })
      .where(eq(conversations.id, c.id));
  }
  await history(tx, c, actor, on ? 'bot_on' : 'bot_off');
}

export interface ConversationBot {
  /** An active agent is linked to the conversation's department or number. */
  available: boolean;
  off: boolean;
  agentName: string | null;
  contactDisabled: boolean;
}

/** What the chat needs to know about the bot (12-bot-resolve criteria 1, 12a). */
export async function conversationBot(tx: Tx, id: string): Promise<ConversationBot> {
  const departmentBots = alias(botAgents, 'queue_bots');
  const backDepartments = alias(departments, 'back_queues');
  const backBots = alias(botAgents, 'back_bots');
  const [r] = await tx
    .select({
      off: conversations.botOff,
      groupId: conversations.groupId,
      contactDisabled: contacts.botDisabled,
      // the bot of its department, the number's, then the one of the department it comes back to once
      // resolved (75-queue-bot criterion 13)
      agentName: sql<
        string | null
      >`coalesce(${departmentBots.name}, ${botAgents.name}, ${backBots.name})`,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .leftJoin(botAgents, and(eq(botAgents.id, waNumbers.botAgentId), eq(botAgents.active, true)))
    .leftJoin(departments, eq(departments.id, conversations.departmentId))
    .leftJoin(
      departmentBots,
      and(eq(departmentBots.id, departments.botAgentId), eq(departmentBots.active, true)),
    )
    .leftJoin(backDepartments, eq(backDepartments.id, waNumbers.departmentId))
    .leftJoin(backBots, and(eq(backBots.id, backDepartments.botAgentId), eq(backBots.active, true)))
    .where(eq(conversations.id, id));
  if (!r) throw new InboxError(404, 'not_found');
  // In a group the bot is chosen in the group panel (AD-044): this switch is unavailable there.
  const own = !r.groupId ? r.agentName : null;
  // a webhook's flow serves its run on any number (51-http-integrations criterion 30)
  const [hook] = own
    ? []
    : await tx
        .select({ name: botRuns.agentName })
        .from(botRuns)
        .where(
          and(
            eq(botRuns.conversationId, id),
            isNull(botRuns.endedAt),
            eq(botRuns.trigger, 'webhook'),
          ),
        );
  const agentName = own ?? hook?.name ?? null;
  return {
    available: agentName !== null,
    off: r.off,
    agentName,
    contactDisabled: r.contactDisabled ?? false,
  };
}

/** Zeroes the panel's unread count; `wasUnread` says whether it changed (07 criterion 17a). */
export async function markRead(tx: Tx, id: string): Promise<Changed & { wasUnread: boolean }> {
  const [before] = await tx
    .select({ unreadCount: conversations.unreadCount })
    .from(conversations)
    .where(eq(conversations.id, id))
    .for('update');
  if (!before) throw new InboxError(404, 'not_found');
  const [c] = await tx
    .update(conversations)
    .set({ unreadCount: 0 })
    .where(eq(conversations.id, id))
    .returning();
  if (!c) throw new InboxError(404, 'not_found');
  return { ...changed(c), wasUnread: before.unreadCount > 0 };
}

// ---------------------------------------------------------------------------------------------
// Read receipts (07-read-receipts, AD-027).

/** Most keys one `wa.message.read` job carries (criterion 3). */
export const READ_RECEIPT_BATCH = 100;

export interface ReadReceipts {
  numberId: string;
  workspaceId: string;
  /** Message row ids, to stamp once the job is queued. */
  ids: string[];
  keys: { chatJid: string; waMessageId: string; participant?: string }[];
}

/**
 * True only when `userId` owns the open conversation and has "Mark as read" on (criteria
 * 3-5): nobody else's viewing, no waiting or bot conversation, no reply ever marks.
 */
async function mayMarkOnWhatsapp(tx: Tx, conversationId: string, userId: string) {
  const [c] = await tx
    .select({
      status: conversations.status,
      ownerType: conversations.ownerType,
      ownerUserId: conversations.ownerUserId,
      numberId: conversations.waNumberId,
      workspaceId: conversations.workspaceId,
      pref: users.markReadOnWhatsapp,
    })
    .from(conversations)
    .innerJoin(users, eq(users.id, userId))
    .where(eq(conversations.id, conversationId));
  if (!c) return null;
  if (c.status !== 'open' || c.ownerType !== 'user' || c.ownerUserId !== userId || !c.pref) {
    return null;
  }
  return c;
}

const unmarkedInbound = (conversationId: string) =>
  and(
    eq(messages.conversationId, conversationId),
    eq(messages.direction, 'in'),
    isNull(messages.waReadSentAt),
    isNotNull(messages.waMessageId),
    sql`${messages.payload} ? 'chatJid'`,
    // Synced history never sends a read receipt (26-history-sync criterion 8, AD-045).
    sql`not (${messages.payload} ? 'history')`,
  );

/** The newest unmarked customer messages the caller may mark now, or null (criteria 3-8). */
export async function collectReadReceipts(
  tx: Tx,
  conversationId: string,
  userId: string,
): Promise<ReadReceipts | null> {
  const c = await mayMarkOnWhatsapp(tx, conversationId, userId);
  if (!c) return null;
  return receiptsOf(tx, conversationId, c);
}

/**
 * The bot reads before it answers (AD-074, Renato 2026-12-21): every unmarked customer message
 * of a conversation the bot owns, right before its "typing…" or, without "Simulate an attendant",
 * its message. Never for a person's conversation: their own switch decides there (AD-027).
 */
export async function collectBotReadReceipts(
  tx: Tx,
  conversationId: string,
  /**
   * A planned message's step (review): its guard already checked the bot under the lock and the
   * run may have just ended with a handoff, so the owner is not checked again; only messages
   * that came before the plan, so a message the turn ignores is never shown as read.
   */
  planned?: { before: Date },
): Promise<ReadReceipts | null> {
  const [c] = await tx
    .select({
      numberId: conversations.waNumberId,
      workspaceId: conversations.workspaceId,
      ownerType: conversations.ownerType,
      botOff: conversations.botOff,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (!c) return null;
  if (!planned && (c.ownerType !== 'bot' || c.botOff)) return null;
  return receiptsOf(tx, conversationId, c, planned?.before);
}

/**
 * The bot's receipts, stamped at once (AD-074): queued after the commit, a lost job only loses
 * the blue ticks, never the reply, so the bot does not hold its turn on the read queue.
 */
export async function takeBotReadReceipts(
  tx: Tx,
  conversationId: string,
  planned?: { before: Date },
): Promise<ReadReceipts | null> {
  const r = await collectBotReadReceipts(tx, conversationId, planned);
  if (r) await stampReadReceipts(tx, r.ids);
  return r;
}

async function receiptsOf(
  tx: Tx,
  conversationId: string,
  c: { numberId: string; workspaceId: string },
  before?: Date,
): Promise<ReadReceipts | null> {
  const rows = await tx
    .select({
      id: messages.id,
      waMessageId: messages.waMessageId,
      chatJid: sql<string>`${messages.payload}->>'chatJid'`,
      participant: sql<string | null>`${messages.payload}->'sender'->>'jid'`,
    })
    .from(messages)
    .where(
      and(unmarkedInbound(conversationId), before ? lte(messages.createdAt, before) : undefined),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(READ_RECEIPT_BATCH);
  if (rows.length === 0) return null;
  return {
    numberId: c.numberId,
    workspaceId: c.workspaceId,
    ids: rows.map((r) => r.id),
    keys: rows.map((r) => ({
      chatJid: r.chatJid,
      waMessageId: r.waMessageId as string,
      // In a group, the author of each message (24-wa-groups criterion 21).
      ...(r.participant ? { participant: r.participant } : {}),
    })),
  };
}

/** Marks rows whose receipt job was queued (criterion 10: only after the queue accepted it). */
export async function stampReadReceipts(tx: Tx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(messages)
    .set({ waReadSentAt: new Date() })
    .where(and(inArray(messages.id, ids), isNull(messages.waReadSentAt)));
}

/** Unmarked customer messages the caller could mark; 0 for anyone else (criterion 17). */
export async function whatsappUnreadFor(
  tx: Tx,
  conversationId: string,
  userId: string,
): Promise<number> {
  if (!(await mayMarkOnWhatsapp(tx, conversationId, userId))) return 0;
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(unmarkedInbound(conversationId));
  return r?.n ?? 0;
}

/** "Mark as read" of one person (criterion 2). */
export async function setMarkReadPreference(db: Db | Tx, userId: string, on: boolean) {
  await db
    .update(users)
    .set({ markReadOnWhatsapp: on, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

/** "When resolving" of one person (12-bot-resolve criterion 5). */
export type BotOnResolve = 'ask' | 'on' | 'off';

export async function setBotOnResolvePreference(db: Db | Tx, userId: string, v: BotOnResolve) {
  await db
    .update(users)
    .set({ botOnResolve: v, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

export async function getBotOnResolvePreference(
  db: Db | Tx,
  userId: string,
): Promise<BotOnResolve> {
  const [u] = await db.select({ v: users.botOnResolve }).from(users).where(eq(users.id, userId));
  return u?.v ?? 'ask';
}

export async function getMarkReadPreference(db: Db | Tx, userId: string): Promise<boolean> {
  const [u] = await db
    .select({ on: users.markReadOnWhatsapp })
    .from(users)
    .where(eq(users.id, userId));
  return u?.on ?? false;
}

// ---------------------------------------------------------------------------------------------
// Api: replies and notes (criteria 16-19, 23, 31).

export interface PostInput {
  /** The text; for a file, its caption (may be empty). */
  text: string;
  clientMessageId: string;
  quotedMessageId?: string | undefined;
  note?: boolean | undefined;
  /** A file already put in S3 (04-inbox-media criterion 16). */
  media?: OutgoingMedia | undefined;
  /** A poll instead of a text (62-special-messages criterion 13); checked here. */
  poll?: unknown;
  /** Group only: participant JIDs the text mentions (24-wa-groups criterion 17). */
  mentions?: string[] | undefined;
  /** Group only: the attendant picked "All" (criterion 17). */
  mentionAll?: boolean | undefined;
}

export interface OutgoingMedia {
  kind: 'image' | 'audio' | 'document' | 'video' | 'sticker';
  key: string;
  mimetype: string;
  fileName?: string | undefined;
  size: number;
  ptt?: boolean | undefined;
  seconds?: number | undefined;
}

export interface SendRequest {
  numberId: string;
  workspaceId: string;
  to: string;
  /** The text, or a file's caption (absent when the file has none). */
  text?: string;
  /** Instead of a text (62-special-messages criterion 13). */
  poll?: WaPoll;
  clientMessageId: string;
  quoted?: { id: string; fromMe: boolean; text: string; participant?: string };
  /** Group only (24-wa-groups criterion 17). */
  mentions?: string[];
  media?: {
    key: string;
    kind: OutgoingMedia['kind'];
    mimetype: string;
    fileName?: string;
    ptt?: boolean;
    seconds?: number;
  };
}

/** The send contract's `media` for a stored outgoing file (door 3). */
function sendMediaOf(m: OutgoingMedia): NonNullable<SendRequest['media']> {
  return {
    key: m.key,
    kind: m.kind,
    mimetype: m.mimetype,
    ...(m.fileName ? { fileName: m.fileName } : {}),
    ...(m.ptt ? { ptt: true } : {}),
    ...(m.seconds !== undefined ? { seconds: Math.round(m.seconds) } : {}),
  };
}

/** The poll of a send, trimmed, or 400 `invalid_poll` (62-special-messages criterion 13). */
function pollOf(input: PostInput): WaPoll | null {
  if (input.poll === undefined) return null;
  const alone =
    !input.note && !input.text && !input.media && !input.mentions?.length && !input.mentionAll;
  const poll = waPollSchema.safeParse(input.poll);
  if (!alone || !poll.success) throw new InboxError(400, 'invalid_poll');
  return poll.data;
}

/** Longest quoted text sent to WhatsApp; the send contract allows 4096. */
export const QUOTE_MAX = 1000;

export interface PostResult {
  messageId: string;
  changed: Changed;
  /** Set while the message still has to be (re)queued: enqueue it after the commit (break H1). */
  send: SendRequest | null;
}

/**
 * Stores a reply or an internal note. A reply needs the conversation to be the actor's, or
 * takes it when nobody (or the bot) has it (criteria 16-18); a repeated `clientMessageId`
 * returns the stored row and asks to re-queue it only while it is still pending (criterion 19).
 */
export async function postMessage(
  tx: Tx,
  id: string,
  actor: Actor,
  input: PostInput,
): Promise<PostResult> {
  const poll = pollOf(input);
  // what the panel, previews, bots and the AI read of a poll
  const text = poll ? pollText(poll) : input.text;
  const media = input.media;
  if (media) {
    if (input.note || text.length > 1024) throw new InboxError(400, 'invalid_request');
  } else if (!text.trim() || text.length > 4096) {
    throw new InboxError(400, 'invalid_request');
  }
  const c = await lockConversation(tx, id);
  const role = roleOf(actor, c.workspaceId);
  const { to, group } = await recipientOf(tx, c);
  if ((input.mentions?.length || input.mentionAll) && (!group || input.note)) {
    throw new InboxError(400, 'invalid_mentions');
  }

  const [existing] = await tx
    .select()
    .from(messages)
    .where(eq(messages.clientMessageId, input.clientMessageId));
  if (existing) {
    if (existing.conversationId !== id) throw new InboxError(409, 'duplicate_client_message_id');
    const stored = existing.payload as {
      quoted?: SendRequest['quoted'];
      caption?: string;
      media?: OutgoingMedia & { status?: string };
      mentions?: string[];
      signature?: string;
      special?: WaSpecial;
    };
    const storedPoll = stored.special?.type === 'poll' ? stored.special : null;
    // One id is one message: a text and a file never share it (break H4).
    if (!!stored.media !== !!media || existing.direction === 'internal') {
      if (!(existing.direction === 'internal' && input.note && !media)) {
        throw new InboxError(409, 'duplicate_client_message_id');
      }
    }
    if (!!storedPoll !== !!poll) throw new InboxError(409, 'duplicate_client_message_id');
    const quoted = stored;
    const caption = stored.media ? stored.caption : (existing.text ?? '');
    const requeue = existing.direction === 'out' && existing.status === 'pending' && !!to;
    // No send to a group the number left or where only admins write, also on a repeat (34).
    if (requeue && group) assertGroupSendable(group);
    return {
      messageId: existing.id,
      changed: changed(c),
      send:
        requeue && to
          ? {
              numberId: c.waNumberId,
              workspaceId: c.workspaceId,
              to,
              // a poll goes again as a poll, never as its text
              ...(storedPoll
                ? {
                    poll: {
                      question: storedPoll.question,
                      options: storedPoll.options,
                      multiple: storedPoll.multiple,
                    },
                  }
                : caption
                  ? { text: signed(stored.signature, caption) }
                  : {}),
              clientMessageId: input.clientMessageId,
              ...(quoted.quoted ? { quoted: quoted.quoted } : {}),
              ...(stored.mentions?.length ? { mentions: stored.mentions } : {}),
              ...(stored.media
                ? {
                    media: sendMediaOf({
                      ...stored.media,
                      kind: existing.kind as OutgoingMedia['kind'],
                    }),
                  }
                : {}),
            }
          : null,
    };
  }

  if (input.note) {
    const [row] = await tx
      .insert(messages)
      .values({
        workspaceId: c.workspaceId,
        conversationId: c.id,
        waNumberId: c.waNumberId,
        clientMessageId: input.clientMessageId,
        direction: 'internal',
        authorType: 'user',
        authorUserId: actor.id,
        kind: 'note',
        text,
      })
      .returning({ id: messages.id });
    if (!row) throw new Error('note not stored');
    return { messageId: row.id, changed: changed(c), send: null };
  }

  const can = canAct(c, actor.id, role);
  if (!can.reply)
    throw new InboxError(409, 'not_owner', { ownerName: await ownerName(tx, c.ownerUserId) });
  if (!to) throw new InboxError(422, 'no_recipient');
  if (group) assertGroupSendable(group);
  const mentions = group ? await groupMentions(tx, group, input) : [];
  const mine = c.status === 'open' && c.ownerType === 'user' && c.ownerUserId === actor.id;
  if (!mine) {
    await setOwner(tx, id, {
      status: 'open',
      ownerType: 'user',
      ownerUserId: actor.id,
      resolvedAt: null,
    });
    await history(tx, c, actor, 'take');
  } else if (c.autoAssignedAt) {
    // answering is opening (58-inbox-queues criterion 20)
    await tx
      .update(conversations)
      .set({ autoAssignedAt: null, autoAssignedHold: null, departmentBotAt: null })
      .where(eq(conversations.id, id));
  }

  let quoted: SendRequest['quoted'];
  if (input.quotedMessageId) {
    const [q] = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, input.quotedMessageId),
          eq(messages.conversationId, id),
          isNotNull(messages.waMessageId),
        ),
      );
    if (q?.waMessageId) {
      const p = q.payload as { caption?: string; media?: MessageContent['media'] };
      const full = q.kind === 'text' ? (q.text ?? '') : previewOf({ ...q, ...p });
      const sender = (q.payload as { sender?: { jid?: string } }).sender?.jid;
      quoted = {
        id: q.waMessageId,
        fromMe: q.direction === 'out',
        // WhatsApp shows only the start of a quote; the send contract caps it (review finding 1).
        text: full.length > QUOTE_MAX ? `${full.slice(0, QUOTE_MAX - 1)}…` : full,
        // In a group, who wrote the quoted message (24-wa-groups criterion 18).
        ...(group && q.direction === 'in' && sender ? { participant: sender } : {}),
      };
    }
  }

  const now = new Date();
  const payload: Record<string, unknown> = quoted ? { quotedId: quoted.id, quoted } : {};
  if (mentions.length) payload.mentions = mentions;
  if (group && input.mentionAll) payload.mentionAll = true;
  if (poll) payload.special = { type: 'poll', ...poll } satisfies WaSpecial;
  if (media) {
    payload.media = {
      status: 'stored',
      key: media.key,
      mimetype: media.mimetype,
      size: media.size,
      ...(media.fileName ? { fileName: media.fileName } : {}),
      ...(media.ptt ? { ptt: true } : {}),
      ...(media.seconds !== undefined ? { seconds: Math.round(media.seconds) } : {}),
    };
    if (text) payload.caption = text;
  }
  // The signature goes with the message, so a repeat sends the same text (57 criteria 10-13). An
  // audio shows no caption, so it carries none, and neither does a poll.
  const signature =
    text && !poll && media?.kind !== 'audio' ? await activeSignature(tx, actor.id) : null;
  if (signature) payload.signature = signature;
  const [row] = await tx
    .insert(messages)
    .values({
      workspaceId: c.workspaceId,
      conversationId: c.id,
      waNumberId: c.waNumberId,
      clientMessageId: input.clientMessageId,
      direction: 'out',
      authorType: 'user',
      authorUserId: actor.id,
      kind: media ? media.kind : 'text',
      text: media ? null : text,
      payload,
      status: 'pending',
      createdAt: now,
    })
    .returning({ id: messages.id });
  if (!row) throw new Error('message not stored');
  await tx
    .update(conversations)
    .set({
      lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${now.toISOString()}::timestamptz)`,
      lastMessagePreview: media
        ? previewOf({
            kind: media.kind,
            caption: (group ? await previewMentions(tx, group.id, text, mentions) : text) || null,
            media: {
              ...(media.fileName ? { fileName: media.fileName } : {}),
              ...(media.seconds !== undefined ? { seconds: media.seconds } : {}),
            },
          })
        : previewOf({
            kind: 'text',
            text: group ? await previewMentions(tx, group.id, text, mentions) : text,
          }),
      updatedAt: now,
    })
    .where(eq(conversations.id, id));
  return {
    messageId: row.id,
    changed: changed(c),
    send: {
      numberId: c.waNumberId,
      workspaceId: c.workspaceId,
      to,
      ...(poll ? { poll } : text ? { text: signed(signature, text) } : {}),
      clientMessageId: input.clientMessageId,
      ...(quoted ? { quoted } : {}),
      ...(mentions.length ? { mentions } : {}),
      ...(media ? { media: sendMediaOf(media) } : {}),
    },
  };
}

/** Where a conversation's replies go: the contact's JID, or the group's (24-wa-groups criterion 9). */
/** A chat left open while its number is removed says nothing more (128-remove-number criterion 15). */
async function assertKept(tx: Tx, numberId: string): Promise<void> {
  const [n] = await tx
    .select({ id: waNumbers.id })
    .from(waNumbers)
    .where(and(eq(waNumbers.id, numberId), isKept));
  if (!n) throw new InboxError(404, 'not_found');
}

async function recipientOf(
  tx: Tx,
  c: { waNumberId: string; contactId: string | null; groupId: string | null },
): Promise<{ to: string | null; group: Group | null }> {
  await assertKept(tx, c.waNumberId);
  if (c.groupId) {
    const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId));
    return { to: g?.jid ?? null, group: g ?? null };
  }
  if (!c.contactId) return { to: null, group: null };
  const [contact] = await tx.select().from(contacts).where(eq(contacts.id, c.contactId));
  return { to: contact?.jid ?? contact?.lid ?? null, group: null };
}

/** Replies to a group need the number in it and, when only admins write, an admin (20, 34). */
function assertGroupSendable(g: Group): void {
  if (g.leftAt) throw new InboxError(422, 'not_in_group');
  if (g.announce && !g.selfAdmin) throw new InboxError(422, 'admins_only');
}

/**
 * The mentions a group reply sends (criteria 17, 18): the picked participants, or every
 * participant when "All" was picked. A JID that is not a participant is refused.
 */
async function groupMentions(tx: Tx, g: Group, input: PostInput): Promise<string[]> {
  const all = await participantJids(tx, g.id);
  if (input.mentionAll) return all.slice(0, MAX_MENTIONS);
  const picked = [...new Set(input.mentions ?? [])];
  if (picked.length > MAX_MENTIONS) throw new InboxError(400, 'invalid_mentions');
  const known = new Set(all);
  if (picked.some((j) => !known.has(j))) throw new InboxError(400, 'invalid_mentions');
  return picked;
}

/**
 * Checks, before a file is stored, what `postMessage` would refuse (criteria 17, 18): a repeat of
 * the id returns the stored message instead; another owner, no recipient or a reused id of a
 * text answer their errors. Nothing is written.
 */
export async function checkMediaPost(
  tx: Tx,
  id: string,
  actor: Actor,
  clientMessageId: string,
): Promise<{ existingId: string | null }> {
  const [c] = await tx.select().from(conversations).where(eq(conversations.id, id));
  if (!c) throw new InboxError(404, 'not_found');
  const [existing] = await tx
    .select()
    .from(messages)
    .where(eq(messages.clientMessageId, clientMessageId));
  if (existing) {
    const hasMedia = !!(existing.payload as { media?: unknown }).media;
    if (existing.conversationId !== id || !hasMedia || existing.direction !== 'out') {
      throw new InboxError(409, 'duplicate_client_message_id');
    }
    return { existingId: existing.id };
  }
  const can = canAct(c, actor.id, roleOf(actor, c.workspaceId));
  if (!can.reply)
    throw new InboxError(409, 'not_owner', { ownerName: await ownerName(tx, c.ownerUserId) });
  const { to, group } = await recipientOf(tx, c);
  if (!to) throw new InboxError(422, 'no_recipient');
  if (group) assertGroupSendable(group);
  return { existingId: null };
}

// ---------------------------------------------------------------------------------------------
// Api: reading (criteria 12, 15, 21, 29).

export type InboxView = 'mine' | 'waiting' | 'all' | 'resolved' | 'groups';

export interface ConversationItem {
  id: string;
  workspace: { id: string; name: string };
  number: { id: string; label: string };
  /** Null for a group conversation (24-wa-groups). */
  contact: {
    id: string;
    name: string | null;
    /** The name a text to the customer may say (68-contact-names criterion 9). */
    customerName: string | null;
    phone: string | null;
    /** Changes with the WhatsApp photo; null = none (61-crm-tools criterion 13). */
    photo: string | null;
  } | null;
  /** Set for a group conversation; `subject` null until WhatsApp sent it (criterion 5). */
  group: {
    id: string;
    subject: string | null;
    size: number | null;
    leftAt: string | null;
    announce: boolean;
    selfAdmin: boolean;
  } | null;
  status: ConversationStatus;
  owner: { type: 'none' | 'user' | 'bot'; id: string | null; name: string | null };
  lastMessageAt: string;
  preview: string | null;
  unreadCount: number;
  /** 58-inbox-queues criterion 7 */
  department: { id: string; name: string } | null;
}

const owners = alias(users, 'owners');

function conversationSelect(tx: Tx) {
  return tx
    .select({
      id: conversations.id,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      numberId: waNumbers.id,
      numberLabel: waNumbers.label,
      contactId: contacts.id,
      contactName: contacts.name,
      contactSavedName: contacts.savedName,
      contactPushName: contacts.pushName,
      contactPhone: contacts.phone,
      photoKey: contacts.photoKey,
      photoCheckedAt: contacts.photoCheckedAt,
      contactLid: contacts.lid,
      groupId: waGroups.id,
      groupSubject: waGroups.subject,
      groupSize: waGroups.size,
      groupLeftAt: waGroups.leftAt,
      groupAnnounce: waGroups.announce,
      groupSelfAdmin: waGroups.selfAdmin,
      status: conversations.status,
      ownerType: conversations.ownerType,
      ownerUserId: conversations.ownerUserId,
      ownerName: owners.name,
      lastMessageAt: conversations.lastMessageAt,
      preview: conversations.lastMessagePreview,
      unreadCount: conversations.unreadCount,
      departmentId: departments.id,
      departmentName: departments.name,
    })
    .from(conversations)
    .innerJoin(workspaces, eq(workspaces.id, conversations.workspaceId))
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .leftJoin(waGroups, eq(waGroups.id, conversations.groupId))
    .leftJoin(departments, eq(departments.id, conversations.departmentId))
    .leftJoin(owners, eq(owners.id, conversations.ownerUserId));
}

type Row = Awaited<ReturnType<ReturnType<typeof conversationSelect>['execute']>>[number];

const toItem = (r: Row): ConversationItem => ({
  id: r.id,
  workspace: { id: r.workspaceId, name: r.workspaceName },
  number: { id: r.numberId, label: r.numberLabel },
  contact: r.contactId
    ? {
        id: r.contactId,
        name: r.contactName,
        customerName: customerName({
          name: r.contactName,
          savedName: r.contactSavedName,
          pushName: r.contactPushName,
        }),
        phone: r.contactPhone,
        photo: photoVersion({ photoKey: r.photoKey, photoCheckedAt: r.photoCheckedAt }),
      }
    : null,
  group: r.groupId
    ? {
        id: r.groupId,
        subject: r.groupSubject,
        size: r.groupSize,
        leftAt: r.groupLeftAt?.toISOString() ?? null,
        announce: r.groupAnnounce ?? false,
        selfAdmin: r.groupSelfAdmin ?? false,
      }
    : null,
  status: r.status,
  owner: {
    type: r.ownerType,
    id: r.ownerUserId,
    name: r.ownerType === 'bot' ? 'Bot' : r.ownerName,
  },
  lastMessageAt: r.lastMessageAt.toISOString(),
  preview: r.preview,
  unreadCount: r.unreadCount,
  department:
    r.departmentId && r.departmentName ? { id: r.departmentId, name: r.departmentName } : null,
});

export const PAGE = 50;

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  if (!at || !id || !/^[0-9a-f-]{36}$/i.test(id) || Number.isNaN(Date.parse(at))) return null;
  return { at: new Date(at), id };
}

/** The inbox list (criteria 12, 29): newest first, ties by id, 50 per page. */
export async function listConversations(
  tx: Tx,
  input: {
    /** `any`: every status, for a search (125-inbox-search criterion 2). */
    view: InboxView | 'any';
    userId: string;
    /** Only whom this keeps: a condition over `contacts` and `waGroups`. */
    who?: SQL | undefined;
    /** `PAGE` when absent. */
    limit?: number;
    workspaceId?: string;
    /** A department's id, `mine` (departments the person is in) or `none` (58-inbox-queues criterion 7). */
    department?: string;
    /** Only contacts with this tag; a group has none (61-crm-tools criterion 12). */
    tagId?: string;
    cursor?: string;
  },
): Promise<{ items: ConversationItem[]; nextCursor: string | null }> {
  const conds = [];
  if (input.view === 'mine') {
    conds.push(
      eq(conversations.status, 'open'),
      eq(conversations.ownerType, 'user'),
      eq(conversations.ownerUserId, input.userId),
    );
  } else if (input.view === 'waiting') conds.push(eq(conversations.status, 'waiting'));
  else if (input.view === 'resolved') conds.push(eq(conversations.status, 'resolved'));
  // Every group conversation, of any status (24-wa-groups criterion 22).
  else if (input.view === 'groups') conds.push(isNotNull(conversations.groupId));
  else if (input.view === 'all') conds.push(inArray(conversations.status, ['waiting', 'open']));
  if (input.who) conds.push(input.who);
  const size = input.limit ?? PAGE;
  if (input.workspaceId) conds.push(eq(conversations.workspaceId, input.workspaceId));
  if (input.department === 'none') conds.push(isNull(conversations.departmentId));
  else if (input.department === 'mine') {
    conds.push(
      inArray(
        conversations.departmentId,
        tx
          .select({ id: departmentMembers.departmentId })
          .from(departmentMembers)
          .where(eq(departmentMembers.userId, input.userId)),
      ),
    );
  } else if (input.department) conds.push(eq(conversations.departmentId, input.department));
  if (input.tagId) {
    conds.push(
      inArray(
        conversations.contactId,
        tx
          .select({ id: contactTags.contactId })
          .from(contactTags)
          .where(eq(contactTags.tagId, input.tagId)),
      ),
    );
  }
  if (input.cursor) {
    const c = decodeCursor(input.cursor);
    if (!c) throw new InboxError(400, 'invalid_request');
    conds.push(
      or(
        lt(conversations.lastMessageAt, c.at),
        and(eq(conversations.lastMessageAt, c.at), lt(conversations.id, c.id)),
      ),
    );
  }
  const rows = await conversationSelect(tx)
    .where(and(isKept, ...conds))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(size + 1);
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  return {
    items: page.map(toItem),
    nextCursor: rows.length > size && last ? encodeCursor(last.lastMessageAt, last.id) : null,
  };
}

/** Conversations by id, for who found them otherwise; an id nobody may see is left out. */
export async function conversationsById(
  tx: Tx,
  ids: readonly string[],
): Promise<Map<string, ConversationItem>> {
  if (!ids.length) return new Map();
  const rows = await conversationSelect(tx).where(and(inArray(conversations.id, [...ids]), isKept));
  return new Map(rows.map((r) => [r.id, toItem(r)]));
}

export async function getConversation(
  tx: Tx,
  id: string,
  actor: Actor,
): Promise<ConversationItem & { canAct: CanAct; bot: ConversationBot }> {
  const [row] = await conversationSelect(tx).where(and(eq(conversations.id, id), isKept));
  if (!row) throw new InboxError(404, 'not_found', await movedTo(tx, 'conversation', id));
  return {
    ...toItem(row),
    canAct: canAct(row, actor.id, roleOf(actor, row.workspaceId)),
    bot: await conversationBot(tx, id),
  };
}

export interface TimelineItem {
  id: string;
  direction: 'in' | 'out' | 'internal';
  /** `flow`: the flow of an AI agent's note (34-ai-extra-tools criterion 5), else null. */
  author: { type: string; id: string | null; name: string | null; flow: string | null };
  kind: string;
  text: string | null;
  caption: string | null;
  media: MediaView | null;
  /** The id the panel posted it with, so its composer knows what arrived (59-inbox-media-v2 15). */
  clientMessageId: string | null;
  /** 27-audio-transcription criterion 5: the transcript of an audio, null when none or deleted. */
  transcript: TranscriptView | null;
  /** Criterion 23: "Transcribe" or "Try again" may be offered. */
  canTranscribe: boolean;
  location: { latitude: number; longitude: number } | null;
  /** 62-special-messages: a menu, poll (with its votes), event, contact card or phone-only notice. */
  special: SpecialView | null;
  quoted: { id: string; text: string | null } | null;
  /** 14-forwarded: WhatsApp marked it forwarded; `many` from a score of 5 ("many times"). */
  forwarded: { many: boolean } | null;
  status: MessageStatus | null;
  failureReason: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  reactions: { emoji: string; count: number }[];
  event: Record<string, unknown> | null;
  /** Group only: who wrote an incoming message, named by criterion 6. */
  sender: { jid: string; name: string } | null;
  /** Group only: mentioned JIDs with their names, to render `@<user>` as a chip (criterion 16). */
  mentions: { jid: string; user: string; name: string }[];
  /** Group only: the message mentions the business, everyone, or replies to it. */
  callsBusiness: boolean;
  /** 57-inbox-replies criterion 14: the customer reads the author's signature above it. */
  signed: boolean;
  /** 67-automatic-replies: a greeting or away message of the WhatsApp Business app. */
  automatic: boolean;
  /** 78-store-messages: who asked for it in the store's panel; null for everything else. */
  storeBy: string | null;
  /** 43-bot-typing criterion 14: a planned bot message's typing and send times, while planned. */
  botSay: { typingAt: string; dueAt: string } | null;
  createdAt: string;
}

/** Sender, mentions and highlight of a group message (24-wa-groups criteria 6, 16). */
function groupView(
  book: NameBook | null,
  direction: string,
  p: {
    sender?: { jid: string; altJid?: string; name?: string };
    mentions?: string[];
    mentionsMe?: boolean;
    mentionAll?: boolean;
    repliesToMe?: boolean;
  },
): Pick<TimelineItem, 'sender' | 'mentions' | 'callsBusiness'> {
  if (!book) return { sender: null, mentions: [], callsBusiness: false };
  return {
    sender:
      direction === 'in' && p.sender ? { jid: p.sender.jid, name: book.nameOf(p.sender) } : null,
    mentions: (p.mentions ?? []).map((jid) => ({
      jid,
      user: jidUser(jid),
      name: book.nameOf({ jid }),
    })),
    callsBusiness: direction === 'in' && !!(p.mentionsMe || p.mentionAll || p.repliesToMe),
  };
}

/** Messages shown on each side of the one a search found (125-inbox-search criterion 15). */
export const AROUND = 25;

/** Which part of the timeline: the newest page, or what is before, after or around a message. */
export type TimelinePart = { before: string } | { after: string } | { around: string };

/** The timeline (criteria 15, 21): 50 per page, oldest first; deleted text is never returned. */
export async function listMessages(
  tx: Tx,
  conversationId: string,
  part?: TimelinePart,
  /** Who may see the calls a flow made to other systems (51-http-integrations criterion 18). */
  isAdminOf: (workspaceId: string) => boolean = () => false,
): Promise<{ items: TimelineItem[]; hasMore: boolean; hasNewer: boolean }> {
  const [c] = await tx
    .select({
      id: conversations.id,
      groupId: conversations.groupId,
      workspaceId: conversations.workspaceId,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .where(and(eq(conversations.id, conversationId), isKept));
  // the chat asks for this and the conversation at once: either answer must lead on (60 F1)
  if (!c) throw new InboxError(404, 'not_found', await movedTo(tx, 'conversation', conversationId));
  const transcribing = await transcriptionEnabled(tx, c.workspaceId);
  const conds = [eq(messages.conversationId, conversationId)];
  if (!isAdminOf(c.workspaceId)) {
    conds.push(sql`${messages.payload}->>'event' is distinct from 'bot_http'`);
  }
  // compared in the database: a Date has no microseconds, and would skip or repeat a message
  const side = (id: string, which: 'before' | 'after' | 'from') => {
    const at = sql`(select a.created_at, a.id from messages a where a.id = ${id})`;
    const mine = sql`(${messages.createdAt}, ${messages.id})`;
    if (which === 'before') return sql`${mine} < ${at}`;
    return which === 'after' ? sql`${mine} > ${at}` : sql`${mine} >= ${at}`;
  };
  const anchor = part && Object.values(part)[0];
  if (anchor) {
    const [b] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, anchor), eq(messages.conversationId, conversationId)));
    if (!b) throw new InboxError(400, 'invalid_request');
  }
  const authors = alias(users, 'authors');
  const read = (where: SQL | undefined, order: 'older' | 'newer', limit: number) =>
    tx
      .select({ m: messages, authorName: authors.name })
      .from(messages)
      .leftJoin(authors, eq(authors.id, messages.authorUserId))
      .where(and(...conds, where))
      .orderBy(
        ...(order === 'older'
          ? [desc(messages.createdAt), desc(messages.id)]
          : [asc(messages.createdAt), asc(messages.id)]),
      )
      .limit(limit + 1);
  let page: Awaited<ReturnType<typeof read>>;
  let hasMore = false;
  let hasNewer = false;
  if (part && 'around' in part) {
    const older = await read(side(part.around, 'before'), 'older', AROUND);
    const newer = await read(side(part.around, 'from'), 'newer', AROUND + 1);
    hasMore = older.length > AROUND;
    hasNewer = newer.length > AROUND + 1;
    page = [...older.slice(0, AROUND).reverse(), ...newer.slice(0, AROUND + 1)];
  } else if (part && 'after' in part) {
    const newer = await read(side(part.after, 'after'), 'newer', PAGE);
    hasMore = true;
    hasNewer = newer.length > PAGE;
    page = newer.slice(0, PAGE);
  } else {
    const rows = await read(part ? side(part.before, 'before') : undefined, 'older', PAGE);
    hasMore = rows.length > PAGE;
    hasNewer = !!part;
    page = rows.slice(0, PAGE).reverse();
  }
  const quotedIds = [
    ...new Set(
      page
        .map((r) => (r.m.payload as { quotedId?: string }).quotedId)
        .filter((q): q is string => !!q),
    ),
  ];
  const quotedRows = quotedIds.length
    ? await tx
        .select({
          waMessageId: messages.waMessageId,
          id: messages.id,
          kind: messages.kind,
          text: messages.text,
          payload: messages.payload,
          deletedAt: messages.deletedAt,
        })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            inArray(messages.waMessageId, quotedIds),
          ),
        )
    : [];
  const quotedBy = new Map(quotedRows.map((q) => [q.waMessageId, q]));
  type GroupPayload = {
    sender?: { jid: string; altJid?: string; name?: string };
    mentions?: string[];
    mentionsMe?: boolean;
    mentionAll?: boolean;
    repliesToMe?: boolean;
  };
  const book = c.groupId
    ? await nameBook(
        tx,
        c.groupId,
        page.flatMap((r) => {
          const p = r.m.payload as GroupPayload;
          return [...(p.sender ? [p.sender] : []), ...(p.mentions ?? []).map((jid) => ({ jid }))];
        }),
      )
    : null;
  const items = page.map(({ m, authorName }): TimelineItem => {
    const p = m.payload as {
      caption?: string;
      media?: Record<string, unknown>;
      location?: { latitude: number; longitude: number };
      quotedId?: string;
      quoted?: { text?: string };
      forwarded?: { score?: number };
      reactions?: Record<string, string>;
      event?: string;
      /** 16-ai-step criterion 24: the AI agent that wrote a bot message */
      aiAgentName?: string;
      /** 57-inbox-replies: the signature the customer reads above the text */
      signature?: string;
      /** 34-ai-extra-tools criterion 5: an AI agent's note, signed when it was written */
      aiNote?: boolean;
      flowName?: string;
      botSay?: { typingAt?: string; dueAt?: string; queued?: true };
      /** 78-store-messages: who asked for it in the store's panel */
      store?: { by?: string };
    };
    const aiNote = m.authorType === 'bot' && m.kind === 'note' && p.aiNote === true;
    const counts = new Map<string, number>();
    for (const emoji of Object.values(p.reactions ?? {})) {
      counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
    }
    const q = p.quotedId ? quotedBy.get(p.quotedId) : undefined;
    const deleted = !!m.deletedAt;
    return {
      id: m.id,
      direction: m.direction,
      author: {
        type: m.authorType,
        id: m.authorUserId,
        name: m.authorType === 'bot' && p.aiAgentName ? p.aiAgentName : authorName,
        flow: aiNote && typeof p.flowName === 'string' && p.flowName ? p.flowName : null,
      },
      kind: m.kind,
      text: deleted ? null : m.text,
      caption: deleted ? null : (p.caption ?? null),
      media: mediaView(m.id, m.kind, p.media, deleted, m.waMessageId),
      clientMessageId: m.direction === 'out' ? m.clientMessageId : null,
      transcript: transcriptView(m.kind, m.payload, deleted),
      botSay:
        m.status === 'pending' && p.botSay?.typingAt && p.botSay.dueAt && !p.botSay.queued
          ? { typingAt: p.botSay.typingAt, dueAt: p.botSay.dueAt }
          : null,
      canTranscribe: transcribing && canTranscribe(m.kind, m.payload, deleted),
      location: p.location ?? null,
      special: specialView(m.payload, deleted),
      quoted: p.quotedId
        ? {
            id: q?.id ?? p.quotedId,
            text: q
              ? q.deletedAt
                ? null
                : q.kind === 'text'
                  ? q.text
                  : previewOf({ kind: q.kind, text: q.text, ...(q.payload as object) })
              : (p.quoted?.text ?? null),
          }
        : null,
      forwarded: p.forwarded ? { many: (p.forwarded.score ?? 1) >= FORWARDED_MANY_SCORE } : null,
      signed: m.direction === 'out' && typeof p.signature === 'string',
      automatic: isAutomatic(m.payload),
      storeBy: p.store?.by ?? null,
      status: m.status,
      failureReason: m.failureReason,
      editedAt: m.editedAt?.toISOString() ?? null,
      deletedAt: m.deletedAt?.toISOString() ?? null,
      reactions: [...counts].map(([emoji, count]) => ({ emoji, count })),
      event: m.kind === 'event' ? (m.payload as Record<string, unknown>) : null,
      ...groupView(book, m.direction, m.payload as GroupPayload),
      createdAt: m.createdAt.toISOString(),
    };
  });
  return { items, hasMore, hasNewer };
}

// ---------------------------------------------------------------------------------------------
// Api: numbers in the panel (criteria 32-35).

export async function listNumbers(tx: Tx) {
  return tx
    .select({ n: waNumbers, workspaceName: workspaces.name })
    .from(waNumbers)
    .innerJoin(workspaces, eq(workspaces.id, waNumbers.workspaceId))
    .where(isKept)
    .orderBy(asc(workspaces.name), asc(waNumbers.label), asc(waNumbers.id));
}

export async function addNumber(tx: Tx, workspaceId: string, label: string) {
  const [row] = await tx.insert(waNumbers).values({ workspaceId, label }).returning();
  if (!row) throw new Error('number not stored');
  return row;
}

export async function setNumberDesiredState(tx: Tx, id: string, state: 'running' | 'stopped') {
  const [row] = await tx
    .update(waNumbers)
    .set({
      desiredState: state,
      desiredVersion: sql`${waNumbers.desiredVersion} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(waNumbers.id, id), isKept))
    .returning();
  if (!row) throw new InboxError(404, 'not_found');
  return row;
}

export async function getNumber(tx: Tx, id: string) {
  const [row] = await tx
    .select()
    .from(waNumbers)
    .where(and(eq(waNumbers.id, id), isKept));
  if (!row) throw new InboxError(404, 'not_found');
  return row;
}
