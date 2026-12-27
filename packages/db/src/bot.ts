import type { Currency } from '@superbaileys/bot-engine';
import {
  ACTIONS_KEPT,
  aiStepOf,
  answerTurn,
  CUSTOMER_ASKED_TEXT,
  checkFlow,
  currentToolIds,
  dealStepOf,
  type EndReason,
  emptyState,
  type Flow,
  heard,
  httpStepOf,
  isWithinHours,
  type RunContext,
  type RunState,
  startTurn,
  type TurnResult,
  toolLabel,
  type WeeklyHours,
  wantsHuman,
  withStepDepartment,
} from '@superbaileys/bot-engine';
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { countedCalls } from './ai.js';
import {
  type CrmCall,
  commitCrmCall,
  currentWrite,
  type DeferredCrm,
  dealTouched,
  lockForWrites,
} from './ai-crm.js';
import { isAutomatic, notAutomatic } from './automatic.js';
import type { AiTurnRef } from './bot-ai.js';
import { applyDeals } from './bot-deal.js';
import {
  chosenDepartmentOf,
  type DeferredMcp,
  type McpSchedule,
  type PendingTurn,
  pendingOf,
  REEVALUATE_MAX,
  reevaluationsOf,
  withoutPending,
} from './bot-pending.js';
import {
  cancelSays,
  failSays,
  latestPlannedDue,
  moveSaysBehind,
  notStruck,
  OPENING_WAIT_MS,
  planOpening,
  planSays,
} from './bot-say.js';
import type { Db, Tx } from './client.js';
import { customerName } from './contact-names.js';
import { cut } from './contacts.js';
import { getCurrency } from './currency.js';
import {
  type BotSource,
  departmentBot,
  entryAfterRun,
  entryDue,
  entryLate,
  entryServed,
} from './department-bot.js';
import { fieldContext, sameValue } from './field-values.js';
import {
  botMessagesSince,
  entryLimit,
  fastReplies,
  GROUP_HOLD_REASONS,
  GROUP_IDLE_MS,
  type GroupBotInput,
  type GroupPayload,
  groupSendable,
  hasKeyword,
  isOwnNumber,
  LOOP_FAST_MAX,
  messagesLeft,
  participantAllowed,
  participantName,
  pendingCall,
  quoteFor,
  senderIds,
  setGroupBot,
} from './group-bots.js';
import { type Group, NIL_UUID } from './groups.js';
import {
  type Changed,
  type InboxTenant,
  previewOf,
  type ReadReceipts,
  takeBotReadReceipts,
} from './inbox.js';
import {
  aiUsage,
  botAgents,
  botRuns,
  contacts,
  contactTags,
  conversations,
  customFields,
  departments,
  fileDeletions,
  messages,
  tags,
  waGroups,
  waNumbers,
} from './schema.js';
import { fromClosedService } from './service-border.js';
import { isPhoneOnly } from './special.js';
import { withTenant } from './tenant.js';

// Bot by flow (11-bot, AD-032): the entry rule, ownership, limits and persistence of a run. The
// flow itself runs in `@superbaileys/bot-engine` (pure). Worker functions take the runtime pool
// and scope themselves to the event's workspace; api functions (bot-agents.ts) take a transaction.

/** A customer message older than this when processed never starts or advances a run (criterion 17). */
export const BOT_FRESH_MS = 10 * 60_000;
/** At most this many 1:1 runs per conversation per rolling 24 h (33-bot-fixes-reports 10a). */
export const BOT_RUNS_PER_DAY = 3;
/** No new run within this time of an attendant's or the phone's message (criterion 40, PO Q13). */
export const BOT_HUMAN_REENTRY_MS = 2 * 3600_000;
/** A run with no customer answer for this long hands off (criterion 41). */
export const BOT_IDLE_MS = 30 * 60_000;
export const BOT_TEXT_MAX = 4096;
/** BullMQ priority of bot sends: attendants' replies (no priority) go first (criterion 42). */
export const BOT_SEND_PRIORITY = 10;

export type BotEndReason =
  | EndReason
  | 'human'
  | 'customer_asked'
  | 'limit'
  | 'daily_limit'
  | 'agent_off'
  | 'idle'
  | 'conversation_off'
  | 'ai_error'
  | 'ai_budget';

/** At most this many bridges per run (16-ai-step criterion 29). */
export const BRIDGES_MAX = 5;
/** Wait after a customer message before an AI turn (criterion 12). */
export const AI_DEBOUNCE_MS = 4_000;

export interface BotSend {
  numberId: string;
  workspaceId: string;
  to: string;
  /** The message, or the caption of `media`. */
  text: string;
  /** A photo of the store (AD-150). */
  media?: { key: string; kind: 'image'; mimetype: string };
  clientMessageId: string;
  /** In a group: the message the reply quotes (25-group-bots criterion 7). */
  quoted?: { id: string; fromMe: boolean; text: string; participant?: string };
  /** "Simulate an attendant" (43-bot-typing, AD-059): sent by `bot.say` jobs, not at once. */
  say?: { conversationId: string; messageId: string; typingAt: string; dueAt: string };
}

/** A photo ready in the storage to leave with a turn (130-send-product-photo). */
export interface TurnPhoto {
  clientMessageId: string;
  key: string;
  mimetype: string;
  size: number;
  caption: string;
}

/** The counterpart of a group run (25-group-bots door 2): one participant of the group. */
export interface GroupWho {
  group: Group;
  participant: string;
  name: string | null;
}

export interface BotSchedule {
  /** `bot.timeout` for `after_minutes` (criterion 32). */
  timeout?: InboxTenant & { conversationId: string; messageId: string; delayMs: number };
  /** `bot.idle` after a turn that waits for an answer (criterion 41). */
  idle?: InboxTenant & { conversationId: string; runId: string; turn: number; delayMs: number };
  /** `bot.ai` for a run waiting on an `ai` step (16-ai-step criteria 5, 12, 13). */
  ai?: InboxTenant & { conversationId: string; runId: string; turn: number; delayMs: number };
  /** `bot.http` for a run waiting on an `http` step (51-http-integrations criterion 10). */
  http?: InboxTenant & { conversationId: string; runId: string; turn: number };
  /** `bot.mcp`: deferred MCP writes of a committed turn (56-bot-reevaluate criterion 12). */
  mcp?: McpSchedule;
  /** `bot.summary` of a service the bot closed (134-continuous-bot criterion 6). */
  summary?: InboxTenant & { conversationId: string; runId: string };
}

export interface BotOutcome {
  sends: BotSend[];
  schedule: BotSchedule;
  /** The conversation changed (realtime `message`). */
  changed: Changed | null;
  /** The contact's data changed (realtime `contact`). */
  contactId: string | null;
  /** Deals a flow step created (realtime `deal`, 57-flow-deal-step criterion 5). */
  deals?: { dealId: string; contactId: string }[];
  /** Read receipts to queue before the sends (AD-074): the bot reads right before it answers. */
  read?: ReadReceipts | null;
}

export const none = (): BotOutcome => ({ sends: [], schedule: {}, changed: null, contactId: null });

export type Conversation = typeof conversations.$inferSelect;
type Run = typeof botRuns.$inferSelect;
type Agent = typeof botAgents.$inferSelect;
type Contact = typeof contacts.$inferSelect;

const tenantCtx = (t: InboxTenant) => ({ workspaceIds: [t.workspaceId] });
export const changedOf = (c: Conversation): Changed => ({
  workspaceId: c.workspaceId,
  conversationId: c.id,
});

/** Why a run ended (criterion 31), as stored; the web shows the same words in its language. */
export const END_REASON_TEXT: Record<BotEndReason, string> = {
  handoff: 'transferiu para atendente',
  customer_asked: 'cliente pediu atendente',
  limit: 'limite de mensagens',
  daily_limit: 'limite de mensagens do dia',
  human: 'atendente assumiu',
  flow_changed: 'fluxo alterado',
  agent_off: 'agente desligado',
  invalid_answer: 'respostas inválidas',
  loop: 'o fluxo ficou se repetindo',
  end: 'encerrou o atendimento',
  idle: 'cliente sem resposta',
  conversation_off: 'bot desligado na conversa',
  ai_error: 'a IA não respondeu',
  ai_budget: 'limite de tokens da IA',
  http_error: 'a requisição HTTP falhou',
};

