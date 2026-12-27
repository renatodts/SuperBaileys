import { and, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { notAutomatic } from './automatic.js';
import {
  type BotOutcome,
  type BotSend,
  none,
  owedSchedule,
  owedSummary,
  sendOfRow,
} from './bot.js';
import { commitPending, dropPending, mcpOwedOf, pendingOf } from './bot-pending.js';
import type { Db, Tx } from './client.js';
import { type Changed, type InboxTenant, type ReadReceipts, takeBotReadReceipts } from './inbox.js';
import {
  botAgents,
  botRuns,
  contacts,
  conversations,
  departments,
  messages,
  waGroups,
  waNumbers,
} from './schema.js';
import { withTenant } from './tenant.js';

// "Simulate an attendant" (43-bot-typing, AD-059): a flow agent with the switch on plans each bot
// message with a wait and a typing time; delayed `bot.say` jobs show "typing…" and send it, each
// re-checking under the conversation lock that the bot still has the conversation.

/** Typing time per character, and its bounds (criterion 4). */
export const SAY_MS_PER_CHAR = 50;
export const SAY_TYPING_MIN_MS = 1_500;
export const SAY_TYPING_MAX_MS = 15_000;
/** Pause between two messages of one turn, before the next one's typing (criterion 4). */
export const SAY_GAP_MIN_MS = 1_000;
export const SAY_GAP_MAX_MS = 2_000;
/** A new turn starts at least this long after the conversation's last planned message (criterion 6). */
export const SAY_AFTER_MS = 1_000;
/** WhatsApp drops "typing" after about 10 s: refresh it this often while typing lasts (criterion 5). */
export const SAY_TYPING_REFRESH_MS = 8_000;
/** A planned message this late is failed `bot_expired`, never sent out of context (criterion 12a). */
export const SAY_OVERDUE_MS = 10 * 60_000;
/** Bounds of `bot_agents.reply_delay_*_s` (criterion 2). */
export const REPLY_DELAY_MIN_S = 1;
export const REPLY_DELAY_MAX_S = 120;

/**
 * The bot's first message of a run leaves at least this long after the customer's
 * (109-opening-wait, AD-128): the WhatsApp Business app sends its greeting about a second after
 * the customer writes, and it must come first.
 */
export const OPENING_WAIT_MS = 5_000;

/** `messages.payload.botSay` of a planned bot message. */
export interface BotSayPlan {
  plannedAt: string;
  typingAt: string;
  dueAt: string;
  /** The first message's client id: the turn's messages count once toward the limits (criterion 3a). */
  turnId: string;
  /** Set once the send step queued the message (criterion 7). */
  queued?: true;
}

export interface SaySettings {
  minSeconds: number;
  maxSeconds: number;
}

/** The typing time a text gets (criterion 4). */
export function typingMs(text: string): number {
  return Math.min(
    SAY_TYPING_MAX_MS,
    Math.max(SAY_TYPING_MIN_MS, [...text].length * SAY_MS_PER_CHAR),
  );
}

const between = (min: number, max: number, rand: () => number) =>
  min + Math.round((max - min) * Math.min(1, Math.max(0, rand())));

/**
 * When each text of a turn shows "typing" and is sent (criteria 4, 6): the first after a random
 * wait in the range counted from `start` (the customer message, or now), and never before its own
 * typing time from now; each next one a short pause plus its typing after the previous.
 * `after` is the conversation's last planned message still waiting: the turn goes after it.
 * `notBefore` holds the first text back (the opening wait of a run).
 */
export function planSays(
  texts: string[],
  settings: SaySettings,
  o: { now: Date; start?: Date | null; after?: Date | null; notBefore?: Date | null },
  rand: () => number = Math.random,
): { typingAt: Date; dueAt: Date }[] {
  const now = o.now.getTime();
  let start = o.start ? Math.min(o.start.getTime(), now) : now;
  if (o.after) start = Math.max(start, o.after.getTime() + SAY_AFTER_MS);
  const out: { typingAt: Date; dueAt: Date }[] = [];
  let prev = 0;
  texts.forEach((text, i) => {
    const typing = typingMs(text);
    let due: number;
    if (i === 0) {
      const wait = between(settings.minSeconds * 1000, settings.maxSeconds * 1000, rand);
      due = Math.max(start + wait, now + typing, o.notBefore?.getTime() ?? 0);
    } else {
      due = prev + between(SAY_GAP_MIN_MS, SAY_GAP_MAX_MS, rand) + typing;
    }
    out.push({ typingAt: new Date(due - typing), dueAt: new Date(due) });
    prev = due;
  });
  return out;
}

/** A first turn with no simulation: sent at `at`, in order, with no "typing" (109-opening-wait). */
export function planOpening(texts: string[], at: Date): { typingAt: Date; dueAt: Date }[] {
  return texts.map((_, i) => {
    const due = new Date(at.getTime() + i * SAY_GAP_MIN_MS);
    return { typingAt: due, dueAt: due };
  });
}

/** The moments "typing" is sent for a plan: at `typingAt`, then every 8 s while more than 10 s remain. */
export function typingMoments(plan: { typingAt: Date; dueAt: Date }): Date[] {
  const out: Date[] = [];
  const due = plan.dueAt.getTime();
  for (let t = plan.typingAt.getTime(); ; t += SAY_TYPING_REFRESH_MS) {
    out.push(new Date(t));
    if (due - t <= SAY_TYPING_REFRESH_MS + 2_000) break;
  }
  return out;
}

/** Whether a stored settings pair is valid (criterion 2). */
export function validReplyDelay(min: unknown, max: unknown): boolean {
  const ok = (n: unknown) =>
    typeof n === 'number' &&
    Number.isInteger(n) &&
    n >= REPLY_DELAY_MIN_S &&
    n <= REPLY_DELAY_MAX_S;
  return ok(min) && ok(max) && (min as number) <= (max as number);
}

/**
 * A bot message that never left (cancelled, expired, re-evaluated): the AI does not read it
 * (56-bot-reevaluate criterion 9).
 */
export const notStruck = () =>
  sql`not (${messages.authorType} = 'bot' and ${messages.status} = 'failed' and ${messages.failureReason} in ('bot_cancelled', 'bot_expired', 'bot_reevaluated'))`;

/** A bot message still planned: pending, with a plan, not yet queued. */
export const plannedWhere = (conversationId: string) =>
  and(
    eq(messages.conversationId, conversationId),
    eq(messages.direction, 'out'),
    eq(messages.authorType, 'bot'),
    eq(messages.status, 'pending'),
    sql`${messages.payload} ? 'botSay'`,
    sql`not (${messages.payload}->'botSay' ? 'queued')`,
  );

const sayOf = (payload: unknown): BotSayPlan | null => {
  const s = (payload as { botSay?: BotSayPlan } | null)?.botSay;
  return s && typeof s.dueAt === 'string' ? s : null;
};

/**
 * Fails planned messages that are long overdue (criterion 12a) and returns the latest `dueAt` of
 * those still planned, so a new turn goes after them (criterion 6).
 */
export async function latestPlannedDue(
  tx: Tx,
  conversationId: string,
  now: Date,
  runId?: string,
): Promise<Date | null> {
  const rows = await tx
    .select({ id: messages.id, payload: messages.payload })
    .from(messages)
    .where(
      and(
        plannedWhere(conversationId),
        ...(runId ? [sql`${messages.payload}->>'botRunId' = ${runId}`] : []),
      ),
    );
  let latest: number | null = null;
  const stale: string[] = [];
  for (const r of rows) {
    const s = sayOf(r.payload);
    if (!s) continue;
    const due = Date.parse(s.dueAt);
    if (now.getTime() - due > SAY_OVERDUE_MS) stale.push(r.id);
    else latest = latest === null ? due : Math.max(latest, due);
  }
  if (stale.length > 0) await failSays(tx, stale, 'bot_expired');
  return latest === null ? null : new Date(latest);
}

/**
 * Fails planned messages; a turn that loses one loses its pending actions too (56-bot-reevaluate
 * criterion 3).
 */
export async function failSays(
  tx: Tx,
  ids: string[],
  reason: 'bot_cancelled' | 'bot_expired' | 'bot_reevaluated',
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await tx
    .update(messages)
    .set({ status: 'failed', failureReason: reason })
    .where(and(inArray(messages.id, ids), eq(messages.status, 'pending')))
    .returning({ conversationId: messages.conversationId, payload: messages.payload });
  const turns = new Map<string, string[]>();
  for (const r of rows) {
    const turnId = sayOf(r.payload)?.turnId;
    if (!turnId) continue;
    turns.set(r.conversationId, [...(turns.get(r.conversationId) ?? []), turnId]);
  }
  for (const [conversationId, turnIds] of turns) {
    if (!(await dropPending(tx, conversationId, turnIds))) continue;
    // the rest of a dropped turn never leaves alone: a handoff text without the handoff (review 2)
    await tx
      .update(messages)
      .set({ status: 'failed', failureReason: reason })
      .where(
        and(
          plannedWhere(conversationId),
          inArray(sql<string>`${messages.payload}->'botSay'->>'turnId'`, turnIds),
        ),
      );
  }
}

/**
 * Cancels every planned bot message of the conversation (criterion 9): a person took or moved
 * it, the bot was switched off in it, or the run ended for a person. Returns how many.
 */
export async function cancelSays(tx: Tx, conversationId: string): Promise<number> {
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(plannedWhere(conversationId));
  if (rows.length === 0) return 0;
  await failSays(
    tx,
    rows.map((r) => r.id),
    'bot_cancelled',
  );
  return rows.length;
}

/**
 * An automatic reply that came while the bot's messages are planned reaches the customer before
 * them, so they move behind it in the chat (109-opening-wait criterion 6). Not once the customer
 * wrote again: the AI would read the bot's message as coming after those words. True when moved.
 */
export async function moveSaysBehind(
  tx: Tx,
  conversationId: string,
  greetingAt: Date,
): Promise<boolean> {
  const [first] = await tx
    .select({ at: sql<string | null>`min(${messages.createdAt})` })
    .from(messages)
    .where(plannedWhere(conversationId));
  if (!first?.at) return false;
  // they keep the order they leave in
  const moved = await tx
    .update(messages)
    .set({
      createdAt: sql`${new Date(greetingAt.getTime() + 1).toISOString()}::timestamptz + (${messages.createdAt} - ${first.at}::timestamptz)`,
    })
    .where(
      and(
        plannedWhere(conversationId),
        lte(messages.createdAt, greetingAt),
        sql`not exists (select 1 from messages later where later.conversation_id = ${conversationId} and later.direction = 'in' and later.created_at > ${messages.createdAt})`,
      ),
    )
    .returning({ id: messages.id });
  return moved.length > 0;
}

export interface SayRef extends InboxTenant {
  conversationId: string;
  messageId: string;
  step: 'typing' | 'send';
}

/** What a `bot.say` step asks its caller to do after the commit. */
export type SayOutcome =
  | { kind: 'none' }
  | { kind: 'cancelled'; changed: Changed; presence: PresenceTarget | null }
  | { kind: 'presence'; presence: PresenceTarget; read: ReadReceipts | null }
  | {
      kind: 'send';
      send: BotSend;
      changed: Changed;
      outcome: BotOutcome | null;
      /** Read receipts to queue first (AD-074): none left when the typing step read them. */
      read?: ReadReceipts | null;
    };

export interface PresenceTarget extends InboxTenant {
  numberId: string;
  to: string;
}

type Conversation = typeof conversations.$inferSelect;

/**
 * The guard of a planned message at each step (criteria 10, 11): the bot still has the
 * conversation, no person or the business phone wrote after the plan, the run's agent is still
 * active and linked, the contact is not "Don't use bot". Returns the recipient, or null to cancel.
 */
async function guard(
  tx: Tx,
  c: Conversation,
  plan: BotSayPlan,
  runId: string | undefined,
  /** A claimed message of a committed turn: the run may have ended with it (a handoff). */
  claimed = false,
): Promise<string | null> {
  if (c.ownerType === 'user' || c.botOff) return null;
  const [human] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'out'),
        inArray(messages.authorType, ['user', 'phone']),
        notAutomatic(),
        gt(messages.createdAt, new Date(plan.plannedAt)),
      ),
    )
    .limit(1);
  if (human) return null;
  const [run] = runId ? await tx.select().from(botRuns).where(eq(botRuns.id, runId)) : [];
  if (!run?.agentId) return null;
  if (claimed) return recipientOfRow(tx, c);
  const [agent] = await tx.select().from(botAgents).where(eq(botAgents.id, run.agentId));
  if (!agent?.active) return null;
  if (c.groupId) {
    const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId));
    if (!g || g.leftAt || g.botAgentId !== agent.id) return null;
    return g.jid;
  }
  // a webhook's run belongs to the webhook's flow, whatever flow the number has (51 criterion 30)
  if (run.trigger !== 'webhook') {
    // a department's to that department (75-queue-bot), any other to the number
    const [link] =
      run.trigger === 'department'
        ? await tx
            .select({ agentId: departments.botAgentId })
            .from(departments)
            .where(eq(departments.id, run.departmentId ?? c.id))
        : await tx
            .select({ agentId: waNumbers.botAgentId })
            .from(waNumbers)
            .where(eq(waNumbers.id, c.waNumberId));
    if (link?.agentId !== agent.id) return null;
  }
  const [contact] = c.contactId
    ? await tx.select().from(contacts).where(eq(contacts.id, c.contactId))
    : [];
  if (!contact || contact.botDisabled) return null;
  return contact.jid ?? contact.lid ?? null;
}

