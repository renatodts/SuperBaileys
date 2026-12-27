import { AiError } from '@superbaileys/ai/rules';
import {
  type AgentItem,
  type AgentSettings,
  type BuilderCatalog,
  type BuilderDraft,
  type BuilderItem,
  type BuilderKind,
  type BuilderMcpPick,
  type CatalogAgent,
  type CatalogFlow,
  type CatalogModel,
  canon,
  checkFlow,
  chooseTools,
  currentToolIds,
  type Flow,
  type FlowItem,
  type FlowSettings,
  mcpKey,
  type Problem,
  problemForModel,
  resolveTools,
  type Step,
} from '@superbaileys/bot-engine';
import { and, asc, desc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import {
  type AiActor,
  type AiAgentPatch,
  type AiConfig,
  allowedConnections,
  createAiAgent,
  deleteAiAgent,
  updateAiAgent,
  useConnection,
  usedThisMonth,
} from './ai.js';
import { agentMcpPicks, agentMcpView, listMcpServers, readHidden } from './ai-mcp.js';
import { listSkills } from './ai-skills.js';
import {
  type AiSettingsRow,
  agentCrmOf,
  agentSkillIds,
  forcedOff,
  globalTools,
  NAME_FIELD,
  readAiSettings,
  toolCatalog,
} from './ai-tools.js';
import { type AgentPatch, createAgent, deleteAgent, updateAgent } from './bot-agents.js';
import { realPicks } from './bot-deal-data.js';
import { flowVariableProblems } from './bot-variables.js';
import type { Tx } from './client.js';
import { dealFieldRows } from './deals.js';
import { optionsOf } from './field-values.js';
import type { FlowLayout } from './flow-layout.js';
import { type HttpCredentialKind, listHttpCredentials } from './http-credentials.js';
import { InboxError, listWorkspaceAssignees } from './inbox.js';
import { workspaceFunnels } from './pipelines.js';
import {
  aiAgents,
  aiGlobalSkills,
  aiSkills,
  botAgents,
  botBuilderApplies,
  botRuns,
  botWebhooks,
  customFields,
  departments,
  kbDocuments,
  tags,
  users,
  waGroups,
  waNumbers,
  workspaces,
} from './schema.js';
import { storeIsOn } from './stores.js';
import { isKept } from './wa.js';

// The bot builder's storage side (50-bot-builder, AD-065): the catalog the model reads, the trial
// of a proposal (always rolled back), "Apply" and its undo. Everything goes through the editors'
// own functions, so a proposal can never store what a person could not save.

/** The builder's share of a connection's monthly budget per workspace: the rest is the live bots'. */
export const BUILDER_BUDGET_SHARE = 0.3;
/** Applies kept per workspace for the undo (door 1). */
export const BUILDER_APPLIES_KEPT = 20;

/** Admin of the workspace (masters: any); 404 when not visible, 403 when not admin (criterion 2). */
export function requireBuilder(a: AiActor, workspaceId: string): void {
  const role = a.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

// ------------------------------------------------------------------ reading what is stored

type FlowRow = typeof botAgents.$inferSelect;
type AgentRow = typeof aiAgents.$inferSelect;

const flowSettings = (r: FlowRow): FlowSettings => ({
  name: r.name,
  flow: r.flow as Flow,
  entry: {
    mode: r.entryMode,
    minutes: r.entryMinutes,
    timezone: r.timezone,
    hours: r.hours as Record<string, string[]>,
  },
  maxMessages: r.maxMessages,
  reentryHours: r.reentryHours,
  continuous: { on: r.continuous, dailyMessages: r.dailyMessages },
  simulate: { on: r.simulateTyping, minSeconds: r.replyDelayMinS, maxSeconds: r.replyDelayMaxS },
  handoffKeywords: r.handoffKeywords,
});

/** `tools` is what the agent really has on: the builder reads and proposes that (AD-120). */
async function agentSettings(
  tx: Tx,
  r: AgentRow,
  defaults: ReadonlySet<string>,
): Promise<AgentSettings> {
  return {
    name: r.name,
    connectionId: r.connectionId,
    model: r.model,
    instructions: r.instructions,
    temperature: r.temperature === null ? null : Number(r.temperature),
    maxTokens: r.maxTokens,
    tools: resolveTools(r, defaults),
    crm: agentCrmOf(r.crm),
    skillIds: await agentSkillIds(tx, r.id),
    mcpTools: await agentMcpPicks(tx, r.id),
  };
}

const pairId = (m: { connectionId: string; model: string }) => `${m.connectionId} ${m.model}`;

/**
 * The (connection, model) pairs the builder may run on (criterion 3): those of the workspace's AI
 * agents, most used first, then each connection's default model by name; only connections whose
 * key can be read now.
 */
export async function builderModels(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
): Promise<CatalogModel[]> {
  requireBuilder(a, workspaceId);
  const conns = await allowedConnections(tx, [workspaceId]);
  const usable = new Map<string, string>();
  for (const c of conns) {
    try {
      await useConnection(tx, a, cfg, c.id, [workspaceId]);
      usable.set(c.id, c.name);
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
    }
  }
  const used = await tx
    .select({ connectionId: aiAgents.connectionId, model: aiAgents.model })
    .from(aiAgents)
    .where(eq(aiAgents.workspaceId, workspaceId));
  const times = new Map<string, number>();
  for (const u of used) times.set(pairId(u), (times.get(pairId(u)) ?? 0) + 1);
  const out = new Map<string, CatalogModel>();
  const add = (connectionId: string, model: string | null) => {
    const connection = usable.get(connectionId);
    if (!connection || !model?.trim()) return;
    const m = { connectionId, connection, model };
    out.set(pairId(m), m);
  };
  for (const u of [...used].sort(
    (x, y) =>
      (times.get(pairId(y)) ?? 0) - (times.get(pairId(x)) ?? 0) ||
      pairId(x).localeCompare(pairId(y)),
  )) {
    add(u.connectionId, u.model);
  }
  for (const c of conns) add(c.id, c.defaultModel);
  return [...out.values()];
}

const CREDENTIAL_KIND: Record<HttpCredentialKind, string> = {
  header: 'chave de API',
  bearer: 'token Bearer',
  basic: 'usuário e senha',
};

/** Everything the workspace has that a proposal may use (criterion 6): no key, secret, URL or contact. */
export async function builderCatalog(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
): Promise<BuilderCatalog> {
  requireBuilder(a, workspaceId);
  const [co] = await tx
    .select({ name: workspaces.name, timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!co) throw new InboxError(404, 'not_found');
  const nums = await tx
    .select({ label: waNumbers.label, agentId: waNumbers.botAgentId })
    .from(waNumbers)
    .where(and(eq(waNumbers.workspaceId, workspaceId), isKept))
    .orderBy(asc(waNumbers.label));
  const departmentRows = await tx
    .select({ id: departments.id, name: departments.name, agentId: departments.botAgentId })
    .from(departments)
    .where(eq(departments.workspaceId, workspaceId))
    .orderBy(sql`lower(${departments.name})`, asc(departments.id));
  const flowRows = await tx
    .select()
    .from(botAgents)
    .where(eq(botAgents.workspaceId, workspaceId))
    .orderBy(asc(botAgents.name), asc(botAgents.id));
  const agentRows = await tx
    .select()
    .from(aiAgents)
    .where(eq(aiAgents.workspaceId, workspaceId))
    .orderBy(asc(aiAgents.name), asc(aiAgents.id));
  const flows: CatalogFlow[] = flowRows.map((r) => ({
    id: r.id,
    name: r.name,
    active: r.active,
    updatedAt: r.updatedAt.toISOString(),
    numbers: nums.filter((n) => n.agentId === r.id).map((n) => n.label),
    departments: departmentRows.filter((q) => q.agentId === r.id).map((q) => q.name),
    layout: r.layout ?? null,
    settings: flowSettings(r),
  }));
  const settings = await readAiSettings(tx);
  const defaults = globalTools(settings);
  const agents: CatalogAgent[] = [];
  for (const r of agentRows) {
    agents.push({
      id: r.id,
      name: r.name,
      updatedAt: r.updatedAt.toISOString(),
      settings: await agentSettings(tx, r, defaults),
    });
  }
  const hidden = await readHidden(tx, workspaceId);
  const skills = await listSkills(tx, a, workspaceId);
  const mcp = await listMcpServers(tx, a, workspaceId);
  const pickNames: Record<string, string> = {};
  for (const s of skills.global) if (s.hidden) pickNames[s.id] = s.name;
  const conns = await allowedConnections(tx, [workspaceId]);
  for (const c of conns) pickNames[c.id] = c.name;
  const servers = [
    ...mcp.items.map((s) => ({ s, global: false })),
    ...mcp.globals.filter((s) => !hidden.mcp.has(s.id)).map((s) => ({ s, global: true })),
  ];
  const picks = servers.flatMap(({ s, global }) =>
    s.tools
      .filter((t) => t.usable)
      .map((t) => ({ serverId: s.id, global, tool: t.name, description: t.description })),
  );
  const views = await agentMcpView(tx, { workspaceId }, picks);
  // labels of stored picks that are hidden or gone, for the preview only
  const stored = agents.flatMap((x) => x.settings.mcpTools);
  for (const v of await agentMcpView(tx, { workspaceId }, stored)) {
    pickNames[mcpKey(v)] = v.label;
  }
  const fields = await tx
    .select()
    .from(customFields)
    .where(eq(customFields.workspaceId, workspaceId))
    .orderBy(asc(customFields.position), asc(customFields.id));
  const tagRows = await tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.workspaceId, workspaceId))
    .orderBy(sql`lower(${tags.name})`, asc(tags.id));
  // 63-sales-pipelines criterion 19: every funnel with its stages
  const funnels = await workspaceFunnels(tx, workspaceId);
  const docs = await tx
    .select({ title: kbDocuments.title })
    .from(kbDocuments)
    .where(eq(kbDocuments.workspaceId, workspaceId))
    .orderBy(sql`lower(${kbDocuments.title})`);
  return {
    workspace: co.name,
    timezone: co.timezone,
    flows,
    agents,
    models: await builderModels(tx, a, cfg, workspaceId),
    tools: toolCatalog(settings, hidden.tool, await storeIsOn(tx, workspaceId))
      // a default tool the workspace hid is not offered at all; one that lacks setup says why
      .filter((t) => !t.hidden)
      .map((t) => ({
        id: t.id,
        label: t.label,
        about: t.about,
        ...(t.reason ? { reason: t.reason } : {}),
      })),
    defaultTools: [...defaults],
    skills: [
      ...skills.skills.map((s) => ({ id: s.id, name: s.name, when: s.when })),
      ...skills.global
        .filter((s) => !hidden.skill.has(s.id))
        .map((s) => ({ id: s.id, name: s.name, when: s.when })),
    ],
    mcp: views.map((v, i) => ({
      serverId: v.serverId,
      global: v.global,
      tool: v.tool,
      label: v.label,
      description: picks[i]?.description ?? '',
    })),
    fields: fields.map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      options: Array.isArray(f.options) ? (f.options as string[]) : [],
    })),
    tags: tagRows,
    dealFields: (await dealFieldRows(tx, workspaceId)).map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      options: optionsOf(f),
    })),
    people: await listWorkspaceAssignees(tx, workspaceId),
    pipelines: funnels.map(({ id, name, isDefault }) => ({ id, name, isDefault })),
    stages: funnels.flatMap((f) =>
      f.stages.map((s) => ({ id: s.id, name: s.name, pipelineId: f.id })),
    ),
    departments: departmentRows.map(({ id, name }) => ({ id, name })),
    documents: docs.map((d) => d.title),
    numbers: nums.map((n) => n.label),
    credentials: (await listHttpCredentials(tx, a, workspaceId)).map((c) => ({
      id: c.id,
      name: c.name,
      kind: CREDENTIAL_KIND[c.kind],
      host: c.host,
    })),
    hiddenNames: pickNames,
  };
}