/** One WhatsApp message per turn (break H6): texts joined by a blank line, split past 4096. */
export function joinTexts(texts: string[]): string[] {
  const parts = texts.map((t) => t.trim()).filter(Boolean);
  if (parts.length === 0) return [];
  const out: string[] = [];
  let current = '';
  for (const p of parts) {
    for (let i = 0; i < p.length; i += BOT_TEXT_MAX) {
      const piece = p.slice(i, i + BOT_TEXT_MAX);
      const candidate = current ? `${current}\n\n${piece}` : piece;
      if (candidate.length <= BOT_TEXT_MAX) current = candidate;
      else {
        out.push(current);
        current = piece;
      }
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * The message limit of a run (11-bot criterion 21; 33-bot-fixes-reports criteria 5, 6): texts past
 * the limit are cut and the run ends `limit`; a turn that reaches the limit exactly while the run
 * would go on ends `limit` too, so the customer never answers a bot that can no longer reply.
 * A turn that ends the run for another reason keeps that reason. Shared with "Test".
 */
export function capTurn(
  sentBefore: number,
  texts: string[],
  max: number,
  reason: string | undefined,
): { texts: string[]; limit: boolean } {
  if (sentBefore + texts.length > max) {
    return { texts: texts.slice(0, Math.max(0, max - sentBefore)), limit: true };
  }
  return { texts, limit: !reason && sentBefore + texts.length >= max };
}

/** The bot's summary (criterion 9): each collected answer, or a line saying there was none. */
export function summaryText(state: RunState): string {
  if (state.answers.length === 0) return 'Resumo do bot\nNenhuma informação coletada.';
  const lines = state.answers.map((a) => `${a.question.split('\n')[0]}: ${a.answer}`);
  return `Resumo do bot\n${lines.join('\n')}`;
}

export const isOneToOne = (c: Pick<Contact, 'jid' | 'lid'>) =>
  (!!c.jid && /^\d+@s\.whatsapp\.net$/.test(c.jid)) || (!!c.lid && /^\d+@lid$/.test(c.lid));
const recipientOf = (c: Pick<Contact, 'jid' | 'lid'>) => c.jid ?? c.lid ?? null;

export async function lockConversation(tx: Tx, id: string): Promise<Conversation | null> {
  const [c] = await tx.select().from(conversations).where(eq(conversations.id, id)).for('update');
  return c ?? null;
}

export async function activeRun(tx: Tx, conversationId: string): Promise<Run | null> {
  const [r] = await tx
    .select()
    .from(botRuns)
    .where(and(eq(botRuns.conversationId, conversationId), isNull(botRuns.endedAt)))
    .for('update');
  return r ?? null;
}

export type BotEvent =
  | {
      event: 'bot_start' | 'bot_end';
      agentName: string;
      reason?: BotEndReason;
      /** The department the run left the conversation in (74-flow-queue-step criteria 5, 10). */
      departmentName?: string;
      departmentGone?: true;
      /** The department has a bot, which stays out: too many bots already (75-queue-bot 11). */
      departmentBotLimit?: true;
      /** This end resolved the conversation, and whose goodbye may be stored after it (AD-134). */
      resolvedAt?: string;
      botRunId?: string;
      /** Closed by silence or by the limit, so it may have stopped halfway (AD-153). */
      paused?: true;
    }
  | { event: 'bot_webhook'; agentName: string; webhook: string }
  | { event: 'bot_route'; agentName: string; aiAgentName: string; route: string }
  | { event: 'bot_bridge'; agentName: string; to: string }
  | { event: 'bot_tools'; agentName: string; aiAgentName: string; tools: string[] }
  | { event: 'bot_http'; agentName: string; site: string; status?: number; error?: string }
  | {
      /** 57-flow-deal-step criterion 12: created (`dealId`) or not created and why (`skipped`). */
      event: 'bot_deal';
      agentName: string;
      title: string;
      dealId?: string;
      stage?: string;
      /** The funnel, when the workspace has two or more (63-sales-pipelines). */
      pipeline?: string;
      valueCents?: number;
      /** What it was born with; fields by name only (87-bot-deal-fields criterion 7). */
      owner?: string;
      closeOn?: string;
      fields?: string[];
      skipped?: 'limit' | 'duplicate' | 'no_stage' | 'failed';
      /** The database's error code of a `failed` one, for an operator; never shown. */
      code?: string;
      /** What was left out or replaced, and why the AI filled nothing. */
      notes?: string[];
    };

export async function event(tx: Tx, c: Conversation, payload: BotEvent) {
  await tx.insert(messages).values({
    workspaceId: c.workspaceId,
    conversationId: c.id,
    waNumberId: c.waNumberId,
    direction: 'internal',
    authorType: 'bot',
    kind: 'event',
    payload,
  });
}

/** Ends that are not the flow handing over: the department it had in view does not apply (74, 8). */
const NO_DEPARTMENT_REASONS: ReadonlySet<string> = new Set([
  'human',
  'agent_off',
  'conversation_off',
  'flow_changed',
]);

/**
 * The department a run that ends hands the conversation to (74-flow-queue-step): null when it names
 * none, `gone` when it was deleted since. Locked, so it is not deleted under the caller's write.
 * "Test" reads the same answer.
 */
export async function departmentAtEnd(
  tx: Tx,
  workspaceId: string,
  reason: string,
  state: RunState,
): Promise<{ id: string; name: string } | 'gone' | null> {
  if (!state.departmentId || NO_DEPARTMENT_REASONS.has(reason)) return null;
  const [q] = await tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(and(eq(departments.id, state.departmentId), eq(departments.workspaceId, workspaceId)))
    .for('key share');
  return q ?? 'gone';
}

/** The stored state of a run, with the department its step has in the flow as it is now (74 criterion 8). */
export async function stateNow(tx: Tx, run: Run): Promise<RunState> {
  const state = run.state as RunState;
  const [agent] = run.agentId
    ? await tx.select().from(botAgents).where(eq(botAgents.id, run.agentId))
    : [];
  const current = agent ? await flowOfRun(tx, run, agent) : null;
  return current ? withStepDepartment(current.flow, state) : state;
}

/** Whether the customer said something in this webhook run that got no answer (51 criterion 32). */
async function unanswered(tx: Tx, c: Conversation, run: Run, state: RunState): Promise<boolean> {
  if (state.missed) return true;
  const last = async (direction: 'in' | 'out') => {
    const [m] = await tx
      .select({ at: messages.createdAt, turnAt: messages.botTurnAt })
      .from(messages)
      .where(
        and(eq(messages.conversationId, c.id), eq(messages.direction, direction), notAutomatic()),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    return m;
  };
  const said = await last('in');
  // the time the bot consumed it: WhatsApp's own is a whole second, earlier than the run's start
  const saidAt = said && (said.turnAt ?? said.at);
  if (!saidAt || saidAt < run.startedAt) return false;
  const answered = await last('out');
  return !answered || answered.at < saidAt;
}

/**
 * Whether the customer waits on the business: nothing answers the last thing they wrote, one that no
 * job looked at included, or a part of the answer did not leave. With `sentOnly` one still on its
 * way does not count as an answer either (134-continuous-bot criterion 2).
 */
async function waitsForUs(tx: Tx, c: Conversation, run: Run, sentOnly: boolean): Promise<boolean> {
  const said = await tx
    .select({ at: messages.createdAt, turnAt: messages.botTurnAt, payload: messages.payload })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'in'),
        sql`${messages.payload}->'history' is null`,
        or(
          isNotNull(messages.botTurnAt),
          // one from before the run is what it answered, on a number whose own messages no bot looks at
          gt(messages.createdAt, run.startedAt),
        ),
      ),
    )
    .orderBy(desc(sql`coalesce(${messages.botTurnAt}, ${messages.createdAt})`))
    .limit(20);
  const last = said.find((m) => !isPhoneOnly(m.payload));
  const answers = await tx
    .select({ status: messages.status, kind: messages.kind })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'out'),
        notAutomatic(),
        notStruck(),
        gte(messages.createdAt, last ? (last.turnAt ?? last.at) : run.startedAt),
      ),
    );
  // a photo that failed is told to the AI, and its text goes on without it
  return (
    !answers.some((m) => m.kind !== 'image' || m.status !== 'failed') ||
    answers.some(
      (m) => (m.status === 'failed' && m.kind !== 'image') || (sentOnly && m.status === 'pending'),
    )
  );
}

/**
 * How a run of a flow with "Continuous service" closes the service (134-continuous-bot criteria 2 to
 * 4, AD-153), or null when it does not: `paused` for silence and the limit, `ai` when an AI chat took
 * part. An "End" that resolves counts only after an exchange, so a notice keeps the re-entry window.
 */
async function closingOf(
  tx: Tx,
  c: Conversation,
  run: Run,
  reason: BotEndReason,
  state: RunState,
  o: { resolve?: boolean; cut?: boolean },
): Promise<{ paused: boolean; ai: boolean } | null> {
  const paused = reason === 'idle' || reason === 'limit';
  if (!paused && !(reason === 'end' && o.resolve)) return null;
  if (c.groupId || run.trigger === 'webhook' || !run.agentId || o.cut) return null;
  const [agent] = await tx.select().from(botAgents).where(eq(botAgents.id, run.agentId));
  if (!agent?.continuous) return null;
  if (reason === 'idle' && chosenDepartmentOf(run.state) !== undefined) return null;
  // the flow spoke and the AI or the call that comes next never did
  if (reason === 'idle' && (state.aiQueued === run.turn || state.httpQueued === run.turn)) {
    return null;
  }
  if (reason === 'limit') {
    // a script stopped at its question would only start again: a person goes on from there
    const current = await flowOfRun(tx, run, agent);
    if (!current || !aiStepOf(current.flow, state)) return null;
  }
  if (paused && (await waitsForUs(tx, c, run, reason === 'idle'))) return null;
  const [used] = await tx
    .select({ id: aiUsage.id })
    .from(aiUsage)
    .where(and(eq(aiUsage.botRunId, run.id), countedCalls()))
    .limit(1);
  if (!paused && !used && state.answers.length === 0) return null;
  return { paused, ai: !!used };
}

/**
 * Ends a run (criteria 9-12, 23, 29, 41; PO condition 2): the summary note and a
 * `bot_end` event on every exit but `end` with resolver. With `human` the caller sets the owner;
 * otherwise the conversation goes to "Waiting" with the bot held, or is resolved.
 */
export async function endRun(
  tx: Tx,
  c: Conversation,
  run: Run,
  reason: BotEndReason,
  options: {
    resolve?: boolean;
    state?: RunState;
    keepPlanned?: boolean;
    /** The limit cut something the customer should have read, or was to get: a person answers (AD-153). */
    cut?: boolean;
    /** Gets the job of the summary. */
    out?: BotOutcome;
  } = {},
): Promise<boolean> {
  // an ended run owes no pending actions (56-bot-reevaluate criterion 3)
  let state = withoutPending(
    options.state ??
      (NO_DEPARTMENT_REASONS.has(reason) ? (run.state as RunState) : await stateNow(tx, run)),
    true,
  );
  const closing = await closingOf(tx, c, run, reason, state, options);
  if (closing) state = { ...state, closed: true };
  const now = new Date();
  // only a run still active ends (33-bot-fixes-reports criterion 7): a caller holding a stale row
  // writes no second summary, `bot_end` or conversation change
  const ended = await tx
    .update(botRuns)
    .set({ endedAt: now, endReason: reason, state })
    .where(and(eq(botRuns.id, run.id), isNull(botRuns.endedAt)))
    .returning({ id: botRuns.id });
  if (ended.length === 0) return false;
  // the run is over: its planned messages never leave (43-bot-typing criterion 9; 56 break H5)
  if (!options.keepPlanned) await cancelSays(tx, c.id);
  // In a group (25-group-bots criterion 20): resolved only when no call to the business is left
  // unanswered; the bot stays off only after a handoff or a loop.
  const inGroup = !!c.groupId;
  const resolve = inGroup
    ? (reason === 'end' || reason === 'idle') && !(await pendingCall(tx, c, run))
    : run.trigger === 'webhook'
      ? // a notification nobody has to follow up (51-http-integrations criterion 32)
        (reason === 'end' || reason === 'idle') && !(await unanswered(tx, c, run, state))
      : closing !== null || (reason === 'end' && options.resolve === true);
  const hold = inGroup ? GROUP_HOLD_REASONS.has(reason) : true;
  // what a script collected still reaches the team when silence closes it
  if (!resolve || (closing?.paused && state.answers.length > 0)) {
    await tx.insert(messages).values({
      workspaceId: c.workspaceId,
      conversationId: c.id,
      waNumberId: c.waNumberId,
      direction: 'internal',
      authorType: 'bot',
      kind: 'note',
      text: summaryText(state),
      payload: { botRunId: run.id },
    });
  }
  const department = resolve ? null : await departmentAtEnd(tx, c.workspaceId, reason, state);
  // only the block starts the department's own bot; everybody else waits for a person (75-queue-bot 6)
  const entry =
    department && department !== 'gone' && reason === 'handoff' && state.departmentBot
      ? await entryAfterRun(tx, c, run, state, department.id, now)
      : 'none';
  await event(tx, c, {
    event: 'bot_end',
    agentName: run.agentName,
    reason,
    ...(department === 'gone'
      ? { departmentGone: true }
      : department
        ? { departmentName: department.name }
        : {}),
    ...(entry === 'limit' ? { departmentBotLimit: true } : {}),
    ...(resolve ? { resolvedAt: now.toISOString(), botRunId: run.id } : {}),
    ...(closing?.paused ? { paused: true } : {}),
  });
  if (closing?.ai && options.out) {
    options.out.schedule.summary = {
      workspaceId: c.workspaceId,
      conversationId: c.id,
      runId: run.id,
    };
  }
  if (reason === 'human') return true;
  await tx
    .update(conversations)
    .set(
      resolve
        ? {
            status: 'resolved',
            ownerType: 'none',
            ownerUserId: null,
            resolvedAt: now,
            botHold: false,
            departmentHold: false,
            departmentBotAt: null,
            updatedAt: now,
          }
        : {
            status: 'waiting',
            ownerType: 'none',
            ownerUserId: null,
            // held, except for the bot of the department it just entered
            botHold: entry === 'enter' ? false : hold,
            departmentBotAt: entry === 'enter' ? now : null,
            // as a person's transfer: giving it back does not free the bot (58 criterion 5)
            ...(department && department !== 'gone'
              ? { departmentId: department.id, departmentHold: hold, departmentSkipUserId: null }
              : {}),
            updatedAt: now,
          },
    )
    .where(eq(conversations.id, c.id));
  return true;
}

/**
 * Called by `setOwner` (inbox.ts) whenever a person changes the owner (criteria 10, 11): ends
 * the active run as `human` in the same transaction. Returns whether one was active.
 */
export async function endRunForHuman(tx: Tx, conversationId: string): Promise<boolean> {
  const run = await activeRun(tx, conversationId);
  if (!run) return false;
  const [c] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!c) return false;
  await endRun(tx, c, run, 'human');
  return true;
}

/**
 * An attendant switched the bot off in this conversation (12-bot-resolve criterion 7): ends the
 * active run as `conversation_off`, with the summary, and the conversation goes to "Waiting".
 */
export async function endRunForConversationOff(tx: Tx, conversationId: string): Promise<boolean> {
  // a handoff farewell still planned after its run ended is cancelled too (43-bot-typing criterion 9)
  await cancelSays(tx, conversationId);
  const run = await activeRun(tx, conversationId);
  if (!run) return false;
  const [c] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!c) return false;
  await endRun(tx, c, run, 'conversation_off');
  return true;
}

/**
 * Ends at once every active run the condition selects, as `agent_off` (criteria 23, 30): an agent
 * switched off or deleted, a number unlinked, a contact marked "Don't use bot". Returns the
 * conversations that changed.
 */
