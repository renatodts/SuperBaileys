import { and, count, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { countedCalls } from './ai.js';
import { notAutomatic } from './automatic.js';
import { notStruck } from './bot-say.js';
import type { Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import type { Group } from './groups.js';
import { type Actor, type Changed, InboxError, previewOf, QUOTE_MAX } from './inbox.js';
import {
  aiUsage,
  botAgents,
  botRuns,
  conversations,
  messages,
  waGroupParticipants,
  waGroups,
  waNumbers,
} from './schema.js';

// Bots in WhatsApp groups (25-group-bots, AD-044): the per-group settings and the rules a group
// run follows besides the 1:1 run machinery of `bot.ts` (who may call, limits, the quote, the
// end status, the AI context). Nothing here reads or writes a CRM contact (criterion 25).

type Conversation = typeof conversations.$inferSelect;
type Run = typeof botRuns.$inferSelect;
type Message = typeof messages.$inferSelect;

/** At most this many runs start in one group per rolling hour (criterion 14). */
export const GROUP_RUNS_PER_HOUR = 6;
/** At most this many bot messages go to one group per rolling hour (criterion 15). */
export const GROUP_MESSAGES_PER_HOUR = 20;
/** At most this many model calls for one group's runs per rolling 24 h (criterion 24). */
export const GROUP_AI_CALLS_PER_DAY = 100;
/** A participant's next run waits this long after their previous one ended (criterion 16). */
export const PARTICIPANT_COOLDOWN_MS = 5 * 60_000;
/** At most this many runs per participant and group per rolling 24 h (criterion 16). */
export const PARTICIPANT_RUNS_PER_DAY = 3;
/** A group run with no message from its participant for this long ends (criterion 22). */
export const GROUP_IDLE_MS = 10 * 60_000;
/** An answer this soon after the bot's message counts as a fast reply (criterion 23). */
export const LOOP_FAST_MS = 3_000;
/** This many fast replies in one run end it as `loop` (criterion 23). */
export const LOOP_FAST_MAX = 3;
export const GROUP_KEYWORDS_MAX = 10;
export const GROUP_KEYWORD_MIN = 2;
export const GROUP_KEYWORD_MAX = 40;
export const BOT_PARTICIPANTS_MAX = 256;
/** End reasons that keep the bot off in the group until a person acts (criterion 20). */
export const GROUP_HOLD_REASONS = new Set(['handoff', 'customer_asked', 'loop']);

export type ParticipantMode = 'all' | 'only' | 'except';

/** The group fields of a stored group message (24-wa-groups `payload`). */
export interface GroupPayload {
  sender?: { jid?: string; altJid?: string; name?: string };
  mentionsMe?: boolean;
  mentionAll?: boolean;
  repliesToMe?: boolean;
  caption?: string;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** Lower case, no accents: how keywords are compared (criterion 8). */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` holds one of the keywords as a whole word or phrase (criterion 8). */
export function hasKeyword(text: string, keywords: readonly string[]): boolean {
  if (!text || keywords.length === 0) return false;
  const folded = foldText(text);
  return keywords.some((k) => {
    const word = foldText(k.trim());
    if (!word) return false;
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(word)}($|[^\\p{L}\\p{N}])`, 'u').test(folded);
  });
}

/** The ids a group message's author is known by: JID first, then its other form. */
export function senderIds(p: GroupPayload | null | undefined): string[] {
  const ids = [p?.sender?.jid, p?.sender?.altJid].filter((v): v is string => !!v);
  return [...new Set(ids)];
}

/** The participant rule (criterion 9). */
export function participantAllowed(
  mode: string,
  listed: readonly string[],
  ids: readonly string[],
): boolean {
  const inList = ids.some((id) => listed.includes(id));
  if (mode === 'only') return inList;
  if (mode === 'except') return !inList;
  return true;
}

/** Replies may go to the group: still in it, and an admin where only admins write (criterion 19). */
export const groupSendable = (g: Pick<Group, 'leftAt' | 'announce' | 'selfAdmin'>) =>
  !g.leftAt && (!g.announce || g.selfAdmin);

const digitsOf = (jid: string | null | undefined) => {
  const m = jid ? /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(jid) : null;
  return m?.[1] ?? null;
};

/** The sender is one of the workspace's own WhatsApp numbers (criterion 12). */
export async function isOwnNumber(tx: Tx, g: Group, ids: readonly string[]): Promise<boolean> {
  const rows = await tx
    .select({ altJid: waGroupParticipants.altJid, jid: waGroupParticipants.jid })
    .from(waGroupParticipants)
    .where(and(eq(waGroupParticipants.groupId, g.id), inArray(waGroupParticipants.jid, [...ids])));
  const phones = new Set(
    [...ids, ...rows.flatMap((r) => [r.jid, r.altJid])].map(digitsOf).filter(Boolean) as string[],
  );
  if (phones.size === 0) return false;
  const numbers = await tx
    .select({ phone: waNumbers.phone })
    .from(waNumbers)
    .where(and(eq(waNumbers.workspaceId, g.workspaceId), isNotNull(waNumbers.phone)));
  return numbers.some((n) => phones.has((n.phone ?? '').replace(/\D/g, '')));
}