/**
 * One `bot.say` step (criteria 7, 8, 10-12, 12a), under the conversation lock: a `typing` step
 * asks for a presence update; a `send` step hands back the message to queue (the caller queues it
 * with its `clientMessageId`, then calls `markSayQueued`). A failed guard cancels the message.
 */
export async function botSayStep(
  appDb: Db,
  ref: SayRef,
  now: Date = new Date(),
): Promise<SayOutcome> {
  return withTenant(appDb, { workspaceIds: [ref.workspaceId] }, async (tx) => {
    const [c] = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, ref.conversationId))
      .for('update');
    if (!c) return { kind: 'none' };
    const [m] = await tx.select().from(messages).where(eq(messages.id, ref.messageId));
    if (!m || m.conversationId !== c.id || m.status !== 'pending') return { kind: 'none' };
    const plan = sayOf(m.payload);
    if (!plan) return { kind: 'none' };
    const tenant = { workspaceId: c.workspaceId };
    const changed: Changed = { ...tenant, conversationId: c.id };
    const sendOf = (to: string): BotSend => sendOfRow(c, m, to);
    const runId = (m.payload as { botRunId?: string }).botRunId;
    if (plan.queued) {
      // claimed by a send step that may have stopped before queueing: queue it again, deduped by
      // its client id (56-bot-reevaluate break H2), and ask again for what the commit owed
      // (review 1); never a second commit. A person who took over since stops it (review 4).
      if (ref.step !== 'send') return { kind: 'none' };
      const to = await guard(tx, c, plan, runId, true);
      if (!to) return { kind: 'none' };
      return {
        kind: 'send',
        changed,
        send: sendOf(to),
        outcome: await owedAgain(tx, c, runId, plan),
      };
    }
    const to = await guard(tx, c, plan, runId);
    if (!to) {
      await failSays(tx, [m.id], 'bot_cancelled');
      return { kind: 'cancelled', changed, presence: null };
    }
    if (now.getTime() - Date.parse(plan.dueAt) > SAY_OVERDUE_MS) {
      await failSays(tx, [m.id], 'bot_expired');
      return { kind: 'cancelled', changed, presence: null };
    }
    if (ref.step === 'typing') {
      // a late typing step after its message is due does nothing (the send step follows)
      if (now.getTime() >= Date.parse(plan.dueAt)) return { kind: 'none' };
      // a person reads before typing: the customer's messages so far (AD-074)
      const read = await takeBotReadReceipts(tx, c.id, { before: new Date(plan.plannedAt) });
      return { kind: 'presence', presence: { ...tenant, numberId: c.waNumberId, to }, read };
    }
    // a typing step that never ran is read now, before a commit can end the run (AD-074)
    const read = await takeBotReadReceipts(tx, c.id, { before: new Date(plan.plannedAt) });
    // claim the message and, when it was the turn's last one waiting, commit the turn's actions
    // in the same transaction, before the send is queued (56-bot-reevaluate criterion 2)
    await tx
      .update(messages)
      .set({ payload: sql`jsonb_set(${messages.payload}, '{botSay,queued}', 'true'::jsonb)` })
      .where(eq(messages.id, m.id));
    // the turn commits once none of its messages is left unqueued, whatever order the steps ran
    const [left] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(plannedWhere(c.id), sql`${messages.payload}->'botSay'->>'turnId' = ${plan.turnId}`),
      )
      .limit(1);
    const outcome = !left && runId ? await commitPending(tx, c, runId, plan.turnId) : null;
    return { kind: 'send', changed, send: sendOf(to), outcome, read };
  });
}

