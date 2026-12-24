import { and, asc, eq, inArray, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { type GroupBotSettings, groupBotSettings } from './group-bots.js';
import type { Changed, InboxTenant } from './inbox.js';
import { InboxError } from './inbox.js';
import { canFetchMedia } from './media.js';
import { contactsByWaIds } from './merged.js';
import { erasedUntil, type PersonKeys } from './person-keys.js';
import {
  contacts,
  conversations,
  messages,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from './schema.js';
import { withTenant } from './tenant.js';
import { isKept } from './wa.js';

// WhatsApp groups (24-wa-groups, AD-043). A group is a conversation counterpart of its own,
// never a CRM contact: its participants live in `wa_group_participants`, and nothing here ever
// inserts or updates a `contacts` row (criteria 4, 35).

export type Group = typeof waGroups.$inferSelect;
export type GroupAdmin = 'member' | 'admin' | 'superadmin';

const tenantCtx = (t: InboxTenant) => ({ workspaceIds: [t.workspaceId] });

/** The group row of `(number, jid)`, created with an unknown subject when new (criterion 4). */
export async function ensureGroup(
  tx: Tx,
  t: InboxTenant & { numberId: string },
  jid: string,
): Promise<Group> {
  await tx
    .insert(waGroups)
    .values({ workspaceId: t.workspaceId, waNumberId: t.numberId, jid })
    .onConflictDoNothing();
  const [g] = await tx
    .select()
    .from(waGroups)
    .where(and(eq(waGroups.waNumberId, t.numberId), eq(waGroups.jid, jid)));
  if (!g) throw new Error('group vanished during upsert');
  return g;
}

/**
 * Records a message's author as a participant (criterion 4): inserted when new, `alt_jid` filled
 * when learnt, `name` set from the push name (the business's own messages carry none).
 */
export async function touchParticipant(
  tx: Tx,
  g: Group,
  sender: { jid: string; altJid?: string | undefined; name?: string | null | undefined },
): Promise<void> {
  const name = sender.name?.trim() ? sender.name.trim().slice(0, 100) : null;
  await tx
    .insert(waGroupParticipants)
    .values({
      workspaceId: g.workspaceId,
      groupId: g.id,
      jid: sender.jid,
      altJid: sender.altJid ?? null,
      name,
    })
    .onConflictDoUpdate({
      target: [waGroupParticipants.groupId, waGroupParticipants.jid],
      set: {
        altJid: sql`coalesce(${sender.altJid ?? null}::text, ${waGroupParticipants.altJid})`,
        name: sql`coalesce(${name}::text, ${waGroupParticipants.name})`,
        updatedAt: new Date(),
      },
    });
}

export interface GroupUpdate extends InboxTenant {
  numberId: string;
  at: string;
  kind: 'snapshot' | 'patch' | 'participants' | 'all';
  groupJid?: string | undefined;
  groupJids?: string[] | undefined;
  subject?: string | undefined;
  description?: string | undefined;
  announce?: boolean | undefined;
  restrict?: boolean | undefined;
  size?: number | undefined;
  selfAdmin?: boolean | undefined;
  participants?: { jid: string; altJid?: string | undefined; admin?: GroupAdmin | undefined }[];
  action?: 'add' | 'remove' | 'promote' | 'demote' | 'modify' | undefined;
  self?: 'added' | 'removed' | 'promoted' | 'demoted' | undefined;
}

/** True when a self-state change at `at` is not older than the group's last one (criterion 33). */
const selfStateFresh = (g: Group, at: Date) => !g.selfStateAt || g.selfStateAt <= at;

async function upsertParticipants(
  tx: Tx,
  g: Group,
  list: NonNullable<GroupUpdate['participants']>,
  setAdmin: boolean,
) {
  for (const p of list) {
    await tx
      .insert(waGroupParticipants)
      .values({
        workspaceId: g.workspaceId,
        groupId: g.id,
        jid: p.jid,
        altJid: p.altJid ?? null,
        admin: p.admin ?? 'member',
      })
      .onConflictDoUpdate({
        target: [waGroupParticipants.groupId, waGroupParticipants.jid],
        set: {
          altJid: sql`coalesce(${p.altJid ?? null}::text, ${waGroupParticipants.altJid})`,
          ...(setAdmin ? { admin: p.admin ?? 'member' } : {}),
          updatedAt: new Date(),
        },
      });
  }
}

/**
 * The members somebody may be told about (93-privacy criterion 11): one who was erased is left out until
 * they write in the group, which makes them a member here again.
 */
async function withoutErased(
  tx: Tx,
  g: Group,
  list: NonNullable<GroupUpdate['participants']>,
  personKeys: PersonKeys | undefined,
) {
  const idsOf = (p: (typeof list)[number]) => (p.altJid ? [p.jid, p.altJid] : [p.jid]);
  const erased = await erasedUntil(tx, g.workspaceId, personKeys, list.flatMap(idsOf));
  if (erased.size === 0) return list;
  const ids = [...erased.keys()];
  const here = await tx
    .select({ jid: waGroupParticipants.jid, altJid: waGroupParticipants.altJid })
    .from(waGroupParticipants)
    .where(
      and(
        eq(waGroupParticipants.groupId, g.id),
        or(inArray(waGroupParticipants.jid, ids), inArray(waGroupParticipants.altJid, ids)),
      ),
    );
  const back = new Set(here.flatMap((p) => [p.jid, p.altJid]));
  return list.filter(
    (p) => idsOf(p).every((v) => !erased.has(v)) || idsOf(p).some((v) => back.has(v)),
  );
}

/**
 * Applies one `wa.group.update` (criteria 12, 31-33). Idempotent: the same job twice leaves the
 * same rows. Returns the group's conversation when one exists, for the realtime event (23).
 */
export async function applyGroupUpdate(
  appDb: Db,
  e: GroupUpdate,
  options: { personKeys?: PersonKeys | undefined } = {},
): Promise<Changed[]> {
  return withTenant(appDb, tenantCtx(e), async (tx) => {
    const at = new Date(e.at);
    const t = { workspaceId: e.workspaceId, numberId: e.numberId };
    const [number] = await tx
      .select({ id: waNumbers.id })
      .from(waNumbers)
      .where(and(eq(waNumbers.id, e.numberId), isKept))
      .for('key share');
    if (!number) return [];
    if (e.kind === 'all') {
      // Every group the number is in: the stored ones missing from the list were left (32).
      const jids = e.groupJids ?? [];
      const stored = await tx
        .select()
        .from(waGroups)
        .where(eq(waGroups.waNumberId, e.numberId))
        .for('update');
      const inList = new Set(jids);
      const touched: string[] = [];
      for (const g of stored) {
        if (!selfStateFresh(g, at)) continue;
        const left = !inList.has(g.jid);
        if (left === !!g.leftAt) continue;
        await tx
          .update(waGroups)
          .set({ leftAt: left ? at : null, selfStateAt: at, updatedAt: new Date() })
          .where(eq(waGroups.id, g.id));
        touched.push(g.id);
      }
      return conversationsOf(tx, touched);
    }
    if (!e.groupJid) return [];
    const g0 = await ensureGroup(tx, t, e.groupJid);
    const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, g0.id)).for('update');
    if (!g) return [];
    const members = await withoutErased(tx, g, e.participants ?? [], options.personKeys);

    if (e.kind === 'snapshot') {
      if (g.metadataAt && g.metadataAt > at) return []; // an older snapshot (criterion 12)
      const fresh = selfStateFresh(g, at);
      await tx
        .update(waGroups)
        .set({
          subject: e.subject ?? g.subject,
          description: e.description ?? g.description,
          announce: e.announce ?? g.announce,
          restrictInfo: e.restrict ?? g.restrictInfo,
          size: e.size ?? g.size,
          metadataAt: at,
          // A snapshot lists the number as a member: it is in the group (criterion 12).
          ...(fresh
            ? { leftAt: null, selfStateAt: at, selfAdmin: e.selfAdmin ?? g.selfAdmin }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(waGroups.id, g.id));
      const list = members;
      await upsertParticipants(tx, g, list, true);
      const keep = list.map((p) => p.jid);
      await tx
        .delete(waGroupParticipants)
        .where(
          and(
            eq(waGroupParticipants.groupId, g.id),
            keep.length ? notInArray(waGroupParticipants.jid, keep) : sql`true`,
          ),
        );
    } else if (e.kind === 'patch') {
      const set: Partial<typeof waGroups.$inferInsert> = {};
      if (e.subject !== undefined) set.subject = e.subject;
      if (e.description !== undefined) set.description = e.description;
      if (e.announce !== undefined) set.announce = e.announce;
      if (e.restrict !== undefined) set.restrictInfo = e.restrict;
      if (e.size !== undefined) set.size = e.size;
      if (Object.keys(set).length === 0) return [];
      await tx
        .update(waGroups)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(waGroups.id, g.id));
    } else if (e.kind === 'participants') {
      const list = e.participants ?? [];
      const jids = list.map((p) => p.jid);
      if (e.action === 'add') {
        await upsertParticipants(tx, g, members, false);
      } else if (e.action === 'remove' && jids.length) {
        await tx
          .delete(waGroupParticipants)
          .where(
            and(
              eq(waGroupParticipants.groupId, g.id),
              or(inArray(waGroupParticipants.jid, jids), inArray(waGroupParticipants.altJid, jids)),
            ),
          );
      } else if ((e.action === 'promote' || e.action === 'demote') && jids.length) {
        await tx
          .update(waGroupParticipants)
          .set({ admin: e.action === 'promote' ? 'admin' : 'member', updatedAt: new Date() })
          .where(
            and(
              eq(waGroupParticipants.groupId, g.id),
              or(inArray(waGroupParticipants.jid, jids), inArray(waGroupParticipants.altJid, jids)),
            ),
          );
      }
      const size = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(waGroupParticipants)
        .where(eq(waGroupParticipants.groupId, g.id));
      const selfSet: Partial<typeof waGroups.$inferInsert> = {};
      if (e.self && selfStateFresh(g, at)) {
        selfSet.selfStateAt = at;
        if (e.self === 'removed') selfSet.leftAt = at;
        if (e.self === 'added') selfSet.leftAt = null;
        if (e.self === 'promoted') selfSet.selfAdmin = true;
        if (e.self === 'demoted') selfSet.selfAdmin = false;
      }
      await tx
        .update(waGroups)
        .set({ ...selfSet, size: size[0]?.n ?? g.size, updatedAt: new Date() })
        .where(eq(waGroups.id, g.id));
    }
    return conversationsOf(tx, [g.id]);
  });
}

async function conversationsOf(tx: Tx, groupIds: string[]): Promise<Changed[]> {
  if (groupIds.length === 0) return [];
  const rows = await tx
    .select({
      id: conversations.id,
      workspaceId: conversations.workspaceId,
    })
    .from(conversations)
    .where(inArray(conversations.groupId, groupIds));
  return rows.map((r) => ({ workspaceId: r.workspaceId, conversationId: r.id }));
}

// ---------------------------------------------------------------------------------------------
// Names of participants (criterion 6) and the group panel (criterion 13).

export interface SenderRef {
  jid: string;
  altJid?: string | undefined;
  name?: string | undefined;
}

/** Digits of a phone JID formatted for display (`+55 11 98765-4321` style, kept simple). */
export function phoneLabel(jid: string | null | undefined): string | null {
  const m = jid ? /^(\d{8,15})@s\.whatsapp\.net$/.exec(jid) : null;
  if (!m?.[1]) return null;
  const d = m[1];
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) {
    const area = d.slice(2, 4);
    const rest = d.slice(4);
    return `+55 ${area} ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return `+${d}`;
}

export const PARTICIPANT_FALLBACK = 'Participante';

export interface NameBook {
  /** Resolves a JID (any form) to the name shown for it (criterion 6). */
  nameOf(ref: SenderRef): string;
  /** The CRM contact of a JID, when one matches (criterion 13). */
  contactOf(jid: string, altJid?: string | null): string | null;
}

/** Group files fetched at once, like in a one-to-one chat; the rest wait for "Download" (AD-043). */
export const GROUP_AUTO_FETCH_KINDS: readonly string[] = ['image', 'sticker'];
export const groupAutoFetch = (kind: string) => GROUP_AUTO_FETCH_KINDS.includes(kind);

/**
 * Builds the names of a group's people: CRM contact (by `jid` or `lid`), else the participant's
 * push name, else the phone, else a generic word (criterion 6).
 */
export async function nameBook(
  tx: Tx,
  groupId: string,
  extra: SenderRef[] = [],
  options: { onlyExtra?: boolean } = {},
): Promise<NameBook> {
  // `onlyExtra`: read just the participants the refs name, not the whole group (44-mention-preview, large groups).
  const refIds = extra.flatMap((r) => [r.jid, ...(r.altJid ? [r.altJid] : [])]);
  const parts = await tx
    .select()
    .from(waGroupParticipants)
    .where(
      and(
        eq(waGroupParticipants.groupId, groupId),
        options.onlyExtra
          ? or(
              inArray(waGroupParticipants.jid, refIds.length ? refIds : ['']),
              inArray(waGroupParticipants.altJid, refIds.length ? refIds : ['']),
            )
          : undefined,
      ),
    );
  const byJid = new Map<string, (typeof parts)[number]>();
  for (const p of parts) {
    byJid.set(p.jid, p);
    if (p.altJid) byJid.set(p.altJid, p);
  }
  const ids = new Set<string>();
  for (const p of parts) {
    ids.add(p.jid);
    if (p.altJid) ids.add(p.altJid);
  }
  for (const r of extra) {
    ids.add(r.jid);
    if (r.altJid) ids.add(r.altJid);
  }
  const list = [...ids];
  // Only the group's own workspace: a user who sees several workspaces must never get a name or a
  // contact link from another workspace's CRM (criteria 6, 13; review F1).
  const [g] = await tx
    .select({ workspaceId: waGroups.workspaceId })
    .from(waGroups)
    .where(eq(waGroups.id, groupId));
  const found =
    list.length && g
      ? await tx
          .select({ id: contacts.id, name: contacts.name, jid: contacts.jid, lid: contacts.lid })
          .from(contacts)
          .where(
            and(
              eq(contacts.workspaceId, g.workspaceId),
              or(inArray(contacts.jid, list), inArray(contacts.lid, list)),
            ),
          )
      : [];
  const contactBy = new Map<string, (typeof found)[number]>();
  for (const c of found) {
    if (c.jid) contactBy.set(c.jid, c);
    if (c.lid) contactBy.set(c.lid, c);
  }
  // the ids a merge left beside the contact (60-contact-merge criterion 23)
  for (const w of g ? await contactsByWaIds(tx, g.workspaceId, list) : []) {
    if (!contactBy.has(w.waId)) contactBy.set(w.waId, w.contact);
  }
  const contactFor = (jid: string, alt?: string | null) => {
    const p = byJid.get(jid);
    return (
      contactBy.get(jid) ??
      (alt ? contactBy.get(alt) : undefined) ??
      (p ? (contactBy.get(p.jid) ?? (p.altJid ? contactBy.get(p.altJid) : undefined)) : undefined)
    );
  };
  return {
    nameOf(ref) {
      const c = contactFor(ref.jid, ref.altJid);
      if (c?.name) return c.name;
      const p = byJid.get(ref.jid) ?? (ref.altJid ? byJid.get(ref.altJid) : undefined);
      if (p?.name) return p.name;
      if (ref.name) return ref.name;
      return (
        phoneLabel(ref.jid) ??
        phoneLabel(ref.altJid) ??
        phoneLabel(p?.jid) ??
        phoneLabel(p?.altJid) ??
        PARTICIPANT_FALLBACK
      );
    },
    contactOf(jid, alt) {
      return contactFor(jid, alt)?.id ?? null;
    },
  };
}

/** The user part of a JID (`10000000000001@lid` -> `10000000000001`), device suffix dropped. */
export const jidUser = (jid: string) => jid.split('@')[0]?.split(':')[0] ?? jid;

const MENTION_TOKEN = /@(\d+)/g;

/**
 * The mentioned JIDs whose `@<user>` is in the text, in `mentions` order. A "@todos" send lists
 * every participant in `mentions` but writes none of them, so it resolves nothing (44-mention-preview PO condition 2).
 */
export function mentionedInText(text: string, mentions: readonly string[]): string[] {
  const users = new Set([...text.matchAll(MENTION_TOKEN)].map((m) => m[1]));
  return mentions.filter((jid) => users.has(jidUser(jid)));
}

/**
 * The text with each `@<user>` of a mentioned JID written as `@<name>`: the same token rule as the
 * timeline's chips (`mentionSegments` in apps/web/lib/groups.ts, 24-wa-groups criterion 16), so
 * the chat list preview names a mention as the conversation does (44-mention-preview).
 */
export function mentionsAsNames(
  text: string,
  mentions: readonly string[],
  nameOf: (jid: string) => string,
): string {
  if (!mentions.length) return text;
  const byUser = new Map<string, string>();
  // Later JIDs win a shared user part, as the timeline's `Map` does.
  for (const jid of mentions) byUser.set(jidUser(jid), jid);
  return text.replace(MENTION_TOKEN, (token, user: string) => {
    const jid = byUser.get(user);
    return jid ? `@${nameOf(jid)}` : token;
  });
}

/** `mentionsAsNames` with names from the group's `nameBook`, querying only the mentioned people. */
export async function previewMentions(
  tx: Tx,
  groupId: string,
  text: string | null | undefined,
  mentions: readonly string[] | undefined,
): Promise<string | null | undefined> {
  if (!text || !mentions?.length) return text;
  const jids = mentionedInText(text, mentions);
  if (!jids.length) return text;
  const book = await nameBook(
    tx,
    groupId,
    jids.map((jid) => ({ jid })),
    { onlyExtra: true },
  );
  return mentionsAsNames(text, jids, (jid) => book.nameOf({ jid }));
}

export interface GroupPanel {
  workspaceId: string;
  subject: string | null;
  description: string | null;
  size: number | null;
  announce: boolean;
  selfAdmin: boolean;
  leftAt: string | null;
  participants: {
    jid: string;
    name: string;
    phone: string | null;
    admin: GroupAdmin;
    contactId: string | null;
  }[];
  /** The group's bot (25-group-bots criterion 31). */
  bot: GroupBotSettings;
}

const ADMIN_ORDER: Record<GroupAdmin, number> = { superadmin: 0, admin: 0, member: 1 };

/** The group panel of a conversation (criterion 13); null when it is not a group. */
export async function groupPanel(tx: Tx, conversationId: string): Promise<GroupPanel | null> {
  const [c] = await tx
    .select({ groupId: conversations.groupId })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (!c?.groupId) return null;
  const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId));
  if (!g) return null;
  const parts = await tx
    .select()
    .from(waGroupParticipants)
    .where(eq(waGroupParticipants.groupId, g.id))
    .orderBy(asc(waGroupParticipants.createdAt), asc(waGroupParticipants.id));
  const book = await nameBook(tx, g.id);
  const participants = parts
    .map((p) => ({
      jid: p.jid,
      name: book.nameOf({ jid: p.jid, altJid: p.altJid ?? undefined }),
      phone: phoneLabel(p.jid) ?? phoneLabel(p.altJid),
      admin: p.admin,
      contactId: book.contactOf(p.jid, p.altJid),
    }))
    .sort(
      (a, b) =>
        ADMIN_ORDER[a.admin] - ADMIN_ORDER[b.admin] ||
        a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }),
    );
  return {
    workspaceId: g.workspaceId,
    subject: g.subject,
    description: g.description,
    size: g.size ?? parts.length,
    announce: g.announce,
    selfAdmin: g.selfAdmin,
    leftAt: g.leftAt?.toISOString() ?? null,
    participants,
    bot: await groupBotSettings(tx, g),
  };
}

/** Participants of a group, for validating and expanding mentions (criteria 17, 18). */
export async function participantJids(tx: Tx, groupId: string): Promise<string[]> {
  const rows = await tx
    .select({ jid: waGroupParticipants.jid })
    .from(waGroupParticipants)
    .where(eq(waGroupParticipants.groupId, groupId));
  return rows.map((r) => r.jid);
}

/** Matches no row: a group conversation has no contact (`conversations.contact_id` is null). */
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

// ---------------------------------------------------------------------------------------------
// Media fetched when a person asks (criteria 29, 38; 59-inbox-media-v2).

export interface OnDemandFetch {
  workspaceId: string;
  numberId: string;
  conversationId: string;
  waMessageId: string;
  chatJid: string;
  fromMe: boolean;
  participant?: string;
  kind: 'image' | 'audio' | 'video' | 'document' | 'sticker';
  mimetype?: string;
  fileName?: string;
  fileLength?: number;
  directPath: string;
  mediaKey: string;
}

/** The jid a one-to-one chat is addressed by: the phone jid, else the lid. */
async function contactChatJid(tx: Tx, contactId: string | null): Promise<string | undefined> {
  if (!contactId) return undefined;
  const [c] = await tx
    .select({ jid: contacts.jid, lid: contacts.lid })
    .from(contacts)
    .where(eq(contacts.id, contactId));
  return c?.jid ?? c?.lid ?? undefined;
}

/**
 * "Download" / "Try again" of a file WhatsApp may still have, in any chat (24-wa-groups 29, 38;
 * 59-inbox-media-v2 criteria 2, 3): it becomes `pending` and its fetch is returned for the caller to
 * queue after the commit. 404 when the caller cannot see it, 409 `not_on_demand` when
 * `canFetchMedia` says no, 409 `not_connected` when the number has no session to download it.
 */
export async function requestMediaFetch(tx: Tx, messageId: string): Promise<OnDemandFetch> {
  const [row] = await tx
    .select({
      m: messages,
      groupId: conversations.groupId,
      contactId: conversations.contactId,
      numberStatus: waNumbers.status,
    })
    .from(messages)
    .innerJoin(waNumbers, eq(waNumbers.id, messages.waNumberId))
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(messages.id, messageId), isKept))
    .for('update', { of: messages });
  if (!row) throw new InboxError(404, 'not_found');
  const m = row.m;
  const p = m.payload as {
    chatJid?: string;
    mediaChatJid?: string;
    history?: boolean;
    sender?: { jid?: string };
    media?: {
      status?: string;
      reason?: string;
      mimetype?: string;
      fileName?: string;
      fileLength?: number;
      directPath?: string;
      mediaKey?: string;
    };
  };
  const media = p.media;
  const ref = { deleted: !!m.deletedAt, waMessageId: m.waMessageId };
  if (
    !canFetchMedia(m.kind, media, ref) ||
    !m.waMessageId ||
    !media?.directPath ||
    !media.mediaKey
  ) {
    throw new InboxError(409, 'not_on_demand');
  }
  // Only the number's own session can download: without one the file would wait for nobody.
  if (row.numberStatus !== 'connected') throw new InboxError(409, 'not_connected');
  const chatJid = row.groupId
    ? (await tx.select({ jid: waGroups.jid }).from(waGroups).where(eq(waGroups.id, row.groupId)))[0]
        ?.jid
    : // the address the message came on: the phone finds it there, not under the other form
      (p.chatJid ?? p.mediaChatJid ?? (await contactChatJid(tx, row.contactId)));
  if (!chatJid) throw new InboxError(409, 'not_on_demand');
  const { reason: _reason, ...rest } = media;
  await tx
    .update(messages)
    .set({
      payload: {
        ...(m.payload as object),
        media: { ...rest, status: 'pending', requestedAt: new Date().toISOString() },
      },
    })
    .where(eq(messages.id, m.id));
  return {
    workspaceId: m.workspaceId,
    numberId: m.waNumberId,
    conversationId: m.conversationId,
    waMessageId: m.waMessageId,
    chatJid,
    fromMe: m.direction === 'out',
    ...(p.sender?.jid ? { participant: p.sender.jid } : {}),
    kind: m.kind as OnDemandFetch['kind'],
    directPath: media.directPath,
    mediaKey: media.mediaKey,
    ...(media.mimetype ? { mimetype: media.mimetype } : {}),
    ...(media.fileName ? { fileName: media.fileName } : {}),
    ...(media.fileLength !== undefined ? { fileLength: media.fileLength } : {}),
  };
}
