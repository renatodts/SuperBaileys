import { createHash, randomUUID } from 'node:crypto';
import type {
  MessageEvent,
  MessageRequest,
  MessageState,
  StoreRequest,
} from '@superbaileys/store/contract';
import { and, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { NIL_UUID } from './groups.js';
import { type Changed, InboxError, lockInboxConversation, previewOf } from './inbox.js';
import { jidDigits, phoneKey } from './phone.js';
import { contacts, conversations, messages, storeMessages, stores, waNumbers } from './schema.js';
import { type FoundAccount, holderOf, saveFound } from './start-conversation.js';
import type { StoreToReceive } from './store-orders.js';
import {
  failMessage,
  LEASE_MS,
  later,
  MESSAGES,
  type SaleFailure,
  unsettled,
} from './store-outbox.js';
import {
  contactById,
  contactByPhone,
  createBuyer,
  lockContacts,
  storePhone,
} from './store-people.js';
import type { StoreToRead } from './stores.js';

// A WhatsApp message the store's panel asked for (78-store-messages, AD-098). Each comes from somebody's
// click: one `requestId` is one message, and none is tried again by itself. The trigger
// `messages_store_status` writes what became of it. Locks, in this order: the store (shared), the contacts
// of the company, the conversation, the contact. Nothing here logs; the text may open a purchase.

/** From the click: after it nobody expects the message any more (criterion 5). */
export const MESSAGE_LIFE_MS = 10 * 60_000;

type Contact = typeof contacts.$inferSelect;
type StoreRow = typeof stores.$inferSelect;

/** The message as it is now. `version` is the one an answer tells. */
export interface StoreMessage extends MessageState {
  id: string;
  version: number;
  contactId: string | null;
  changed: Changed | null;
  conversationUrl: string | null;
}

/** What the gateway of the number is asked to send. */
export interface StoreMessageSend {
  numberId: string;
  agencyId: string;
  companyId: string;
  to: string;
  text: string;
  clientMessageId: string;
  expiresAt: Date;
}

export type RequestedMessage =
  /** `send` is null when it left already, or its time is over. */
  | {
      kind: 'done';
      known: boolean;
      createdContact: boolean;
      message: StoreMessage;
      send: StoreMessageSend | null;
    }
  /** Ask WhatsApp for this phone, then call again with the answer. Nothing was written. */
  | { kind: 'ask'; numberId: string; phone: string };

export interface RequestOptions {
  /** The company's store is one where nothing is real (criterion 6). */
  test: boolean;
  /** By `Date.now()`: no lock is waited for, and nothing is written, after it. */
  until: number;
  /** What WhatsApp said of the phone an `ask` named. */
  answer?: { numberId: string; phone: string; found: FoundAccount } | undefined;
  now?: Date | undefined;
}

/** One deadline for every lock: each gets what is left of it. */
async function patience(tx: Tx, until: number): Promise<void> {
  const left = Math.ceil(until - Date.now());
  if (left <= 0) throw new InboxError(503, 'busy');
  await tx.execute(sql`select set_config('lock_timeout', ${`${left}ms`}, true)`);
}

const refused = (code: string, field?: string) =>
  new InboxError(422, code, field ? { field } : undefined);

/** Writes the message of a request, or finds the one it already made (criteria 1-6). */
export async function requestMessage(
  tx: Tx,
  seen: StoreToReceive,
  r: StoreRequest,
  o: RequestOptions,
): Promise<RequestedMessage> {
  const now = o.now ?? new Date();
  await patience(tx, o.until);
  const [s] = await tx.select().from(stores).where(eq(stores.id, seen.id)).for('share');
  if (!s?.active || s.revision !== seen.revision) throw new InboxError(503, 'store_changed');
  const before = await knownMessage(tx, s, r.data.requestId, now, o.test);
  if (before) return before;
  const expiresAt = new Date(Math.min(r.askedAt.getTime(), now.getTime()) + MESSAGE_LIFE_MS);
  if (expiresAt <= now) throw refused('expired');
  await patience(tx, o.until);
  await lockContacts(tx, s.companyId);
  // the same request at the same time: the other one was faster
  const meanwhile = await knownMessage(tx, s, r.data.requestId, now, o.test);
  if (meanwhile) return meanwhile;

  const who = await receiverOf(tx, s, r.data);
  let { contact } = who;
  let way = await wayTo(tx, s, contact);
  if (o.test)
    assertListed(s, contact?.jid ? jidDigits(contact.jid) : contact?.lid ? null : who.phone);
  let number = await connected(tx, way.numberId);
  let createdContact = false;
  if (!contact?.jid && !contact?.lid) {
    const { answer } = o;
    if (!answer) return { kind: 'ask', numberId: number.id, phone: who.phone };
    if (answer.phone !== who.phone) throw new InboxError(503, 'busy');
    const { jid, lid } = answer.found;
    if (!jid) throw refused('not_on_whatsapp', 'data.contact.whatsapp');
    if (o.test) assertListed(s, jidDigits(jid));
    const ids = contact ?? ({ id: NIL_UUID, companyId: s.companyId } as Contact);
    const holder = await holderOf(tx, ids, jid, lid);
    if (holder) {
      // that account is somebody we already talk to, under another phone
      contact = await contactOf(tx, holder);
      way = await wayTo(tx, s, contact);
      number = await connected(tx, way.numberId);
      if (o.test) assertListed(s, jidDigits(contact.jid));
    } else {
      if (!contact) {
        const { name } = r.data.contact;
        const made = await createBuyer(tx, s, { name, phone: who.phone, email: null });
        contact = await contactOf(tx, made);
        createdContact = true;
      } else if (!contact.phone) {
        await tx.update(contacts).set({ phone: who.phone }).where(eq(contacts.id, contact.id));
        contact = { ...contact, phone: who.phone };
      }
      await saveFound(tx, contact, who.phone, answer.found);
      contact = { ...contact, jid, lid };
    }
  }
  const to = contact.jid ?? contact.lid;
  if (!to) throw refused('no_whatsapp', 'data.contact.whatsapp');

  const of = { agencyId: s.agencyId, companyId: s.companyId };
  const conversationId = way.conversationId ?? (await closedConversation(tx, contact, number));
  await patience(tx, o.until);
  await lockInboxConversation(tx, conversationId);
  await patience(tx, o.until);
  if (!contact.name && r.data.contact.name) {
    await tx
      .update(contacts)
      .set({ name: r.data.contact.name, updatedAt: now })
      .where(and(eq(contacts.id, contact.id), isNull(contacts.name)));
  }
  const clientMessageId = randomUUID();
  const { text } = r.data;
  const [m] = await tx
    .insert(messages)
    .values({
      ...of,
      conversationId,
      waNumberId: number.id,
      clientMessageId,
      direction: 'out',
      authorType: 'system',
      kind: 'text',
      text,
      payload: { store: { by: r.data.requestedBy } },
      status: 'pending',
      createdAt: now,
    })
    .returning({ id: messages.id });
  if (!m) throw new Error('store message not stored');
  // the owner, the status, the unread count and the bot stay as they are (criterion 3)
  await tx
    .update(conversations)
    .set({
      lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${now.toISOString()}::timestamptz)`,
      lastMessagePreview: previewOf({ kind: 'text', text }),
    })
    .where(eq(conversations.id, conversationId));
  const { requestId, purpose, saleId, orderNumber, requestedBy, requestedById } = r.data;
  await tx.insert(storeMessages).values({
    ...of,
    storeId: s.id,
    requestId,
    chatMessageId: m.id,
    purpose,
    saleId,
    orderNumber,
    requestedBy,
    requestedById,
    linkHashes: linkHashes(text),
    expiresAt,
  });
  const written = await knownMessage(tx, s, requestId, now, o.test);
  if (!written) throw new Error('store message vanished');
  return { ...written, known: false, createdContact };
}

/** The message a request made, with its send while it may still leave (criterion 2). */
async function knownMessage(tx: Tx, s: StoreRow, requestId: string, now: Date, test: boolean) {
  const [row] = await tx
    .select({ t: storeMessages, m: messages, c: contacts })
    .from(storeMessages)
    .leftJoin(messages, eq(messages.id, storeMessages.chatMessageId))
    .leftJoin(conversations, eq(conversations.id, messages.conversationId))
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(eq(storeMessages.storeId, s.id), eq(storeMessages.requestId, requestId)));
  if (!row) return null;
  const { t, m, c } = row;
  const to = c?.jid ?? c?.lid;
  // the contact or the list may have changed since it was written (criterion 6)
  const allowed = !test || isListed(s, jidDigits(c?.jid));
  const waits = m?.status === 'pending' && t.expiresAt > now && to && allowed;
  return {
    kind: 'done' as const,
    known: true,
    createdContact: false,
    message: toMessage(t, m?.conversationId ?? null, c?.id ?? null, s.panelHeard),
    send: waits
      ? {
          numberId: m.waNumberId,
          agencyId: m.agencyId,
          companyId: m.companyId,
          to: to as string,
          text: m.text as string,
          clientMessageId: m.clientMessageId as string,
          expiresAt: t.expiresAt,
        }
      : null,
  };
}

const toMessage = (
  t: typeof storeMessages.$inferSelect,
  conversationId: string | null,
  contactId: string | null,
  panel: string | null,
): StoreMessage => ({
  id: t.id,
  version: t.version,
  status: t.status as MessageState['status'],
  error: t.error as MessageState['error'],
  contactId,
  changed: conversationId ? { agencyId: t.agencyId, companyId: t.companyId, conversationId } : null,
  conversationUrl: panel && contactId ? `${panel}/c/${contactId}` : null,
});

/** What the answer waits for (criterion 1). */
export async function storeMessageState(
  tx: Tx,
  id: string,
): Promise<(MessageState & { version: number }) | null> {
  const [t] = await tx
    .select({
      status: storeMessages.status,
      error: storeMessages.error,
      version: storeMessages.version,
    })
    .from(storeMessages)
    .where(eq(storeMessages.id, id));
  return (t as (MessageState & { version: number }) | undefined) ?? null;
}

/** The answer of the request says this version, so nobody has to tell it again (criterion 8). */
export async function answeredMessage(tx: Tx, id: string, version: number): Promise<void> {
  await tx
    .update(storeMessages)
    .set({ settledVersion: version })
    .where(and(eq(storeMessages.id, id), eq(storeMessages.version, version)));
}

/** Messages of every tenant whose send was lost; the trigger writes their end (criterion 4). */
export async function expireStoreMessages(db: Db): Promise<Changed[]> {
  const rows = await db.execute<{
    agency_id: string;
    company_id: string;
    conversation_id: string;
  }>(sql`select agency_id, company_id, conversation_id from expire_store_messages()`);
  return [...rows].map((r) => ({
    agencyId: r.agency_id,
    companyId: r.company_id,
    conversationId: r.conversation_id,
  }));
}

// ------------------------------------------------------------------ who, and from which number

const contactOf = async (tx: Tx, id: string): Promise<Contact> => {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id));
  if (!c) throw new InboxError(503, 'busy');
  return c;
};

/** The contact, or null for a new one; `phone` is where it goes while it has no id of WhatsApp. */
async function receiverOf(
  tx: Tx,
  s: StoreRow,
  data: MessageRequest,
): Promise<{ contact: Contact | null; phone: string }> {
  const named = await contactById(tx, s.companyId, data.contact.id);
  const contact = named ? await contactOf(tx, named) : null;
  // the number of our contact wins over the one that came
  if (contact && (contact.jid || contact.lid || contact.phone)) {
    return { contact, phone: contact.phone ?? '' };
  }
  const phone = storePhone(data.contact.whatsapp);
  if (!phone) throw refused('no_whatsapp', 'data.contact.whatsapp');
  const other = await contactByPhone(tx, s.companyId, phone);
  if (!other) return { contact, phone };
  const found = await contactOf(tx, other);
  return { contact: found, phone: found.phone ?? phone };
}

/** The number of the latest conversation; without one, the default of the store page (criterion 3). */
async function wayTo(tx: Tx, s: StoreRow, c: Contact | null) {
  const [last] = c
    ? await tx
        .select({ id: conversations.id, numberId: conversations.waNumberId })
        .from(conversations)
        .where(and(eq(conversations.contactId, c.id), isNull(conversations.groupId)))
        .orderBy(sql`${conversations.lastMessageAt} desc nulls last`, desc(conversations.id))
        .limit(1)
    : [];
  return { conversationId: last?.id ?? null, numberId: last?.numberId ?? s.defaultNumberId };
}

/** No other number is used when this one cannot send (criterion 4). */
async function connected(tx: Tx, id: string | null) {
  const [n] = id ? await tx.select().from(waNumbers).where(eq(waNumbers.id, id)) : [];
  if (n?.desiredState !== 'running' || n.status !== 'connected') {
    throw new InboxError(503, 'whatsapp_disconnected');
  }
  return n;
}

/** Null digits are of an account whose number nobody knows: it cannot be in a list (criterion 6). */
const isListed = (s: StoreRow, digits: string | null) =>
  !!digits && s.testNumbers.some((n) => phoneKey(n) === phoneKey(digits));
function assertListed(s: StoreRow, digits: string | null): void {
  if (!isListed(s, digits)) {
    throw refused('test_number_only', 'data.contact.whatsapp');
  }
}

/** A new conversation nobody has to answer: the customer's reply opens it (criterion 3). */
async function closedConversation(
  tx: Tx,
  c: Contact,
  n: typeof waNumbers.$inferSelect,
): Promise<string> {
  await tx
    .insert(conversations)
    .values({
      agencyId: c.agencyId,
      companyId: c.companyId,
      waNumberId: n.id,
      contactId: c.id,
      status: 'resolved',
      ownerType: 'none',
      resolvedAt: sql`now()`,
      queueId: n.queueId,
    })
    .onConflictDoNothing();
  const [row] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.waNumberId, n.id), eq(conversations.contactId, c.id)));
  if (!row) throw new Error('conversation vanished during a store message');
  return row.id;
}

// ------------------------------------------------------------------ links no model reads (criterion 9)

/** An address with something after its host; a bare site opens nothing of anybody. */
const URLS =
  /(?:https?:\/\/[^\s<>"'`/?#]{1,253}|[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8}(?::\d{1,5})?)[/?#][^\s<>"'`]+/gi;
/** What a sentence puts right after an address, with or without a space. */
const TAIL = /[.,;:!?()[\]{}*_~|]/g;
const SCHEME = /^https?:\/\//i;
const opensSomething = (url: string) => /^[^/?#]+[/?#]./.test(url.replace(SCHEME, ''));

/** The addresses of a text, each with the shorter ones it may be when the text goes on right after it. */
export function addressesOf(text: string): string[] {
  // one address may be glued to another, or have it inside
  const found = (text.match(URLS) ?? []).flatMap((url) => [
    url,
    ...[...url.matchAll(/https?:\/\//gi)]
      .slice(0, 20)
      .flatMap((m) => (m.index ? url.slice(m.index) : [])),
  ]);
  const all = found.flatMap((url) => [
    url,
    ...[...url.matchAll(TAIL)].slice(-100).map((m) => url.slice(0, m.index)),
  ]);
  return [...new Set(all.filter(opensSomething))];
}

/** The same for every way people write one address: with or without `https://`, in capitals. */
export const hashOfLink = (link: string) =>
  createHash('sha256')
    .update(link.replace(SCHEME, '').replace(/^[^/]*/, (host) => host.toLowerCase()))
    .digest('hex');

const linkHashes = (text: string) => [...new Set(addressesOf(text).map(hashOfLink))].slice(0, 500);

// ------------------------------------------------------------------ telling the store (criterion 8)

/** One version of what became of a message, taken to be sent. */
export interface MessageTicket {
  id: string;
  version: number;
  messageId: string;
  event: MessageEvent;
}

/** The next result the store has not heard, for one attempt; null when nothing is due. */
export async function claimStoreMessage(tx: Tx, store: StoreToRead): Promise<MessageTicket | null> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(
      and(eq(stores.id, store.id), eq(stores.revision, store.revision), eq(stores.active, true)),
    )
    .for('share');
  if (!s?.tellMessagesSince) return null;
  const [t] = await tx
    .select()
    .from(storeMessages)
    .where(
      and(
        eq(storeMessages.storeId, s.id),
        unsettled(storeMessages),
        lte(storeMessages.nextAt, sql`clock_timestamp()`),
        sql`${storeMessages.startedAt} >= (
          select greatest(x.site_since, x.tell_messages_since) from stores x where x.id = ${s.id})`,
      ),
    )
    .orderBy(sql`${storeMessages.triedAt} asc nulls first`, asc(storeMessages.nextAt))
    .limit(1)
    .for('update', { skipLocked: true });
  if (!t) return null;
  await tx
    .update(storeMessages)
    .set({ triedAt: sql`clock_timestamp()`, nextAt: later(LEASE_MS) })
    .where(eq(storeMessages.id, t.id));
  const error = t.error as MessageState['error'];
  return {
    id: t.id,
    version: t.version,
    messageId: t.messageId,
    event: {
      type: 'message.changed',
      data: {
        requestId: t.requestId,
        status: t.status === 'sent' ? 'sent' : 'failed',
        ...(error ? { error } : {}),
      },
    },
  };
}

/** The store took it; a version that came meanwhile still has to go. */
export async function settleStoreMessage(tx: Tx, t: MessageTicket): Promise<void> {
  await tx
    .update(storeMessages)
    .set({ settledVersion: t.version, attempts: 0, failingSince: null, code: null, field: null })
    .where(and(eq(storeMessages.id, t.id), eq(storeMessages.version, t.version)));
}

export const failStoreMessage = (tx: Tx, t: MessageTicket, f: SaleFailure): Promise<void> =>
  failMessage(tx, MESSAGES, t, f);