/** What a committed turn owed, asked again by a retried send step (review 1); jobs dedupe. */
async function owedAgain(
  tx: Tx,
  c: Conversation,
  runId: string | undefined,
  plan: BotSayPlan,
): Promise<BotOutcome | null> {
  const [run] = runId ? await tx.select().from(botRuns).where(eq(botRuns.id, runId)) : [];
  if (!run) return null;
  const out = none();
  const mcp = mcpOwedOf(run.state);
  if (mcp && mcp.turnId === plan.turnId) out.schedule.mcp = mcp;
  if (!run.endedAt && !pendingOf(run.state)) {
    out.schedule = { ...(await owedSchedule(tx, c, run)), ...out.schedule };
  } else if (run.endedAt) {
    const { workspaceId, id: conversationId } = c;
    const ref = { workspaceId, conversationId, runId: run.id };
    out.schedule = { ...(await owedSummary(tx, ref)), ...out.schedule };
  }
  return out;
}

/** The recipient of a conversation's planned message claimed before (group or contact). */
async function recipientOfRow(tx: Tx, c: Conversation): Promise<string | null> {
  if (c.groupId) {
    const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId));
    return g?.jid ?? null;
  }
  const [contact] = c.contactId
    ? await tx.select().from(contacts).where(eq(contacts.id, c.contactId))
    : [];
  return contact ? (contact.jid ?? contact.lid ?? null) : null;
}

/** After the send step queued the message: marks it so no later step or retry acts again (criterion 7). */
export async function markSayQueued(
  appDb: Db,
  ref: Pick<SayRef, 'workspaceId' | 'messageId'>,
): Promise<void> {
  await withTenant(appDb, { workspaceIds: [ref.workspaceId] }, async (tx) => {
    await tx
      .update(messages)
      .set({
        payload: sql`jsonb_set(${messages.payload}, '{botSay,queued}', 'true'::jsonb)`,
      })
      .where(and(eq(messages.id, ref.messageId), sql`${messages.payload} ? 'botSay'`));
  });
}

/** Planned messages of a conversation with their plans, newest first (retries, criterion 12). */
export async function plannedMessages(tx: Tx, conversationId: string, inputId?: string) {
  const rows = await tx
    .select()
    .from(messages)
    .where(
      and(
        plannedWhere(conversationId),
        ...(inputId ? [sql`${messages.payload}->>'botInputId' = ${inputId}`] : []),
      ),
    )
    .orderBy(desc(messages.createdAt));
  return rows.flatMap((m) => {
    const plan = sayOf(m.payload);
    return plan ? [{ message: m, plan }] : [];
  });
}