export async function endRunsWhere(
  tx: Tx,
  filter: { agentId?: string; numberIds?: string[]; contactId?: string; departmentId?: string },
): Promise<Changed[]> {
  const conds = [isNull(botRuns.endedAt)];
  if (filter.agentId) conds.push(eq(botRuns.agentId, filter.agentId));
  // a department that changed its bot: only the runs it started (75-queue-bot criterion 4)
  if (filter.departmentId)
    conds.push(eq(botRuns.trigger, 'department'), eq(botRuns.departmentId, filter.departmentId));
  const rows = await tx
    .select({ run: botRuns, c: conversations })
    .from(botRuns)
    .innerJoin(conversations, eq(conversations.id, botRuns.conversationId))
    .where(
      and(
        ...conds,
        filter.numberIds ? inArray(conversations.waNumberId, filter.numberIds) : undefined,
        filter.contactId ? eq(conversations.contactId, filter.contactId) : undefined,
        // a number's 1:1 bot never reaches its group runs (25-group-bots criterion 21), nor the
        // runs a webhook started, which belong to the webhook's flow (51 criterion 30)
        filter.numberIds ? isNotNull(conversations.contactId) : undefined,
        filter.numberIds ? eq(botRuns.trigger, 'message') : undefined,
      ),
    )
    // one lock order for every bulk end, so two of them never wait on each other
    .orderBy(conversations.id);
  const out: Changed[] = [];
  for (const { run, c } of rows) {
    const locked = await lockConversation(tx, c.id);
    if (!locked) continue;
    // the run may have ended between the select and the lock (33-bot-fixes-reports criterion 8)
    const current = await activeRun(tx, locked.id);
    if (!current || current.id !== run.id) continue;
    if (await endRun(tx, locked, current, 'agent_off')) out.push(changedOf(locked));
  }
  return out;
}

/**
 * The flow a run is in (16-ai-step criterion 28): the bridged flow when `state.flowId` is set,
 * read under the conversation's tenant, so another workspace's flow reads as missing.
 */
export async function flowOfRun(
  tx: Tx,
  run: Run,
  agent: Agent,
): Promise<{ flow: Flow; name: string } | null> {
  const flowId = (run.state as RunState).flowId;
  if (!flowId || flowId === agent.id) {
    const checked = checkFlow(agent.flow);
    return checked.ok ? { flow: checked.flow, name: agent.name } : null;
  }
  const [row] = await tx
    .select()
    .from(botAgents)
    .where(and(eq(botAgents.id, flowId), eq(botAgents.workspaceId, run.workspaceId)));
  if (!row) return null;
  const checked = checkFlow(row.flow);
  return checked.ok ? { flow: checked.flow, name: row.name } : null;
}

/**
 * Follows the bridges a turn reached (criteria 28-30): each continues from the target flow's
 * start with the run's variables; a 6th ends the run as `loop`, a missing or broken target as
 * `flow_changed`. Returns the merged turn.
 */
export async function followBridges(
  tx: Tx,
  c: Conversation,
  fromName: string,
  result: TurnResult,
  ctx: RunContext,
): Promise<TurnResult> {
  let out = result;
  let from = fromName;
  while (out.bridge) {
    const bridges = (out.state.bridges ?? 0) + 1;
    const flowId = out.bridge.flowId;
    const base = { ...out, bridge: undefined };
    delete base.bridge;
    if (bridges > BRIDGES_MAX) {
      return { ...base, end: { reason: 'loop', resolve: false } };
    }
    const [row] = await tx
      .select()
      .from(botAgents)
      .where(and(eq(botAgents.id, flowId), eq(botAgents.workspaceId, c.workspaceId)));
    const checked = row ? checkFlow(row.flow) : null;
    if (!row || !checked?.ok) {
      return { ...base, end: { reason: 'flow_changed', resolve: false } };
    }
    await event(tx, c, { event: 'bot_bridge', agentName: from, to: row.name });
    const next = startTurn(
      checked.flow,
      ctx,
      { ...out.state, flowId: row.id, bridges },
      out.texts.length > 0,
    );
    out = {
      ...next,
      texts: [...out.texts, ...next.texts],
      effects: [...out.effects, ...next.effects],
    };
    from = row.name;
  }
  return out;
}

async function numberBot(tx: Tx, number: typeof waNumbers.$inferSelect): Promise<BotSource | null> {
  if (!number.botAgentId) return null;
  const [agent] = await tx.select().from(botAgents).where(eq(botAgents.id, number.botAgentId));
  return agent ? { agent, linkedAt: number.botLinkedAt, department: null } : null;
}

export async function runContext(tx: Tx, contact: Contact): Promise<RunContext> {
  const defs = await tx
    .select()
    .from(customFields)
    .where(eq(customFields.workspaceId, contact.workspaceId));
  const tagRows = await tx
    .select({ tagId: contactTags.tagId })
    .from(contactTags)
    .where(eq(contactTags.contactId, contact.id));
  return {
    // never the address book's name (68-contact-names criterion 9)
    name: customerName(contact),
    fields: { ...(contact.customFields as Record<string, unknown>) },
    tagIds: new Set(tagRows.map((t) => t.tagId)),
    ...fieldContext(defs, await getCurrency(tx)),
  };
}

/**
 * A group run's context (25-group-bots criterion 25): the participant's WhatsApp name, no CRM
 * field or tag; a step that saves a field finds it missing and saves nothing.
 */
export function groupRunContext(name: string | null, currency: Currency): RunContext {
  return {
    currency,
    name,
    fields: {},
    tagIds: new Set(),
    parseField: () => 'missing',
    group: true,
  };
}

/** Applies the flow's contact writes, recorded in the contact's history as the bot (criterion 26). */
export async function applyEffects(
  tx: Tx,
  contact: Contact,
  agentName: string,
  effects: TurnResult['effects'],
): Promise<boolean> {
  if (effects.length === 0) return false;
  const actor = { id: null, name: `Bot ${agentName}` };
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contact.id)).for('update');
  if (!c) return false;
  const changes: { field: string; from: unknown; to: unknown }[] = [];
  const set: Partial<typeof contacts.$inferInsert> = {};
  const fields = { ...(c.customFields as Record<string, unknown>) };
  let touched = false;
  for (const e of effects) {
    if (e.type === 'setName' && e.value !== c.name) {
      set.name = e.value.slice(0, 120);
      changes.push({ field: 'Nome', from: cut(c.name), to: cut(set.name) });
    } else if (e.type === 'setName' && c.savedName) {
      // the customer said the same name the phone had: it may be used with them (68 criterion 9)
      await tx.update(contacts).set({ savedName: null }).where(eq(contacts.id, c.id));
    } else if (e.type === 'setField') {
      const [def] = await tx
        .select()
        .from(customFields)
        .where(and(eq(customFields.workspaceId, c.workspaceId), eq(customFields.key, e.key)));
      if (!def || sameValue(fields[e.key], e.value)) continue;
      changes.push({ field: def.label, from: cut(fields[e.key] ?? null), to: cut(e.value) });
      fields[e.key] = e.value;
      set.customFields = fields;
    } else if (e.type === 'addTag') {
      const [t] = await tx.select().from(tags).where(eq(tags.id, e.tagId));
      if (!t || t.workspaceId !== c.workspaceId) continue; // deleted meanwhile: a no-op
      const rows = await tx
        .insert(contactTags)
        .values({ contactId: c.id, tagId: t.id, workspaceId: c.workspaceId })
        .onConflictDoNothing()
        .returning({ tagId: contactTags.tagId });
      if (rows.length > 0) {
        touched = true;
        await audit(tx, actor, {
          workspaceId: c.workspaceId,
          action: 'contact.tag_add',
          targetType: 'contact',
          targetId: c.id,
          detail: { tag: t.name },
        });
      }
    }
  }
  if (changes.length > 0) {
    await tx
      .update(contacts)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(contacts.id, c.id));
    await audit(tx, actor, {
      workspaceId: c.workspaceId,
      action: 'contact.update',
      targetType: 'contact',
      targetId: c.id,
      detail: { changes },
    });
  }
  return touched || changes.length > 0;
}

/** A stored bot message as its send: the one place that reads the row, whatever path sends it. */
export function sendOfRow(
  c: Pick<Conversation, 'waNumberId' | 'workspaceId'>,
  m: Pick<Message, 'kind' | 'text' | 'payload' | 'clientMessageId'>,
  to: string,
): BotSend {
  const p = m.payload as {
    quoted?: BotSend['quoted'];
    caption?: string;
    media?: { key: string; mimetype: string };
  };
  return {
    numberId: c.waNumberId,
    workspaceId: c.workspaceId,
    to,
    text: m.text ?? p.caption ?? '',
    ...(m.kind === 'image' && p.media
      ? { media: { key: p.media.key, kind: 'image' as const, mimetype: p.media.mimetype } }
      : {}),
    clientMessageId: m.clientMessageId as string,
    ...(p.quoted ? { quoted: p.quoted } : {}),
  };
}

/** Stores the turn's bot messages, photos first, and returns them to queue after the commit (criteria 7, 21). */
async function storeTexts(
  tx: Tx,
  c: Conversation,
  run: Run,
  texts: string[],
  inputId: string | null,
  to: string,
  aiAgentName?: string,
  quoted?: BotSend['quoted'] | null,
  plan?: { typingAt: Date; dueAt: Date }[],
  photos: readonly TurnPhoto[] = [],
): Promise<BotSend[]> {
  const sends: BotSend[] = [];
  const now = new Date();
  let turnId: string | null = null;
  const items = [...photos.map((photo) => ({ photo })), ...texts.map((text) => ({ text }))];
  for (const [i, item] of items.entries()) {
    const photo = 'photo' in item ? item.photo : null;
    const clientMessageId = photo?.clientMessageId ?? crypto.randomUUID();
    const p = plan?.[i];
    turnId ??= clientMessageId;
    // a split group turn quotes only in its first message (43-bot-typing criterion 3b)
    const q = (p || photos.length > 0) && i > 0 ? null : quoted;
    const id = crypto.randomUUID();
    const row = {
      id,
      workspaceId: c.workspaceId,
      conversationId: c.id,
      waNumberId: c.waNumberId,
      clientMessageId,
      direction: 'out' as const,
      authorType: 'bot' as const,
      kind: photo ? 'image' : 'text',
      text: 'text' in item ? item.text : null,
      payload: {
        ...(photo
          ? {
              caption: photo.caption,
              media: {
                status: 'stored',
                key: photo.key,
                mimetype: photo.mimetype,
                size: photo.size,
              },
            }
          : {}),
        botRunId: run.id,
        ...(inputId ? { botInputId: inputId } : {}),
        ...(aiAgentName ? { aiAgentName } : {}),
        ...(q ? { quotedId: q.id, quoted: q } : {}),
        ...(p
          ? {
              botSay: {
                plannedAt: now.toISOString(),
                typingAt: p.typingAt.toISOString(),
                dueAt: p.dueAt.toISOString(),
                turnId,
              },
            }
          : {}),
      },
      status: 'pending' as const,
      // the order they leave in is the order they are read in
      createdAt: new Date(now.getTime() + i),
    };
    await tx.insert(messages).values(row);
    sends.push({
      ...sendOfRow(c, row, to),
      ...(p
        ? {
            say: {
              conversationId: c.id,
              messageId: id,
              typingAt: p.typingAt.toISOString(),
              dueAt: p.dueAt.toISOString(),
            },
          }
        : {}),
    });
  }
  if (photos.length > 0) {
    // these files have a message now (`fileOnItsWay`)
    const keys = photos.map((p) => p.key);
    await tx.delete(fileDeletions).where(inArray(fileDeletions.key, keys));
  }
  const last = texts.at(-1);
  const caption = photos.at(-1)?.caption;
  if (last !== undefined || caption !== undefined) {
    await tx
      .update(conversations)
      .set({
        lastMessageAt: sql`greatest(${conversations.lastMessageAt}, ${now.toISOString()}::timestamptz)`,
        lastMessagePreview:
          last === undefined
            ? previewOf({ kind: 'image', caption: caption ?? null })
            : previewOf({ kind: 'text', text: last }),
        updatedAt: now,
      })
      .where(eq(conversations.id, c.id));
  }
  return sends;
}

/** The texts of a turn one by one, each split past 4096 (43-bot-typing criterion 3). */
export function splitTexts(texts: string[]): string[] {
  return texts.flatMap((t) => joinTexts([t]));
}

/**
 * The "Simulate an attendant" settings that apply to a turn (43-bot-typing criterion 3): the agent of
 * the flow the run is on after the turn (a bridged flow's own), else the run's agent; null when off.
 */