/** Drops the draft's items whose stored version changed or went away (criterion 19). */
export function freshDraft(
  cat: BuilderCatalog,
  draft: BuilderDraft,
): { draft: BuilderDraft; dropped: string[] } {
  const dropped: string[] = [];
  const items = draft.items.filter((i) => {
    const list: { id: string; name: string; updatedAt: string }[] =
      i.kind === 'flow' ? cat.flows : cat.agents;
    const stored = list.find((x) => x.id === i.id);
    // a new item already stored was applied (in another tab): it is an existing item now
    if (i.isNew ? !stored : stored?.updatedAt === i.base) return true;
    dropped.push(stored?.name ?? i.patch.name ?? '');
    return false;
  });
  return { draft: { ...draft, items }, dropped };
}

// ------------------------------------------------------------------ budget (criterion 4)

/** Refuses once the builder used its share of the workspace's month on this connection. */
export async function assertBuilderBudget(
  tx: Tx,
  workspaceId: string,
  connectionId: string,
  budget: number,
): Promise<void> {
  const used = await usedThisMonth(tx, workspaceId, connectionId, new Date(), 'builder');
  if (used >= Math.floor(budget * BUILDER_BUDGET_SHARE)) {
    throw new InboxError(429, 'builder_budget');
  }
}

// ------------------------------------------------------------------ apply (criteria 16-20)

