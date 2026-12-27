import {
  type AiChoice,
  aiTurn,
  answerTurn,
  CUSTOMER_ASKED_TEXT,
  checkFlow,
  checkHours,
  DEFAULT_HANDOFF_KEYWORDS,
  type DealEffect,
  type DealFilled,
  dealStepOf,
  dealTurn,
  type EndReason,
  emptyState,
  FLOW_VERSION,
  type Flow,
  HTTP_CALLS_PER_RUN,
  httpSiteOf,
  httpStepOf,
  httpTurn,
  isValidTimeZone,
  maskedPreview,
  maskSecrets,
  type Outside,
  onlyAgentsToChoose,
  type Problem,
  pickPlace,
  type RunContext,
  type RunState,
  readSaves,
  type StepTrace,
  savesSecret,
  secretsIn,
  secretsOf,
  seenNow,
  starterFlow,
  startTurn,
  storedText,
  type TraceWhy,
  type TurnResult,
  traceStep,
  type Visit,
  wantsHuman,
  withStepDepartment,
} from '@superbaileys/bot-engine';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import {
  BRIDGES_MAX,
  capTurn,
  departmentAtEnd,
  endRunsWhere,
  joinTexts,
  withOwedDeal,
} from './bot.js';
import { readDealData } from './bot-deal-data.js';
import { buildHttpCall, type PreparedCall } from './bot-http.js';
import { validReplyDelay } from './bot-say.js';
import { flowOutside, flowVariableProblems } from './bot-variables.js';
import type { Tx } from './client.js';
import { assertCanManage, assertMember, canManageCrm, cleanName } from './contacts.js';
import { getCurrency } from './currency.js';
import { dealFieldRows } from './deals.js';
import { type FieldValue, fieldContext } from './field-values.js';
import { checkLayout, type FlowLayout, sameLayout } from './flow-layout.js';
import { credentialHosts } from './http-credentials.js';
import { type Actor, type Changed, InboxError, listWorkspaceAssignees } from './inbox.js';
import { workspaceFunnels } from './pipelines.js';
import {
  aiAgents,
  botAgents,
  botWebhooks,
  contacts,
  conversations,
  customFields,
  departments,
  pipelines,
  stages,
  waGroups,
  waNumbers,
  workspaces,
} from './schema.js';
import { lockConversations } from './start-conversation.js';
import { isKept } from './wa.js';
import type { AuthCipher } from './wa-crypto.js';

// Bot agents as the panel configures them (11-bot S1-S4, AD-032). Routes call these inside
// `withTenant`; only workspace admins write (criterion 37).

export const AGENT_LIMIT = 20;
export const AGENT_NAME_MAX = 60;
export const KEYWORD_MAX = 40;
export const KEYWORDS_MAX = 20;
/** Bounds of `bot_agents.reentry_hours` (33-bot-fixes-reports door 1): a floor keeps the anti-loop. */
export const REENTRY_HOURS_MIN = 1;
export const REENTRY_HOURS_MAX = 168;
/** Bounds of `bot_agents.daily_messages` (134-continuous-bot door 1, AD-153). */
export const DAILY_MESSAGES_MAX = 500;

export type EntryMode = 'always' | 'off_hours' | 'after_minutes';

export interface AgentEntry {
  mode: EntryMode;
  minutes: number | null;
  timezone: string;
  hours: Record<string, string[]>;
}

export interface AgentItem {
  id: string;
  name: string;
  active: boolean;
  entry: AgentEntry;
  numbers: { id: string; label: string }[];
  /** Departments it answers (75-queue-bot criterion 13). */
  departments: { id: string; name: string }[];
  updatedAt: string;
}

export interface AgentDetail extends AgentItem {
  workspaceId: string;
  flow: Flow;
  maxMessages: number;
  /** "Answer again after" (33-bot-fixes-reports criterion 12, AD-050). */
  reentryHours: number;
  /** "Continuous service" and its messages a day with one customer (134-continuous-bot, AD-153). */
  continuous: { on: boolean; dailyMessages: number };
  /** "Simulate an attendant" (43-bot-typing criterion 2). */
  simulate: { on: boolean; minSeconds: number; maxSeconds: number };
  handoffKeywords: string[];
  /** Block positions of the flow canvas (49-flow-canvas criterion 13); null = auto layout. */
  layout: FlowLayout | null;
  /** Groups answered by this flow (AD-044), each with its conversation (54-number-bot). */
  groups: { conversationId: string; name: string | null }[];
  /** Variables that are there when the flow starts (96-flow-variables). */
  outside: Outside;
  canManage: boolean;
}

/** What changed, for realtime events after the commit. */
export interface AgentChanged {
  workspaceId: string;
  /** Conversations whose run ended (realtime `message`). */
  conversations: Changed[];
  numbers: boolean;
}

type Row = typeof botAgents.$inferSelect;

function cleanAgentName(raw: string): string {
  const name = cleanName(raw);
  if (!name || name.length > AGENT_NAME_MAX) throw new InboxError(400, 'invalid_request');
  return name.replace(/\s+/g, ' ');
}

const entryOf = (a: Row): AgentEntry => ({
  mode: a.entryMode,
  minutes: a.entryMinutes,
  timezone: a.timezone,
  hours: a.hours as Record<string, string[]>,
});

async function numbersByAgent(tx: Tx, workspaceId: string) {
  return tx
    .select({ id: waNumbers.id, label: waNumbers.label, agentId: waNumbers.botAgentId })
    .from(waNumbers)
    .where(and(eq(waNumbers.workspaceId, workspaceId), isKept))
    .orderBy(asc(waNumbers.label), asc(waNumbers.id));
}

async function departmentsByAgent(tx: Tx, workspaceId: string) {
  return tx
    .select({ id: departments.id, name: departments.name, agentId: departments.botAgentId })
    .from(departments)
    .where(eq(departments.workspaceId, workspaceId))
    .orderBy(asc(sql`lower(${departments.name})`), asc(departments.id));
}