/** The person's WhatsApp name for `{nome}` (criterion 25): the message's, else the participant's. */
export async function participantName(
  tx: Tx,
  g: Group,
  participant: string,
  payload?: GroupPayload | null,
): Promise<string | null> {
  if (payload?.sender?.name) return payload.sender.name;
  const [p] = await tx
    .select({ name: waGroupParticipants.name })
    .from(waGroupParticipants)
    .where(and(eq(waGroupParticipants.groupId, g.id), eq(waGroupParticipants.jid, participant)));
  return p?.name ?? null;
}

/** The phone a web search must not carry (criterion 26). */
export async function participantPhone(
  tx: Tx,
  g: Group,
  participant: string,
): Promise<string | null> {
  const [p] = await tx
    .select({ altJid: waGroupParticipants.altJid })
    .from(waGroupParticipants)
    .where(and(eq(waGroupParticipants.groupId, g.id), eq(waGroupParticipants.jid, participant)));
  return digitsOf(participant) ?? digitsOf(p?.altJid);
}

/**
 * Why the entry rule refuses a run for this participant now, or null (criteria 14, 16).
 */
export async function entryLimit(
  tx: Tx,
  c: Conversation,
  participant: string,
  now: Date,
): Promise<'group_runs' | 'cooldown' | 'participant_runs' | null> {
  const hourAgo = new Date(now.getTime() - HOUR);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(botRuns)
    .where(and(eq(botRuns.conversationId, c.id), gt(botRuns.startedAt, hourAgo)));
  if (Number(n) >= GROUP_RUNS_PER_HOUR) return 'group_runs';
  const mine = await tx
    .select({ startedAt: botRuns.startedAt, endedAt: botRuns.endedAt })
    .from(botRuns)
    .where(
      and(
        eq(botRuns.conversationId, c.id),
        eq(botRuns.participant, participant),
        gt(botRuns.startedAt, new Date(now.getTime() - DAY)),
      ),
    );
  if (mine.length >= PARTICIPANT_RUNS_PER_DAY) return 'participant_runs';
  const cooled = new Date(now.getTime() - PARTICIPANT_COOLDOWN_MS);
  if (mine.some((r) => !r.endedAt || r.endedAt > cooled)) return 'cooldown';
  return null;
}

/** Bot messages the group may still get this hour (criterion 15). */
export async function messagesLeft(tx: Tx, c: Conversation, now: Date): Promise<number> {
  const sent = await botMessagesSince(tx, c.id, new Date(now.getTime() - HOUR));
  return Math.max(0, GROUP_MESSAGES_PER_HOUR - sent);
}

/** Bot messages of a conversation after `since` that did not fail. */
export async function botMessagesSince(
  tx: Tx,
  conversationId: string,
  since: Date,
): Promise<number> {
  const [{ n } = { n: 0 }] = await tx
    // the texts of one planned turn count once (43-bot-typing criterion 3a), each photo by itself
    .select({
      n: sql<number>`count(distinct coalesce(case when ${messages.kind} = 'text' then ${messages.payload}->'botSay'->>'turnId' end, ${messages.id}::text))`,
    })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.direction, 'out'),
        eq(messages.authorType, 'bot'),
        sql`${messages.status} is distinct from 'failed'`,
        gt(messages.createdAt, since),
      ),
    );
  return Number(n);
}

/** Model calls of this group's runs in the last 24 h reached the cap (criterion 24). */
export async function aiCallsSpent(tx: Tx, c: Conversation, now: Date): Promise<boolean> {
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiUsage)
    .innerJoin(botRuns, eq(botRuns.id, aiUsage.botRunId))
    .where(
      and(
        eq(botRuns.conversationId, c.id),
        gt(aiUsage.createdAt, new Date(now.getTime() - DAY)),
        countedCalls(),
      ),
    );
  return Number(n) >= GROUP_AI_CALLS_PER_DAY;
}

const timeOf = (m: Pick<Message, 'waTimestamp' | 'createdAt'>) =>
  (m.waTimestamp ?? m.createdAt).getTime();

/**
 * Fast replies in a run (criterion 23): the participant's consumed messages that came less than
 * `LOOP_FAST_MS` after the bot's previous message of the run.
 */