export interface AppliedItem {
  kind: BuilderKind;
  id: string;
  name: string;
  created: boolean;
}
interface StoredItem extends AppliedItem {
  after: string;
  /** The previous values of what the apply changed; null for a created item. */
  before: Record<string, unknown> | null;
}

/** A refusal that names the item it is about. */
const refuse = (
  status: InboxError['status'],
  code: string,
  item: string,
  extra: Record<string, unknown> = {},
) => new InboxError(status, code, { item, ...extra });

async function lockItems(tx: Tx, workspaceId: string, items: { kind: BuilderKind; id: string }[]) {
  const of = (kind: BuilderKind) => items.filter((i) => i.kind === kind).map((i) => i.id);
  const flowIds = of('flow');
  const agentIds = of('agent');
  // one order for every caller: AI agents, then flows, each by id
  const agents = agentIds.length
    ? await tx
        .select()
        .from(aiAgents)
        .where(and(eq(aiAgents.workspaceId, workspaceId), inArray(aiAgents.id, agentIds)))
        .orderBy(asc(aiAgents.id))
        .for('update')
    : [];
  const flows = flowIds.length
    ? await tx
        .select()
        .from(botAgents)
        .where(and(eq(botAgents.workspaceId, workspaceId), inArray(botAgents.id, flowIds)))
        .orderBy(asc(botAgents.id))
        .for('update')
    : [];
  return {
    flows: new Map(flows.map((r) => [r.id, r])),
    agents: new Map(agents.map((r) => [r.id, r])),
  };
}

