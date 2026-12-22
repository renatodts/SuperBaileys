import {
  checkFlow,
  isWithinHours,
  type RunState,
  type WeeklyHours,
} from '@superbaileys/bot-engine';
import { and, eq, exists, gt, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { botAgents, botRuns, contacts, conversations, messages, queues } from './schema.js';
import { withTenant } from './tenant.js';

// The bot linked to an inbox queue (75-queue-bot, AD-095). `conversations.queue_bot_at` is an
// entry: the conversation got into the queue and the queue's bot has not started yet. An entry
// starts one run, whatever the re-entry window says; `bot_hold` keeps the bot out afterwards.

type Conversation = typeof conversations.$inferSelect;
type Run = typeof botRuns.$inferSelect;
type Agent = typeof botAgents.$inferSelect;

/** Runs of queue bots a conversation may have in 24 h before a bot's transfer starts no more. */
export const QUEUE_BOT_RUNS_PER_DAY = 3;
const DAY_MS = 24 * 3600_000;

/** The run's flow, or the one it continued in: neither starts again by its own transfer. */
const ranFlow = (run: Run | null, state: RunState | undefined, agentId: string): boolean =>
  run?.agentId === agentId || state?.flowId === agentId;

/** Which flow answers a conversation, and through what. */
export interface BotSource {
  agent: Agent;
  /** Older messages never start it; null when the source has no such moment (a webhook). */
  linkedAt: Date | null;
  queue: { id: string; name: string } | null;
}

/** The queue's bot; null with none, or with one that is off or invalid, which counts as none. */
export async function queueBot(
  tx: Tx,
  queueId: string,
): Promise<(BotSource & { queue: { id: string; name: string } }) | null> {
  const [r] = await tx
    .select({ agent: botAgents, id: queues.id, name: queues.name, linkedAt: queues.botLinkedAt })
    .from(queues)
    .innerJoin(botAgents, eq(botAgents.id, queues.botAgentId))
    .where(eq(queues.id, queueId));
  if (!r?.linkedAt || !r.agent.active || !checkFlow(r.agent.flow).ok) return null;
  return { agent: r.agent, linkedAt: r.linkedAt, queue: { id: r.id, name: r.name } };
}

/** The conversation's entry can still be answered: the same link as when it got in. */
export const entryServed = (c: Conversation, s: BotSource | null): boolean =>
  !!c.queueBotAt && !!s?.queue && !!s.linkedAt && s.linkedAt <= c.queueBotAt;

/**
 * Whether a run that ends in a "Transfer to queue" block leaves an entry for the bot of `queueId`
 * (criteria 5, 10, 11): never for the bot or the queue of the run itself, nor past the limit.
 */
export async function entryAfterRun(
  tx: Tx,
  c: Conversation,
  run: Run,
  /** As the run ends, which its row may not say yet. */
  state: RunState,
  queueId: string,
  now: Date,
): Promise<'enter' | 'limit' | 'none'> {
  if (c.groupId || c.botOff || (await contactOff(tx, c))) return 'none';
  const bot = await queueBot(tx, queueId);
  if (!bot || ranFlow(run, state, bot.agent.id) || run.queueId === queueId) return 'none';
  const from = new Date(now.getTime() - DAY_MS);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(botRuns)
    .where(
      and(
        eq(botRuns.conversationId, c.id),
        eq(botRuns.trigger, 'queue'),
        gt(botRuns.startedAt, c.botSince && c.botSince > from ? c.botSince : from),
      ),
    );
  return n >= QUEUE_BOT_RUNS_PER_DAY ? 'limit' : 'enter';
}

/** Whether a person's transfer leaves an entry; `run` is the one the transfer ends. */
export async function entryAfterMove(
  tx: Tx,
  c: Conversation,
  run: Run | null,
  queueId: string,
): Promise<boolean> {
  if (c.groupId || c.botOff || (await contactOff(tx, c))) return false;
  const bot = await queueBot(tx, queueId);
  const state = run?.state as RunState | undefined;
  return !!bot && run?.queueId !== queueId && !ranFlow(run, state, bot.agent.id);
}

async function contactOff(tx: Tx, c: Conversation): Promise<boolean> {
  if (!c.contactId) return true;
  const [p] = await tx
    .select({ off: contacts.botDisabled })
    .from(contacts)
    .where(eq(contacts.id, c.contactId));
  return p?.off !== false;
}

/** When the bot may start on an entry by itself, or null while its hours keep it out. */
export function entryDue(agent: Agent, enteredAt: Date, now: Date): Date | null {
  if (agent.entryMode === 'off_hours') {
    return isWithinHours(agent.hours as WeeklyHours, agent.timezone, now) ? null : enteredAt;
  }
  if (agent.entryMode === 'after_minutes') {
    return new Date(enteredAt.getTime() + (agent.entryMinutes ?? 5) * 60_000);
  }
  return enteredAt;
}

/** Due for more than a day: a stopped worker writes to nobody hours later (criterion 5). */
export const entryLate = (due: Date, now: Date): boolean => now.getTime() - due.getTime() > DAY_MS;

export interface QueueEntry {
  agencyId: string;
  companyId: string;
  conversationId: string;
  enteredAt: string;
}

/**
 * Entries a `bot.enter` job must look at now (criterion 5): due, or no longer served, which the
 * job turns into a hold. A customer silent for a day when it entered, or an entry due more than a
 * day ago, is left for when they write.
 */
export async function queueEntriesDue(
  appDb: Db,
  now: Date = new Date(),
  onError?: (companyId: string, err: unknown) => void,
): Promise<QueueEntry[]> {
  const companies = await appDb.execute<{ agency_id: string; company_id: string }>(
    sql`select agency_id, company_id from queue_bot_entries()`,
  );
  const out: QueueEntry[] = [];
  for (const co of companies) {
    const t = { agencyId: co.agency_id, companyIds: [co.company_id] };
    try {
      const rows = await withTenant(appDb, t, (tx) =>
        tx
          .select({
            id: conversations.id,
            at: conversations.queueBotAt,
            linkedAt: queues.botLinkedAt,
            agent: botAgents,
            recent: exists(
              tx
                .select({ one: sql`1` })
                .from(messages)
                .where(
                  and(
                    eq(messages.conversationId, conversations.id),
                    eq(messages.direction, 'in'),
                    sql`${messages.createdAt} >= ${conversations.queueBotAt} - interval '24 hours'`,
                  ),
                ),
            ).mapWith(Boolean),
          })
          .from(conversations)
          .leftJoin(queues, eq(queues.id, conversations.queueId))
          .leftJoin(botAgents, eq(botAgents.id, queues.botAgentId))
          .where(
            and(
              eq(conversations.companyId, co.company_id),
              isNotNull(conversations.queueBotAt),
              eq(conversations.status, 'waiting'),
            ),
          )
          .orderBy(conversations.queueBotAt, conversations.id),
      );
      for (const r of rows) {
        if (!r.at) continue;
        const served = !!r.agent?.active && !!r.linkedAt && r.linkedAt <= r.at;
        if (served && r.agent) {
          const due = entryDue(r.agent, r.at, now);
          if (!r.recent || !due || due > now || entryLate(due, now)) continue;
        }
        out.push({
          agencyId: co.agency_id,
          companyId: co.company_id,
          conversationId: r.id,
          enteredAt: r.at.toISOString(),
        });
      }
    } catch (err) {
      onError?.(co.company_id, err);
    }
  }
  return out;
}