export async function simulationOf(
  tx: Tx,
  agent: Agent | null,
  state: RunState,
): Promise<{ minSeconds: number; maxSeconds: number } | null> {
  let a = agent;
  if (state.flowId && state.flowId !== agent?.id) {
    const [row] = await tx.select().from(botAgents).where(eq(botAgents.id, state.flowId));
    a = row ?? null;
  }
  if (!a?.simulateTyping) return null;
  return { minSeconds: a.replyDelayMinS, maxSeconds: a.replyDelayMaxS };
}

/** When the customer spoke: the turn's input, else the conversation's latest customer message. */
async function startOf(tx: Tx, c: Conversation, inputId: string | null): Promise<Date | null> {
  const [m] = await tx
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(
      inputId
        ? eq(messages.id, inputId)
        : and(eq(messages.conversationId, c.id), eq(messages.direction, 'in')),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return m?.createdAt ?? null;
}

/**
 * Until when the run's first message waits, so the Business app's greeting comes before it
 * (109-opening-wait); null when it need not. A group gets no greeting, a webhook's run answers no
 * message, an AI turn comes after its own `AI_DEBOUNCE_MS`, and a conversation another bot passed to
 * this department (`queue_bot_at`, read before the run started) is already under way.
 */
function openingUntil(input: TurnInput, start: Date | null, now: Date): Date | null {
  const { c, run, group, origin } = input;
  if (!start || group || origin === 'ai' || run.trigger === 'webhook') return null;
  if (run.messagesSent > 0 || c.departmentBotAt) return null;
  // a message dated ahead of this server's clock waits no longer than one from now
  const until = new Date(Math.min(start.getTime(), now.getTime()) + OPENING_WAIT_MS);
  return until > now ? until : null;
}

export interface TurnInput {
  c: Conversation;
  run: Run;
  agent: Agent | null;
  /** The 1:1 contact; null in a group run. */
  contact: Contact | null;
  /** Set for a group run (25-group-bots). */
  group?: GroupWho;
  result: TurnResult;
  inputId: string | null;
  /** End reason forced before the flow ran (keyword), with no flow texts. */
  forced?: BotEndReason;
  /** Needed to follow bridges (16-ai-step): the run's context and the current flow's name. */
  ctx?: RunContext;
  flowName?: string;
  /** Labels the turn's messages "Bot · <agent>" (criterion 24). */
  aiAgentName?: string;
  /** The turn came from an AI step: a customer message may re-evaluate it (56 criterion 6). */
  origin?: 'ai';
  /** History events of the turn, written with its actions (56 criterion 1). */
  events?: BotEvent[];
  /** Tool writes an AI turn deferred (56 criteria 11, 12). */
  deferred?: { crm: DeferredCrm[]; mcp: DeferredMcp[]; call: CrmCall };
  /** Photos that go before the texts and do not count toward the message limit (AD-150). */
  photos?: readonly TurnPhoto[];
  /** The AI chat gave its last allowed answer: the run ends for the limit (134-continuous-bot 3). */
  last?: boolean;
}

/** A run that ends before the AI fills its deal step creates the deal without it (57 criterion 7). */
export const withOwedDeal = (r: TurnResult): TurnResult =>
  r.owedDeal ? { ...r, effects: [...r.effects, r.owedDeal] } : r;

/** Applies one turn: limit, messages, contact writes, the run's new state or its end. */
export async function applyTurn(tx: Tx, input: TurnInput): Promise<BotOutcome> {
  const { c, run, contact } = input;
  // a turn never plans over another one's pending actions (56-bot-reevaluate break C2)
  if (pendingOf(run.state) && input.forced !== 'customer_asked') return none();
  let result = input.result;
  if (input.inputId && result.state.missed) {
    // a later message of the customer that gets its answer settles the one before it (51, 32)
    const { missed: _missed, ...state } = result.state;
    result = { ...result, state };
  }
  if (result.bridge && input.ctx) {
    result = await followBridges(tx, c, input.flowName ?? run.agentName, result, input.ctx);
  } else if (result.bridge) {
    result = { ...result, end: { reason: 'flow_changed', resolve: false } };
  }
  const out = none();
  out.changed = changedOf(c);
  const group = input.group;
  const to = group ? group.group.jid : contact ? recipientOf(contact) : null;
  const maxMessages = input.agent?.maxMessages ?? 20;
  let texts = joinTexts(result.texts);
  const speaks = texts.length > 0;
  let reason: BotEndReason | undefined = input.forced ?? result.end?.reason;
  const capped = capTurn(run.messagesSent, texts, maxMessages, reason);
  const whole = texts.length;
  texts = capped.texts;
  if (capped.limit || (input.last && !reason)) {
    reason = 'limit';
    result = withOwedDeal(result);
  }
  let going = input.photos ?? [];
  if (goesOn(input.agent, run) && !group && !input.forced) {
    // two robots never talk forever: past the day's messages a person acts (criterion 5)
    const left = await dailyLeft(tx, c, input.agent, new Date());
    const over = texts.length > left;
    texts = texts.slice(0, left);
    going = going.slice(0, left - texts.length);
    const spent = texts.length + going.length >= left && (!reason || reason === 'limit');
    // a flow that already calls a person, or fails, keeps its reason
    if (spent || (over && reason === 'end')) {
      reason = 'daily_limit';
      result = withOwedDeal(result);
    }
  }
  // the AI or the call that was to come next was owed to the customer
  const cut = texts.length < whole || result.awaitAi === true || result.awaitHttp === true;
  if (group && texts.length > 0) {
    // the group may not get more than its hourly bot messages (25-group-bots criterion 15)
    const left = await messagesLeft(tx, c, new Date());
    if (texts.length > left) {
      texts = texts.slice(0, left);
      reason = 'limit';
    }
  }
  // a photo never goes without the answer it came with, when a limit cut that answer
  const photos = speaks && texts.length === 0 ? [] : going;
  // a customer who asked for a person gets the handoff text before anything still planned
  // (43-bot-typing criterion 6c)
  if (input.forced === 'customer_asked') {
    // the department the flow had already chosen, while its goodbye waited (74 criterion 7)
    const chosen = pendingOf(run.state) ? chosenDepartmentOf(run.state) : undefined;
    if (chosen !== undefined) {
      const { departmentId: _q, ...state } = result.state;
      result = { ...result, state: chosen ? { ...state, departmentId: chosen } : state };
    }
    await cancelSays(tx, c.id);
  }
  const sim = await simulationOf(tx, input.agent, result.state);
  const now = new Date();
  const after = await latestPlannedDue(tx, c.id, now);
  let lastDue = after;
  // the turn's messages count as the messages it would send joined (criterion 3a)
  const counted = texts.length;
  if (to && texts.length + photos.length > 0) {
    const quoted = group ? await quoteFor(tx, c, run, input.inputId) : null;
    let plan: { typingAt: Date; dueAt: Date }[] | undefined;
    const start = await startOf(tx, c, input.inputId);
    const notBefore = openingUntil(input, start, now);
    if (sim) {
      // one message per text (criterion 3); a cut turn keeps its joined pieces
      const whole = joinTexts(result.texts);
      if (whole.length === texts.length) texts = splitTexts(result.texts);
      plan = planSays([...photos.map(() => ''), ...texts], sim, { now, start, after, notBefore });
    } else if (notBefore) {
      plan = planOpening([...photos.map(() => ''), ...texts], notBefore);
    }
    lastDue = plan?.[plan.length - 1]?.dueAt ?? lastDue;
    out.sends = await storeTexts(
      tx,
      c,
      run,
      texts,
      input.inputId,
      to,
      input.aiAgentName,
      quoted,
      plan,
      photos,
    );
    // a message sent at once is read right before it; a planned one by its `bot.say` steps (AD-074)
    if (out.sends.length > 0 && !plan) out.read = await takeBotReadReceipts(tx, c.id);
  }
  // timers and the next AI turn start once the planned messages are out (criteria 5a, 6b)
  const planned = lastDue ? Math.max(0, lastDue.getTime() - now.getTime()) : 0;
  const turnId = out.sends[0]?.say ? out.sends[0].clientMessageId : null;
  if (turnId && !input.forced) {
    // the turn's actions wait for its last message (56-bot-reevaluate criterion 1); the turn
    // number, count and idle timer move now so stale jobs never match it (break C1)
    return planTurn(tx, input, result, out, {
      turnId,
      reason,
      cut,
      sent: run.messagesSent + counted,
      counted,
      idleMs: (group ? GROUP_IDLE_MS : BOT_IDLE_MS) + planned,
    });
  }
  await commitNow(tx, input, out);
  // a group run never writes a contact (25-group-bots criterion 25)
  if (contact && !group && (await applyEffects(tx, contact, run.agentName, result.effects))) {
    out.contactId = contact.id;
  }
  const made = group ? null : await applyDeals(tx, c, run, result.effects);
  if (made && made.created.length > 0) out.deals = made.created;
  if (made?.actions.length || input.deferred) {
    // the deferred writes above recorded their actions on the row meanwhile
    result = { ...result, state: await withActions(tx, run, result.state, made?.actions ?? []) };
  }
  const sent = run.messagesSent + (out.sends.length > 0 ? counted : 0);
  if (reason) {
    await tx.update(botRuns).set({ messagesSent: sent }).where(eq(botRuns.id, run.id));
    await endRun(tx, c, run, reason, {
      resolve: reason === 'end' && result.end?.resolve === true,
      state: withoutPending(result.state, true),
      // a handoff the customer asked for keeps its own planned text (56 criterion 4)
      keepPlanned: input.forced === 'customer_asked',
      cut,
      out,
    });
    return out;
  }
  const turn = run.turn + 1;
  // marks the turn whose AI answer is owed, so a retried inbound job re-queues only that one
  const { aiQueued: _ai, httpQueued: _http, ...kept } = withoutPending(result.state, true);
  const state: RunState = result.awaitAi
    ? { ...kept, aiQueued: turn }
    : result.awaitHttp
      ? { ...kept, httpQueued: turn }
      : kept;
  await tx.update(botRuns).set({ state, messagesSent: sent, turn }).where(eq(botRuns.id, run.id));
  out.schedule.idle = {
    workspaceId: c.workspaceId,
    conversationId: c.id,
    runId: run.id,
    turn,
    delayMs: (group ? GROUP_IDLE_MS : BOT_IDLE_MS) + planned,
  };
  if (result.awaitAi) {
    // a customer message just came: wait to join split messages; otherwise the AI speaks now
    out.schedule.ai = {
      workspaceId: c.workspaceId,
      conversationId: c.id,
      runId: run.id,
      turn,
      delayMs: planned ? planned + AI_DEBOUNCE_MS : input.inputId ? AI_DEBOUNCE_MS : 0,
    };
  }
  if (result.awaitHttp) out.schedule.http = { ...turnRef(c, run), turn };
  return out;
}

/**
 * A customer message while a planned turn's actions wait (56-bot-reevaluate criteria 6, 7, 10):
 * an AI turn none of whose messages left yet is struck (`bot_reevaluated`) and the AI answers
 * again under a new turn number, at most `REEVALUATE_MAX` times between two commits; otherwise
 * the turn keeps going and its commit owes the AI an answer. Null when nothing is pending.
 */
async function onPendingInbound(
  tx: Tx,
  c: Conversation,
  run: Run,
  group: boolean,
): Promise<BotOutcome | null> {
  const p = pendingOf(run.state);
  if (!p) return null;
  const rows = await tx
    .select({ id: messages.id, status: messages.status, payload: messages.payload })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'out'),
        eq(messages.authorType, 'bot'),
        sql`${messages.payload}->'botSay'->>'turnId' = ${p.turnId}`,
      ),
    );
  const left = rows.some(
    (r) => r.status !== 'pending' || (r.payload as { botSay?: { queued?: true } }).botSay?.queued,
  );
  const count = reevaluationsOf(run.state);
  if (p.aiStep && !left && count < REEVALUATE_MAX) {
    await failSays(
      tx,
      rows.map((r) => r.id),
      'bot_reevaluated',
    );
    const turn = run.turn + 1;
    const { aiQueued: _a, httpQueued: _h, ...rest } = withoutPending(run.state as RunState, true);
    const state = { ...heard(rest), reevaluations: count + 1, aiQueued: turn } as RunState;
    // a struck reply never counts toward the message limit (review 6)
    const messagesSent = Math.max(0, run.messagesSent - (p.counted ?? 0));
    await tx.update(botRuns).set({ state, turn, messagesSent }).where(eq(botRuns.id, run.id));
    const at = { ...turnRef(c, run), turn };
    return {
      ...none(),
      changed: changedOf(c),
      schedule: {
        ai: { ...at, delayMs: AI_DEBOUNCE_MS },
        idle: { ...at, delayMs: group ? GROUP_IDLE_MS : BOT_IDLE_MS },
      },
    };
  }
  // the AI answers it after the commit only when the turn stays on its AI step (review 7);
  // otherwise the next step decides, as a message sent during the wait always did (AD-059 6a)
  const now = run.state as RunState;
  const stays = p.next.stepId === now.stepId && p.next.flowId === now.flowId && !p.end;
  const awaitAi = p.awaitAi || (p.aiStep && stays);
  if (awaitAi || p.next.loop) {
    // they wrote: what comes after the commit is not a loop (117-flow-loops criterion 4)
    const pending = { ...p, next: heard(p.next), ...(awaitAi ? { awaitAi } : {}) };
    await tx
      .update(botRuns)
      .set({ state: { ...now, pending } as RunState })
      .where(eq(botRuns.id, run.id));
  }
  return none();
}