/** Key order aside: jsonb and the draft's schema order a step's keys differently. */
const sameStep = (a: Step | undefined, b: Step) => canon(a) === canon(b);

/** Tags and fields named by new or changed steps must exist in the workspace (criterion 18). */
async function stepPickProblems(
  tx: Tx,
  workspaceId: string,
  flow: Flow,
  before: Flow | null,
): Promise<Problem[]> {
  const wanted: { stepId: string; tag?: string; field?: string }[] = [];
  for (const [stepId, s] of Object.entries(flow.steps)) {
    const was =
      before && Object.hasOwn(before.steps, stepId) ? (before.steps[stepId] as Step) : undefined;
    if (sameStep(was, s)) continue;
    if (s.type === 'tag') wanted.push({ stepId, tag: s.tagId });
    if (s.type === 'condition' && s.when.source === 'tag') {
      wanted.push({ stepId, tag: s.when.key ?? '' });
    }
    if (s.type === 'condition' && s.when.source === 'field') {
      wanted.push({ stepId, field: s.when.key ?? '' });
    }
    if (s.type === 'question' && s.save.to === 'field') wanted.push({ stepId, field: s.save.key });
  }
  if (wanted.length === 0) return [];
  const tagIds = new Set(
    (await tx.select({ id: tags.id }).from(tags).where(eq(tags.workspaceId, workspaceId))).map(
      (t) => t.id,
    ),
  );
  const keys = new Set(
    (
      await tx
        .select({ key: customFields.key })
        .from(customFields)
        .where(eq(customFields.workspaceId, workspaceId))
    ).map((f) => f.key),
  );
  return wanted.flatMap((w): Problem[] => {
    if (w.tag !== undefined && !tagIds.has(w.tag)) {
      return [{ stepId: w.stepId, code: 'missing_tag' }];
    }
    if (w.field !== undefined && !keys.has(w.field)) {
      return [{ stepId: w.stepId, code: 'missing_field' }];
    }
    return [];
  });
}

/**
 * A flow saved from an editor opened before a tag was deleted or joined would keep a step that
 * does nothing (64-tag-suggestions criterion 14): only its new or changed steps are looked at.
 */
export async function assertFlowTags(tx: Tx, flowId: string, raw: unknown): Promise<void> {
  const checked = checkFlow(raw);
  if (!checked.ok) return; // `updateAgent` answers it
  // held until it is saved, and before the tags are read: a join in between would be overwritten
  const [row] = await tx.select().from(botAgents).where(eq(botAgents.id, flowId)).for('update');
  if (!row) return;
  const problems = (
    await stepPickProblems(tx, row.workspaceId, checked.flow, row.flow as Flow)
  ).filter((p) => p.code === 'missing_tag');
  if (problems.length > 0) throw new InboxError(422, 'invalid_flow', { problems });
}

/** A pick the workspace hid or that is not set up cannot be added (criterion 7); a stored one stays. */
async function assertAddedPicks(
  tx: Tx,
  workspaceId: string,
  patch: AgentItem['patch'],
  had: readonly string[],
  stored: AgentSettings | null,
  settings: AiSettingsRow,
): Promise<void> {
  const hidden = await readHidden(tx, workspaceId);
  const added = (patch.skillIds ?? []).filter((s) => !stored?.skillIds.includes(s));
  if (added.some((s) => hidden.skill.has(s))) throw new InboxError(400, 'invalid_skills');
  const offered = new Set<string>(
    toolCatalog(settings, hidden.tool, await storeIsOn(tx, workspaceId))
      .filter((t) => t.available)
      .map((t) => t.id),
  );
  const tools = (patch.tools ?? []).filter((t) => !had.includes(t));
  if (tools.some((t) => !offered.has(t))) throw new InboxError(400, 'invalid_tools');
}

const definedOnly = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

/** The stored values of the keys a patch sets. */
const previous = (settings: object, patch: object): Record<string, unknown> =>
  Object.fromEntries(
    Object.keys(definedOnly(patch)).map((k) => [k, (settings as Record<string, unknown>)[k]]),
  );

async function named<T>(item: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof InboxError) throw refuse(err.status, err.code, item, err.detail);
    throw err;
  }
}