async function loadAgent(tx: Tx, id: string, lock = false): Promise<Row> {
  const q = tx.select().from(botAgents).where(eq(botAgents.id, id));
  const [a] = lock ? await q.for('update') : await q;
  if (!a) throw new InboxError(404, 'not_found');
  return a;
}

/** `GET /bot-agents` (criterion 1): the workspace's agents by name. */
export async function listAgents(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
): Promise<{ workspace: { id: string; name: string }; items: AgentItem[]; canManage: boolean }> {
  assertMember(actor, workspaceId);
  const [co] = await tx
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!co) throw new InboxError(404, 'not_found');
  const rows = await tx
    .select()
    .from(botAgents)
    .where(eq(botAgents.workspaceId, workspaceId))
    .orderBy(asc(botAgents.name), asc(botAgents.id));
  const nums = await numbersByAgent(tx, workspaceId);
  const inDepartments = await departmentsByAgent(tx, workspaceId);
  return {
    workspace: co,
    canManage: canManageCrm(actor, workspaceId),
    items: rows.map((a) => ({
      id: a.id,
      name: a.name,
      active: a.active,
      entry: entryOf(a),
      numbers: nums.filter((n) => n.agentId === a.id).map((n) => ({ id: n.id, label: n.label })),
      departments: inDepartments
        .filter((q) => q.agentId === a.id)
        .map(({ id, name }) => ({ id, name })),
      updatedAt: a.updatedAt.toISOString(),
    })),
  };
}

/** The AI agent a new flow starts with: the workspace's only one; with several the person chooses. */
async function onlyAiAgent(tx: Tx, workspaceId: string): Promise<string | undefined> {
  const found = await tx
    .select({ id: aiAgents.id })
    .from(aiAgents)
    .where(eq(aiAgents.workspaceId, workspaceId))
    .limit(2);
  return found.length === 1 ? found[0]?.id : undefined;
}

/** `POST /bot-agents` (criterion 2): inactive, with the starter flow. */
export async function createAgent(
  tx: Tx,
  actor: Actor,
  /** `id`: drawn beforehand by the bot builder, so a flow can name another (50-bot-builder). */
  input: { workspaceId: string; name: string; id?: string },
): Promise<{ id: string }> {
  assertCanManage(actor, input.workspaceId);
  const name = cleanAgentName(input.name);
  const [co] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    // NO KEY: enough to count and create one at a time, and foreign key checks do not wait for it
    .for('no key update');
  if (!co) throw new InboxError(404, 'not_found');
  const existing = await tx
    .select({ id: botAgents.id })
    .from(botAgents)
    .where(eq(botAgents.workspaceId, co.id));
  if (existing.length >= AGENT_LIMIT) throw new InboxError(422, 'limit_reached');
  const [row] = await tx
    .insert(botAgents)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: co.id,
      name,
      flow: starterFlow(await onlyAiAgent(tx, co.id)),
    })
    .returning({ id: botAgents.id });
  if (!row) throw new Error('agent not stored');
  await audit(tx, actor, {
    workspaceId: co.id,
    action: 'bot_agent.create',
    targetType: 'bot_agent',
    targetId: row.id,
    detail: { name },
  });
  return row;
}

export async function getAgent(tx: Tx, actor: Actor, id: string): Promise<AgentDetail> {
  const a = await loadAgent(tx, id);
  assertMember(actor, a.workspaceId);
  const nums = await numbersByAgent(tx, a.workspaceId);
  const inDepartments = await departmentsByAgent(tx, a.workspaceId);
  const groups = await tx
    .select({ conversationId: conversations.id, name: waGroups.subject })
    .from(waGroups)
    .innerJoin(conversations, eq(conversations.groupId, waGroups.id))
    .where(and(eq(waGroups.botAgentId, a.id), eq(waGroups.workspaceId, a.workspaceId)))
    .orderBy(asc(waGroups.subject), asc(conversations.id));
  return {
    id: a.id,
    workspaceId: a.workspaceId,
    name: a.name,
    active: a.active,
    entry: entryOf(a),
    flow: a.flow as Flow,
    maxMessages: a.maxMessages,
    reentryHours: a.reentryHours,
    continuous: { on: a.continuous, dailyMessages: a.dailyMessages },
    simulate: { on: a.simulateTyping, minSeconds: a.replyDelayMinS, maxSeconds: a.replyDelayMaxS },
    handoffKeywords: a.handoffKeywords,
    layout: (a.layout as FlowLayout | null) ?? null,
    numbers: nums.filter((n) => n.agentId === a.id).map((n) => ({ id: n.id, label: n.label })),
    departments: inDepartments
      .filter((q) => q.agentId === a.id)
      .map(({ id, name }) => ({ id, name })),
    groups,
    outside: await flowOutside(tx, a.workspaceId, a.id),
    updatedAt: a.updatedAt.toISOString(),
    canManage: canManageCrm(actor, a.workspaceId),
  };
}

export interface AgentPatch {
  name?: string;
  flow?: unknown;
  entry?: {
    mode: EntryMode;
    minutes?: number | null;
    timezone?: string;
    hours?: Record<string, string[]>;
  };
  maxMessages?: number;
  reentryHours?: number;
  continuous?: { on: boolean; dailyMessages: number };
  simulate?: { on: boolean; minSeconds: number; maxSeconds: number };
  handoffKeywords?: string[];
  active?: boolean;
  /** Canvas positions (49-flow-canvas door 1); null clears them. */
  layout?: unknown;
}

function invalidFlow(problems: Problem[]): never {
  throw new InboxError(422, 'invalid_flow', { problems });
}

/**
 * The references of a flow (16-ai-step criteria 4, 27): every `ai` step names an AI agent and
 * every bridge another flow of the flow's own workspace. Read under the caller's tenant.
 */
