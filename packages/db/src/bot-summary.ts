import type { Connection } from '@superbaileys/ai/rules';
import {
  type AiPromptMessage,
  type RunState,
  readSummary,
  SUMMARY_MESSAGES,
  SUMMARY_NOTE_TITLE,
  summaryMessages,
} from '@superbaileys/bot-engine';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { aiIsOff } from './ai-off.js';
import { notAutomatic } from './automatic.js';
import { type Conversation, lockConversation } from './bot.js';
import { agentConnection, agentTemperature, contextFrom } from './bot-ai.js';
import { notStruck } from './bot-say.js';
import type { Db, Tx } from './client.js';
import type { Changed } from './inbox.js';
import { aiAgents, aiUsage, botAgents, botRuns, messages } from './schema.js';
import { withTenant } from './tenant.js';
import type { AuthCipher } from './wa-crypto.js';

// The summary of a service a bot closed by itself (134-continuous-bot S2, AD-153). It is an internal
// note of the conversation, so erasure, retention, merge and the removal of a number treat it.

export interface SummaryRef {
  workspaceId: string;
  conversationId: string;
  runId: string;
}

export interface SummaryCall {
  conn: Connection;
  connectionId: string;
  aiAgentId: string;
  model: string;
  temperature?: number;
  maxTokens: number;
  messages: AiPromptMessage[];
}

/** Room for the summary with a model that thinks before writing. */
const MIN_TOKENS = 1000;

const isSummary = () => sql`${messages.payload}->>'aiSummary' = 'true'`;

/**
 * The newest summary before `at`, unless a person resolved or wrote since: then the talk went on
 * without it. Ordered by the end of its service, whenever its job ran.
 */
export async function lastSummary(
  tx: Tx,
  c: Pick<Conversation, 'id'>,
  at: Date,
): Promise<string | null> {
  const endedAt = sql<string>`${messages.payload}->>'endedAt'`;
  const [note] = await tx
    .select({ text: messages.text, endedAt })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'internal'),
        isNull(messages.deletedAt),
        isSummary(),
        sql`${endedAt} <= ${at.toISOString()}`,
      ),
    )
    .orderBy(desc(endedAt))
    .limit(1);
  if (!note?.text) return null;
  const [person] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        gt(messages.createdAt, new Date(note.endedAt)),
        or(
          and(
            eq(messages.direction, 'out'),
            inArray(messages.authorType, ['user', 'phone']),
            notAutomatic(),
          ),
          and(eq(messages.kind, 'event'), sql`${messages.payload}->>'event' = 'resolve'`),
        ),
      ),
    )
    .limit(1);
  if (person) return null;
  return note.text.replace(`${SUMMARY_NOTE_TITLE}\n`, '');
}

/** The closed run, when its summary may still be made (criterion 7). */
async function owing(tx: Tx, c: Conversation, ref: SummaryRef) {
  const [row] = await tx
    .select({ run: botRuns })
    .from(botRuns)
    .innerJoin(botAgents, eq(botAgents.id, botRuns.agentId))
    .where(
      and(
        eq(botRuns.id, ref.runId),
        eq(botRuns.conversationId, c.id),
        isNotNull(botRuns.endedAt),
        eq(botAgents.continuous, true),
      ),
    );
  const run = row?.run;
  if (!run?.endedAt || !(run.state as RunState).closed || c.groupId || !c.contactId) return null;
  if (await aiIsOff(tx, c.workspaceId, { contactId: c.contactId })) return null;
  const [done] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        isSummary(),
        sql`${messages.payload}->>'botRunId' = ${run.id}`,
      ),
    )
    .limit(1);
  return done ? null : { ...run, endedAt: run.endedAt };
}

/**
 * The end of the service before this run: what the customer wrote while the bot waited to step in, or
 * before a department got them, is of this one.
 */
