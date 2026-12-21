import type { ConversationItem, GroupPanel, TimelineItem } from './types';

// Presentation rules of WhatsApp groups in the inbox (23-wa-groups criteria 16, 17, 20). They are
// pure and tested in `test/groups.test.ts`; the api checks the same limits again.

export const LEFT_GROUP_TEXT = 'Este número não está mais no grupo';
export const ADMINS_ONLY_TEXT = 'Só administradores podem enviar mensagens neste grupo';
export const ALL_LABEL = 'Todos';
export const ALL_TOKEN = '@todos';

/** Why replies to a group are blocked (criteria 20, 34), or null; notes stay allowed. */
export function groupBlock(group: ConversationItem['group']): string | null {
  if (!group) return null;
  if (group.leftAt) return LEFT_GROUP_TEXT;
  if (group.announce && !group.selfAdmin) return ADMINS_ONLY_TEXT;
  return null;
}

/** The `@word` the caret is in, when it starts a mention (criterion 17). */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!m) return null;
  const start = before.length - (m[2]?.length ?? 0) - 1;
  return { start, query: m[2] ?? '' };
}

export type MentionOption =
  | { kind: 'all'; label: string }
  | { kind: 'person'; label: string; jid: string; phone: string | null };

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** "Todos" first, then the participants matching the query by name or digits (criterion 17). */
export function mentionOptions(
  participants: GroupPanel['participants'],
  query: string,
  limit = 8,
): MentionOption[] {
  const q = fold(query);
  const digits = query.replace(/\D/g, '');
  const out: MentionOption[] = [];
  if (!q || fold(ALL_LABEL).startsWith(q) || 'todos'.startsWith(q))
    out.push({ kind: 'all', label: ALL_LABEL });
  for (const p of participants) {
    if (out.length >= limit) break;
    const byName = q && fold(p.name).includes(q);
    const byDigits =
      digits.length > 0 && `${p.jid}${p.phone ?? ''}`.replace(/\D/g, '').includes(digits);
    if (!q || byName || byDigits)
      out.push({ kind: 'person', label: p.name, jid: p.jid, phone: p.phone });
  }
  return out;
}

/** What picking an option puts in the text, and where the caret goes (criterion 17). */
export function insertMention(
  text: string,
  at: { start: number; query: string },
  option: MentionOption,
): { text: string; caret: number; token: string } {
  const token = option.kind === 'all' ? ALL_TOKEN : `@${option.label}`;
  const end = at.start + 1 + at.query.length;
  const next = `${text.slice(0, at.start)}${token} ${text.slice(end)}`;
  return { text: next, caret: at.start + token.length + 1, token };
}

export interface PickedMention {
  /** What was inserted, e.g. `@Ana Souza` or `@todos`. */
  token: string;
  /** Null for "Todos". */
  jid: string | null;
}

const userPart = (jid: string) => jid.split('@')[0]?.split(':')[0] ?? jid;

/**
 * Turns the composer text into what WhatsApp needs (criterion 17): each picked `@Name` still in
 * the text becomes `@<user part of the JID>` and its JID goes in `mentions`; `@todos` sets
 * `mentionAll` only when "Todos" was picked. Typed mentions that were not picked stay plain text.
 */
export function encodeMentions(
  text: string,
  picked: PickedMention[],
): { text: string; mentions: string[]; mentionAll: boolean } {
  let out = text;
  const mentions: string[] = [];
  let mentionAll = false;
  // longest token first, so "@Ana Souza" is replaced before "@Ana"
  const sorted = [...picked].sort((a, b) => b.token.length - a.token.length);
  for (const p of sorted) {
    if (!out.includes(p.token)) continue;
    if (p.jid === null) {
      mentionAll = true;
      continue;
    }
    out = out.split(p.token).join(`@${userPart(p.jid)}`);
    if (!mentions.includes(p.jid)) mentions.push(p.jid);
  }
  return { text: out, mentions, mentionAll };
}

export type Segment =
  { kind: 'text'; text: string } | { kind: 'mention'; text: string; jid: string };

/** Splits a message's text so each `@<user>` of a mentioned JID shows as a chip (criterion 16). */
export function mentionSegments(text: string, mentions: TimelineItem['mentions']): Segment[] {
  if (!mentions.length) return [{ kind: 'text', text }];
  const byUser = new Map(mentions.map((m) => [m.user, m]));
  const out: Segment[] = [];
  const re = /@(\d+)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const hit = byUser.get(m[1] ?? '');
    if (!hit) continue;
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    out.push({ kind: 'mention', text: `@${hit.name}`, jid: hit.jid });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** The group header line: "12 participantes" (criterion 19). */
export const participantsLabel = (n: number | null) =>
  n === null ? 'Grupo' : `${n} ${n === 1 ? 'participante' : 'participantes'}`;