export async function flowRefProblems(
  tx: Tx,
  workspaceId: string,
  selfId: string | null,
  flow: Flow,
): Promise<Problem[]> {
  const problems: Problem[] = [];
  const steps = Object.entries(flow.steps);
  const agentIds = [
    ...new Set(
      steps.flatMap(([, s]) => (s.type === 'ai' || s.type === 'deal' ? s.agentId || [] : [])),
    ),
  ];
  const flowIds = [...new Set(steps.flatMap(([, s]) => (s.type === 'bridge' ? [s.flowId] : [])))];
  const agents = agentIds.length
    ? await tx
        .select({ id: aiAgents.id })
        .from(aiAgents)
        .where(and(eq(aiAgents.workspaceId, workspaceId), inArray(aiAgents.id, agentIds)))
    : [];
  const flows = flowIds.length
    ? await tx
        .select({ id: botAgents.id })
        .from(botAgents)
        .where(and(eq(botAgents.workspaceId, workspaceId), inArray(botAgents.id, flowIds)))
    : [];
  const hosts = await credentialHosts(
    tx,
    workspaceId,
    steps.flatMap(([, s]) => (s.type === 'http' && s.credentialId ? [s.credentialId] : [])),
  );
  const stageIds = steps.flatMap(([, s]) =>
    s.type === 'deal' && s.stage?.from === 'stage' ? [s.stage.id] : [],
  );
  const okStages = new Map(
    stageIds.length
      ? (
          await tx
            .select({ id: stages.id, pipelineId: stages.pipelineId })
            .from(stages)
            .where(and(eq(stages.workspaceId, workspaceId), inArray(stages.id, stageIds)))
        ).map((s) => [s.id, s.pipelineId] as const)
      : [],
  );
  const pipelineIds = steps.flatMap(([, s]) =>
    s.type === 'deal' && s.pipelineId ? [s.pipelineId] : [],
  );
  const okPipelines = new Set(
    pipelineIds.length
      ? (
          await tx
            .select({ id: pipelines.id })
            .from(pipelines)
            .where(and(eq(pipelines.workspaceId, workspaceId), inArray(pipelines.id, pipelineIds)))
        ).map((p) => p.id)
      : [],
  );
  const departmentIds = steps.flatMap(([, s]) =>
    (s.type === 'department' || s.type === 'ai') && s.departmentId ? [s.departmentId] : [],
  );
  const okDepartments = new Set(
    departmentIds.length
      ? (
          await tx
            .select({ id: departments.id })
            .from(departments)
            .where(
              and(eq(departments.workspaceId, workspaceId), inArray(departments.id, departmentIds)),
            )
        ).map((q) => q.id)
      : [],
  );
  const owners = steps.flatMap(([, s]) =>
    s.type === 'deal' && s.owner?.from === 'user' ? [s.owner.id] : [],
  );
  const people = new Set(
    owners.length ? (await listWorkspaceAssignees(tx, workspaceId)).map((p) => p.id) : [],
  );
  const dealKeys = steps.flatMap(([, s]) =>
    s.type === 'deal' ? (s.fields ?? []).map((f) => f.key) : [],
  );
  const okKeys = new Set(
    dealKeys.length ? (await dealFieldRows(tx, workspaceId)).map((f) => f.key) : [],
  );
  const okAgents = new Set(agents.map((a) => a.id));
  const okFlows = new Set(flows.map((f) => f.id).filter((f) => f !== selfId));
  for (const [stepId, s] of steps) {
    if (s.type === 'ai' && !okAgents.has(s.agentId))
      problems.push({ stepId, code: 'missing_agent' });
    if (s.type === 'bridge' && !okFlows.has(s.flowId))
      problems.push({ stepId, code: 'missing_flow' });
    // 74-flow-queue-step criterion 3
    if (
      (s.type === 'department' || s.type === 'ai') &&
      s.departmentId &&
      !okDepartments.has(s.departmentId)
    )
      problems.push({ stepId, code: 'missing_department' });
    // 57-flow-deal-step criterion 4
    if (s.type === 'deal') {
      if (s.agentId && !okAgents.has(s.agentId)) problems.push({ stepId, code: 'missing_agent' });
      const stageOf = s.stage?.from === 'stage' ? okStages.get(s.stage.id) : null;
      // a stage of another funnel than the one named is refused too (63-sales-pipelines 15)
      if (stageOf === undefined || (stageOf && s.pipelineId && stageOf !== s.pipelineId))
        problems.push({ stepId, code: 'missing_stage' });
      if (s.pipelineId && !okPipelines.has(s.pipelineId))
        problems.push({ stepId, code: 'missing_pipeline' });
      // 87-bot-deal-fields criterion 3
      if (s.owner?.from === 'user' && !people.has(s.owner.id))
        problems.push({ stepId, code: 'missing_owner' });
      if (s.fields?.some((f) => !okKeys.has(f.key)))
        problems.push({ stepId, code: 'missing_field' });
    }
    // 51-http-integrations criterion 9
    if (s.type === 'http' && s.credentialId) {
      const host = hosts.get(s.credentialId);
      if (host === undefined) problems.push({ stepId, code: 'missing_credential' });
      else if (host !== httpSiteOf(s.url)) problems.push({ stepId, code: 'credential_host' });
    }
  }
  return problems;
}

/** How many flows of a workspace name an AI agent in an `ai` or `deal` step (criterion 31). */
export async function flowsUsingAiAgent(tx: Tx, workspaceId: string, aiAgentId: string) {
  const rows = await tx
    .select({ flow: botAgents.flow })
    .from(botAgents)
    .where(eq(botAgents.workspaceId, workspaceId));
  return rows.filter((r) =>
    Object.values(
      ((r.flow as Flow).steps ?? {}) as Record<string, { type?: string; agentId?: string }>,
    ).some((s) => (s.type === 'ai' || s.type === 'deal') && s.agentId === aiAgentId),
  ).length;
}

/** Another flow of the workspace continues in this one. */
async function hasBridgeTo(tx: Tx, workspaceId: string, flowId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: botAgents.id, flow: botAgents.flow })
    .from(botAgents)
    .where(eq(botAgents.workspaceId, workspaceId));
  return rows.some(
    (r) =>
      r.id !== flowId &&
      Object.values((r.flow as Flow).steps ?? {}).some(
        (s) => s.type === 'bridge' && s.flowId === flowId,
      ),
  );
}

