import type { Effect, RunState } from '@superbaileys/bot-engine';
import { and, eq, isNull } from 'drizzle-orm';
import { type CrmCall, commitCrmCall, type DeferredCrm, lockForWrites } from './ai-crm.js';
import type { McpEntry } from './ai-mcp.js';
import {
  AI_DEBOUNCE_MS,
  applyEffects,
  type BotEndReason,
  type BotEvent,
  type BotOutcome,
  changedOf,
  endRun,
  event,
  none,
  withActions,
} from './bot.js';
import { applyDeals } from './bot-deal.js';
import type { Tx } from './client.js';
import { botRuns, contacts, type conversations, messages } from './schema.js';

// A planned turn's actions wait for its messages (56-bot-reevaluate, AD-072): `applyTurn` keeps
// them in `bot_runs.state.pending`; the send step of the turn's last message commits them under
// the conversation lock; every path that fails one of the turn's messages drops them.

/** An MCP write the model asked for, run by a `bot.mcp` job after the commit (criterion 12). */
export interface DeferredMcp {
  entry: McpEntry;
  args: Record<string, unknown>;
}

export interface PendingTurn {
  /** `payload.botSay.turnId` of the turn's messages. */
  turnId: string;
  /** The run's turn number set when the turn was planned; a commit needs it unchanged. */
  turn: number;
  /** The turn came from an AI step: a customer message may re-evaluate it (criterion 6). */
  aiStep: boolean;
  /** A customer message came meanwhile: the commit schedules the AI turn (criterion 7). */
  awaitAi?: boolean;
  /** The run's state after the turn. */
  next: RunState;
  end?: { reason: BotEndReason; resolve: boolean };
  effects: Effect[];
  events: BotEvent[];
  crm: DeferredCrm[];
  mcp: DeferredMcp[];
  call?: CrmCall;
  group: boolean;
  /** What the turn counted toward the message limit; given back when it is re-evaluated. */
  counted?: number;
}

/** `bot.mcp`: deferred MCP writes of a committed turn (criterion 12). */
export interface McpSchedule {
  agencyId: string;
  companyId: string;
  conversationId: string;
  runId: string;
  turnId: string;
  turn: number;
  flowName: string;
  aiAgentName: string;
  calls: DeferredMcp[];
}

type RunStateWithPending = RunState & {
  pending?: PendingTurn;
  reevaluations?: number;
  /**
   * What an ending turn whose goodbye never left had chosen, null for no queue; only `botOnIdle`
   * reads it (74-flow-queue-step criterion 7).
   */
  droppedQueueId?: string | null;
  /** The `bot.mcp` a commit asked for, so a retried send step asks again (review 1). */
  mcpOwed?: McpSchedule;
};

export const mcpOwedOf = (state: unknown): McpSchedule | null =>
  (state as RunStateWithPending | null)?.mcpOwed ?? null;
type Conversation = typeof conversations.$inferSelect;
type Run = typeof botRuns.$inferSelect;

/** Re-evaluations allowed between two commits of a run (criterion 7, PO Q2). */
export const REEVALUATE_MAX = 3;

export const pendingOf = (state: unknown): PendingTurn | null =>
  (state as RunStateWithPending | null)?.pending ?? null;

export const reevaluationsOf = (state: unknown): number =>
  (state as RunStateWithPending | null)?.reevaluations ?? 0;

/**
 * The queue an ending turn chose while its goodbye waits or after it was dropped: null when it
 * chose none, undefined when no such turn is left (74-flow-queue-step criterion 7).
 */
export function chosenQueueOf(state: unknown): string | null | undefined {
  const p = pendingOf(state);
  if (p) return p.end ? (p.next.queueId ?? null) : undefined;
  return (state as RunStateWithPending | null)?.droppedQueueId;
}

/** The state without its pending turn (and, on a commit, without the re-evaluation count). */
export function withoutPending(state: RunState, resetCount = false): RunState {
  const { pending: _p, reevaluations, droppedQueueId, ...rest } = state as RunStateWithPending;
  if (resetCount) return rest;
  return {
    ...rest,
    ...(reevaluations === undefined ? {} : { reevaluations }),
    ...(droppedQueueId === undefined ? {} : { droppedQueueId }),
  } as RunState;
}

/**
 * Drops the pending turn of the conversation's active run (criterion 3); with `turnIds`, only
 * when the pending turn is one of them. Returns whether one was dropped.
 */