/** Stores the whole draft inside the caller's transaction, or throws and stores nothing. */
async function storeDraft(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  draft: BuilderDraft,
): Promise<StoredItem[]> {
  requireBuilder(a, workspaceId);
  if (draft.items.length === 0) throw new InboxError(400, 'invalid_request');
  // the workspace row first, as the creates take it too: two applies never cross. NO KEY, because the
  // editors lock an item and then write an audit row, whose foreign key needs the workspace
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('no key update');
  const rows = await lockItems(tx, workspaceId, draft.items);
  const rowOf = (i: BuilderItem) => (i.kind === 'flow' ? rows.flows : rows.agents).get(i.id);
  for (const i of draft.items) {
    const row = rowOf(i);
    if (i.isNew) {
      if (row) throw refuse(409, 'already_applied', row.name);
      if (!i.patch.name) throw new InboxError(400, 'invalid_request');
    } else {
      if (!row) throw refuse(409, 'builder_stale', i.patch.name ?? '');
      if (row.updatedAt.toISOString() !== i.base) throw refuse(409, 'builder_stale', row.name);
    }
  }
  const before = new Map<string, Record<string, unknown> | null>();
  const agentItems = draft.items.filter((i): i is AgentItem => i.kind === 'agent');
  const flowItems = draft.items.filter((i): i is FlowItem => i.kind === 'flow');
  const label = (i: BuilderItem) => rowOf(i)?.name ?? i.patch.name ?? '';

  const aiInstance = await readAiSettings(tx);
  // AI agents first, then every new flow, then the flows' content: names resolve in any order
  for (const i of agentItems) {
    await named(label(i), async () => {
      const row = rows.agents.get(i.id);
      // the defaults the proposal was made with: one changed since is not the draft's change
      const defaults = i.defaultTools ? new Set(i.defaultTools) : globalTools(aiInstance);
      const stored = row ? await agentSettings(tx, row, defaults) : null;
      await assertAddedPicks(
        tx,
        workspaceId,
        i.patch,
        stored?.tools ?? [...defaults],
        stored,
        aiInstance,
      );
      const choice = { tools: row?.tools ?? [], toolsOff: row ? forcedOff(row) : [] };
      // the undo brings the agent's own choice back, not what it had on
      before.set(
        i.id,
        stored ? { ...previous(stored, i.patch), ...(i.patch.tools ? choice : {}) } : null,
      );
      if (i.isNew)
        await createAiAgent(tx, a, { workspaceId, name: i.patch.name as string, id: i.id });
      await updateAiAgent(tx, a, i.id, {
        ...(definedOnly(i.patch) as AiAgentPatch),
        ...(i.patch.tools ? chooseTools(i.patch.tools, choice, defaults) : {}),
      });
    });
  }
  for (const i of flowItems) {
    if (!i.isNew) continue;
    await named(label(i), () =>
      createAgent(tx, a, { workspaceId, name: i.patch.name as string, id: i.id }),
    );
  }
  for (const i of flowItems) {
    await named(label(i), async () => {
      const row = rows.flows.get(i.id);
      if (i.isNew && !i.patch.flow) {
        throw new InboxError(422, 'invalid_flow', { problems: [{ code: 'no_steps' }] });
      }
      if (i.patch.flow) {
        const stored = row ? (row.flow as Flow) : null;
        const problems = await stepPickProblems(tx, workspaceId, i.patch.flow, stored);
        if (problems.length > 0) throw new InboxError(422, 'invalid_flow', { problems });
      }
      before.set(
        i.id,
        row
          ? {
              ...previous(flowSettings(row), i.patch),
              ...(i.patch.flow ? { layout: row.layout ?? null } : {}),
            }
          : null,
      );
      await updateAgent(tx, a, i.id, definedOnly(i.patch) as AgentPatch, { checkVariables: false });
    });
  }
  // only now, since the flows may bring variables to each other (96-flow-variables)
  for (const i of flowItems) {
    const flow = i.patch.flow ? checkFlow(i.patch.flow) : null;
    if (!flow?.ok) continue;
    const stored = (rows.flows.get(i.id)?.flow as Flow | undefined) ?? null;
    const problems = await flowVariableProblems(tx, workspaceId, i.id, flow.flow, stored);
    if (problems.length > 0) throw refuse(422, 'invalid_flow', label(i), { problems });
  }
  const after = await lockItems(tx, workspaceId, draft.items);
  return [...agentItems, ...flowItems].map((i) => {
    const row = (i.kind === 'flow' ? after.flows : after.agents).get(i.id);
    if (!row) throw new Error('builder item not stored');
    return {
      kind: i.kind,
      id: i.id,
      name: row.name,
      created: i.isNew,
      after: row.updatedAt.toISOString(),
      before: before.get(i.id) ?? null,
    };
  });
}

class Rollback extends Error {}

/** Runs `fn` in a savepoint that is always rolled back; its refusal, if any, comes out. */
async function onTrial(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<void> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp as Tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

/** A primary-key clash on a pre-drawn id: the item exists already. */
const isUnique = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code === '23505' || e.cause?.code === '23505';
};

/** What "Apply" would answer, with nothing stored (criterion 9); null when it would work. */
export async function tryDraft(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  draft: BuilderDraft,
): Promise<InboxError | null> {
  try {
    await onTrial(tx, (sp) => storeDraft(sp, a, workspaceId, draft));
    return null;
  } catch (err) {
    if (err instanceof InboxError) return err;
    if (isUnique(err)) return new InboxError(409, 'already_applied');
    throw err;
  }
}