/** A planned turn: messages and bookkeeping now, the rest in `state.pending` (56 criterion 1). */
async function planTurn(
  tx: Tx,
  input: TurnInput,
  result: TurnResult,
  out: BotOutcome,
  o: {
    turnId: string;
    reason: BotEndReason | undefined;
    cut: boolean;
    sent: number;
    counted: number;
    idleMs: number;
  },
): Promise<BotOutcome> {
  const { c, run } = input;
  const turn = run.turn + 1;
  const { aiQueued: _ai, httpQueued: _http, ...kept } = withoutPending(result.state, true);
  const next: RunState = result.awaitAi
    ? { ...kept, aiQueued: turn }
    : result.awaitHttp
      ? { ...kept, httpQueued: turn }
      : kept;
  const pending: PendingTurn = {
    turnId: o.turnId,
    turn,
    aiStep: input.origin === 'ai',
    next,
    ...(o.reason
      ? {
          end: {
            reason: o.reason,
            resolve: o.reason === 'end' && result.end?.resolve === true,
            ...(o.cut ? { cut: true } : {}),
          },
        }
      : {}),
    effects: input.group ? [] : result.effects,
    events: input.events ?? [],
    crm: input.deferred?.crm ?? [],
    mcp: input.deferred?.mcp ?? [],
    ...(input.deferred ? { call: input.deferred.call } : {}),
    group: !!input.group,
    counted: o.counted,
  };
  // the run stays on its step until the commit; no job is owed meanwhile
  const { aiQueued: _a, httpQueued: _h, ...current } = withoutPending(run.state as RunState);
  await tx
    .update(botRuns)
    .set({ state: { ...current, pending } as RunState, messagesSent: o.sent, turn })
    .where(eq(botRuns.id, run.id));
  // always: a turn that would end the run but is dropped still ends through idle (review 3)
  out.schedule.idle = { ...turnRef(c, run), turn, delayMs: o.idleMs };
  return out;
}

/** A turn applied at once: its events and deferred tool writes now (56 criterion 11a). */
async function commitNow(tx: Tx, input: TurnInput, out: BotOutcome): Promise<void> {
  for (const e of input.events ?? []) await event(tx, input.c, e);
  if (input.deferred) await commitDeferred(tx, input.c, input.run, input.deferred, out);
}

/** The state with the actions the row holds now plus the ones just done (57 criterion 10). */
export async function withActions(
  tx: Tx,
  run: Run,
  state: RunState,
  done: readonly string[],
): Promise<RunState> {
  const [row] = await tx
    .select({ state: botRuns.state })
    .from(botRuns)
    .where(eq(botRuns.id, run.id));
  const before = ((row?.state ?? run.state) as RunState).aiActions ?? [];
  const aiActions = [...before, ...done].slice(-ACTIONS_KEPT);
  return aiActions.length > 0 ? { ...state, aiActions } : state;
}

/** The deferred CRM writes of a turn; answers what was not applied, for `noteNotApplied`. */
export async function commitCrm(
  tx: Tx,
  c: Conversation,
  ref: AiTurnRef,
  planned: CrmCall,
  writes: readonly DeferredCrm[],
  out: BotOutcome,
): Promise<string[]> {
  // a turn planned by the version before has the old names (95-english-terms criterion 4)
  const call = { ...planned, offered: currentToolIds(planned.offered) };
  const crm = writes.map(currentWrite);
  const failed: string[] = [];
  await lockForWrites(tx, ref, crm);
  for (const d of crm) {
    const r = await commitCrmCall(tx, ref, call, d);
    if (!r.ok) failed.push(toolLabel(d.tool));
    else {
      if (r.leftOut) failed.push(`${toolLabel(d.tool)} (${r.leftOut.join(', ')})`);
      if (r.contactChanged && c.contactId) out.contactId = c.contactId;
      const deal = dealTouched(d.tool, r);
      if (deal && c.contactId)
        out.deals = [...(out.deals ?? []), { dealId: deal, contactId: c.contactId }];
    }
  }
  return failed;
}

/**
 * One internal note with what a turn did not apply: the reply may say it was done, so the attendant
 * must know it was not (56-bot-reevaluate break M6, 87-bot-deal-fields criterion 13).
 */
export async function noteNotApplied(
  tx: Tx,
  c: Conversation,
  runId: string,
  failed: readonly string[],
): Promise<void> {
  if (failed.length === 0) return;
  await tx.insert(messages).values({
    workspaceId: c.workspaceId,
    conversationId: c.id,
    waNumberId: c.waNumberId,
    direction: 'internal',
    authorType: 'bot',
    kind: 'note',
    text: `Ação do bot não aplicada: ${[...new Set(failed)].join(', ')}`,
    payload: { botRunId: runId },
  });
}

/** Deferred tool writes of a turn with nothing planned: CRM now, MCP through `bot.mcp`. */
export async function commitDeferred(
  tx: Tx,
  c: Conversation,
  run: Run,
  d: { crm: DeferredCrm[]; mcp: DeferredMcp[]; call: CrmCall },
  out: BotOutcome,
): Promise<void> {
  const ref = { ...turnRef(c, run), turn: run.turn };
  await noteNotApplied(tx, c, run.id, await commitCrm(tx, c, ref, d.call, d.crm, out));
  if (d.mcp.length > 0) {
    out.schedule.mcp = {
      ...turnRef(c, run),
      turnId: `turn-${run.id}-${run.turn}`,
      turn: run.turn,
      flowName: d.call.flowName,
      aiAgentName: d.call.aiAgentName,
      calls: d.mcp,
    };
  }
}

const turnRef = (c: Conversation, run: Run) => ({
  workspaceId: c.workspaceId,
  conversationId: c.id,
  runId: run.id,
});

/** A stored bot message as the send it still owes. */
function pendingSend(c: Conversation, p: Message, to: string): BotSend {
  const payload = p.payload as { botSay?: { typingAt: string; dueAt: string; queued?: true } };
  // a planned message goes back to its `bot.say` jobs, never sent at once (43-bot-typing criterion 12)
  const plan = payload.botSay;
  return {
    ...(plan && !plan.queued
      ? {
          say: {
            conversationId: c.id,
            messageId: p.id,
            typingAt: plan.typingAt,
            dueAt: plan.dueAt,
          },
        }
      : {}),
    ...sendOfRow(c, p, to),
  };
}

/** The unsent texts of a turn go back to the queue, or are dropped once a person has the chat. */
async function owedTexts(
  tx: Tx,
  c: Conversation,
  pending: Message[],
  to: string | null,
): Promise<BotSend[]> {
  if (c.ownerType === 'user' || c.botOff) {
    await tx
      .update(messages)
      .set({ status: 'failed', failureReason: 'bot_cancelled' })
      .where(
        inArray(
          messages.id,
          pending.map((p) => p.id),
        ),
      );
    return [];
  }
  return to ? pending.map((p) => pendingSend(c, p, to)) : [];
}

/** The timer, and the AI turn or call, an active run waits on; the job ids dedupe a repeat. */
export async function owedSchedule(tx: Tx, c: Conversation, run: Run): Promise<BotSchedule> {
  const state = run.state as RunState;
  const now = new Date();
  const due = await latestPlannedDue(tx, c.id, now);
  const planned = due ? Math.max(0, due.getTime() - now.getTime()) : 0;
  const at = { ...turnRef(c, run), turn: run.turn };
  return {
    idle: { ...at, delayMs: (c.groupId ? GROUP_IDLE_MS : BOT_IDLE_MS) + planned },
    ...(state.aiQueued === run.turn ? { ai: { ...at, delayMs: planned } } : {}),
    ...(state.httpQueued === run.turn ? { http: at } : {}),
  };
}

/**
 * What the turn after `ref.turn` owes, when the job that stored it died before queueing it
 * (51-http-integrations criterion 16): its unsent texts, the inactivity timer and the next AI
 * turn or call. Every job id repeats, so nothing still queued is doubled. A run that ended at that
 * turn (which keeps its number) owes its last texts only. Null when there is nothing to recover.
 */
export async function resumeRun(
  tx: Tx,
  ref: InboxTenant & { conversationId: string; runId: string; turn: number },
): Promise<BotOutcome | null> {
  const c = await lockConversation(tx, ref.conversationId);
  if (!c) return null;
  const [run] = await tx
    .select()
    .from(botRuns)
    .where(and(eq(botRuns.id, ref.runId), eq(botRuns.conversationId, c.id)))
    .for('update');
  const next = run?.turn === ref.turn + 1;
  if (!run || !(next || (run.endedAt && run.turn === ref.turn))) return null;
  const active = !run.endedAt && c.ownerType === 'bot' && !c.botOff;
  const pending = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.authorType, 'bot'),
        eq(messages.status, 'pending'),
        sql`${messages.payload}->>'botRunId' = ${run.id}`,
      ),
    )
    .orderBy(messages.createdAt, messages.id);
  // a run that closed its service may still owe the summary; the job id dedupes it
  const owed = active ? await owedSchedule(tx, c, run) : await owedSummary(tx, ref);
  if (!active && pending.length === 0 && !owed.summary) return null;
  return {
    ...none(),
    sends: pending.length ? await owedTexts(tx, c, pending, await recipientIn(tx, c)) : [],
    changed: changedOf(c),
    schedule: owed,
  };
}

async function recipientIn(tx: Tx, c: Conversation): Promise<string | null> {
  if (c.groupId) {
    const [g] = await tx.select().from(waGroups).where(eq(waGroups.id, c.groupId));
    return g?.jid ?? null;
  }
  const [contact] = await tx
    .select()
    .from(contacts)
    .where(eq(contacts.id, c.contactId ?? NIL_UUID));
  return contact ? recipientOf(contact) : null;
}