async function startOfService(tx: Tx, c: Conversation, startedAt: Date): Promise<Date> {
  const [run] = await tx
    .select({ at: botRuns.endedAt })
    .from(botRuns)
    .where(and(eq(botRuns.conversationId, c.id), lt(botRuns.endedAt, startedAt)))
    .orderBy(desc(botRuns.endedAt))
    .limit(1);
  const [resolved] = await tx
    .select({ at: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.kind, 'event'),
        sql`${messages.payload}->>'event' = 'resolve'`,
        lt(messages.createdAt, startedAt),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return new Date(Math.max(run?.at?.getTime() ?? 0, resolved?.at.getTime() ?? 0));
}

/** What the call needs (criterion 6), or null when none is made. */
export async function prepareSummary(
  appDb: Db,
  cipher: AuthCipher,
  ref: SummaryRef,
): Promise<SummaryCall | null> {
  return withTenant(appDb, { workspaceIds: [ref.workspaceId] }, async (tx) => {
    const c = await lockConversation(tx, ref.conversationId);
    const run = c && (await owing(tx, c, ref));
    if (!c || !run) return null;
    // the AI that talked last; a deleted one leaves the service without a summary
    const [ai] = await tx
      .select({ agent: aiAgents })
      .from(aiUsage)
      .innerJoin(aiAgents, eq(aiAgents.id, aiUsage.agentId))
      .where(and(eq(aiUsage.botRunId, run.id), eq(aiUsage.source, 'bot')))
      .orderBy(desc(aiUsage.createdAt))
      .limit(1);
    if (!ai) return null;
    const link = await agentConnection(tx, cipher, c.workspaceId, ai.agent);
    // the last tenth of the month is for answers
    if ('code' in link || link.checkTokensLeft <= 0) return null;
    // the time the bot looked at a customer's message: WhatsApp's is a whole second and may be old
    const at = sql`coalesce(${messages.botTurnAt}, ${messages.createdAt})`;
    const from = (await startOfService(tx, c, run.startedAt)).toISOString();
    const to = run.endedAt.toISOString();
    const rows = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, c.id),
          inArray(messages.direction, ['in', 'out']),
          notStruck(),
          or(
            sql`${messages.payload}->>'botRunId' = ${run.id}`,
            and(
              sql`${at} > ${from}::timestamptz`,
              sql`${at} <= ${to}::timestamptz`,
              // of the service before, whose end was a moment ago
              sql`${messages.payload}->>'botRunId' is null`,
            ),
          ),
        ),
      )
      .orderBy(desc(at), desc(messages.id))
      .limit(SUMMARY_MESSAGES);
    const context = await contextFrom(tx, c.workspaceId, rows.reverse(), { earlier: new Map() });
    if (!context.some((m) => m.direction === 'in')) return null;
    return {
      conn: link.conn,
      connectionId: ai.agent.connectionId,
      aiAgentId: ai.agent.id,
      model: ai.agent.model,
      ...agentTemperature(ai.agent, link.conn.preset),
      maxTokens: Math.max(ai.agent.maxTokens, MIN_TOKENS),
      messages: summaryMessages(context, await lastSummary(tx, c, run.startedAt)),
    };
  });
}

/** Stores the answer once, if everything that let it be asked still holds (criterion 7). */
export async function storeSummary(
  appDb: Db,
  ref: SummaryRef,
  answer: string,
): Promise<Changed | null> {
  const text = readSummary(answer);
  if (!text) return null;
  return withTenant(appDb, { workspaceIds: [ref.workspaceId] }, async (tx) => {
    const c = await lockConversation(tx, ref.conversationId);
    const run = c && (await owing(tx, c, ref));
    if (!c || !run) return null;
    await tx.insert(messages).values({
      workspaceId: c.workspaceId,
      conversationId: c.id,
      waNumberId: c.waNumberId,
      direction: 'internal',
      authorType: 'bot',
      kind: 'note',
      text: `${SUMMARY_NOTE_TITLE}\n${text}`,
      payload: { botRunId: run.id, aiSummary: true, endedAt: run.endedAt.toISOString() },
    });
    return { workspaceId: c.workspaceId, conversationId: c.id };
  });
}