function cleanKeywords(raw: string[]): string[] {
  if (raw.length > KEYWORDS_MAX) throw new InboxError(400, 'invalid_request');
  const out: string[] = [];
  for (const k of raw) {
    const v = k.trim().replace(/\s+/g, ' ');
    if (!v) continue;
    if (v.length > KEYWORD_MAX || cleanName(v) === null)
      throw new InboxError(400, 'invalid_request');
    if (!out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

/** `PATCH /bot-agents/:id` (criteria 3-5, 23, 32). Switching off ends its runs at once. */
export async function updateAgent(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: AgentPatch,
  {
    checkVariables = true,
    agentsToChoose = false,
  }: {
    /** The builder looks at the variables once, after all its flows are stored. */
    checkVariables?: boolean;
    /** The builder's undo brings back a flow whose AI agent was never chosen, if it stays off. */
    agentsToChoose?: boolean;
  } = {},
): Promise<AgentChanged> {
  const a = await loadAgent(tx, id, true);
  assertCanManage(actor, a.workspaceId);
  const set: Partial<typeof botAgents.$inferInsert> = {};
  const changed: string[] = [];
  if (patch.name !== undefined) {
    const name = cleanAgentName(patch.name);
    if (name !== a.name) {
      set.name = name;
      changed.push('name');
    }
  }
  if (patch.flow !== undefined) {
    const checked = checkFlow(patch.flow);
    // a bridge runs its target even while that is off
    const mayWait =
      agentsToChoose &&
      !(patch.active ?? a.active) &&
      !(await hasBridgeTo(tx, a.workspaceId, a.id));
    const waits = (problems: Problem[]) =>
      mayWait && onlyAgentsToChoose(patch.flow as Flow, problems);
    if (!checked.ok && !waits(checked.problems)) invalidFlow(checked.problems);
    const flow = checked.ok ? checked.flow : (patch.flow as Flow);
    const refs = await flowRefProblems(tx, a.workspaceId, a.id, flow);
    if (checkVariables)
      refs.push(...(await flowVariableProblems(tx, a.workspaceId, a.id, flow, a.flow as Flow)));
    if (refs.length > 0 && !waits(refs)) invalidFlow(refs);
    set.flow = { ...flow, version: FLOW_VERSION };
    set.flowVersion = a.flowVersion + 1;
    changed.push('flow');
  }
  if (patch.entry !== undefined) {
    const e = patch.entry;
    const timezone = e.timezone ?? a.timezone;
    if (!isValidTimeZone(timezone)) throw new InboxError(400, 'invalid_request');
    const hours = e.hours ?? (a.hours as Record<string, string[]>);
    if (!checkHours(hours)) throw new InboxError(400, 'invalid_request');
    let minutes: number | null = null;
    if (e.mode === 'after_minutes') {
      minutes = e.minutes ?? a.entryMinutes ?? 5;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
        throw new InboxError(400, 'invalid_request');
      }
    }
    set.entryMode = e.mode;
    set.entryMinutes = minutes;
    set.timezone = timezone;
    set.hours = hours;
    changed.push('entry');
  }
  if (patch.maxMessages !== undefined) {
    if (!Number.isInteger(patch.maxMessages) || patch.maxMessages < 1 || patch.maxMessages > 100) {
      throw new InboxError(400, 'invalid_request');
    }
    set.maxMessages = patch.maxMessages;
    changed.push('maxMessages');
  }
  if (patch.reentryHours !== undefined) {
    const h = patch.reentryHours;
    if (!Number.isInteger(h) || h < REENTRY_HOURS_MIN || h > REENTRY_HOURS_MAX) {
      throw new InboxError(422, 'invalid_reentry');
    }
    set.reentryHours = h;
    changed.push('reentryHours');
  }
  if (patch.continuous !== undefined) {
    const { on, dailyMessages: n } = patch.continuous;
    if (typeof on !== 'boolean' || !Number.isInteger(n) || n < 1 || n > DAILY_MESSAGES_MAX) {
      throw new InboxError(422, 'invalid_daily_messages');
    }
    set.continuous = on;
    set.dailyMessages = n;
    changed.push('continuous');
  }
  if (patch.simulate !== undefined) {
    const sim = patch.simulate;
    if (typeof sim?.on !== 'boolean' || !validReplyDelay(sim.minSeconds, sim.maxSeconds)) {
      throw new InboxError(422, 'invalid_reply_delay');
    }
    set.simulateTyping = sim.on;
    set.replyDelayMinS = sim.minSeconds;
    set.replyDelayMaxS = sim.maxSeconds;
    changed.push('simulate');
  }
  if (patch.handoffKeywords !== undefined) {
    set.handoffKeywords = cleanKeywords(patch.handoffKeywords);
    changed.push('handoffKeywords');
  }
  if (patch.layout !== undefined) {
    const steps = Object.keys(((set.flow ?? a.flow) as Flow).steps);
    const layout = patch.layout === null ? null : checkLayout(patch.layout, steps);
    if (patch.layout !== null && layout === null) throw new InboxError(400, 'invalid_request');
    if (!sameLayout(layout, (a.layout as FlowLayout | null) ?? null)) {
      set.layout = layout;
      changed.push('layout');
    }
  }
  if (patch.active !== undefined && patch.active !== a.active) {
    if (patch.active) {
      const checked = checkFlow(set.flow ?? a.flow);
      if (!checked.ok) invalidFlow(checked.problems);
    }
    set.active = patch.active;
    changed.push('active');
  }
  const out: AgentChanged = {
    workspaceId: a.workspaceId,
    conversations: [],
    numbers: false,
  };
  if (changed.length === 0) return out;
  await tx
    .update(botAgents)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(botAgents.id, id));
  if (set.active === false) {
    out.conversations = await endRunsWhere(tx, { agentId: id });
  }
  // the Numbers page shows the flow's name and whether it is on (54-number-bot)
  out.numbers = set.active !== undefined || set.name !== undefined;
  await audit(tx, actor, {
    workspaceId: a.workspaceId,
    action: 'bot_agent.update',
    targetType: 'bot_agent',
    targetId: id,
    detail: {
      name: set.name ?? a.name,
      fields: changed,
      ...(set.active !== undefined ? { active: set.active } : {}),
    },
  });
  return out;
}

/** `DELETE /bot-agents/:id` (criterion 23): its active runs end first, then the row goes. */
export async function deleteAgent(tx: Tx, actor: Actor, id: string): Promise<AgentChanged> {
  const a = await loadAgent(tx, id, true);
  assertCanManage(actor, a.workspaceId);
  const conversations = await endRunsWhere(tx, { agentId: id });
  // its webhooks go with it (51-http-integrations criterion 37)
  const hooks = await tx
    .select({ name: botWebhooks.name })
    .from(botWebhooks)
    .where(eq(botWebhooks.agentId, id));
  await tx.delete(botAgents).where(eq(botAgents.id, id));
  await audit(tx, actor, {
    workspaceId: a.workspaceId,
    action: 'bot_agent.delete',
    targetType: 'bot_agent',
    targetId: id,
    detail: { name: a.name, ...(hooks.length ? { webhooks: hooks.map((h) => h.name) } : {}) },
  });
  return { workspaceId: a.workspaceId, conversations, numbers: true };
}

/**
 * `PUT /numbers/:id/bot` (54-number-bot, AD-069): the one flow that answers on a number, or none.
 * Its 1:1 runs of the flow it leaves end at once, and `bot_linked_at` becomes now, so older
 * messages never start the new flow. The lock order is flow, conversations, number: the paths that
 * delete a flow or store a message lock a conversation before they touch its number.
 */
export async function setNumberBot(
  tx: Tx,
  actor: Actor,
  numberId: string,
  agentId: string | null,
): Promise<AgentChanged> {
  const [n] = await tx
    .select()
    .from(waNumbers)
    .where(and(eq(waNumbers.id, numberId), isKept));
  if (!n) throw new InboxError(404, 'not_found');
  assertCanManage(actor, n.workspaceId);
  let agent: Row | undefined;
  if (agentId) {
    [agent] = await tx
      .select()
      .from(botAgents)
      .where(and(eq(botAgents.id, agentId), eq(botAgents.workspaceId, n.workspaceId)))
      .for('update');
    if (agent?.kind !== 'flow') throw new InboxError(422, 'invalid_agent');
  }
  // read again: the choice may have changed while this one waited for the flow
  const [fresh] = await tx
    .select({ botAgentId: waNumbers.botAgentId })
    .from(waNumbers)
    .where(and(eq(waNumbers.id, n.id), isKept));
  const out: AgentChanged = {
    workspaceId: n.workspaceId,
    conversations: [],
    numbers: false,
  };
  if (!fresh) throw new InboxError(404, 'not_found');
  if (fresh.botAgentId === agentId) return out;
  if (fresh.botAgentId) out.conversations = await endRunsWhere(tx, { numberIds: [n.id] });
  const [now] = await tx
    .select({ botAgentId: waNumbers.botAgentId })
    .from(waNumbers)
    .where(and(eq(waNumbers.id, n.id), isKept))
    .for('no key update');
  if (!now) throw new InboxError(404, 'not_found');
  // someone else made the same choice meanwhile
  if (now.botAgentId === agentId) return out;
  const [from] = now.botAgentId
    ? await tx
        .select({ name: botAgents.name })
        .from(botAgents)
        .where(eq(botAgents.id, now.botAgentId))
    : [];
  const at = new Date();
  await tx
    .update(waNumbers)
    .set({ botAgentId: agentId, botLinkedAt: agentId ? at : null, updatedAt: at })
    .where(eq(waNumbers.id, n.id));
  await audit(tx, actor, {
    workspaceId: n.workspaceId,
    action: 'number.bot',
    targetType: 'number',
    targetId: n.id,
    detail: { label: n.label, agent: agent?.name ?? null, from: from?.name ?? null },
  });
  return { ...out, numbers: true };
}

/** "Don't use bot" (criterion 30): any member; an active run of the contact ends at once. */
export async function setContactBotDisabled(
  tx: Tx,
  actor: Actor,
  contactId: string,
  disabled: boolean,
): Promise<{
  workspaceId: string;
  contactId: string;
  conversations: Changed[];
} | null> {
  // conversations before the contact, as the AI's writes and a join of tags take them
  if (disabled) await lockConversations(tx, contactId);
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.workspaceId);
  if (c.botDisabled === disabled) return null;
  await tx
    .update(contacts)
    .set({ botDisabled: disabled, updatedAt: new Date() })
    .where(eq(contacts.id, contactId));
  await audit(tx, actor, {
    workspaceId: c.workspaceId,
    action: 'contact.bot',
    targetType: 'contact',
    targetId: contactId,
    detail: { from: c.botDisabled, to: disabled },
  });
  const conversations = disabled ? await endRunsWhere(tx, { contactId }) : [];
  return { workspaceId: c.workspaceId, contactId, conversations };
}