/** `POST /bot-builder/apply`: the whole draft or nothing, with its undo snapshot. */
export async function applyDraft(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  draft: BuilderDraft,
): Promise<{ applyId: string; items: AppliedItem[] }> {
  let stored: StoredItem[];
  try {
    stored = await storeDraft(tx, a, workspaceId, draft);
  } catch (err) {
    if (isUnique(err)) throw new InboxError(409, 'already_applied');
    throw err;
  }
  const [row] = await tx
    .insert(botBuilderApplies)
    .values({
      workspaceId,
      userId: a.id,
      summary: draft.summary,
      items: stored,
    })
    .returning({ id: botBuilderApplies.id });
  if (!row) throw new Error('apply not stored');
  const keep = await tx
    .select({ id: botBuilderApplies.id })
    .from(botBuilderApplies)
    .where(eq(botBuilderApplies.workspaceId, workspaceId))
    .orderBy(desc(botBuilderApplies.createdAt), desc(botBuilderApplies.id))
    .limit(BUILDER_APPLIES_KEPT);
  await tx.delete(botBuilderApplies).where(
    and(
      eq(botBuilderApplies.workspaceId, workspaceId),
      notInArray(
        botBuilderApplies.id,
        keep.map((k) => k.id),
      ),
    ),
  );
  await audit(tx, a, {
    workspaceId,
    action: 'bot_builder.apply',
    targetType: 'bot_builder_apply',
    targetId: row.id,
    detail: {
      created: stored.filter((i) => i.created).map((i) => i.name),
      changed: stored.filter((i) => !i.created).map((i) => i.name),
    },
  });
  return { applyId: row.id, items: stored.map(publicItem) };
}

const publicItem = ({ kind, id, name, created }: AppliedItem): AppliedItem => ({
  kind,
  id,
  name,
  created,
});

// ------------------------------------------------------------------ undo (criteria 21-23)

type DroppedKind = 'skills' | 'dealFields' | 'fields' | 'tags' | 'mcpTools';
/** What an undo could not bring back to an agent, because it no longer exists. */
export interface Dropped {
  name: string;
  kinds: DroppedKind[];
}

/** The stored picks that still exist, so a restored agent is savable; the rest is named. */
async function restorable(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  row: AgentRow,
  before: Record<string, unknown>,
): Promise<{ patch: AiAgentPatch; dropped: DroppedKind[] }> {
  const patch = { ...before } as AiAgentPatch;
  // kept before the tools were renamed (95-english-terms criterion 6)
  if (patch.tools) patch.tools = currentToolIds(patch.tools);
  // kept before a tool could follow the default: one that is off by default was off then too (AD-120)
  if (patch.tools && !patch.toolsOff) {
    const { disabledTools } = await readAiSettings(tx);
    patch.tools = patch.tools.filter((t) => !disabledTools.includes(t));
    patch.toolsOff = [];
  }
  const dropped: DroppedKind[] = [];
  if (patch.skillIds?.length) {
    const own = await tx
      .select({ id: aiSkills.id })
      .from(aiSkills)
      .where(and(eq(aiSkills.workspaceId, workspaceId), inArray(aiSkills.id, patch.skillIds)));
    const glob = await tx
      .select({ id: aiGlobalSkills.id })
      .from(aiGlobalSkills)
      .where(inArray(aiGlobalSkills.id, patch.skillIds));
    const live = new Set([...own, ...glob].map((s) => s.id));
    const kept = patch.skillIds.filter((s) => live.has(s));
    if (kept.length < patch.skillIds.length) dropped.push('skills');
    patch.skillIds = kept;
  }
  if (patch.crm) {
    const keys = new Set([
      NAME_FIELD,
      ...(
        await tx
          .select({ key: customFields.key })
          .from(customFields)
          .where(eq(customFields.workspaceId, workspaceId))
      ).map((f) => f.key),
    ]);
    const ids = new Set(
      (await tx.select({ id: tags.id }).from(tags).where(eq(tags.workspaceId, workspaceId))).map(
        (t) => t.id,
      ),
    );
    const crm = {
      fields: patch.crm.fields.filter((k) => keys.has(k)),
      tags: patch.crm.tags.filter((t) => ids.has(t)),
      ...(patch.crm.dealFields
        ? { dealFields: await realPicks(tx, workspaceId, patch.crm.dealFields) }
        : {}),
    };
    if ((crm.dealFields?.length ?? 0) < (patch.crm.dealFields?.length ?? 0)) {
      dropped.push('dealFields');
    }
    if (crm.fields.length < patch.crm.fields.length) dropped.push('fields');
    if (crm.tags.length < patch.crm.tags.length) dropped.push('tags');
    patch.crm = crm;
  }
  if (patch.mcpTools?.length) {
    const current = new Set((await agentMcpPicks(tx, row.id)).map(mcpKey));
    const views = await agentMcpView(tx, { workspaceId }, patch.mcpTools);
    const kept: BuilderMcpPick[] = views
      .filter((v) => v.available || current.has(mcpKey(v)))
      .map((v) => ({ serverId: v.serverId, global: v.global, tool: v.tool }));
    if (kept.length < patch.mcpTools.length) dropped.push('mcpTools');
    patch.mcpTools = kept;
  }
  return { patch, dropped };
}