/** Starts a run on a conversation that passed the entry rule (criterion 7). */
export async function startRun(
  tx: Tx,
  c: Conversation,
  agent: Agent,
  contact: Contact | null,
  inputId: string | null,
  input: string,
  group?: GroupWho,
  /** Started by a webhook: its name and the request's variables (51-http-integrations S3). */
  webhook?: { name: string; vars: Record<string, string> },
  /** Started as the bot of this department (75-queue-bot). */
  department?: { id: string; name: string } | null,
): Promise<BotOutcome> {
  const checked = checkFlow(agent.flow);
  if (!checked.ok) return none();
  const now = new Date();
  const [run] = await tx
    .insert(botRuns)
    .values({
      workspaceId: c.workspaceId,
      conversationId: c.id,
      agentId: agent.id,
      agentName: agent.name,
      participant: group?.participant ?? null,
      flowVersion: agent.flowVersion,
      trigger: webhook ? 'webhook' : department ? 'department' : 'message',
      departmentId: department?.id ?? null,
      state: {
        ...emptyState(),
        ...(agent.continuous && !group && !webhook ? await actionsBefore(tx, c, now) : {}),
        ...(webhook
          ? {
              vars: { ...webhook.vars },
              // a person who takes over reads what the other system sent (51 criterion 26)
              answers: Object.entries(webhook.vars).flatMap(([question, answer]) =>
                answer ? [{ question, answer }] : [],
              ),
            }
          : {}),
      },
    })
    .returning();
  if (!run) throw new Error('bot run not stored');
  await tx
    .update(conversations)
    .set({
      status: 'open',
      ownerType: 'bot',
      ownerUserId: null,
      resolvedAt: null,
      departmentBotAt: null,
      updatedAt: now,
    })
    .where(eq(conversations.id, c.id));
  await event(
    tx,
    c,
    webhook
      ? { event: 'bot_webhook', agentName: agent.name, webhook: webhook.name }
      : {
          event: 'bot_start',
          agentName: agent.name,
          ...(department ? { departmentName: department.name } : {}),
        },
  );
  if (wantsHuman(input, agent.handoffKeywords)) {
    // a first message that asks for a person (33-bot-fixes-reports criteria 1-3): the handoff
    // answer of a run, before any flow step, so it counts as a handoff in the reports
    return applyTurn(tx, {
      c,
      run,
      agent,
      contact,
      ...(group ? { group } : {}),
      inputId,
      forced: 'customer_asked',
      result: { texts: [CUSTOMER_ASKED_TEXT], effects: [], state: run.state as RunState },
    });
  }
  const ctx = group
    ? groupRunContext(group.name, await getCurrency(tx))
    : await runContext(tx, contact as Contact);
  return applyTurn(tx, {
    c,
    run,
    agent,
    contact,
    ...(group ? { group } : {}),
    result: startTurn(checked.flow, ctx, run.state as RunState),
    inputId,
    ctx,
    flowName: agent.name,
  });
}

/** "Continuous service" is on and reaches this run; groups never get here with it (criterion 1). */
export const goesOn = <A extends Pick<Agent, 'continuous'>>(
  agent: A | null | undefined,
  run: Pick<Run, 'trigger' | 'participant'>,
): agent is A =>
  agent?.continuous === true && run.trigger !== 'webhook' && run.participant === null;

/** Bot messages a continuous flow may still send in 24 h, since a person last let the bot in. */
async function dailyLeft(tx: Tx, c: Conversation, agent: Agent, now: Date): Promise<number> {
  const day = new Date(now.getTime() - 24 * 3600_000);
  const since = c.botSince && c.botSince > day ? c.botSince : day;
  return Math.max(0, agent.dailyMessages - (await botMessagesSince(tx, c.id, since)));
}

/**
 * What the AI already did in a service that the limit closed a moment ago: its messages are still
 * this talk, so its actions are not done again (134-continuous-bot criterion 8).
 */
async function actionsBefore(tx: Tx, c: Conversation, now: Date): Promise<Partial<RunState>> {
  const [last] = await tx
    .select({ state: botRuns.state, reason: botRuns.endReason, endedAt: botRuns.endedAt })
    .from(botRuns)
    .where(and(eq(botRuns.conversationId, c.id), isNotNull(botRuns.endedAt)))
    .orderBy(desc(botRuns.endedAt))
    .limit(1);
  const state = last?.state as RunState | undefined;
  if (!last?.endedAt || last.reason !== 'limit' || !state?.closed || !state.aiActions) return {};
  return now.getTime() - last.endedAt.getTime() < BOT_IDLE_MS ? { aiActions: state.aiActions } : {};
}

/**
 * The re-entry window (criterion 40): no run ended within the agent's `reentry_hours` (default
 * 12, AD-050), at most 3 runs per 24 h, and no attendant or phone message
 * within 2 h of `at`. Only what happened strictly after `bot_since` counts (12-bot-resolve
 * criterion 3): an attendant's "Yes" at resolve or a switch-on opens the window.
 */
async function windowOpen(tx: Tx, c: Conversation, agent: Agent, at: Date): Promise<boolean> {
  // a service the bot closed by itself keeps it out of nothing (134-continuous-bot criteria 4, 5)
  if (agent.continuous && (await dailyLeft(tx, c, agent, at)) <= 0) return false;
  const counts = agent.continuous
    ? sql`${botRuns.state}->>'closed' is distinct from 'true'`
    : undefined;
  const since = (ms: number, botSince: Date | null) => {
    const from = new Date(at.getTime() - ms);
    return botSince && botSince > from ? botSince : from;
  };
  // A phone message's time is WhatsApp's whole second: compare it with `bot_since` rounded
  // down, so one typed in the same second as the resolve still closes the window (review F1).
  const sinceSecond = c.botSince ? new Date(Math.floor(c.botSince.getTime() / 1000) * 1000) : null;
  const [recentRun] = await tx
    .select({ id: botRuns.id })
    .from(botRuns)
    .where(
      and(
        eq(botRuns.conversationId, c.id),
        gt(botRuns.endedAt, since(agent.reentryHours * 3600_000, c.botSince)),
        counts,
      ),
    )
    .limit(1);
  if (recentRun) return false;
  // the loop brake (33-bot-fixes-reports criterion 10a): whatever the agent's window says
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(botRuns)
    .where(
      and(
        eq(botRuns.conversationId, c.id),
        gt(botRuns.startedAt, since(24 * 3600_000, c.botSince)),
        counts,
      ),
    );
  if (n >= BOT_RUNS_PER_DAY) return false;
  // Attendants' messages carry the server's clock; a phone message carries WhatsApp's whole
  // second, so it is compared with `bot_since` rounded down: one typed in the same second as the
  // resolve still closes the window (review F1).
  const [recentHuman] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'out'),
        or(
          and(
            eq(messages.authorType, 'user'),
            gt(messages.createdAt, since(BOT_HUMAN_REENTRY_MS, c.botSince)),
          ),
          and(
            eq(messages.authorType, 'phone'),
            notAutomatic(),
            gte(messages.createdAt, since(BOT_HUMAN_REENTRY_MS, sinceSecond)),
          ),
        ),
      ),
    )
    .limit(1);
  return !recentHuman;
}

/**
 * Only the human part of the re-entry window (25-group-bots criterion 17): no attendant's or
 * phone message in the group within 2 h, counted after `bot_since`.
 */
async function humanWindowOpen(tx: Tx, c: Conversation, g: Group, at: Date): Promise<boolean> {
  const from = new Date(at.getTime() - BOT_HUMAN_REENTRY_MS);
  // the group's own `bot_since`: picking the flow opens the window (review F3)
  const since = g.botSince && g.botSince > from ? g.botSince : from;
  const [recentHuman] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'out'),
        inArray(messages.authorType, ['user', 'phone']),
        notAutomatic(),
        gte(messages.createdAt, since),
      ),
    )
    .limit(1);
  return !recentHuman;
}

/**
 * The flow that answers a 1:1 conversation. A run keeps what started it: the webhook (51 criterion
 * 30), the department or the number. With no run, the bot of the department it is in, when that one is on,
 * goes before the number's (75-queue-bot criterion 2).
 */
export async function servingBot(
  tx: Tx,
  c: Conversation,
  number: typeof waNumbers.$inferSelect,
  run: Run | null,
): Promise<BotSource | null> {
  // somebody removed it (128-remove-number)
  if (number.removingAt) return null;
  if (run?.trigger === 'webhook') {
    if (!run.agentId) return null;
    const [agent] = await tx.select().from(botAgents).where(eq(botAgents.id, run.agentId));
    return agent ? { agent, linkedAt: null, department: null } : null;
  }
  if (run?.trigger === 'department')
    return run.departmentId ? departmentBot(tx, run.departmentId) : null;
  const own = !run && c.departmentId ? await departmentBot(tx, c.departmentId) : null;
  return own ?? (await numberBot(tx, number));
}

/** Moved to a department: held from every bot but that department's (75-queue-bot criterion 2). */
const heldFrom = (c: Conversation, s: BotSource) =>
  (c.departmentHold && !s.department) || (!!c.departmentBotAt && !entryServed(c, s));

export function agentServes(agent: Agent | null, contact: Contact) {
  return (
    !!agent &&
    agent.active &&
    !contact.botDisabled &&
    isOneToOne(contact) &&
    checkFlow(agent.flow).ok
  );
}

/**
 * A retried inbound job whose turn was taken (16-ai-step criterion 13, break H3): while the run
 * waits on an `ai` step and this is the latest customer message, the AI turn is queued again
 * with the same job id, so a crash between the commit and the enqueue never loses it.
 */
async function requeueAi(
  tx: Tx,
  c: Conversation,
  messageId: string,
  offline: boolean,
): Promise<BotOutcome> {
  if (offline || c.ownerType !== 'bot' || c.botOff) return none();
  const run = await activeRun(tx, c.id);
  if (!run) return none();
  // the timer and an owed call are queued again whatever came after: their job ids dedupe them
  const { ai: _, ...owed } = await owedSchedule(tx, c, run);
  const rest: BotOutcome = { ...none(), schedule: owed };
  // only a turn still waiting on the AI: never after its reply, an opening or a skipped message
  if ((run.state as RunState).aiQueued !== run.turn) return rest;
  // in a group, the latest message a run consumed (others' chatter is never an input)
  const [latest] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.direction, 'in'),
        c.groupId ? isNotNull(messages.botTurnAt) : undefined,
      ),
    )
    .orderBy(
      desc(messages.createdAt),
      desc(sql`coalesce(${messages.botTurnAt}, ${messages.createdAt})`),
      desc(messages.id),
    )
    .limit(1);
  if (latest?.id !== messageId) return rest;
  const [agent] = run.agentId
    ? await tx.select().from(botAgents).where(eq(botAgents.id, run.agentId))
    : [];
  if (!agent) return rest;
  const current = await flowOfRun(tx, run, agent);
  if (!current) return rest;
  // the AI chat, or a deal whose fields the AI fills (57-flow-deal-step criterion 7b)
  const at = run.state as RunState;
  if (!aiStepOf(current.flow, at) && !dealStepOf(current.flow, at)) return rest;
  return {
    ...none(),
    schedule: {
      ...owed,
      ai: {
        workspaceId: c.workspaceId,
        conversationId: c.id,
        runId: run.id,
        turn: run.turn,
        delayMs: AI_DEBOUNCE_MS,
      },
    },
  };
}

type Message = typeof messages.$inferSelect;

/**
 * A retry of a customer message the bot already consumed (11-bot criterion 19): re-queues that
 * turn's still-pending bot messages (with their quote, 25-group-bots criterion 7) unless a human
 * took over or the bot was switched off, or re-queues the AI turn it owes.
 */
async function retryConsumed(
  tx: Tx,
  c: Conversation,
  msg: Message,
  ref: InboundRef,
  to: string | null,
): Promise<BotOutcome> {
  const pending = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, c.id),
        eq(messages.authorType, 'bot'),
        eq(messages.status, 'pending'),
        sql`${messages.payload}->>'botInputId' = ${msg.id}`,
      ),
    )
    .orderBy(messages.createdAt, messages.id);
  if (pending.length === 0) return requeueAi(tx, c, msg.id, ref.offline === true);
  const sends = await owedTexts(tx, c, pending, to);
  if (c.ownerType === 'user' || c.botOff) return { ...none(), changed: changedOf(c) };
  if (!to) return none();
  // texts sent before a call or an AI turn: the turn owes both (51-http-integrations criterion 16)
  const owed = await requeueAi(tx, c, msg.id, ref.offline === true);
  return { ...none(), sends, schedule: owed.schedule };
}

/** The group agent may answer here (25-group-bots criteria 1, 3, 19): picked, active, valid. */
export function groupAgentServes(agent: Agent | null, g: Group): agent is Agent {
  return (
    !!agent &&
    agent.active &&
    g.botAgentId === agent.id &&
    checkFlow(agent.flow).ok &&
    groupSendable(g)
  );
}

/**
 * The bot's part of a group message (25-group-bots S1-S3, AD-044), under the conversation lock:
 * a phone message ends the run; a message of the run's participant feeds it; otherwise a mention
 * of the number or a keyword may start one when every rule and limit allows.
 */