/**
 * "AI doesn't change this contact" (34-ai-extra-tools criterion 8) and "Don't send to AI" (93-privacy criterion 30):
 * any member of the workspace. Each touches only its own column: no run ends here, and an AI turn asks before it reads.
 */
export async function setContactAi(
  tx: Tx,
  actor: Actor,
  contactId: string,
  column: 'aiAutofillOff' | 'aiOff',
  off: boolean,
): Promise<{ workspaceId: string; contactId: string } | null> {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.workspaceId);
  if (c[column] === off) return null;
  await tx
    .update(contacts)
    .set({ [column]: off, updatedAt: new Date() })
    .where(eq(contacts.id, contactId));
  await audit(tx, actor, {
    workspaceId: c.workspaceId,
    action: column === 'aiOff' ? 'contact.ai_off' : 'contact.ai_autofill',
    targetType: 'contact',
    targetId: contactId,
    detail: { from: c[column], to: off },
  });
  return { workspaceId: c.workspaceId, contactId };
}

// ------------------------------------------------------------------ "Test" (S4, criteria 33, 34)

export interface SimState {
  run: RunState;
  name: string | null;
  fields: Record<string, FieldValue>;
  tagIds: string[];
  messagesSent: number;
  ended: boolean;
}

/** A deal "Test" would create: no write, the stage by name (57-flow-deal-step criterion 13). */
export interface SimDeal {
  title: string;
  stage: string | null;
  /** The funnel, when the workspace has two or more (63-sales-pipelines criterion 19). */
  pipeline?: string;
  valueCents: number | null;
  owner?: string;
  closeOn?: string;
  fields?: { label: string; value: string }[];
  notes: string[];
}