async function undoStored(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  items: StoredItem[],
): Promise<Dropped[]> {
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('no key update');
  const rows = await lockItems(tx, workspaceId, items);
  const rowOf = (i: StoredItem) => (i.kind === 'flow' ? rows.flows : rows.agents).get(i.id);
  const block = (names: string[]) =>
    new InboxError(409, 'undo_blocked', { items: [...new Set(names)] });
  const changed = items.filter((i) => rowOf(i)?.updatedAt.toISOString() !== i.after);
  if (changed.length > 0) throw block(changed.map((i) => rowOf(i)?.name ?? i.name));

  const created = items.filter((i) => i.created);
  const newFlows = created.filter((i) => i.kind === 'flow').map((i) => i.id);
  if (newFlows.length > 0) {
    const busy = new Set<string>();
    const nums = await tx
      .select({ id: waNumbers.botAgentId })
      .from(waNumbers)
      .where(and(eq(waNumbers.workspaceId, workspaceId), inArray(waNumbers.botAgentId, newFlows)));
    const groups = await tx
      .select({ id: waGroups.botAgentId })
      .from(waGroups)
      .where(and(eq(waGroups.workspaceId, workspaceId), inArray(waGroups.botAgentId, newFlows)));
    const linked = await tx
      .select({ id: departments.botAgentId })
      .from(departments)
      .where(
        and(eq(departments.workspaceId, workspaceId), inArray(departments.botAgentId, newFlows)),
      );
    const inside = sql<string | null>`${botRuns.state}->>'flowId'`;
    const runs = await tx
      .select({ agentId: botRuns.agentId, flowId: inside })
      .from(botRuns)
      .where(
        and(
          eq(botRuns.workspaceId, workspaceId),
          isNull(botRuns.endedAt),
          or(inArray(botRuns.agentId, newFlows), inArray(inside, newFlows)),
        ),
      );
    // an address another system already calls is never lost by an undo (51 criterion 37)
    const hooks = await tx
      .select({ id: botWebhooks.agentId })
      .from(botWebhooks)
      .where(inArray(botWebhooks.agentId, newFlows));
    for (const x of [...nums, ...groups, ...linked, ...hooks]) if (x.id) busy.add(x.id);
    for (const r of runs) {
      if (r.agentId) busy.add(r.agentId);
      if (r.flowId) busy.add(r.flowId);
    }
    const names = created.filter((i) => busy.has(i.id)).map((i) => i.name);
    if (names.length > 0) throw block(names);
  }

  // a created item may hold the name a changed one had: it is deleted below, so it steps aside
  const back = new Set(
    items.flatMap((i) => {
      const name = i.before && (i.before as { name?: unknown }).name;
      return typeof name === 'string' ? [`${i.kind}:${name.toLowerCase()}`] : [];
    }),
  );
  for (const i of created) {
    const row = rowOf(i);
    if (!row || !back.has(`${i.kind}:${row.name.toLowerCase()}`)) continue;
    const table = i.kind === 'flow' ? botAgents : aiAgents;
    await tx
      .update(table)
      .set({ name: `${row.name.slice(0, 48)} (${i.id.slice(0, 8)})` })
      .where(eq(table.id, i.id));
  }

  const dropped: Dropped[] = [];
  const restore = async (i: StoredItem, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      // an agent, flow, connection or name the previous content needs is gone or taken
      if (err instanceof InboxError) throw block([i.name]);
      throw err;
    }
  };
  for (const i of items) {
    if (i.created || i.kind !== 'agent' || !i.before) continue;
    const before = i.before;
    await restore(i, async () => {
      const r = await restorable(tx, a, workspaceId, rows.agents.get(i.id) as AgentRow, before);
      if (r.dropped.length > 0) dropped.push({ name: i.name, kinds: r.dropped });
      await updateAiAgent(tx, a, i.id, r.patch);
    });
  }
  for (const i of items) {
    if (i.created || i.kind !== 'flow' || !i.before) continue;
    const { layout, ...before } = i.before as Record<string, unknown> & {
      layout?: FlowLayout | null;
    };
    await restore(i, () =>
      updateAgent(
        tx,
        a,
        i.id,
        { ...(before as AgentPatch), ...(layout !== undefined ? { layout } : {}) },
        // what was stored before comes back whole, also with a variable nothing fills or an AI step
        // that waits for its agent
        { checkVariables: false, agentsToChoose: true },
      ),
    );
  }

  // with the previous content back, nobody outside this apply may still name a created item
  if (created.length > 0) {
    const gone = new Set(created.map((i) => i.id));
    const others = await tx
      .select({ id: botAgents.id, flow: botAgents.flow })
      .from(botAgents)
      .where(eq(botAgents.workspaceId, workspaceId));
    const named = new Set<string>();
    for (const f of others) {
      if (gone.has(f.id)) continue;
      for (const s of Object.values((f.flow as Flow).steps ?? {})) {
        const id =
          s.type === 'bridge'
            ? s.flowId
            : s.type === 'ai' || s.type === 'deal'
              ? (s.agentId ?? '')
              : '';
        if (gone.has(id)) named.add(id);
      }
    }
    if (named.size > 0) throw block(created.filter((i) => named.has(i.id)).map((i) => i.name));
    for (const i of created) if (i.kind === 'flow') await deleteAgent(tx, a, i.id);
    for (const i of created) if (i.kind === 'agent') await deleteAiAgent(tx, a, i.id);
  }
  return dropped;
}