export async function fastReplies(tx: Tx, c: Conversation, run: Run): Promise<number> {
  const rows = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        gt(messages.createdAt, new Date(run.startedAt.getTime() - 60_000)),
        or(
          and(eq(messages.authorType, 'bot'), eq(messages.direction, 'out')),
          and(eq(messages.direction, 'in'), isNotNull(messages.botTurnAt)),
        ),
      ),
    );
  const bot = rows
    .filter(
      (m) => m.direction === 'out' && (m.payload as { botRunId?: string }).botRunId === run.id,
    )
    .map((m) => m.createdAt.getTime())
    .sort((a, b) => a - b);
  let fast = 0;
  for (const m of rows) {
    if (
      m.direction !== 'in' ||
      !senderIds(m.payload as GroupPayload).includes(run.participant ?? '')
    )
      continue;
    const at = timeOf(m);
    // WhatsApp's whole second can read up to 1 s before the bot's stored time
    const prev = bot.filter((b) => b <= at + 1000).pop();
    if (prev !== undefined && at - prev < LOOP_FAST_MS) fast++;
  }
  return fast;
}

/** The quote of a group message (criterion 7), as `postMessage` builds it. */
export function quoteOf(m: Message) {
  if (!m.waMessageId) return null;
  const p = m.payload as GroupPayload & Record<string, unknown>;
  const full = m.kind === 'text' ? (m.text ?? '') : previewOf({ ...m, ...p } as never);
  const participant = senderIds(p)[0];
  return {
    id: m.waMessageId,
    fromMe: false,
    text: full.length > QUOTE_MAX ? `${full.slice(0, QUOTE_MAX - 1)}…` : full,
    ...(participant ? { participant } : {}),
  };
}

/**
 * What a group turn quotes (criterion 7): the input message, else the latest message of the run's
 * participant that a run consumed.
 */
export async function quoteFor(
  tx: Tx,
  c: Conversation,
  run: Run,
  inputId: string | null,
): Promise<ReturnType<typeof quoteOf>> {
  if (inputId) {
    const [m] = await tx.select().from(messages).where(eq(messages.id, inputId));
    if (m) return quoteOf(m);
  }
  const rows = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'in'),
        isNotNull(messages.botTurnAt),
        gt(messages.botTurnAt, new Date(run.startedAt.getTime() - 60_000)),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.botTurnAt))
    .limit(30);
  const m = rows.find((r) => senderIds(r.payload as GroupPayload).includes(run.participant ?? ''));
  return m ? quoteOf(m) : null;
}

/**
 * The group must wait for a person at the run's end (criterion 20): a call to the business no bot
 * run consumed (a non-`fromMe` message mentioning the number or everyone, or replying to the
 * business) since an attendant or the phone last wrote or an attendant resolved, before the run
 * (at most 24 h back; the bot's own messages answer nobody else, review F1), or the run's
 * participant wrote after the bot's last message of the run (review F2).
 */
export async function pendingCall(tx: Tx, c: Conversation, run: Run): Promise<boolean> {
  if (await participantWroteLast(tx, c, run)) return true;
  const floor = new Date(run.startedAt.getTime() - DAY);
  const [lastOut] = await tx
    .select({ at: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        lt(messages.createdAt, run.startedAt),
        or(
          and(
            eq(messages.direction, 'out'),
            inArray(messages.authorType, ['user', 'phone']),
            notAutomatic(),
            sql`${messages.status} is distinct from 'failed'`,
          ),
          and(
            eq(messages.direction, 'internal'),
            eq(messages.kind, 'event'),
            sql`${messages.payload}->>'event' = 'resolve'`,
          ),
        ),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const since = lastOut && lastOut.at > floor ? lastOut.at : floor;
  const [call] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'in'),
        isNull(messages.botTurnAt),
        gt(messages.createdAt, since),
        sql`(${messages.payload}->>'mentionsMe' = 'true' or ${messages.payload}->>'mentionAll' = 'true' or ${messages.payload}->>'repliesToMe' = 'true')`,
      ),
    )
    .limit(1);
  return !!call;
}

/** The run's participant wrote after the bot's last message of the run (criterion 20). */
async function participantWroteLast(tx: Tx, c: Conversation, run: Run): Promise<boolean> {
  if (!run.participant) return false;
  const [lastBot] = await tx
    .select({ at: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'out'),
        eq(messages.authorType, 'bot'),
        sql`${messages.payload}->>'botRunId' = ${run.id}`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const since = lastBot?.at ?? run.startedAt;
  const later = await tx
    .select({ payload: messages.payload })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'in'),
        gt(messages.createdAt, since),
      ),
    )
    .limit(200);
  return later.some((m) => senderIds(m.payload as GroupPayload).includes(run.participant ?? ''));
}

