import type { WaGroupUpdate } from '@superbaileys/shared';
import type { GroupMetadata, GroupParticipant, ParticipantAction } from 'baileys';
import { bareJid, isSelf, type NumberContext, type SelfIds } from './normalize.js';

// WhatsApp groups (24-wa-groups criteria 10-12, 31-33, AD-043). The gateway stores nothing about
// groups: it keeps an in-memory cache, used to answer Baileys' `cachedGroupMetadata` on sends and
// to fetch an unknown group's metadata at most once an hour, and translates group events into
// `wa.group.update` jobs. Every rule about what is stored lives in `packages/db/src/groups.ts`.

/** At most one `groupMetadata` call per group in this window (criteria 11, 31). */
export const GROUP_FETCH_INTERVAL_MS = 3600 * 1000;

type Participant = NonNullable<WaGroupUpdate['participants']>[number];

/** A participant as stored: the id WhatsApp addresses them with, the other form when known. */
export function participantOf(p: GroupParticipant): Participant {
  const jid = bareJid(p.id) ?? p.id;
  const alt = jid.endsWith('@lid') ? p.phoneNumber : p.lid;
  const admin =
    p.admin === 'superadmin' || p.isSuperAdmin
      ? 'superadmin'
      : p.admin === 'admin' || p.isAdmin
        ? 'admin'
        : 'member';
  const out: Participant = { jid, admin };
  const altJid = bareJid(alt);
  if (altJid && altJid !== jid) out.altJid = altJid;
  return out;
}

const isSelfParticipant = (self: SelfIds | undefined, p: GroupParticipant) =>
  isSelf(self, p.id) || isSelf(self, p.lid) || isSelf(self, p.phoneNumber);

const cut = (s: string | undefined, max: number) => (s === undefined ? undefined : s.slice(0, max));

const base = (ctx: NumberContext, now: Date) => ({
  type: 'wa.group.update' as const,
  ...ctx,
  at: now.toISOString(),
});

/** The whole group, from `groupFetchAllParticipating` or `groupMetadata` (criterion 10). */
export function snapshotOf(
  ctx: NumberContext,
  meta: GroupMetadata,
  self: SelfIds | undefined,
  now = new Date(),
): WaGroupUpdate {
  const me = meta.participants.find((p) => isSelfParticipant(self, p));
  const event: WaGroupUpdate = {
    ...base(ctx, now),
    kind: 'snapshot',
    groupJid: meta.id,
    subject: cut(meta.subject ?? '', 200),
    description: cut(meta.desc ?? '', 4096),
    announce: !!meta.announce,
    restrict: !!meta.restrict,
    size: meta.size ?? meta.participants.length,
    participants: meta.participants.map(participantOf),
  };
  if (me) event.selfAdmin = !!(me.admin || me.isAdmin || me.isSuperAdmin);
  return event;
}

/** Changed fields of `groups.update` (criterion 10); null when nothing we keep changed. */
export function patchOf(
  ctx: NumberContext,
  u: Partial<GroupMetadata>,
  now = new Date(),
): WaGroupUpdate | null {
  if (!u.id) return null;
  const event: WaGroupUpdate = { ...base(ctx, now), kind: 'patch', groupJid: u.id };
  let changed = false;
  if (typeof u.subject === 'string') {
    event.subject = cut(u.subject, 200);
    changed = true;
  }
  if (typeof u.desc === 'string') {
    event.description = cut(u.desc, 4096);
    changed = true;
  }
  if (typeof u.announce === 'boolean') {
    event.announce = u.announce;
    changed = true;
  }
  if (typeof u.restrict === 'boolean') {
    event.restrict = u.restrict;
    changed = true;
  }
  if (typeof u.size === 'number') {
    event.size = u.size;
    changed = true;
  }
  return changed ? event : null;
}

const SELF_CHANGE: Partial<Record<ParticipantAction, NonNullable<WaGroupUpdate['self']>>> = {
  add: 'added',
  remove: 'removed',
  promote: 'promoted',
  demote: 'demoted',
};

/** `group-participants.update` (criteria 12, 31): the change, and whether it was the number itself. */
export function participantsEventOf(
  ctx: NumberContext,
  ev: { id: string; participants: GroupParticipant[]; action: ParticipantAction },
  self: SelfIds | undefined,
  now = new Date(),
): WaGroupUpdate | null {
  if (ev.action === 'modify' || ev.participants.length === 0) return null;
  const event: WaGroupUpdate = {
    ...base(ctx, now),
    kind: 'participants',
    groupJid: ev.id,
    action: ev.action,
    participants: ev.participants.map(participantOf),
  };
  if (ev.participants.some((p) => isSelfParticipant(self, p))) {
    const change = SELF_CHANGE[ev.action];
    if (change) event.self = change;
  }
  return event;
}

/** Every group the number is in, from the session-open fetch (criterion 32). */
export function allOf(ctx: NumberContext, jids: string[], now = new Date()): WaGroupUpdate {
  return { ...base(ctx, now), kind: 'all', groupJids: jids };
}

/** In-memory group metadata of one session (criteria 10, 11). */
export class GroupCache {
  private readonly groups = new Map<string, GroupMetadata>();
  private readonly fetchedAt = new Map<string, number>();

  get(jid: string): GroupMetadata | undefined {
    return this.groups.get(jid);
  }

  has(jid: string): boolean {
    return this.groups.has(jid);
  }

  set(meta: GroupMetadata): void {
    this.groups.set(meta.id, meta);
  }

  delete(jid: string): void {
    this.groups.delete(jid);
  }

  /** True when `groupMetadata` may be called for this group now; records the call. */
  mayFetch(jid: string, now = Date.now()): boolean {
    const last = this.fetchedAt.get(jid);
    if (last !== undefined && now - last < GROUP_FETCH_INTERVAL_MS) return false;
    this.fetchedAt.set(jid, now);
    return true;
  }

  /** Applies `groups.update` to a cached group. */
  patch(u: Partial<GroupMetadata>): void {
    const g = u.id ? this.groups.get(u.id) : undefined;
    if (!g) return;
    this.groups.set(g.id, { ...g, ...u, participants: u.participants ?? g.participants });
  }

  /** Applies `group-participants.update` to a cached group (other people's changes). */
  participants(ev: {
    id: string;
    participants: GroupParticipant[];
    action: ParticipantAction;
  }): void {
    const g = this.groups.get(ev.id);
    if (!g) return;
    const ids = new Set(ev.participants.map((p) => bareJid(p.id) ?? p.id));
    let list = g.participants;
    if (ev.action === 'add') {
      list = [...list.filter((p) => !ids.has(bareJid(p.id) ?? p.id)), ...ev.participants];
    } else if (ev.action === 'remove') {
      list = list.filter((p) => !ids.has(bareJid(p.id) ?? p.id));
    } else if (ev.action === 'promote' || ev.action === 'demote') {
      const admin = ev.action === 'promote' ? ('admin' as const) : null;
      list = list.map((p) => (ids.has(bareJid(p.id) ?? p.id) ? { ...p, admin } : p));
    }
    this.groups.set(g.id, { ...g, participants: list, size: list.length });
  }

  /** Every participant id of a cached group (for `@todos` detection, criterion 16). */
  participantIds(jid: string): string[] {
    return (this.groups.get(jid)?.participants ?? []).map((p) => bareJid(p.id) ?? p.id);
  }
}