export async function dropPending(
  tx: Tx,
  conversationId: string,
  turnIds?: readonly string[],
): Promise<boolean> {
  const [run] = await tx
    .select()
    .from(botRuns)
    .where(and(eq(botRuns.conversationId, conversationId), isNull(botRuns.endedAt)))
    .for('update');
  const p = run ? pendingOf(run.state) : null;
  if (!run || !p) return false;
  if (turnIds && !turnIds.includes(p.turnId)) return false;
  const { droppedQueueId: _old, ...rest } = withoutPending(
    run.state as RunState,
  ) as RunStateWithPending;
  const droppedQueueId = chosenQueueOf(run.state);
  await tx
    .update(botRuns)
    .set({ state: { ...rest, ...(droppedQueueId === undefined ? {} : { droppedQueueId }) } })
    .where(eq(botRuns.id, run.id));
  return true;
}

/**
 * Applies a pending turn when its last message is queued (criterion 2): deferred CRM writes, the
 * history events, the contact effects, then the run's next state or its end, and asks for the AI
 * turn, the HTTP call and the deferred MCP writes. Runs inside the caller's locked transaction.
 */
export async function commitPending(
  tx: Tx,
  c: Conversation,
  runId: string,
  turnId: string,
): Promise<BotOutcome> {
  const out: BotOutcome = none();
  const [run] = await tx.select().from(botRuns).where(eq(botRuns.id, runId)).for('update');
  const p = run ? pendingOf(run.state) : null;
  if (!run || run.endedAt || !p || p.turnId !== turnId || run.turn !== p.turn) return out;
  out.changed = changedOf(c);
  const tenant = { agencyId: c.agencyId, companyId: c.companyId };
  const ref = { ...tenant, conversationId: c.id, runId: run.id, turn: run.turn };
  const failed: string[] = [];
  if (p.call) {
    await lockForWrites(tx, ref, p.crm);
    for (const d of p.crm) {
      const r = await commitCrmCall(tx, ref, p.call, d);
      if (!r.ok) failed.push(d.tool);
      else if (r.contactChanged && c.contactId) out.contactId = c.contactId;
    }
  }
  for (const e of p.events) await event(tx, c, e);
  if (failed.length > 0) {
    // the reply may say it was done: the attendant must know it was not (break M6)
    await tx.insert(messages).values({
      ...tenant,
      conversationId: c.id,
      waNumberId: c.waNumberId,
      direction: 'internal',
      authorType: 'bot',
      kind: 'note',
      text: `Ação do bot não aplicada: ${[...new Set(failed)].join(', ')}`,
      payload: { botRunId: run.id },
    });
  }
  if (!p.group && c.contactId && p.effects.length > 0) {
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, c.contactId));
    if (contact && (await applyEffects(tx, contact, run.agentName, p.effects))) {
      out.contactId = contact.id;
    }
  }
  const made = p.group ? null : await applyDeals(tx, c, run, p.effects);
  if (made && made.created.length > 0) out.deals = made.created;
  // CRM writes and `now` MCP calls recorded their actions on the row meanwhile (break M2)
  const [fresh] = await tx.select().from(botRuns).where(eq(botRuns.id, run.id));
  const cur = (fresh?.state ?? run.state) as RunState;
  const next: RunState = withoutPending(
    {
      ...(await withActions(tx, run, p.next, made?.actions ?? [])),
      ...(cur.aiMcp ? { aiMcp: cur.aiMcp } : {}),
    },
    true,
  );
  let mcpOwed: McpSchedule | undefined;
  if (p.mcp.length > 0 && p.call) {
    mcpOwed = {
      ...tenant,
      conversationId: c.id,
      runId: run.id,
      turnId: p.turnId,
      turn: run.turn,
      flowName: p.call.flowName,
      aiAgentName: p.call.aiAgentName,
      calls: p.mcp,
    };
    out.schedule.mcp = mcpOwed;
  }
  const kept = (mcpOwed ? { ...next, mcpOwed } : next) as RunState;
  if (p.end) {
    await endRun(tx, c, fresh ?? run, p.end.reason, { resolve: p.end.resolve, state: kept });
    return out;
  }
  const owedAi = p.awaitAi || next.aiQueued === run.turn;
  const state: RunState = owedAi ? { ...kept, aiQueued: run.turn } : kept;
  await tx.update(botRuns).set({ state }).where(eq(botRuns.id, run.id));
  const at = { ...tenant, conversationId: c.id, runId: run.id, turn: run.turn };
  if (owedAi) out.schedule.ai = { ...at, delayMs: p.awaitAi ? AI_DEBOUNCE_MS : 0 };
  if (next.httpQueued === run.turn) out.schedule.http = at;
  return out;
}