export interface SimResult {
  replies: string[];
  state: SimState;
  /** `department`: where the conversation would wait (74-flow-queue-step criterion 11). */
  ended?: { reason: string; department?: string; departmentGone?: true };
  /** The run waits on an `ai` step: the tester calls `simulate-ai` (16-ai-step criterion 32). */
  awaitingAi?: boolean;
  /** The run waits on an `http` step: the tester calls `simulate-http` (51 criterion 20). */
  awaitingHttp?: { method: string; site: string };
  /** Flows the turn passed into by a bridge, in order (criterion 34). */
  bridges?: string[];
  /** The route the AI took in this turn (criterion 32). */
  route?: string;
  /** Deals the turn would create (57-flow-deal-step criterion 13). */
  deals?: SimDeal[];
  /** Steps of the edited flow this turn ran, with the output each left by (49-flow-canvas door 3). */
  path: Visit[];
  /** What each step had, did and why, secrets hidden (116-flow-test-trace). */
  trace: StepTrace[];
}

export interface SimInput {
  workspaceId: string;
  flow: unknown;
  state?: SimState | undefined;
  text?: string | undefined;
  maxMessages?: number | undefined;
  handoffKeywords?: string[] | undefined;
}

/** The start of a call's answer that "Test" shows. */
const TEST_PREVIEW_MAX = 2000;

const emptySim = (): SimState => ({
  run: emptyState(),
  name: null,
  fields: {},
  tagIds: [],
  messagesSent: 0,
  ended: false,
});

async function simContext(tx: Tx, workspaceId: string, prev: SimState): Promise<RunContext> {
  const defs = await tx
    .select()
    .from(customFields)
    .where(eq(customFields.workspaceId, workspaceId));
  return {
    name: prev.name,
    fields: { ...prev.fields } as Record<string, unknown>,
    tagIds: new Set(prev.tagIds),
    ...fieldContext(defs, await getCurrency(tx)),
    trace: [],
  };
}

/** The secret values a test holds now, to hide in whatever is shown of it (116 criterion 8). */
export const simSecrets = (s: Pick<SimState, 'run' | 'fields'>): string[] =>
  secretsOf(s.run, s.fields);

/** The saved flow the entries from `from` on belong to: its blocks are not on the board. */
function traceIn(trace: StepTrace[], from: number, flow: { id: string; name: string }): void {
  for (const e of trace.slice(from)) e.flow = flow;
}

/** The flow the simulated run is in: the draft, or the saved flow a bridge moved it to. */
export async function simFlow(tx: Tx, input: SimInput, prev: SimState): Promise<Flow> {
  const checked = checkFlow(input.flow);
  if (!checked.ok) invalidFlow(checked.problems);
  const flowId = prev.run.flowId;
  if (!flowId) return checked.flow;
  const [row] = await tx
    .select()
    .from(botAgents)
    .where(and(eq(botAgents.id, flowId), eq(botAgents.workspaceId, input.workspaceId)));
  const saved = row ? checkFlow(row.flow) : null;
  if (!saved?.ok)
    throw new InboxError(422, 'invalid_flow', { problems: [{ code: 'missing_flow' }] });
  return saved.flow;
}

/** The call the simulated run waits on; its flow may be one a bridge just moved it to. */
async function waitingHttp(tx: Tx, input: SimInput, run: RunState) {
  const flow = await simFlow(tx, input, { ...emptySim(), run });
  const step = httpStepOf(flow, run);
  return step ? { awaitingHttp: { method: step.method, site: httpSiteOf(step.url) ?? '' } } : {};
}

/** The deals a real run would create, with the stage each would land in (57 criterion 13). */
async function simDeals(tx: Tx, workspaceId: string, result: TurnResult) {
  const made = result.effects.filter((e): e is DealEffect => e.type === 'createDeal');
  if (made.length === 0) return {};
  const funnels = await workspaceFunnels(tx, workspaceId);
  const deals: SimDeal[] = [];
  for (const e of made) {
    const place = pickPlace(funnels, e);
    const data = await readDealData(tx, workspaceId, e.data);
    deals.push({
      title: e.title,
      stage: place?.stage?.name ?? null,
      ...(place && funnels.length > 1 ? { pipeline: place.funnel.name } : {}),
      valueCents: e.valueCents,
      ...(data.owner ? { owner: data.owner.name } : {}),
      ...(data.closeOn ? { closeOn: data.closeOn } : {}),
      ...(data.fields.length > 0
        ? { fields: data.fields.map((f) => ({ label: f.label, value: storedText(f.value) })) }
        : {}),
      notes: [...e.notes, ...(place?.missed ?? []), ...data.missed],
    });
  }
  return { deals };
}

/** The fill of a "Deal" step in "Test" (57 criterion 13), or the reason there was none. */
export async function simulateDealFill(
  tx: Tx,
  actor: Actor,
  input: SimInput & { state: SimState },
  filled: DealFilled | null,
  note?: string,
): Promise<SimResult> {
  assertCanManage(actor, input.workspaceId);
  const flow = await simFlow(tx, input, input.state);
  const ctx = await simContext(tx, input.workspaceId, input.state);
  return finishSim(tx, input, input.state, ctx, dealTurn(flow, input.state.run, filled, ctx, note));
}

