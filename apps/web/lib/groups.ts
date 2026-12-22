import type { Translate } from './i18n';
import type { ConversationItem, GroupPanel, TimelineItem } from './types';

// Presentation rules of WhatsApp groups in the inbox (24-wa-groups criteria 16, 17, 20). They are
// pure and tested in `test/groups.test.ts`; the api checks the same limits again.

export const leftGroupText = (tr: Translate) => tr('groups.thisNumberIsNoLongerIn');
export const adminsOnlyText = (tr: Translate) => tr('groups.onlyAdminsCanSendMessagesIn');
export const allLabel = (tr: Translate) => tr('groups.everyone');
export const ALL_TOKEN = '@todos';

/** Why replies to a group are blocked (criteria 20, 34), or null; notes stay allowed. */
export function groupBlock(tr: Translate, group: ConversationItem['group']): string | null {
  if (!group) return null;
  if (group.leftAt) return leftGroupText(tr);
  if (group.announce && !group.selfAdmin) return adminsOnlyText(tr);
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
  tr: Translate,
  participants: GroupPanel['participants'],
  query: string,
  limit = 8,
): MentionOption[] {
  const q = fold(query);
  const digits = query.replace(/\D/g, '');
  const out: MentionOption[] = [];
  if (!q || fold(allLabel(tr)).startsWith(q) || 'todos'.startsWith(q))
    out.push({ kind: 'all', label: allLabel(tr) });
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

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Turns the composer text into what WhatsApp needs (criterion 17): each picked `@Name` still in
 * the text becomes `@<user part of the JID>` and its JID goes in `mentions`; `@todos` sets
 * `mentionAll` only when "Todos" was picked. A token counts only as a whole word (`@Ana` never
 * matches the start of `@Anabela`), and picks of the same name are used in the order they were
 * picked, so two people called Ana stay two mentions (review F2, F3). Typed mentions that were not
 * picked stay plain text.
 */
export function encodeMentions(
  text: string,
  picked: PickedMention[],
): { text: string; mentions: string[]; mentionAll: boolean } {
  const queues = new Map<string, (string | null)[]>();
  for (const p of picked) {
    const q = queues.get(p.token) ?? [];
    q.push(p.jid);
    queues.set(p.token, q);
  }
  // longest token first, so "@Ana Souza" wins over "@Ana" at the same place
  const tokens = [...queues.keys()].sort((a, b) => b.length - a.length);
  const mentions: string[] = [];
  let mentionAll = false;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const atWordStart = i === 0 || !WORD_CHAR.test(text[i - 1] ?? '');
    const token =
      text[i] === '@' && atWordStart
        ? tokens.find(
            (t) =>
              text.startsWith(t, i) &&
              !WORD_CHAR.test(text[i + t.length] ?? '') &&
              (queues.get(t)?.length ?? 0) > 0,
          )
        : undefined;
    if (!token) {
      out += text[i];
      i += 1;
      continue;
    }
    const jid = queues.get(token)?.shift() ?? null;
    if (jid === null) {
      mentionAll = true;
      out += token;
    } else {
      out += `@${userPart(jid)}`;
      if (!mentions.includes(jid)) mentions.push(jid);
    }
    i += token.length;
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
export const participantsLabel = (tr: Translate, n: number | null) =>
  n === null ? tr('common.group') : `${n} ${n === 1 ? 'participante' : 'participantes'}`;

/** Keywords as typed in the group bot form: comma separated, trimmed, no empties (criterion 31). */
export function parseKeywords(text: string): string[] {
  return text
    .split(',')
    .map((k) => k.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

/** The line a member without the right sees for the group's bot (criterion 31). */
export function groupBotLine(tr: Translate, bot: { agentName: string | null }): string {
  return bot.agentName
    ? tr('groups.answersInThisGroupAgentname', { agentName: bot.agentName })
    : tr('groups.noBotInThisGroup');
}

/** The picked mentions a text still holds: they go with it when the rest of the box was sent. */
export function picksIn(text: string, picked: readonly PickedMention[]): PickedMention[] {
  return picked.filter((p) => text.includes(p.token));
}
