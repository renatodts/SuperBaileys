import type { Connection } from '@superbaileys/ai/rules';
import {
  type AiPromptMessage,
  type AiToolCall,
  type AiToolSpec,
  type ContextMessage,
  DEAL_TOOL,
  DEAL_TOOL_NOTICE,
  type DealFilled,
  type DealStep,
  dealMessages,
  dealStepOf,
  dealTool,
  dealTurn,
  dealUsesAi,
  pickPlace,
  type RunState,
  readDealAnswer,
} from '@superbaileys/bot-engine';
import { and, asc, count, eq } from 'drizzle-orm';
import { countedCalls } from './ai.js';
import {
  type activeRun,
  applyTurn,
  type BotOutcome,
  changedOf,
  endRun,
  flowOfRun,
  goesOn,
  type lockConversation,
  none,
} from './bot.js';
import {
  AI_CALLS_PER_RUN,
  type AiTurnRef,
  agentConnection,
  agentTemperature,
  contextOf,
  counterpartOf,
  loadTurn,
  type Prepared,
} from './bot-ai.js';
import { dealDataSpec } from './bot-deal-data.js';
import type { Db, Tx } from './client.js';
import { getCurrency } from './currency.js';
import { hideSaleLinks } from './deal-sales.js';
import { workspaceFunnels } from './pipelines.js';
import { aiAgents, aiUsage, deals } from './schema.js';
import { withTenant } from './tenant.js';
import type { AuthCipher } from './wa-crypto.js';

// The AI turn that fills the open fields of a "Deal" step (57-flow-deal-step criteria 7, 7a, 7b,
// AD-073). It runs in the `bot.ai` job of the run's turn; whatever happens to the model, the flow
// goes on with a deal of what is known, and nothing is created once the run is no longer there.

/** Model calls of one fill: a retry or the one reminder to use the tool, and no more. */
export const FILL_LIMITS = { toolCalls: 1, modelCalls: 3, deadlineMs: 45_000 };

export interface FillCall {
  conn: Connection;
  connectionId: string;
  aiAgentId: string;
  aiAgentName: string;
  stepId: string;
  model: string;
  temperature?: number;
  maxTokens: number;
  messages: AiPromptMessage[];
  tools: AiToolSpec[];
}

type AiAgentRow = typeof aiAgents.$inferSelect;
type OkCounterpart = Extract<Awaited<ReturnType<typeof counterpartOf>>, { kind: 'ok' }>;

/** How the tool loop of `@superbaileys/ai` runs a fill, in the worker and in "Test". */
export const fillLoop = (call: FillCall) => ({
  conn: call.conn,
  request: {
    model: call.model,
    messages: call.messages,
    ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
    maxTokens: call.maxTokens,
    tools: call.tools,
  },
  isFinal: (name: string) => name === DEAL_TOOL,
  // the only tool ends the turn: anything else is a name the model made up
  execute: async () => ({ content: 'erro: ferramenta indisponível', ok: false }),
  limits: FILL_LIMITS,
  followUp: () => DEAL_TOOL_NOTICE,
  followUpMs: 30_000,
});

/** What the loop of a fill found, or the code of why it found nothing (criterion 7). */
export function readFill(
  loop:
    | { kind: 'answer'; answer: { toolCalls: AiToolCall[] } }
    | { kind: 'error'; code: string }
    | { kind: 'stopped' },
): { filled: DealFilled | null; note?: string } {
  if (loop.kind === 'error' && loop.code !== 'empty_answer') {
    return { filled: null, note: loop.code };
  }
  const filled = loop.kind === 'answer' ? readDealAnswer(loop.answer) : null;
  return filled ? { filled } : { filled: null, note: 'ai_empty' };
}

/** Everything a fill needs to go on, read under the conversation's lock. */
export interface FillPlace {
  c: NonNullable<Awaited<ReturnType<typeof lockConversation>>>;
  run: NonNullable<Awaited<ReturnType<typeof activeRun>>>;
  who: OkCounterpart;
  current: NonNullable<Awaited<ReturnType<typeof flowOfRun>>>;
}

/** The deal with what the AI found (or without it, `note` says why), then the rest of the flow. */
function goOn(tx: Tx, p: FillPlace, filled: DealFilled | null, note?: string): Promise<BotOutcome> {
  return applyTurn(tx, {
    c: p.c,
    run: p.run,
    agent: p.who.agent,
    contact: p.who.contact,
    result: dealTurn(p.current.flow, p.run.state as RunState, filled, p.who.ctx, note),
    inputId: null,
    ctx: p.who.ctx,
    flowName: p.current.name,
  });
}