/** Follows bridges in saved flows and builds the answer, as the real run does. */
async function finishSim(
  tx: Tx,
  input: SimInput,
  prev: SimState,
  ctx: RunContext,
  first: TurnResult,
  route?: string,
  /** Secret values of this turn that no variable holds. */
  hidden: string[] = [],
): Promise<SimResult> {
  // only steps of the edited flow, before any bridge is followed (49-flow-canvas criterion 11)
  const path = prev.run.flowId === undefined ? (first.visited ?? []) : [];
  const trace = ctx.trace ?? [];
  /** One more entry about the step the run stopped at. */
  const stopped = (why: TraceWhy) => {
    const last = trace.at(-1);
    if (!last) return;
    const { via: _via, to: _to, unsent: _unsent, ...step } = last;
    trace.push({ ...step, seen: seenNow(result.state, ctx), sent: [], why });
  };
  if (prev.run.flowId !== undefined) {
    const [at] = await tx
      .select({ id: botAgents.id, name: botAgents.name })
      .from(botAgents)
      .where(eq(botAgents.id, prev.run.flowId));
    if (at) traceIn(trace, 0, at);
  }
  let result = first;
  const bridges: string[] = [];
  while (result.bridge) {
    const n = (result.state.bridges ?? 0) + 1;
    const flowId = result.bridge.flowId;
    const base: TurnResult = { ...result };
    delete base.bridge;
    if (n > BRIDGES_MAX) {
      stopped({ code: 'bridge_limit' });
      result = { ...base, end: { reason: 'loop', resolve: false } };
      break;
    }
    const [row] = await tx
      .select()
      .from(botAgents)
      .where(and(eq(botAgents.id, flowId), eq(botAgents.workspaceId, input.workspaceId)));
    const checked = row ? checkFlow(row.flow) : null;
    if (!row || !checked?.ok) {
      stopped({ code: 'bridge_broken' });
      result = { ...base, end: { reason: 'flow_changed', resolve: false } };
      break;
    }
    bridges.push(row.name);
    const from = trace.length;
    const next = startTurn(
      checked.flow,
      ctx,
      { ...result.state, flowId: row.id, bridges: n },
      result.texts.length > 0,
    );
    traceIn(trace, from, { id: row.id, name: row.name });
    result = {
      ...next,
      texts: [...result.texts, ...next.texts],
      effects: [...result.effects, ...next.effects],
    };
  }
  let replies = joinTexts(result.texts);
  const max = input.maxMessages ?? 20;
  let end: string | undefined = result.end?.reason;
  // the run's own limit rule (33-bot-fixes-reports criterion 6)
  const capped = capTurn(prev.messagesSent, replies, max, end);
  replies = capped.texts;
  if (capped.limit) {
    end = 'limit';
    // a text past the limit was written by its step and never left
    const left = [...replies];
    for (const e of trace) {
      if (e.sent.length > 0 && !e.sent.every((t) => left.some((r) => r.includes(t.trim()))))
        e.unsent = true;
    }
    stopped({ code: 'message_limit', max });
    result = withOwedDeal(result);
  }
  const secrets = [...simSecrets(prev), ...secretsOf(result.state, ctx.fields), ...hidden];
  const department =
    end && !result.end?.resolve
      ? await departmentAtEnd(tx, input.workspaceId, end, result.state)
      : null;
  return {
    replies,
    state: {
      run: result.state,
      name: ctx.name,
      fields: ctx.fields as Record<string, FieldValue>,
      tagIds: [...ctx.tagIds],
      messagesSent: prev.messagesSent + replies.length,
      ended: !!end,
    },
    ...(end
      ? {
          ended: {
            reason: end,
            ...(department === 'gone'
              ? { departmentGone: true }
              : department
                ? { department: department.name }
                : {}),
          },
        }
      : {}),
    ...(!end && result.awaitAi ? { awaitingAi: true } : {}),
    ...(!end && result.awaitHttp ? await waitingHttp(tx, input, result.state) : {}),
    ...(bridges.length ? { bridges } : {}),
    ...(route ? { route } : {}),
    ...maskSecrets(await simDeals(tx, input.workspaceId, result), secrets),
    path,
    trace: maskSecrets(trace, secrets),
  };
}

/**
 * Runs the flow as edited (unsaved included) without writing anything: same engine, same
 * joining of texts, the workspace's real field definitions, the keyword and message limits.
 */
export async function simulate(tx: Tx, actor: Actor, input: SimInput): Promise<SimResult> {
  assertCanManage(actor, input.workspaceId);
  const prev: SimState = input.state ?? emptySim();
  const flow = await simFlow(tx, input, prev);
  const ctx = await simContext(tx, input.workspaceId, prev);
  const first = input.state === undefined;
  const keywords = input.handoffKeywords ?? DEFAULT_HANDOFF_KEYWORDS;
  const said = input.text ?? '';
  const called = first ? undefined : keywords.find((k) => wantsHuman(said, [k]));
  if (called !== undefined && prev.run.stepId) {
    traceStep(
      flow,
      prev.run.stepId,
      prev.run,
      ctx,
      { code: 'keyword', answer: said, keyword: called },
      { sent: [CUSTOMER_ASKED_TEXT] },
    );
  }
  const result: TurnResult =
    called !== undefined
      ? {
          texts: [CUSTOMER_ASKED_TEXT],
          effects: [],
          state: withStepDepartment(flow, prev.run),
          end: { reason: 'customer_asked' as EndReason, resolve: false },
        }
      : first
        ? startTurn(flow, ctx)
        : httpStepOf(flow, prev.run)
          ? // nothing answers while a call is pending (51-http-integrations criterion 15)
            { texts: [], effects: [], state: prev.run, awaitHttp: true }
          : dealStepOf(flow, prev.run)
            ? // nor while the AI fills a deal (57-flow-deal-step criterion 7a)
              { texts: [], effects: [], state: prev.run, awaitAi: true }
            : answerTurn(flow, prev.run, input.text ?? '', ctx);
  return finishSim(tx, input, prev, ctx, result);
}

