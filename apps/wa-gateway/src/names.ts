import { cleanText, WA_CONTACT_NAME_MAX, type WaContactName } from '@superbaileys/shared';
import type { Contact, WAMessage } from 'baileys';
import type { HistoryChat } from './history.js';
import { bareJid, type SelfIds } from './normalize.js';

/**
 * The names WhatsApp sends apart from messages (68-contact-names, AD-087): the chats and own names
 * of a history set, and the phone's address book (`contacts.upsert`).
 */

const PERSON = /^\d+@(s\.whatsapp\.net|lid)$/;
const personId = (jid: string | null | undefined) => {
  const id = bareJid(jid);
  return id && PERSON.test(id) ? id : undefined;
};
const isLid = (id: string) => id.endsWith('@lid');

/** A name has a letter or an emoji: WhatsApp also sends the phone, or dots, where a name goes. */
function nameIn(v: string | undefined): string | undefined {
  const name = cleanText(v, WA_CONTACT_NAME_MAX);
  return /\p{L}|\p{Extended_Pictographic}/u.test(name) ? name : undefined;
}

/** The LIDs of a set whose phone may be only in Baileys' store. */
export function lidsToResolve(
  messages: WAMessage[],
  chats: HistoryChat[],
  contacts: Contact[],
): string[] {
  const ids = [
    ...messages.map((m) => m.key?.remoteJid),
    ...chats.map((c) => c.id),
    ...contacts.flatMap((c) => [c.id, c.lid]),
  ].map(personId);
  return [...new Set(ids.filter((id): id is string => !!id && isLid(id)))];
}

/**
 * One entry per person with something to say (criterion 1): a name, or the pair of their two ids.
 * Never a group, nor the number itself. An id given as the other form of two people is nobody's.
 */
export function namesOf(
  contacts: Contact[],
  phones: Map<string, string>,
  self?: SelfIds,
): WaContactName[] {
  const mine = new Set([personId(self?.jid), personId(self?.lid)]);
  const out = new Map<string, WaContactName>();
  for (const c of contacts) {
    const waId = personId(c.id);
    if (!waId || mine.has(waId)) continue;
    const other = isLid(waId) ? (personId(c.phoneNumber) ?? phones.get(waId)) : personId(c.lid);
    const altId = other && isLid(other) !== isLid(waId) && !mine.has(other) ? other : undefined;
    // Baileys puts the username where a chat has no name: neither saved nor a name to call them
    const saved = c.name === c.username ? undefined : nameIn(c.name);
    const push = nameIn(c.notify) ?? nameIn(c.verifiedName);
    out.set(waId, {
      ...out.get(waId),
      waId,
      ...(altId ? { altId } : {}),
      ...(saved ? { saved } : {}),
      ...(push ? { push } : {}),
    });
  }
  const claims = new Map<string, number>();
  for (const e of out.values()) {
    if (e.altId) claims.set(e.altId, (claims.get(e.altId) ?? 0) + 1);
  }
  return [...out.values()]
    .map(({ altId, ...e }) => (altId && claims.get(altId) === 1 ? { ...e, altId } : e))
    .filter((e): e is WaContactName => !!(e.saved || e.push || ('altId' in e && e.altId)));
}