/** The context of a group AI turn (criterion 27): only what this run consumed and sent. */
export async function groupContextRows(tx: Tx, c: Conversation, run: Run): Promise<Message[]> {
  const rows = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        gt(messages.createdAt, new Date(run.startedAt.getTime() - 60_000)),
        notStruck(),
        or(
          and(eq(messages.direction, 'out'), sql`${messages.payload}->>'botRunId' = ${run.id}`),
          and(
            eq(messages.direction, 'in'),
            isNotNull(messages.botTurnAt),
            gt(messages.botTurnAt, new Date(run.startedAt.getTime() - 60_000)),
          ),
        ),
      ),
    )
    .orderBy(
      desc(messages.createdAt),
      desc(sql`coalesce(${messages.botTurnAt}, ${messages.createdAt})`),
      desc(messages.id),
    )
    .limit(60);
  return rows
    .filter(
      (m) =>
        m.direction === 'out' ||
        senderIds(m.payload as GroupPayload).includes(run.participant ?? ''),
    )
    .slice(0, 30)
    .reverse();
}

// ------------------------------------------------------------------ settings (criteria 2, 30, 31)

export interface GroupBotSettings {
  agentId: string | null;
  agentName: string | null;
  keywords: string[];
  participantMode: ParticipantMode;
  participants: string[];
}

export interface GroupBotInput {
  agentId: string | null;
  keywords: string[];
  participantMode: ParticipantMode;
  participants: string[];
}

export async function groupBotSettings(tx: Tx, g: Group): Promise<GroupBotSettings> {
  const [a] = g.botAgentId
    ? await tx
        .select({ name: botAgents.name })
        .from(botAgents)
        .where(eq(botAgents.id, g.botAgentId))
    : [];
  return {
    agentId: a ? g.botAgentId : null,
    agentName: a?.name ?? null,
    keywords: g.botKeywords,
    participantMode: g.botParticipantMode as ParticipantMode,
    participants: g.botParticipants,
  };
}

/** Trimmed, without empty or repeated (case and accents ignored) keywords; null when invalid. */
export function cleanKeywords(raw: readonly string[]): string[] | null {
  if (raw.length > GROUP_KEYWORDS_MAX) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of raw) {
    const t = k.trim().replace(/\s+/g, ' ');
    if (t.length < GROUP_KEYWORD_MIN || t.length > GROUP_KEYWORD_MAX) return null;
    const f = foldText(t);
    if (seen.has(f)) continue;
    seen.add(f);
    out.push(t);
  }
  return out;
}

const JID_RE = /^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/;

/**
 * Saves a group's bot (criteria 2, 30): only who manages the workspace's CRM; the flow must be one of
 * the workspace's; picking or changing it moves `bot_since` so older messages never call it.
 */
export async function setGroupBot(
  tx: Tx,
  actor: Actor,
  conversationId: string,
  input: GroupBotInput,
): Promise<{ bot: GroupBotSettings; changed: Changed; agentChanged: boolean }> {
  const [c] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!c?.groupId) throw new InboxError(404, 'not_found');
  assertCanManage(actor, c.workspaceId);
  const keywords = cleanKeywords(input.keywords);
  const participants = [...new Set(input.participants)];
  if (
    !keywords ||
    !['all', 'only', 'except'].includes(input.participantMode) ||
    participants.length > BOT_PARTICIPANTS_MAX ||
    participants.some((p) => !JID_RE.test(p))
  ) {
    throw new InboxError(400, 'invalid_group_bot');
  }
  const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId)).for('update');
  if (!g) throw new InboxError(404, 'not_found');
  let agentName: string | null = null;
  if (input.agentId) {
    const [a] = await tx
      .select({ id: botAgents.id, name: botAgents.name, kind: botAgents.kind })
      .from(botAgents)
      .where(and(eq(botAgents.id, input.agentId), eq(botAgents.workspaceId, c.workspaceId)));
    if (!a || a.kind !== 'flow') throw new InboxError(422, 'invalid_agent');
    agentName = a.name;
  }
  const now = new Date();
  const [row] = await tx
    .update(waGroups)
    .set({
      botAgentId: input.agentId,
      botKeywords: keywords,
      botParticipantMode: input.participantMode,
      botParticipants: participants,
      ...(input.agentId && input.agentId !== g.botAgentId ? { botSince: now } : {}),
      ...(!input.agentId ? { botSince: null } : {}),
      updatedAt: now,
    })
    .where(eq(waGroups.id, g.id))
    .returning();
  if (!row) throw new InboxError(404, 'not_found');
  await audit(tx, actor, {
    workspaceId: c.workspaceId,
    action: 'group.bot',
    targetType: 'conversation',
    targetId: c.id,
    detail: { agent: agentName, keywords: keywords.length, mode: input.participantMode },
  });
  return {
    bot: await groupBotSettings(tx, row),
    changed: { workspaceId: c.workspaceId, conversationId: c.id },
    agentChanged: (input.agentId ?? null) !== (g.botAgentId ?? null),
  };
}