async function groupOnInbound(
  tx: Tx,
  c: Conversation,
  msg: Message,
  ref: InboundRef,
  now: Date,
): Promise<BotOutcome> {
  const [g] = await tx
    .select()
    .from(waGroups)
    .where(eq(waGroups.id, c.groupId ?? NIL_UUID));
  if (!g) return none();
  // the Business app wrote it by itself: nobody took over (67-automatic-replies criterion 3)
  if (isAutomatic(msg.payload)) return none();
  // A message from the business's phone ends the run, with no hold (criterion 17).
  if (msg.direction === 'out' && msg.authorType === 'phone') {
    const cancelled = await cancelSays(tx, c.id);
    const run = await activeRun(tx, c.id);
    if (!run || c.ownerType !== 'bot')
      return cancelled ? { ...none(), changed: changedOf(c) } : none();
    await endRun(tx, c, run, 'human');
    await tx
      .update(conversations)
      .set({ status: 'waiting', ownerType: 'none', ownerUserId: null })
      .where(eq(conversations.id, c.id));
    return { ...none(), changed: changedOf(c) };
  }
  if (msg.direction !== 'in') return none();
  // only the phone shows it: the notice is not an answer (62-special-messages criterion 5)
  if (isPhoneOnly(msg.payload)) return none();
  if (msg.botTurnAt) return retryConsumed(tx, c, msg, ref, g.jid);

  const payload = msg.payload as GroupPayload;
  const ids = senderIds(payload);
  if (ids.length === 0) return none();
  const [agentRow] = g.botAgentId
    ? await tx.select().from(botAgents).where(eq(botAgents.id, g.botAgentId))
    : [];
  const agent: Agent | null = agentRow ?? null;
  const at = msg.waTimestamp ?? msg.createdAt;
  const fresh =
    !ref.offline &&
    now.getTime() - at.getTime() <= BOT_FRESH_MS &&
    !!g.botSince &&
    at.getTime() >= g.botSince.getTime();
  const input = (msg.text ?? payload.caption ?? '').trim();
  const run = await activeRun(tx, c.id);

  if (run) {
    // only the run's participant feeds it; everyone else is chatter (criterion 10)
    if (!run.participant || !ids.includes(run.participant)) return none();
    if (!fresh) return none();
    await tx.update(messages).set({ botTurnAt: now }).where(eq(messages.id, msg.id));
    const changed = { ...none(), changed: changedOf(c) };
    if (c.ownerType !== 'bot') {
      await endRun(tx, c, run, 'human');
      return changed;
    }
    if (c.botOff) {
      await endRun(tx, c, run, 'conversation_off');
      return changed;
    }
    if (!groupAgentServes(agent, g) || run.agentId !== agent.id) {
      await endRun(tx, c, run, 'agent_off');
      return changed;
    }
    // another bot answering at once, again and again (criterion 23)
    if ((await fastReplies(tx, c, run)) >= LOOP_FAST_MAX) {
      await endRun(tx, c, run, 'loop');
      return changed;
    }
    const current = await flowOfRun(tx, run, agent);
    if (!current) {
      await endRun(tx, c, run, 'flow_changed');
      return changed;
    }
    const who: GroupWho = {
      group: g,
      participant: run.participant,
      name: await participantName(tx, g, run.participant, payload),
    };
    const state = run.state as RunState;
    if (wantsHuman(input, agent.handoffKeywords)) {
      return applyTurn(tx, {
        c,
        run,
        agent,
        contact: null,
        group: who,
        inputId: msg.id,
        forced: 'customer_asked',
        result: {
          texts: [CUSTOMER_ASKED_TEXT],
          effects: [],
          state: withStepDepartment(current.flow, state),
        },
      });
    }
    // a call is pending: the message moves nothing (51 criterion 15); a call whose job was lost in a
    // crash is queued again
    if (httpStepOf(current.flow, state)) {
      await markHeard(tx, run);
      return { ...none(), schedule: await owedSchedule(tx, c, run) };
    }
    // a reply whose actions still wait is re-evaluated or waits (56-bot-reevaluate)
    const waited = await onPendingInbound(tx, c, run, true);
    if (waited) return waited;
    // a message sent while the bot's reply is still planned answers no flow step: the
    // customer has not seen the question yet (43-bot-typing criterion 6a)
    if (!aiStepOf(current.flow, state) && (await latestPlannedDue(tx, c.id, now, run.id))) {
      return none();
    }
    const ctx = groupRunContext(who.name, await getCurrency(tx));
    return applyTurn(tx, {
      c,
      run,
      agent,
      contact: null,
      group: who,
      result: answerTurn(current.flow, state, input, ctx),
      inputId: msg.id,
      ctx,
      flowName: current.name,
    });
  }

  // The group entry rule (criteria 1-6, 8, 9, 11, 12, 14, 16, 17, 19).
  if (!groupAgentServes(agent, g) || !fresh) return none();
  if (c.ownerType !== 'none' || c.status === 'open' || c.botHold || c.botOff) return none();
  if (!payload.mentionsMe && !hasKeyword(input, g.botKeywords)) return none();
  if (!participantAllowed(g.botParticipantMode, g.botParticipants, ids)) return none();
  if (await isOwnNumber(tx, g, ids)) return none();
  if (!(await humanWindowOpen(tx, c, g, now))) return none();
  const participant = ids[0] as string;
  if (await entryLimit(tx, c, participant, now)) return none();
  await tx.update(messages).set({ botTurnAt: now }).where(eq(messages.id, msg.id));
  return startRun(tx, c, agent, null, msg.id, input, {
    group: g,
    participant,
    name: await participantName(tx, g, participant, payload),
  });
}

export interface InboundRef extends InboxTenant {
  numberId: string;
  waMessageId: string;
  /** Delivered in WhatsApp's offline batch after a reconnection: never answered (criterion 17). */
  offline?: boolean | undefined;
}

/**
 * The bot's part of `wa.message.inbound` (criteria 7-24, 30, 32, 40, 43), run on every attempt of
 * the job after `ingestInbound`. One transaction locks the conversation. A customer message is
 * stamped `bot_turn_at` once considered, so a retry never advances a run twice; it only
 * re-queues that turn's still-pending bot messages while a human has not taken over (criterion 19).
 */
export async function botOnInbound(
  appDb: Db,
  ref: InboundRef,
  now: Date = new Date(),
): Promise<BotOutcome> {
  return withTenant(appDb, tenantCtx(ref), async (tx) => {
    const [msg] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.waNumberId, ref.numberId), eq(messages.waMessageId, ref.waMessageId)));
    if (!msg) return none();
    const c = await lockConversation(tx, msg.conversationId);
    if (!c) return none();
    // A group answers only through its own flow (25-group-bots, AD-044).
    if (c.groupId) return groupOnInbound(tx, c, msg, ref, now);

    // the Business app wrote it by itself: nobody took over (67-automatic-replies criterion 3)
    if (isAutomatic(msg.payload)) {
      const moved = await moveSaysBehind(tx, c.id, msg.createdAt);
      return moved ? { ...none(), changed: changedOf(c) } : none();
    }
    // A message typed on the business's phone (criterion 12, break H1).
    if (msg.direction === 'out' && msg.authorType === 'phone') {
      // the owner answered by hand: nothing the bot planned leaves (43-bot-typing criterion 9)
      const cancelled = await cancelSays(tx, c.id);
      if (c.status === 'resolved') return cancelled ? { ...none(), changed: changedOf(c) } : none();
      const run = await activeRun(tx, c.id);
      if (run && c.ownerType === 'bot') {
        await endRun(tx, c, run, 'human');
        await tx
          .update(conversations)
          .set({ status: 'waiting', ownerType: 'none', ownerUserId: null, botHold: true })
          .where(eq(conversations.id, c.id));
        return { ...none(), changed: changedOf(c) };
      }
      if (!c.botHold) {
        await tx
          .update(conversations)
          .set({ botHold: true, departmentBotAt: null })
          .where(eq(conversations.id, c.id));
      } else if (c.autoAssignedAt && !c.autoAssignedHold) {
        // held also if round-robin takes it back (58-inbox-queues criterion 20)
        await tx
          .update(conversations)
          .set({ autoAssignedHold: true, departmentBotAt: null })
          .where(eq(conversations.id, c.id));
      }
      return none();
    }
    if (msg.direction !== 'in') return none();
    // only the phone shows it: the notice is not an answer (62-special-messages criterion 5)
    if (isPhoneOnly(msg.payload)) return none();

    // A retry of a message the bot already consumed (criterion 19).
    if (msg.botTurnAt) {
      const [contact] = await tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId ?? NIL_UUID));
      return retryConsumed(tx, c, msg, ref, contact ? recipientOf(contact) : null);
    }
    const [number] = await tx.select().from(waNumbers).where(eq(waNumbers.id, c.waNumberId));
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(eq(contacts.id, c.contactId ?? NIL_UUID));
    if (!number || !contact) return none();
    const run = await activeRun(tx, c.id);
    const source = await servingBot(tx, c, number, run);
    const agent = source?.agent ?? null;
    // a number with no bot and no run gets no bot write (33-bot-fixes-reports criterion 9)
    if (!agent && !run) return none();
    await tx.update(messages).set({ botTurnAt: now }).where(eq(messages.id, msg.id));
    const at = msg.waTimestamp ?? msg.createdAt;
    const fresh =
      !ref.offline &&
      now.getTime() - at.getTime() <= BOT_FRESH_MS &&
      (run?.trigger === 'webhook'
        ? // WhatsApp's time is a whole second, the run's start is not
          at.getTime() >= Math.floor(run.startedAt.getTime() / 1000) * 1000
        : !!source?.linkedAt && at.getTime() >= source.linkedAt.getTime());
    const input = (msg.text ?? (msg.payload as { caption?: string }).caption ?? '').trim();

    if (run) {
      if (c.ownerType !== 'bot') {
        await endRun(tx, c, run, 'human');
        return { ...none(), changed: changedOf(c) };
      }
      if (c.botOff) {
        await endRun(tx, c, run, 'conversation_off');
        return { ...none(), changed: changedOf(c) };
      }
      if (!agent || !agentServes(agent, contact) || run.agentId !== agent.id) {
        await endRun(tx, c, run, 'agent_off');
        return { ...none(), changed: changedOf(c) };
      }
      if (!fresh) return none();
      const current = await flowOfRun(tx, run, agent);
      if (!current) {
        await endRun(tx, c, run, 'flow_changed');
        return { ...none(), changed: changedOf(c) };
      }
      const state = run.state as RunState;
      if (wantsHuman(input, agent.handoffKeywords)) {
        return applyTurn(tx, {
          c,
          run,
          agent,
          contact,
          inputId: msg.id,
          forced: 'customer_asked',
          result: {
            texts: [CUSTOMER_ASKED_TEXT],
            effects: [],
            state: withStepDepartment(current.flow, state),
          },
        });
      }
      // a call is pending: the message moves nothing (51 criterion 15); a call whose job was lost in a
      // crash is queued again
      if (httpStepOf(current.flow, state)) {
        await markHeard(tx, run);
        return { ...none(), schedule: await owedSchedule(tx, c, run) };
      }
      // the AI is filling a deal: the message moves nothing (57-flow-deal-step criterion 7a)
      if (dealStepOf(current.flow, state)) {
        await markHeard(tx, run);
        return { ...none(), schedule: await owedFill(tx, c, run) };
      }
      // a reply whose actions still wait is re-evaluated or waits (56-bot-reevaluate)
      const waited = await onPendingInbound(tx, c, run, false);
      if (waited) return waited;
      // a message sent while the bot's reply is still planned answers no flow step: the
      // customer has not seen the question yet (43-bot-typing criterion 6a)
      if (!aiStepOf(current.flow, state) && (await latestPlannedDue(tx, c.id, now, run.id))) {
        await markHeard(tx, run);
        return none();
      }
      const ctx = await runContext(tx, contact);
      const result = answerTurn(current.flow, state, input, ctx);
      return applyTurn(tx, {
        c,
        run,
        agent,
        contact,
        result,
        inputId: msg.id,
        ctx,
        flowName: current.name,
      });
    }

    // The entry rule (criteria 7, 13-18, 32, 40, 43).
    if (c.status !== 'waiting' || c.ownerType !== 'none' || c.botHold || c.botOff) return none();
    if (!source || !agent || !agentServes(agent, contact) || !fresh) return none();
    if (heldFrom(c, source)) return none();
    // got into the department and its bot has not started: no window keeps it out (75-queue-bot 5)
    const entry = entryServed(c, source);
    if (!entry && !(await windowOpen(tx, c, agent, now))) return none();
    if (agent.entryMode === 'off_hours') {
      if (isWithinHours(agent.hours as WeeklyHours, agent.timezone, at)) return none();
    } else if (agent.entryMode === 'after_minutes') {
      // its minutes count from the entry, which the sweep watches
      if (entry) return none();
      return {
        ...none(),
        schedule: {
          timeout: {
            workspaceId: c.workspaceId,
            conversationId: c.id,
            messageId: msg.id,
            delayMs: (agent.entryMinutes ?? 5) * 60_000,
          },
        },
      };
    }
    return startRun(tx, c, agent, contact, msg.id, input, undefined, undefined, source.department);
  });
}