/** The request of a fill: the step's tool, the conversation and the contact's open deals. */
export async function fillRequest(
  tx: Tx,
  o: {
    step: DealStep;
    stepId: string;
    aiAgent: AiAgentRow;
    conn: Connection;
    vars: Record<string, string>;
    context: ContextMessage[];
    contactId: string | null;
  },
): Promise<FillCall> {
  // the funnel the deal will land in: its stages for the AI, its open titles (63-sales-pipelines 15, 17)
  const place = pickPlace(await workspaceFunnels(tx, o.aiAgent.workspaceId), {
    stage: o.step.stage?.from === 'stage' ? { id: o.step.stage.id } : null,
    ...(o.step.pipelineId ? { pipelineId: o.step.pipelineId } : {}),
  });
  const open =
    o.contactId && place
      ? await tx
          .select({ title: deals.title })
          .from(deals)
          .where(
            and(
              eq(deals.contactId, o.contactId),
              eq(deals.pipelineId, place.funnel.id),
              eq(deals.status, 'open'),
            ),
          )
          .orderBy(asc(deals.createdAt))
          .limit(20)
      : [];
  const names = o.step.stage?.from === 'ai' ? (place?.funnel.stages ?? []).map((s) => s.name) : [];
  const { owner, closeOn, fields } = o.step;
  const data = await dealDataSpec(tx, o.aiAgent.workspaceId, {
    owner: owner?.from === 'ai' ? owner : undefined,
    closeOn: closeOn?.from === 'ai' ? closeOn : undefined,
    fields: (fields ?? []).flatMap((f) =>
      f.fill.from === 'ai' ? [{ key: f.key, about: f.fill.about }] : [],
    ),
  });
  return {
    conn: o.conn,
    connectionId: o.aiAgent.connectionId,
    aiAgentId: o.aiAgent.id,
    aiAgentName: o.aiAgent.name,
    stepId: o.stepId,
    model: o.aiAgent.model,
    ...agentTemperature(o.aiAgent, o.conn.preset),
    maxTokens: o.aiAgent.maxTokens,
    messages: dealMessages(
      o.vars,
      o.context,
      // only a title the AI writes can repeat one
      o.step.title.from === 'ai' ? open.map((d) => d.title) : [],
    ),
    tools: [dealTool(o.step, names, await getCurrency(tx), data)],
  };
}

/** The AI agent of a step, when it is the workspace's. */
export async function fillAgent(tx: Tx, workspaceId: string, step: DealStep) {
  if (!step.agentId) return null;
  const [a] = await tx
    .select()
    .from(aiAgents)
    .where(and(eq(aiAgents.id, step.agentId), eq(aiAgents.workspaceId, workspaceId)));
  return a ?? null;
}

/** Prepares a fill, or goes on without one when no call can be made (criterion 7). */
export async function prepareFill(
  tx: Tx,
  cipher: AuthCipher,
  p: FillPlace,
  step: DealStep,
  /** The contact is out of the AI: the deal is made without what it would fill. */
  aiOff = false,
): Promise<Prepared> {
  const without = async (note?: string): Promise<Prepared> => ({
    kind: 'done',
    outcome: await goOn(tx, p, null, note),
  });
  const { c, run } = p;
  const state = run.state as RunState;
  // the flow was edited while the run waited: nothing left for the AI to fill
  if (!dealUsesAi(step)) return without();
  if (aiOff) return without('ai_off');
  const aiAgent = await fillAgent(tx, c.workspaceId, step);
  if (!aiAgent) return without('missing_agent');
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.botRunId, run.id), countedCalls()));
  if (Number(n) >= AI_CALLS_PER_RUN) return without('ai_limit');
  const link = await agentConnection(tx, cipher, c.workspaceId, aiAgent);
  if ('code' in link) return without(link.code);
  return {
    kind: 'fill',
    call: await fillRequest(tx, {
      step,
      stepId: state.stepId as string,
      aiAgent,
      conn: link.conn,
      vars: await hideSaleLinks(tx, c.workspaceId, state.vars),
      context: await contextOf(tx, c.id, run, goesOn(p.who.agent, run)),
      contactId: c.contactId,
    }),
  };
}

/**
 * Applies a fill in one transaction that locks the conversation and re-checks owner, run, turn,
 * switches and step (criterion 7a): anything changed creates nothing and sends nothing. Null when
 * the run does not wait on this step, so the caller can tell a fill from another turn.
 */
export async function applyDealFill(
  appDb: Db,
  ref: AiTurnRef,
  /** The step the call was made for; absent = whichever deal step the run waits on. */
  stepId: string | undefined,
  filled: DealFilled | null,
  note?: string,
): Promise<BotOutcome | null> {
  const ctx = { workspaceIds: [ref.workspaceId] };
  return withTenant(appDb, ctx, async (tx) => {
    const loaded = await loadTurn(tx, ref);
    if (!loaded) return null;
    const { c, run } = loaded;
    const state = run.state as RunState;
    if (stepId !== undefined && state.stepId !== stepId) return null;
    const who = await counterpartOf(tx, c, run);
    if (who.kind === 'skip') return null;
    if (who.kind === 'agent_off') {
      await endRun(tx, c, run, 'agent_off');
      return { ...none(), changed: changedOf(c) };
    }
    const current = await flowOfRun(tx, run, who.agent);
    if (!current || !dealStepOf(current.flow, state)) {
      if (stepId === undefined) return null;
      await endRun(tx, c, run, 'flow_changed');
      return { ...none(), changed: changedOf(c) };
    }
    return goOn(tx, { c, run, who, current }, filled, note);
  });
}