async function newestApply(tx: Tx, workspaceId: string, lock = false) {
  const q = tx
    .select()
    .from(botBuilderApplies)
    .where(and(eq(botBuilderApplies.workspaceId, workspaceId), isNull(botBuilderApplies.undoneAt)))
    .orderBy(desc(botBuilderApplies.createdAt), desc(botBuilderApplies.id))
    .limit(1);
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

export interface LastApply {
  id: string;
  at: string;
  by: string | null;
  items: AppliedItem[];
}

/** The apply "Undo" would undo now; null when there is none or it would be refused. */
export async function lastApply(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
): Promise<LastApply | null> {
  requireBuilder(a, workspaceId);
  const row = await newestApply(tx, workspaceId);
  if (!row) return null;
  const items = row.items as StoredItem[];
  try {
    await onTrial(tx, (sp) => undoStored(sp, a, workspaceId, items));
  } catch (err) {
    if (err instanceof InboxError) return null;
    throw err;
  }
  const [u] = row.userId
    ? await tx.select({ name: users.name }).from(users).where(eq(users.id, row.userId))
    : [];
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    by: u?.name ?? null,
    items: items.map(publicItem),
  };
}

/** `POST /bot-builder/applies/:id/undo`: only the workspace's newest apply (criterion 21). */
export async function undoApply(
  tx: Tx,
  a: AiActor,
  id: string,
): Promise<{ workspaceId: string; items: AppliedItem[]; dropped: Dropped[] }> {
  const [found] = await tx
    .select({ workspaceId: botBuilderApplies.workspaceId })
    .from(botBuilderApplies)
    .where(eq(botBuilderApplies.id, id));
  if (!found) throw new InboxError(404, 'not_found');
  const { workspaceId } = found;
  requireBuilder(a, workspaceId);
  const row = await newestApply(tx, workspaceId, true);
  if (!row || row.id !== id) throw new InboxError(409, 'undo_blocked', { items: [] });
  const items = row.items as StoredItem[];
  const dropped = await undoStored(tx, a, workspaceId, items);
  await tx
    .update(botBuilderApplies)
    .set({ undoneAt: new Date() })
    .where(eq(botBuilderApplies.id, id));
  await audit(tx, a, {
    workspaceId,
    action: 'bot_builder.undo',
    targetType: 'bot_builder_apply',
    targetId: id,
    detail: {
      deleted: items.filter((i) => i.created).map((i) => i.name),
      restored: items.filter((i) => !i.created).map((i) => i.name),
    },
  });
  return { workspaceId, items: items.map(publicItem), dropped };
}

// ------------------------------------------------------------------ refusals for the model

const REFUSAL: Record<string, string> = {
  name_taken: 'o nome já está em uso; escolha outro',
  invalid_name: 'nome inválido (1 a 60 caracteres)',
  limit_reached: 'o workspace chegou ao limite de itens deste tipo; mude um existente',
  invalid_instructions: 'as instruções passam de 20000 caracteres',
  invalid_temperature: 'temperatura de 0 a 2, com até 2 casas',
  invalid_max_tokens: 'maxTokens de 1 a 8000',
  invalid_model: 'modelo inválido',
  invalid_connection: 'conexão de IA inválida',
  invalid_tools: 'ferramenta inválida ou indisponível',
  invalid_crm: 'campo ou etiqueta inválido',
  invalid_skills: 'skill inválida ou mais de 20 skills',
  invalid_mcp_tools: 'ferramenta MCP inválida ou mais de 30',
  invalid_reentry: 'voltarDepoisHoras de 1 a 168',
  invalid_daily_messages: 'continuousService.dailyMessages de 1 a 500',
  invalid_reply_delay: 'simularAtendente: segundos de 1 a 120, mínimo menor ou igual ao máximo',
  invalid_request: 'algum valor está fora do permitido (nome, horário, limite ou palavras)',
};

/** A trial's refusal in words the model can act on (criterion 9). */
export function refusalForModel(err: InboxError): string {
  const extra = (err.detail ?? {}) as { item?: string; problems?: Problem[] };
  const at = extra.item ? `"${extra.item}": ` : '';
  if (err.code === 'invalid_flow' && extra.problems) {
    return `${at}${extra.problems.slice(0, 20).map(problemForModel).join('; ')}`;
  }
  return `${at}${REFUSAL[err.code] ?? err.code}`;
}