export interface TimeoutRef extends InboxTenant {
  conversationId: string;
  messageId: string;
}

/**
 * A customer message that no step answers now: the run is not in a loop any more (117-flow-loops
 * criterion 4). On a webhook run it is also owed an answer (51-http-integrations criterion 32).
 */
async function markHeard(tx: Tx, run: Run): Promise<void> {
  const pending = pendingOf(run.state);
  if (run.trigger !== 'webhook' && !(run.state as RunState).loop && !pending?.next.loop) return;
  const state = {
    ...heard(run.state as RunState),
    ...(pending ? { pending: { ...pending, next: heard(pending.next) } } : {}),
    ...(run.trigger === 'webhook' ? { missed: true } : {}),
  } as RunState;
  await tx.update(botRuns).set({ state }).where(eq(botRuns.id, run.id));
  run.state = state;
}

/**
 * What a run on a `deal` step owes when a customer message arrives (57-flow-deal-step criterion
 * 7b): the queued fill again (its job id dedupes it), or a new one when nothing owes it any more,
 * as after a planned message expired; a planned turn keeps its own course.
 */
async function owedFill(tx: Tx, c: Conversation, run: Run): Promise<BotSchedule> {
  // an overdue planned message expires here and takes its pending turn along
  await latestPlannedDue(tx, c.id, new Date());
  const [now] = await tx.select().from(botRuns).where(eq(botRuns.id, run.id));
  const state = (now?.state ?? run.state) as RunState;
  if (pendingOf(state) || state.aiQueued === run.turn) {
    return owedSchedule(tx, c, { ...run, state });
  }
  const turn = run.turn + 1;
  const next = { ...state, aiQueued: turn };
  await tx.update(botRuns).set({ state: next, turn }).where(eq(botRuns.id, run.id));
  return owedSchedule(tx, c, { ...run, state: next, turn });
}

/** The first turn an earlier try of a `bot.timeout` stored without queueing it, if there is one. */
async function resumeTimeout(tx: Tx, c: Conversation, ref: TimeoutRef): Promise<BotOutcome | null> {
  const [trigger] = await tx
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.id, ref.messageId), eq(messages.conversationId, c.id)));
  if (!trigger) return null;
  const [run] = await tx
    .select({ id: botRuns.id })
    .from(botRuns)
    .where(and(eq(botRuns.conversationId, c.id), gte(botRuns.startedAt, trigger.createdAt)))
    .orderBy(desc(botRuns.startedAt))
    .limit(1);
  return run ? resumeRun(tx, { ...ref, runId: run.id, turn: 0 }) : null;
}

/**
 * `bot.timeout` (criterion 32; PO condition 3): enters only if, at firing, the conversation is
 * still waiting with no owner and not held, no attendant or phone message came after the trigger,
 * the agent is still active, in `after_minutes` and linked to the number, the contact is not
 * "Don't use bot" and the chat is 1:1.
 */
export async function botOnTimeout(
  appDb: Db,
  ref: TimeoutRef,
  now: Date = new Date(),
  options: { retried?: boolean } = {},
): Promise<BotOutcome> {
  return withTenant(appDb, tenantCtx(ref), async (tx) => {
    const c = await lockConversation(tx, ref.conversationId);
    if (c && options.retried) {
      const owed = await resumeTimeout(tx, c, ref);
      if (owed) return owed;
    }
    if (!c || c.status !== 'waiting' || c.ownerType !== 'none' || c.botHold || c.botOff) {
      return none();
    }
    if (await activeRun(tx, c.id)) return none();
    const [trigger] = await tx.select().from(messages).where(eq(messages.id, ref.messageId));
    if (!trigger || trigger.conversationId !== c.id) return none();
    // of a service resolved since: the message that reopened it has its own timer (AD-134)
    if (await fromClosedService(tx, trigger)) return none();
    const [human] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, c.id),
          eq(messages.direction, 'out'),
          inArray(messages.authorType, ['user', 'phone']),
          notAutomatic(),
          gt(messages.createdAt, trigger.createdAt),
        ),
      )
      .limit(1);
    if (human) return none();
    const [number] = await tx.select().from(waNumbers).where(eq(waNumbers.id, c.waNumberId));
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(eq(contacts.id, c.contactId ?? NIL_UUID));
    if (!number || !contact) return none();
    const source = await servingBot(tx, c, number, null);
    const agent = source?.agent;
    if (!source || !agent || !agentServes(agent, contact) || agent.entryMode !== 'after_minutes') {
      return none();
    }
    if (c.departmentBotAt || heldFrom(c, source)) return none();
    // linked after the message that set the timer: it waits for the next one (75-queue-bot 4)
    const linkedAt = source.linkedAt ? Math.floor(source.linkedAt.getTime() / 1000) * 1000 : null;
    if (linkedAt === null || trigger.createdAt.getTime() < linkedAt) return none();
    if (!(await windowOpen(tx, c, agent, now))) return none();
    // every customer message since the trigger: one that asked for a person is answered as a
    // handoff even when another came after it (33-bot-fixes-reports criterion 2, review F1);
    // the newest is the turn's input, so a retry of it is not answered again
    const { id, input } = await saidMeanwhile(
      tx,
      c.id,
      agent,
      gte(messages.createdAt, trigger.createdAt),
    );
    const inputId = id ?? trigger.id;
    return startRun(tx, c, agent, contact, inputId, input, undefined, undefined, source.department);
  });
}

/**
 * What the customer wrote while a bot waited to enter: the newest message, and as the text the
 * newest one that asked for a person, else its own.
 */
async function saidMeanwhile(
  tx: Tx,
  conversationId: string,
  agent: Agent,
  since: SQL | undefined,
): Promise<{ id: string | null; input: string }> {
  const said = await tx
    .select({ id: messages.id, text: messages.text, payload: messages.payload })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.direction, 'in'), since))
    .orderBy(desc(messages.createdAt));
  const texts = said.map((m) =>
    (m.text ?? (m.payload as { caption?: string } | null)?.caption ?? '').trim(),
  );
  const asked = texts.find((t) => wantsHuman(t, agent.handoffKeywords));
  return { id: said[0]?.id ?? null, input: asked ?? texts[0] ?? '' };
}

export interface EnterRef extends InboxTenant {
  conversationId: string;
  /** The entry's `queue_bot_at`: another entry since makes this one a no-op. */
  enteredAt: string;
}

/**
 * `bot.enter` (75-queue-bot criteria 5, 7, 8): the department's bot starts on a conversation that got
 * into its department, without waiting for a message, once the previous bot's last words left. An entry
 * nobody serves any more becomes a hold, so the customer waits for a person.
 */
export async function botOnEnter(
  appDb: Db,
  ref: EnterRef,
  now: Date = new Date(),
  options: { retried?: boolean } = {},
): Promise<BotOutcome> {
  return withTenant(appDb, tenantCtx(ref), async (tx) => {
    const c = await lockConversation(tx, ref.conversationId);
    if (!c) return none();
    if (options.retried) {
      const [run] = await tx
        .select({ id: botRuns.id })
        .from(botRuns)
        .where(
          and(
            eq(botRuns.conversationId, c.id),
            eq(botRuns.trigger, 'department'),
            gte(botRuns.startedAt, new Date(ref.enteredAt)),
          ),
        )
        .orderBy(botRuns.startedAt)
        .limit(1);
      const owed = run && (await resumeRun(tx, { ...ref, runId: run.id, turn: 0 }));
      if (owed) return owed;
    }
    if (c.departmentBotAt?.toISOString() !== ref.enteredAt) return none();
    if (c.status !== 'waiting' || c.ownerType !== 'none' || c.botHold || c.botOff) return none();
    if (await activeRun(tx, c.id)) return none();
    const [number] = await tx.select().from(waNumbers).where(eq(waNumbers.id, c.waNumberId));
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(eq(contacts.id, c.contactId ?? NIL_UUID));
    if (!number || !contact) return none();
    const source = await servingBot(tx, c, number, null);
    if (!source?.department || !entryServed(c, source) || !agentServes(source.agent, contact)) {
      await tx
        .update(conversations)
        .set({ botHold: true, departmentBotAt: null })
        .where(eq(conversations.id, c.id));
      return none();
    }
    const due = entryDue(source.agent, c.departmentBotAt, now);
    if (!due || due > now || entryLate(due, now)) return none();
    // the next sweep tries again once the goodbye left
    if (await latestPlannedDue(tx, c.id, now)) return none();
    // one that asked for a person meanwhile is answered as a handoff, as after a number's wait
    // (criterion 6); a message stored just before the entry was looked at after it
    const { id, input } = await saidMeanwhile(
      tx,
      c.id,
      source.agent,
      or(gte(messages.createdAt, c.departmentBotAt), gt(messages.botTurnAt, c.departmentBotAt)),
    );
    return startRun(
      tx,
      c,
      source.agent,
      contact,
      id,
      input,
      undefined,
      undefined,
      source.department,
    );
  });
}

/** The summary a closed run still owes: with an AI turn and none stored; the job id dedupes it. */
export async function owedSummary(
  tx: Tx,
  ref: InboxTenant & { conversationId: string; runId: string },
): Promise<BotSchedule> {
  const [run] = await tx
    .select({ state: botRuns.state })
    .from(botRuns)
    .innerJoin(aiUsage, and(eq(aiUsage.botRunId, botRuns.id), countedCalls()))
    .where(and(eq(botRuns.id, ref.runId), eq(botRuns.conversationId, ref.conversationId)))
    .limit(1);
  if (!(run?.state as RunState | undefined)?.closed) return {};
  const { workspaceId, conversationId, runId } = ref;
  return { summary: { workspaceId, conversationId, runId } };
}

export interface IdleRef extends InboxTenant {
  conversationId: string;
  runId: string;
  turn: number;
}

/** `bot.idle` (criterion 41): hands off a run still waiting on the same turn, sending nothing. */
export async function botOnIdle(appDb: Db, ref: IdleRef): Promise<BotOutcome> {
  return withTenant(appDb, tenantCtx(ref), async (tx) => {
    const c = await lockConversation(tx, ref.conversationId);
    if (!c) return none();
    const run = await activeRun(tx, c.id);
    // an earlier try closed the service and died before asking for its summary
    if (run?.id !== ref.runId) return { ...none(), schedule: await owedSummary(tx, ref) };
    if (run.turn !== ref.turn || c.ownerType !== 'bot') return none();
    const out = none();
    // a goodbye that never left had already chosen the department (74-flow-queue-step criterion 7)
    const chosen = chosenDepartmentOf(run.state);
    const { departmentId: _q, ...state } = run.state as RunState;
    await endRun(
      tx,
      c,
      run,
      'idle',
      chosen === undefined
        ? { out }
        : { out, state: chosen ? { ...state, departmentId: chosen } : state },
    );
    return { ...out, changed: changedOf(c) };
  });
}

export type { Flow };

/**
 * Saves a group's bot settings (25-group-bots criteria 2, 30); a different flow, or none, ends
 * the group's active run as `agent_off` in the same transaction.
 */
export async function saveGroupBot(
  tx: Tx,
  actor: Parameters<typeof setGroupBot>[1],
  conversationId: string,
  input: GroupBotInput,
) {
  const r = await setGroupBot(tx, actor, conversationId, input);
  if (r.agentChanged) {
    const c = await lockConversation(tx, conversationId);
    const run = c ? await activeRun(tx, c.id) : null;
    if (c && run) await endRun(tx, c, run, 'agent_off');
  }
  return { bot: r.bot, changed: r.changed };
}