/** The AI turn of "Test" (criterion 32): the model's choice applied to the simulated run. */
export async function simulateAiChoice(
  tx: Tx,
  actor: Actor,
  input: SimInput & { state: SimState },
  choice: AiChoice,
  aiAgentName: string,
  /** URLs the test turn's searches returned (18-ai-tools criterion 26a). */
  urls: string[] = [],
): Promise<SimResult> {
  assertCanManage(actor, input.workspaceId);
  const prev: SimState =
    urls.length > 0
      ? {
          ...input.state,
          run: {
            ...input.state.run,
            aiUrls: [...(input.state.run.aiUrls ?? []), ...urls].slice(-50),
          },
        }
      : input.state;
  const flow = await simFlow(tx, input, prev);
  const ctx = await simContext(tx, input.workspaceId, prev);
  const turn = aiTurn(flow, prev.run, choice, ctx, aiAgentName);
  const route =
    choice.kind === 'route' ? choice.name : choice.kind === 'attendant' ? 'atendente' : undefined;
  return finishSim(tx, input, prev, ctx, turn, route);
}

/** AI turns in a row with no customer message (criterion 20). */
export const AI_CHAIN_MAX = 5;

/** "Test" at the limit of AI turns in a row: it ends as the real run does (117-flow-loops criterion 6). */
export async function simulateLoopEnd(
  tx: Tx,
  actor: Actor,
  input: SimInput & { state: SimState },
): Promise<SimResult> {
  assertCanManage(actor, input.workspaceId);
  const ctx = await simContext(tx, input.workspaceId, input.state);
  const { run } = input.state;
  if (run.stepId) {
    const flow = await simFlow(tx, input, input.state);
    traceStep(flow, run.stepId, run, ctx, { code: 'ai_chain', max: AI_CHAIN_MAX });
  }
  return finishSim(tx, input, input.state, ctx, {
    texts: [],
    effects: [],
    state: { ...input.state.run, stepId: null },
    end: { reason: 'loop', resolve: false },
  });
}

/**
 * The call of a simulated `http` step (51-http-integrations criterion 20): the draft flow, the
 * tester's variables, the workspace's own credential, the same refusals as a real run.
 */
export async function prepareSimHttp(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  input: SimInput & { state: SimState },
): Promise<PreparedCall & { method: string }> {
  assertCanManage(actor, input.workspaceId);
  const step = httpStepOf(await simFlow(tx, input, input.state), input.state.run);
  if (!step) throw new InboxError(409, 'not_waiting_http');
  const ctx = await simContext(tx, input.workspaceId, input.state);
  // the 21st call of a run never leaves (criterion 17); the turn after it ends as a loop
  if ((input.state.run.httpCalls ?? 0) >= HTTP_CALLS_PER_RUN) {
    return { ok: false, code: 'http_limit', site: httpSiteOf(step.url) ?? '', method: step.method };
  }
  const call = await buildHttpCall(tx, cipher, input.workspaceId, step, ctx, input.state.run.vars);
  return { ...call, method: step.method };
}

/** The turn after a simulated call: its values become variables and the flow goes on. */
export async function simulateHttpResult(
  tx: Tx,
  actor: Actor,
  input: SimInput & { state: SimState },
  answer: { ok: boolean; text: string },
): Promise<SimResult & { saved: Record<string, string>; preview: string }> {
  assertCanManage(actor, input.workspaceId);
  const flow = await simFlow(tx, input, input.state);
  const step = httpStepOf(flow, input.state.run);
  if (!step) throw new InboxError(409, 'not_waiting_http');
  const calls = (input.state.run.httpCalls ?? 0) + 1;
  // a value read from a secret of the answer stays hidden under any name (116 criterion 8)
  const hidden = secretsIn(answer.text);
  const run: RunState = { ...input.state.run, httpCalls: calls };
  const ctx = await simContext(tx, input.workspaceId, input.state);
  const saved = readSaves(answer.text, step.save);
  const secret = (step.save ?? [])
    .filter((s) => savesSecret(s.path, saved[s.name] ?? '', hidden))
    .map((s) => s.name);
  const before = (run.secretVars ?? []).filter((name) => !(name in saved));
  if (secret.length + before.length > 0) run.secretVars = [...before, ...secret];
  else delete run.secretVars;
  if (calls > HTTP_CALLS_PER_RUN)
    traceStep(flow, run.stepId as string, run, ctx, { code: 'http_limit' });
  // the real run's own brake (criterion 17)
  const turn: TurnResult =
    calls > HTTP_CALLS_PER_RUN
      ? { texts: [], effects: [], state: run, end: { reason: 'loop', resolve: false } }
      : httpTurn(flow, run, { ok: answer.ok, vars: saved }, ctx);
  // also what the call has just written over
  const old = simSecrets(input.state);
  const secrets = [
    ...simSecrets({ run: turn.state, fields: input.state.fields }),
    ...old,
    ...hidden,
  ];
  const all = [...old, ...hidden];
  return {
    ...(await finishSim(tx, input, { ...input.state, run }, ctx, turn, undefined, all)),
    saved: maskSecrets(saved, secrets),
    preview: maskedPreview(answer.text, secrets, TEST_PREVIEW_MAX),
  };
}

/** For the numbers page (criterion 6): the flow of each visible number. */
export async function agentNamesByNumber(
  tx: Tx,
): Promise<Map<string, { id: string; name: string; active: boolean }>> {
  const rows = await tx
    .select({
      numberId: waNumbers.id,
      id: botAgents.id,
      name: botAgents.name,
      active: botAgents.active,
    })
    .from(waNumbers)
    .innerJoin(botAgents, eq(botAgents.id, waNumbers.botAgentId));
  return new Map(rows.map(({ numberId, ...agent }) => [numberId, agent]));
}
