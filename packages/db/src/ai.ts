import {
  AiError,
  type Connection,
  normalizeBaseUrl,
  PRESET_IDS,
  type PresetId,
  presetBaseUrlOk,
  presetOf,
} from '@superbaileys/ai/rules';
import { AUTOFILL_TOOLS, resolveTools } from '@superbaileys/bot-engine';
import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  not,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import {
  agentMcpPicks,
  agentMcpView,
  checkAgentMcp,
  type McpPick,
  type McpPickView,
  setAgentMcp,
} from './ai-mcp.js';
import {
  type AgentCrm,
  type AgentCrmIn,
  agentCrmOf,
  agentSkillIds,
  checkAgentTools,
  forcedOff,
  globalTools,
  livePicks,
  readAiSettings,
  setAgentSkills,
} from './ai-tools.js';
import type { WorkspaceRole } from './auth.js';
import { flowsUsingAiAgent } from './bot-agents.js';
import type { Tx } from './client.js';
import { InboxError } from './inbox.js';
import { shutByOrganization } from './legacy-organizations.js';
import { getMode } from './mode.js';
import {
  aiAgentSkills,
  aiAgents,
  aiConnections,
  aiTranscription,
  aiUsage,
  kbSearch,
  workspaceAiConnections,
  workspaces,
} from './schema.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// AI connections, AI agents and usage (13-ai-agents, AD-034). A connection is the platform's, managed by
// the super-admin through the owner connection (`withSystem`), or of one workspace, managed by its
// admins (AD-151); a workspace uses the ones in its list. The other routes call these inside `withTenant`; the provider call itself happens outside any transaction (`@superbaileys/ai`).

export const CONNECTION_LIMIT = 100;
/** Connections a workspace may have of its own. */
export const WORKSPACE_CONNECTION_LIMIT = 20;
export const AI_AGENT_LIMIT = 50;
export const AI_NAME_MAX = 60;
export const MODEL_MAX = 200;
export const API_KEY_MAX = 500;
export const INSTRUCTIONS_MAX = 20_000;
export const MAX_TOKENS_MAX = 8000;
export const DEFAULT_MAX_TOKENS = 2000;
export const BUDGET_MAX = 1_000_000_000;
export const DEFAULT_BUDGET = 2_000_000;
export const TRANSCRIPT_MAX = 30;
export const MESSAGE_MAX = 4000;
export const MODELS_SHOWN = 50;
/** Models a master may mark as accepting images (76-ai-vision criterion 2). */
export const IMAGE_MODELS_MAX = 50;

export interface AiActor {
  id: string;
  name: string;
  /** Role in a workspace. */
  roleIn: (workspaceId: string) => WorkspaceRole | null;
}

export type KeyState = 'ok' | 'none' | 'unreadable';

export interface ConnectionItem {
  id: string;
  name: string;
  preset: string;
  baseUrl: string;
  keyState: KeyState;
  keyHint: string | null;
  defaultModel: string | null;
  monthlyTokensPerWorkspace: number;
  /** 27-audio-transcription door 3: audio minutes per workspace per UTC month; 0 blocks. */
  monthlyAudioMinutesPerWorkspace: number;
  /** 76-ai-vision: models that accept images, marked by a master and declared by the provider. */
  imageModels: string[];
  knownImageModels: string[];
  /** AI agents of active workspaces. */
  agents: number;
  /** Active workspaces whose transcription is on with it. */
  transcriptions: number;
  /** Active workspaces whose knowledge base search uses it (AD-152). */
  searches: number;
  /** The workspaces that may use it. */
  workspaceIds: string[];
  updatedAt: string;
}

export interface ConnectionWorkspace {
  id: string;
  name: string;
}

export interface ConnectionChoice {
  id: string;
  name: string;
  preset: string;
  imageModels: string[];
  knownImageModels: string[];
  /** Of the workspace itself, and not shared by the platform. */
  own: boolean;
  /** Suggested for the knowledge base search; null when the provider has none (AD-152). */
  embeddingModel: string | null | undefined;
}

/** A connection of the platform, as an admin of a workspace that may use it sees it. */
export interface SharedConnection {
  id: string;
  name: string;
  preset: string;
  /** What uses it in this workspace. */
  agents: number;
  transcriptions: number;
  searches: number;
}

export interface ConnectionInput {
  name: string;
  preset: string;
  baseUrl?: string | undefined;
  apiKey?: string | null | undefined;
  defaultModel?: string | null | undefined;
  monthlyTokensPerWorkspace?: number | undefined;
  monthlyAudioMinutesPerWorkspace?: number | undefined;
  imageModels?: string[] | undefined;
}

export interface AiConfig {
  cipher: AuthCipher;
  privateHosts: readonly string[];
}

/** Whose a connection is: a workspace's id, or null for the platform's (AD-151). */
type Owner = string | null;

const ownedBy = (owner: Owner) =>
  owner === null ? isNull(aiConnections.workspaceId) : eq(aiConnections.workspaceId, owner);

export const keyAad = (id: string) => `ai_connections:${id}:api_key`;

/** Those of `workspaceIds` that the caller administers; 403 without any (criterion 9). */
function administered(a: AiActor, workspaceIds: string[]): string[] {
  const ids = workspaceIds.filter((c) => a.roleIn(c) === 'admin');
  if (ids.length === 0) throw new InboxError(403, 'forbidden');
  return ids;
}

/** The connections these workspaces may use, by name: the one way a workspace gets to one. */
export function allowedConnections(tx: Tx, workspaceIds: string[], id?: string) {
  return tx
    .select()
    .from(aiConnections)
    .where(
      and(
        id ? eq(aiConnections.id, id) : undefined,
        inArray(
          aiConnections.id,
          tx
            .select({ id: workspaceAiConnections.connectionId })
            .from(workspaceAiConnections)
            .where(inArray(workspaceAiConnections.workspaceId, workspaceIds)),
        ),
      ),
    )
    .orderBy(asc(aiConnections.name), asc(aiConnections.id));
}

/** One of them, held until the end of the transaction, so nobody takes it away meanwhile. */
export async function holdConnection(tx: Tx, workspaceId: string, id: string) {
  const [held] = await tx
    .select({ id: workspaceAiConnections.connectionId })
    .from(workspaceAiConnections)
    .where(
      and(
        eq(workspaceAiConnections.workspaceId, workspaceId),
        eq(workspaceAiConnections.connectionId, id),
      ),
    )
    .for('share');
  return held ? (await allowedConnections(tx, [workspaceId], id))[0] : undefined;
}

/** Admin of the workspace (masters: any); 404 when not visible, 403 when visible but not admin. */
function requireAdminOf(a: AiActor, workspaceId: string): void {
  const role = a.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > AI_NAME_MAX) throw new InboxError(400, 'invalid_name');
  return name;
}

function cleanKey(raw: string): string {
  const key = raw.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  if (key.length < 1 || key.length > API_KEY_MAX || /[\s\u0000-\u001f\u007f]/.test(key)) {
    throw new InboxError(400, 'invalid_key');
  }
  return key;
}

function cleanModel(raw: string | null | undefined, required: boolean): string | null {
  const model = (raw ?? '').trim();
  if (!model) {
    if (required) throw new InboxError(400, 'invalid_model');
    return null;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  if (model.length > MODEL_MAX || /[\s\u0000-\u001f]/.test(model)) {
    throw new InboxError(400, 'invalid_model');
  }
  return model;
}

/** Each name once, under the rules of a model name (76-ai-vision criterion 2). */
function cleanImageModels(raw: string[]): string[] {
  const names = [...new Set(raw.map((m) => m.trim()))];
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  const bad = (m: string) => !m || m.length > MODEL_MAX || /[\s\u0000-\u001f]/.test(m);
  if (names.length > IMAGE_MODELS_MAX || names.some(bad)) {
    throw new InboxError(400, 'invalid_image_models');
  }
  return names;
}

/** Gemini writes a model as `models/<name>` or `<name>`: it is one model (133-model-picker criterion 12). */
const bareModel = (name: string) => name.replace(/^models\//, '');

/** Whether an agent's turns send the customer's photos (76-ai-vision criterion 3, AD-096). */
export const readsImages = (
  agent: { readImages: boolean; model: string },
  connection: { imageModels: string[]; knownImageModels: string[] },
): boolean =>
  agent.readImages &&
  [...connection.imageModels, ...connection.knownImageModels].some(
    (m) => bareModel(m) === bareModel(agent.model),
  );

/** Audio minutes per workspace per month (27-audio-transcription criterion 25). */
function cleanAudioMinutes(raw: number): number {
  if (!Number.isInteger(raw) || raw < 0 || raw > 100_000) {
    throw new InboxError(400, 'invalid_audio_minutes');
  }
  return raw;
}

function cleanBudget(raw: number): number {
  if (!Number.isInteger(raw) || raw < 0 || raw > BUDGET_MAX) {
    throw new InboxError(400, 'invalid_budget');
  }
  return raw;
}

/** Only the platform's connections reach the installation's own servers (AD-151). */
function cleanUrl(raw: string, cfg: AiConfig, owner: Owner): string {
  try {
    return owner === null
      ? normalizeBaseUrl(raw, cfg.privateHosts)
      : normalizeBaseUrl(raw, [], cfg.privateHosts);
  } catch (err) {
    if (err instanceof AiError) throw new InboxError(400, err.code);
    throw err;
  }
}

function cleanPreset(raw: string): PresetId {
  if (!(PRESET_IDS as string[]).includes(raw)) throw new InboxError(400, 'invalid_preset');
  return raw as PresetId;
}

const hostOf = (url: string) => new URL(url).host.toLowerCase();

function keyStateOf(cfg: AiConfig, row: { id: string; apiKey: Buffer | null }): KeyState {
  if (!row.apiKey) return 'none';
  try {
    cfg.cipher.decrypt(row.apiKey, keyAad(row.id));
    return 'ok';
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError) return 'unreadable';
    throw err;
  }
}

/**
 * Of `workspaces`: somebody works in it, so what it uses is in use (121-ai-connections-layout). A function,
 * because `legacy-organizations` may not be loaded yet when this module is (they import each other).
 */
const open = () => and(eq(workspaces.status, 'active'), not(shutByOrganization));

async function agentCounts(tx: Tx, ids: string[], only?: string): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: aiAgents.connectionId, n: count() })
    .from(aiAgents)
    .innerJoin(workspaces, eq(workspaces.id, aiAgents.workspaceId))
    .where(
      and(
        inArray(aiAgents.connectionId, ids),
        only ? eq(aiAgents.workspaceId, only) : undefined,
        open(),
      ),
    )
    .groupBy(aiAgents.connectionId);
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

async function transcriptionCounts(
  tx: Tx,
  ids: string[],
  only?: string,
): Promise<Map<string | null, number>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: aiTranscription.connectionId, n: count() })
    .from(aiTranscription)
    .innerJoin(workspaces, eq(workspaces.id, aiTranscription.workspaceId))
    .where(
      and(
        inArray(aiTranscription.connectionId, ids),
        eq(aiTranscription.enabled, true),
        only ? eq(aiTranscription.workspaceId, only) : undefined,
        open(),
      ),
    )
    .groupBy(aiTranscription.connectionId);
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

async function searchCounts(
  tx: Tx,
  ids: string[],
  only?: string,
): Promise<Map<string | null, number>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: kbSearch.connectionId, n: count() })
    .from(kbSearch)
    .innerJoin(workspaces, eq(workspaces.id, kbSearch.workspaceId))
    .where(
      and(
        inArray(kbSearch.connectionId, ids),
        only ? eq(kbSearch.workspaceId, only) : undefined,
        open(),
      ),
    )
    .groupBy(kbSearch.connectionId);
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

function itemOf(
  cfg: AiConfig,
  row: typeof aiConnections.$inferSelect,
  uses: { agents: number; transcriptions: number; searches: number },
  workspaceIds: string[],
): ConnectionItem {
  return {
    id: row.id,
    name: row.name,
    preset: row.preset,
    baseUrl: row.baseUrl,
    keyState: keyStateOf(cfg, row),
    keyHint: row.apiKey ? row.keyHint : null,
    defaultModel: row.defaultModel,
    monthlyTokensPerWorkspace: row.monthlyTokensPerWorkspace,
    monthlyAudioMinutesPerWorkspace: row.monthlyAudioMinutesPerWorkspace,
    imageModels: row.imageModels,
    knownImageModels: row.knownImageModels,
    ...uses,
    workspaceIds,
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ------------------------------------------------------------------ connections (S1)

/**
 * What an agent or the transcription may choose: only the name, the preset (criterion 9) and the
 * models that accept images (76-ai-vision criterion 12), never the address or the key.
 */
export async function listConnections(
  tx: Tx,
  a: AiActor,
  workspaceIds: string[],
): Promise<ConnectionChoice[]> {
  const rows = await allowedConnections(tx, administered(a, workspaceIds));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    preset: r.preset,
    imageModels: r.imageModels,
    knownImageModels: r.knownImageModels,
    own: r.workspaceId !== null,
    embeddingModel: presetOf(r.preset).embeddingModel,
  }));
}

async function allowedIn(tx: Tx, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const rows = await tx
    .select({ id: workspaceAiConnections.connectionId, w: workspaceAiConnections.workspaceId })
    .from(workspaceAiConnections)
    .where(inArray(workspaceAiConnections.connectionId, ids));
  for (const r of rows) out.set(r.id, [...(out.get(r.id) ?? []), r.w]);
  return out;
}

async function itemsOf(
  tx: Tx,
  cfg: AiConfig,
  rows: (typeof aiConnections.$inferSelect)[],
): Promise<ConnectionItem[]> {
  const ids = rows.map((r) => r.id);
  const agents = await agentCounts(tx, ids);
  const transcriptions = await transcriptionCounts(tx, ids);
  const searches = await searchCounts(tx, ids);
  const allowed = await allowedIn(tx, ids);
  return rows.map((r) =>
    itemOf(
      cfg,
      r,
      {
        agents: agents.get(r.id) ?? 0,
        transcriptions: transcriptions.get(r.id) ?? 0,
        searches: searches.get(r.id) ?? 0,
      },
      allowed.get(r.id) ?? [],
    ),
  );
}

/** Every connection of the platform, and the active workspaces that may be given one. */
export async function platformConnections(
  tx: Tx,
  cfg: AiConfig,
): Promise<{ connections: ConnectionItem[]; workspaces: ConnectionWorkspace[] }> {
  const rows = await tx
    .select()
    .from(aiConnections)
    .where(ownedBy(null))
    .orderBy(asc(aiConnections.name), asc(aiConnections.id));
  const active = await tx
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(open())
    .orderBy(asc(workspaces.name), asc(workspaces.id));
  return { connections: await itemsOf(tx, cfg, rows), workspaces: active };
}

/** A workspace's own connections in full, and the platform's that it may use, by name alone (AD-151). */
export async function workspaceConnections(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
): Promise<{ connections: ConnectionItem[]; shared: SharedConnection[] }> {
  requireAdminOf(a, workspaceId);
  const rows = await allowedConnections(tx, [workspaceId]);
  const shared = rows.filter((r) => r.workspaceId === null);
  const ids = shared.map((r) => r.id);
  const agents = await agentCounts(tx, ids, workspaceId);
  const transcriptions = await transcriptionCounts(tx, ids, workspaceId);
  const searches = await searchCounts(tx, ids, workspaceId);
  return {
    connections: await itemsOf(
      tx,
      cfg,
      rows.filter((r) => r.workspaceId === workspaceId),
    ),
    shared: shared.map((r) => ({
      id: r.id,
      name: r.name,
      preset: r.preset,
      agents: agents.get(r.id) ?? 0,
      transcriptions: transcriptions.get(r.id) ?? 0,
      searches: searches.get(r.id) ?? 0,
    })),
  };
}

async function lockedRow(tx: Tx, id: string, owner: Owner) {
  const [row] = await tx
    .select()
    .from(aiConnections)
    .where(and(eq(aiConnections.id, id), ownedBy(owner)))
    .for('update');
  if (!row) throw new InboxError(404, 'not_found');
  return row;
}

/**
 * One change of the connections or of who may use them at a time: the limit and the name check hold,
 * and two super-admins never wait for each other in a circle.
 */
const lockConnections = (tx: Tx) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext('ai_connections'))`);

async function nameTaken(tx: Tx, owner: Owner, name: string, except?: string) {
  const rows = await tx
    .select({ id: aiConnections.id })
    .from(aiConnections)
    .where(and(eq(aiConnections.name, name), ownedBy(owner)));
  return rows.some((r) => r.id !== except);
}

/**
 * Of the platform: in Personal the one workspace may use it at once; in the other mode, none until
 * allowed. The one of a workspace is in its list from the start, by the trigger `ai_connections_owned`.
 */
async function addConnection(
  tx: Tx,
  a: AuditActor,
  cfg: AiConfig,
  input: ConnectionInput,
  owner: Owner,
): Promise<ConnectionItem> {
  const name = cleanName(input.name);
  const preset = cleanPreset(input.preset);
  // an empty Cloudflare address gets the hint of the account address, not the generic error
  if (preset === 'cloudflare' && !input.baseUrl?.trim()) {
    throw new InboxError(400, 'cloudflare_account_url');
  }
  const baseUrl = cleanUrl(input.baseUrl ?? presetOf(preset).baseUrl, cfg, owner);
  if (!presetBaseUrlOk(preset, baseUrl)) throw new InboxError(400, 'cloudflare_account_url');
  const key = input.apiKey ? cleanKey(input.apiKey) : null;
  const defaultModel = cleanModel(input.defaultModel, false);
  const budget = cleanBudget(input.monthlyTokensPerWorkspace ?? DEFAULT_BUDGET);
  const audioMinutes = cleanAudioMinutes(input.monthlyAudioMinutesPerWorkspace ?? 300);
  const imageModels = cleanImageModels(input.imageModels ?? []);
  await lockConnections(tx);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiConnections)
    .where(ownedBy(owner));
  const max = owner === null ? CONNECTION_LIMIT : WORKSPACE_CONNECTION_LIMIT;
  if (Number(n) >= max) throw new InboxError(409, 'limit_reached', { max });
  if (await nameTaken(tx, owner, name)) throw new InboxError(409, 'name_taken');
  const [row] = await tx
    .insert(aiConnections)
    .values({
      workspaceId: owner,
      name,
      preset,
      baseUrl,
      defaultModel,
      monthlyTokensPerWorkspace: budget,
      monthlyAudioMinutesPerWorkspace: audioMinutes,
      imageModels,
    })
    .returning();
  if (!row) throw new Error('connection not stored');
  let stored = row;
  if (key) {
    const [withKey] = await tx
      .update(aiConnections)
      .set({
        apiKey: cfg.cipher.encrypt(Buffer.from(key, 'utf8'), keyAad(row.id)),
        keyHint: key.slice(-4),
      })
      .where(eq(aiConnections.id, row.id))
      .returning();
    if (withKey) stored = withKey;
  }
  if (owner === null && (await getMode(tx)) === 'personal') {
    await tx.insert(workspaceAiConnections).select(
      tx
        .select({
          workspaceId: workspaces.id,
          connectionId: sql`${row.id}::uuid`.as('connection_id'),
          createdAt: sql`now()`.as('created_at'),
        })
        .from(workspaces)
        .where(eq(workspaces.status, 'active')),
    );
  }
  await audit(tx, a, {
    workspaceId: owner,
    action: 'ai_connection.create',
    targetType: 'ai_connection',
    targetId: row.id,
    detail: { name, preset },
  });
  return (await itemsOf(tx, cfg, [stored]))[0] as ConnectionItem;
}

export const createConnection = (tx: Tx, a: AuditActor, cfg: AiConfig, input: ConnectionInput) =>
  addConnection(tx, a, cfg, input, null);

export async function createWorkspaceConnection(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
  input: ConnectionInput,
): Promise<ConnectionItem> {
  requireAdminOf(a, workspaceId);
  return addConnection(tx, a, cfg, input, workspaceId);
}

export interface ConnectionPatch {
  name?: string;
  baseUrl?: string;
  apiKey?: string | null;
  defaultModel?: string | null;
  monthlyTokensPerWorkspace?: number;
  monthlyAudioMinutesPerWorkspace?: number;
  imageModels?: string[];
}

async function changeConnection(
  tx: Tx,
  a: AuditActor,
  cfg: AiConfig,
  id: string,
  patch: ConnectionPatch,
  owner: Owner,
): Promise<{ item: ConnectionItem; keyDropped: boolean }> {
  await lockConnections(tx);
  const row = await lockedRow(tx, id, owner);
  const set: Partial<typeof aiConnections.$inferInsert> = {};
  const fields: string[] = [];
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name !== row.name) {
      if (await nameTaken(tx, owner, name, id)) throw new InboxError(409, 'name_taken');
      set.name = name;
      fields.push('name');
    }
  }
  let keyDropped = false;
  if (patch.baseUrl !== undefined) {
    const baseUrl = cleanUrl(patch.baseUrl, cfg, owner);
    if (!presetBaseUrlOk(row.preset, baseUrl)) throw new InboxError(400, 'cloudflare_account_url');
    if (baseUrl !== row.baseUrl) {
      set.baseUrl = baseUrl;
      // what another provider said about its models says nothing about this one (76 criterion 11)
      set.knownImageModels = [];
      fields.push('baseUrl');
      // A new host never receives the stored key (criterion 34).
      if (hostOf(baseUrl) !== hostOf(row.baseUrl) && !patch.apiKey && row.apiKey) {
        set.apiKey = null;
        set.keyHint = null;
        keyDropped = true;
        fields.push('apiKey');
      }
    }
  }
  if (patch.apiKey === null) {
    if (row.apiKey) {
      set.apiKey = null;
      set.keyHint = null;
      if (!fields.includes('apiKey')) fields.push('apiKey');
    }
  } else if (patch.apiKey !== undefined && patch.apiKey !== '') {
    const key = cleanKey(patch.apiKey);
    set.apiKey = cfg.cipher.encrypt(Buffer.from(key, 'utf8'), keyAad(id));
    set.keyHint = key.slice(-4);
    keyDropped = false;
    if (!fields.includes('apiKey')) fields.push('apiKey');
  }
  if (patch.defaultModel !== undefined) {
    const model = cleanModel(patch.defaultModel, false);
    if (model !== row.defaultModel) {
      set.defaultModel = model;
      fields.push('defaultModel');
    }
  }
  if (patch.monthlyTokensPerWorkspace !== undefined) {
    const budget = cleanBudget(patch.monthlyTokensPerWorkspace);
    if (budget !== row.monthlyTokensPerWorkspace) {
      set.monthlyTokensPerWorkspace = budget;
      fields.push('monthlyTokensPerWorkspace');
    }
  }
  if (patch.monthlyAudioMinutesPerWorkspace !== undefined) {
    const minutes = cleanAudioMinutes(patch.monthlyAudioMinutesPerWorkspace);
    if (minutes !== row.monthlyAudioMinutesPerWorkspace) {
      set.monthlyAudioMinutesPerWorkspace = minutes;
      fields.push('monthlyAudioMinutesPerWorkspace');
    }
  }
  if (patch.imageModels !== undefined) {
    const models = cleanImageModels(patch.imageModels);
    if (models.join('\n') !== row.imageModels.join('\n')) {
      set.imageModels = models;
      fields.push('imageModels');
    }
  }
  let stored = row;
  if (fields.length > 0) {
    const [updated] = await tx
      .update(aiConnections)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(aiConnections.id, id))
      .returning();
    if (updated) stored = updated;
    // what stopped a knowledge base search may be what was just put right: it tries again now (AD-152)
    if (['baseUrl', 'apiKey', 'monthlyTokensPerWorkspace'].some((f) => fields.includes(f))) {
      await tx
        .update(kbSearch)
        .set({ failures: 0, retryAt: null, lastError: null })
        .where(eq(kbSearch.connectionId, id));
    }
    await audit(tx, a, {
      workspaceId: owner,
      action: 'ai_connection.update',
      targetType: 'ai_connection',
      targetId: id,
      detail: { fields },
    });
  }
  return { item: (await itemsOf(tx, cfg, [stored]))[0] as ConnectionItem, keyDropped };
}

export const updateConnection = (
  tx: Tx,
  a: AuditActor,
  cfg: AiConfig,
  id: string,
  patch: ConnectionPatch,
) => changeConnection(tx, a, cfg, id, patch, null);

export async function updateWorkspaceConnection(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
  id: string,
  patch: ConnectionPatch,
) {
  requireAdminOf(a, workspaceId);
  return changeConnection(tx, a, cfg, id, patch, workspaceId);
}

/** Models of one provider kept as accepting images; the largest catalogs have a few hundred. */
export const KNOWN_IMAGE_MODELS_MAX = 1000;

/**
 * Keeps which models the provider at `baseUrl` said accept images (76-ai-vision criterion 11).
 * The answer took a while: a connection that moved to another address meanwhile does not take it.
 * Through the owner connection, after the caller got the connection by its own right.
 */
export async function saveKnownImageModels(
  tx: Tx,
  id: string,
  baseUrl: string,
  models: string[],
): Promise<void> {
  const known = models.filter((m) => m.length <= MODEL_MAX).slice(0, KNOWN_IMAGE_MODELS_MAX);
  await tx
    .update(aiConnections)
    .set({ knownImageModels: known })
    .where(
      and(
        eq(aiConnections.id, id),
        eq(aiConnections.baseUrl, baseUrl),
        ne(aiConnections.knownImageModels, known),
      ),
    );
}

/** How many names a `connection_in_use` refusal lists (46-aiconn-delete criteria 2, 3). */
export const IN_USE_NAMES = 10;

/**
 * Takes the connection from one workspace, or from all (46-aiconn-delete). Live holders refuse with
 * their names: AI agents and workspaces whose transcription or knowledge base search is on. Switched-off transcription
 * settings do not hold it: they are cleared, one audit row per workspace. The caller locked the
 * list's lines first, then come the setting rows, as in `putTranscriptionSetting` (criterion 11).
 */
async function release(tx: Tx, a: AuditActor, id: string, workspaceId?: string): Promise<void> {
  const only = <T extends typeof aiAgents | typeof aiTranscription | typeof kbSearch>(t: T) =>
    and(eq(t.connectionId, id), workspaceId ? eq(t.workspaceId, workspaceId) : undefined);
  const settings = await tx
    .select({
      id: aiTranscription.id,
      workspaceId: aiTranscription.workspaceId,
      enabled: aiTranscription.enabled,
      workspace: workspaces.name,
      status: workspaces.status,
    })
    .from(aiTranscription)
    .innerJoin(workspaces, eq(workspaces.id, aiTranscription.workspaceId))
    .where(only(aiTranscription))
    .orderBy(asc(workspaces.name), asc(workspaces.id))
    .for('update', { of: aiTranscription });
  const live = settings.filter((s) => s.enabled);
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(aiAgents).where(only(aiAgents));
  const agents = Number(n);
  const searching = await tx
    .select({ workspace: workspaces.name, status: workspaces.status })
    .from(kbSearch)
    .innerJoin(workspaces, eq(workspaces.id, kbSearch.workspaceId))
    .where(only(kbSearch))
    .orderBy(asc(workspaces.name), asc(workspaces.id))
    .for('update', { of: kbSearch });
  if (agents > 0 || live.length > 0 || searching.length > 0) {
    const agentNames =
      agents > 0
        ? await tx
            .select({ name: aiAgents.name, workspace: workspaces.name, status: workspaces.status })
            .from(aiAgents)
            .innerJoin(workspaces, eq(workspaces.id, aiAgents.workspaceId))
            .where(only(aiAgents))
            .orderBy(asc(workspaces.name), asc(aiAgents.name), asc(aiAgents.id))
            .limit(IN_USE_NAMES)
        : [];
    throw new InboxError(409, 'connection_in_use', {
      agents,
      transcriptions: live.length,
      searches: searching.length,
      searchWorkspaces: searching.slice(0, IN_USE_NAMES).map((s) => s.workspace),
      agentNames: agentNames.map(({ name, workspace }) => ({ name, workspace })),
      workspaces: live.slice(0, IN_USE_NAMES).map((s) => s.workspace),
      // the screens do not show an archived one, so the refusal says what to do with it
      archived: [
        ...new Set(
          [...agentNames, ...live, ...searching]
            .filter((h) => h.status === 'archived')
            .map((h) => h.workspace),
        ),
      ],
    });
  }
  for (const s of settings) {
    await tx.delete(aiTranscription).where(eq(aiTranscription.id, s.id));
    await audit(tx, a, {
      workspaceId: s.workspaceId,
      action: 'transcription.update',
      targetType: 'workspace',
      targetId: s.workspaceId,
      detail: { enabled: false, connection: null, cleared: true },
    });
  }
}

async function dropConnection(tx: Tx, a: AuditActor, id: string, owner: Owner): Promise<void> {
  await lockConnections(tx);
  // before the connection: `holdConnection` holds its line here, then needs the connection's
  await tx
    .select()
    .from(workspaceAiConnections)
    .where(eq(workspaceAiConnections.connectionId, id))
    .orderBy(asc(workspaceAiConnections.workspaceId))
    .for('update');
  const row = await lockedRow(tx, id, owner);
  await release(tx, a, id);
  await tx.delete(aiConnections).where(eq(aiConnections.id, id));
  await audit(tx, a, {
    workspaceId: owner,
    action: 'ai_connection.delete',
    targetType: 'ai_connection',
    targetId: id,
    detail: { name: row.name },
  });
}

export const deleteConnection = (tx: Tx, a: AuditActor, id: string) =>
  dropConnection(tx, a, id, null);

export async function deleteWorkspaceConnection(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  id: string,
): Promise<void> {
  requireAdminOf(a, workspaceId);
  await dropConnection(tx, a, id, workspaceId);
}

/** Lets a workspace use a connection of the platform, or no longer; what uses it there refuses. */
export async function allowConnection(
  tx: Tx,
  a: AuditActor,
  id: string,
  workspaceId: string,
  allowed: boolean,
): Promise<void> {
  await lockConnections(tx);
  const [row] = await tx
    .select({ name: aiConnections.name })
    .from(aiConnections)
    .where(and(eq(aiConnections.id, id), ownedBy(null)))
    .for('key share');
  if (!row) throw new InboxError(404, 'not_found');
  const [workspace] = await tx
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!workspace) throw new InboxError(404, 'not_found');
  const pair = and(
    eq(workspaceAiConnections.workspaceId, workspaceId),
    eq(workspaceAiConnections.connectionId, id),
  );
  let changed: unknown[];
  if (allowed) {
    changed = await tx
      .insert(workspaceAiConnections)
      .values({ workspaceId, connectionId: id })
      .onConflictDoNothing()
      .returning();
  } else {
    // waits for whoever is choosing it right now (`holdConnection`), then sees that choice
    await tx.select().from(workspaceAiConnections).where(pair).for('update');
    await release(tx, a, id, workspaceId);
    changed = await tx.delete(workspaceAiConnections).where(pair).returning();
  }
  if (changed.length === 0) return;
  await audit(tx, a, {
    workspaceId: workspaceId,
    action: allowed ? 'ai_connection.allow' : 'ai_connection.disallow',
    targetType: 'ai_connection',
    targetId: id,
    detail: { name: row.name, workspace: workspace.name },
  });
}

export interface UsableConnection {
  conn: Connection;
  defaultModel: string | null;
  budget: number;
  name: string;
}

/**
 * A stored connection ready for `@superbaileys/ai`, its key open; null when the key can't be read. The one
 * place that makes one, because it says whether the call may reach the installation's network (AD-151).
 */
export function openConnection(
  cipher: AuthCipher,
  row: typeof aiConnections.$inferSelect,
): Connection | null {
  let apiKey: string | null = null;
  if (row.apiKey) {
    try {
      apiKey = cipher.decrypt(row.apiKey, keyAad(row.id)).toString('utf8');
    } catch (err) {
      if (err instanceof AuthKeyUnreadableError) return null;
      throw err;
    }
  }
  return {
    preset: row.preset,
    baseUrl: row.baseUrl,
    apiKey,
    publicOnly: row.workspaceId !== null,
  };
}

function opened(cfg: AiConfig, row: typeof aiConnections.$inferSelect): UsableConnection {
  const conn = openConnection(cfg.cipher, row);
  if (!conn) throw new AiError('ai_key_unreadable');
  return {
    conn,
    defaultModel: row.defaultModel,
    budget: row.monthlyTokensPerWorkspace,
    name: row.name,
  };
}

/**
 * The connection ready for `@superbaileys/ai`, decrypted, for an admin of one of the workspaces
 * that may use it (criteria 9, 19, 22).
 */
export async function useConnection(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  id: string,
  workspaceIds: string[],
): Promise<UsableConnection> {
  const [row] = await allowedConnections(tx, administered(a, workspaceIds), id);
  if (!row) throw new InboxError(404, 'not_found');
  return opened(cfg, row);
}

async function connectionOf(tx: Tx, cfg: AiConfig, id: string, owner: Owner) {
  const [row] = await tx
    .select()
    .from(aiConnections)
    .where(and(eq(aiConnections.id, id), ownedBy(owner)));
  if (!row) throw new InboxError(404, 'not_found');
  return opened(cfg, row);
}

/** The same for "Test" of the platform's connections, whoever may use them. */
export const platformConnection = (tx: Tx, cfg: AiConfig, id: string): Promise<UsableConnection> =>
  connectionOf(tx, cfg, id, null);

/** The same for "Test" of a workspace's own connections. */
export async function workspaceConnection(
  tx: Tx,
  a: AiActor,
  cfg: AiConfig,
  workspaceId: string,
  id: string,
): Promise<UsableConnection> {
  requireAdminOf(a, workspaceId);
  return connectionOf(tx, cfg, id, workspaceId);
}

// ------------------------------------------------------------------ usage (criteria 25, 28, 33)

export interface UsageRow {
  workspaceId: string;
  agentId: string | null;
  connectionId: string | null;
  /** `check`: the check of a bot's answer (AD-137), outside the caps of calls: `countedCalls`. */
  source: 'test' | 'bot' | 'check' | 'transcribe' | 'builder' | 'embed';
  model: string;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  outcome: string;
  botRunId?: string | null;
}

/**
 * The rows that count in the caps of model calls of a run and of a group: a check never ends a
 * conversation sooner (114-check-before-answer criterion 6).
 */
export const countedCalls = () => notInArray(aiUsage.source, ['check', 'embed']);

/** Past this share of the month's tokens no answer is checked (114 criterion 6). */
export const CHECK_BUDGET_SHARE = 0.9;
/** How many more tokens a workspace may spend this month before the checks stop. */
export const checkTokensLeft = (budget: number, used: number): number =>
  Math.ceil(budget * CHECK_BUDGET_SHARE) - used;

export async function recordUsage(tx: Tx, row: UsageRow): Promise<void> {
  await tx.insert(aiUsage).values(row);
}

export function monthRange(
  month: string | undefined,
  now = new Date(),
): { from: Date; to: Date; month: string } {
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  if (month !== undefined) {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!match) throw new InboxError(400, 'invalid_month');
    y = Number(match[1]);
    m = Number(match[2]) - 1;
  }
  return {
    from: new Date(Date.UTC(y, m, 1)),
    to: new Date(Date.UTC(y, m + 1, 1)),
    month: `${y}-${String(m + 1).padStart(2, '0')}`,
  };
}

/**
 * Prompt plus completion tokens of a workspace on a connection in the current UTC month. Those of the knowledge
 * base search (`embed`) are counted apart, so that preparing documents never silences a bot (AD-152).
 */
export async function usedThisMonth(
  tx: Tx,
  workspaceId: string,
  connectionId: string,
  now = new Date(),
  source?: UsageRow['source'],
): Promise<number> {
  const { from, to } = monthRange(undefined, now);
  const [r] = await tx
    .select({
      n: sql<string>`coalesce(sum(${aiUsage.promptTokens} + ${aiUsage.completionTokens}), 0)`,
    })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.workspaceId, workspaceId),
        eq(aiUsage.connectionId, connectionId),
        source ? eq(aiUsage.source, source) : ne(aiUsage.source, 'embed'),
        gte(aiUsage.createdAt, from),
        lt(aiUsage.createdAt, to),
      ),
    );
  return Number(r?.n ?? 0);
}

/** Refuses a call once the workspace's month reached the connection's budget (criterion 23a). */
export async function assertWithinBudget(
  tx: Tx,
  workspaceId: string,
  connectionId: string,
  budget: number,
): Promise<void> {
  if (budget <= 0) throw new InboxError(429, 'budget_exhausted');
  if ((await usedThisMonth(tx, workspaceId, connectionId)) >= budget) {
    throw new InboxError(429, 'budget_exhausted');
  }
}

export interface UsageItem {
  workspaceId: string;
  workspaceName: string;
  connectionId: string | null;
  connectionName: string | null;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  /** Of the knowledge base search, against the same limit but apart (AD-152). */
  embedTokens: number;
  budget: number | null;
  /** 27-audio-transcription criterion 25: seconds transcribed and the minutes cap. */
  audioSeconds: number;
  audioLimitMinutes: number | null;
}

/** The use of the month: of one workspace, or of the platform's connections, whoever used them. */
export async function usageReport(
  tx: Tx,
  month?: string,
  workspaceId?: string,
): Promise<{ month: string; rows: UsageItem[] }> {
  const range = monthRange(month);
  const rows = await tx
    .select({
      workspaceId: aiUsage.workspaceId,
      workspaceName: workspaces.name,
      connectionId: aiUsage.connectionId,
      connectionName: aiConnections.name,
      budget: aiConnections.monthlyTokensPerWorkspace,
      audioLimit: aiConnections.monthlyAudioMinutesPerWorkspace,
      audioSeconds: sql<string>`coalesce(sum(${aiUsage.audioSeconds}), 0)`,
      calls: sql<string>`count(*) filter (where ${aiUsage.source} <> 'embed')`,
      promptTokens: sql<string>`coalesce(sum(${aiUsage.promptTokens}) filter (where ${aiUsage.source} <> 'embed'), 0)`,
      embedTokens: sql<string>`coalesce(sum(${aiUsage.promptTokens}) filter (where ${aiUsage.source} = 'embed'), 0)`,
      completionTokens: sql<string>`coalesce(sum(${aiUsage.completionTokens}), 0)`,
    })
    .from(aiUsage)
    .innerJoin(workspaces, eq(workspaces.id, aiUsage.workspaceId))
    .leftJoin(aiConnections, eq(aiConnections.id, aiUsage.connectionId))
    .where(
      and(
        gte(aiUsage.createdAt, range.from),
        lt(aiUsage.createdAt, range.to),
        workspaceId
          ? eq(aiUsage.workspaceId, workspaceId)
          : or(isNull(aiConnections.id), ownedBy(null)),
      ),
    )
    .groupBy(
      aiUsage.workspaceId,
      workspaces.name,
      aiUsage.connectionId,
      aiConnections.name,
      aiConnections.monthlyTokensPerWorkspace,
      aiConnections.monthlyAudioMinutesPerWorkspace,
    );
  const items = rows.map((r) => ({
    workspaceId: r.workspaceId,
    workspaceName: r.workspaceName,
    connectionId: r.connectionId,
    connectionName: r.connectionName,
    calls: Number(r.calls),
    promptTokens: Number(r.promptTokens),
    embedTokens: Number(r.embedTokens),
    completionTokens: Number(r.completionTokens),
    budget: r.budget ?? null,
    audioSeconds: Number(r.audioSeconds),
    audioLimitMinutes: r.audioLimit ?? null,
  }));
  items.sort(
    (x, y) =>
      y.promptTokens + y.completionTokens - (x.promptTokens + x.completionTokens) ||
      x.workspaceName.localeCompare(y.workspaceName) ||
      (x.connectionName ?? '').localeCompare(y.connectionName ?? ''),
  );
  return { month: range.month, rows: items };
}

// ------------------------------------------------------------------ AI agents (S2)

export interface AiAgentItem {
  id: string;
  workspaceId: string;
  name: string;
  connection: { id: string; name: string };
  model: string;
  /** The tools that fill contacts and can act, once the workspace's "AI autofill" is on. */
  autofillTools: string[];
  /** What a tool that is on still needs: with no field or tag picked it changes nothing. */
  autofillMissing: ('fields' | 'tags')[];
  updatedAt: string;
}

export interface AiAgentDetail {
  id: string;
  workspaceId: string;
  name: string;
  connectionId: string;
  model: string;
  instructions: string;
  temperature: number | null;
  maxTokens: number;
  /** 18-ai-tools: ticked tools, CRM fields and tags, ticked skills (workspace or global). */
  /** Tools forced on and off; one in neither follows the installation's default (AD-120). */
  tools: string[];
  toolsOff: string[];
  crm: AgentCrm;
  skillIds: string[];
  /** 35-mcp-servers criterion 12: ticked MCP tools, each available or why not. */
  mcpTools: McpPickView[];
  /** 76-ai-vision criterion 1: the photos customers send go to the connection's provider. */
  readImages: boolean;
  /** 114-check-before-answer criterion 9: risky answers are read again before they leave. */
  checkReplies: boolean;
  updatedAt: string;
}

async function fullDetail(tx: Tx, r: typeof aiAgents.$inferSelect): Promise<AiAgentDetail> {
  const picks = await agentMcpPicks(tx, r.id);
  return {
    ...detailOf(r, await agentSkillIds(tx, r.id)),
    mcpTools: await agentMcpView(tx, r, picks),
  };
}

const detailOf = (
  r: typeof aiAgents.$inferSelect,
  skillIds: string[],
): Omit<AiAgentDetail, 'mcpTools'> => ({
  id: r.id,
  workspaceId: r.workspaceId,
  name: r.name,
  connectionId: r.connectionId,
  model: r.model,
  instructions: r.instructions,
  temperature: r.temperature === null ? null : Number(r.temperature),
  maxTokens: r.maxTokens,
  tools: r.tools,
  toolsOff: forcedOff(r),
  crm: agentCrmOf(r.crm),
  skillIds,
  readImages: r.readImages,
  checkReplies: r.checkReplies,
  updatedAt: r.updatedAt.toISOString(),
});

/** Which tools of an agent fill contacts, and what the others that are on still need. */
function autofillOf(
  agent: typeof aiAgents.$inferSelect,
  byDefault: ReadonlySet<string>,
): Pick<AiAgentItem, 'autofillTools' | 'autofillMissing'> {
  const crm = agentCrmOf(agent.crm);
  const on = resolveTools({ tools: agent.tools, toolsOff: forcedOff(agent) }, byDefault).filter(
    (t) => AUTOFILL_TOOLS.some((f) => f === t),
  );
  const lacks = (t: string) => {
    if (t === 'save_field') return crm.fields.length === 0 ? 'fields' : null;
    // a suggested tag is a new one: it needs none picked
    return t !== 'suggest_tag' && crm.tags.length === 0 ? 'tags' : null;
  };
  return {
    autofillTools: on.filter((t) => !lacks(t)),
    autofillMissing: [...new Set(on.flatMap((t) => lacks(t) ?? []))],
  };
}

export async function listAiAgents(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
): Promise<AiAgentItem[]> {
  requireAdminOf(a, workspaceId);
  const rows = await tx
    .select({ agent: aiAgents, connectionName: aiConnections.name })
    .from(aiAgents)
    .innerJoin(aiConnections, eq(aiConnections.id, aiAgents.connectionId))
    .where(eq(aiAgents.workspaceId, workspaceId))
    .orderBy(asc(aiAgents.name), asc(aiAgents.id));
  const byDefault = globalTools(await readAiSettings(tx));
  return rows.map(({ agent, connectionName }) => ({
    id: agent.id,
    workspaceId: agent.workspaceId,
    name: agent.name,
    connection: { id: agent.connectionId, name: connectionName },
    model: agent.model,
    ...autofillOf(agent, byDefault),
    updatedAt: agent.updatedAt.toISOString(),
  }));
}

async function lockWorkspaceAgents(tx: Tx, workspaceId: string) {
  const [co] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    // NO KEY: enough to count and create one at a time, and foreign key checks do not wait for it
    .for('no key update');
  if (!co) throw new InboxError(404, 'not_found');
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiAgents)
    .where(eq(aiAgents.workspaceId, workspaceId));
  if (Number(n) >= AI_AGENT_LIMIT) throw new InboxError(409, 'limit_reached');
  return co;
}

async function agentNameTaken(tx: Tx, workspaceId: string, name: string, except?: string) {
  const rows = await tx
    .select({ id: aiAgents.id })
    .from(aiAgents)
    .where(and(eq(aiAgents.workspaceId, workspaceId), eq(aiAgents.name, name)));
  return rows.some((r) => r.id !== except);
}

export async function createAiAgent(
  tx: Tx,
  a: AiActor,
  /** `id`: drawn beforehand by the bot builder, so a flow can name the agent (50-bot-builder). */
  input: { workspaceId: string; name: string; id?: string },
): Promise<{ id: string }> {
  requireAdminOf(a, input.workspaceId);
  const name = cleanName(input.name);
  const co = await lockWorkspaceAgents(tx, input.workspaceId);
  const [first] = await allowedConnections(tx, [co.id]);
  const conn = first && (await holdConnection(tx, co.id, first.id));
  if (!conn) throw new InboxError(409, 'no_connection');
  if (await agentNameTaken(tx, co.id, name)) throw new InboxError(409, 'name_taken');
  const [row] = await tx
    .insert(aiAgents)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: co.id,
      name,
      connectionId: conn.id,
      model: conn.defaultModel ?? '',
      maxTokens: DEFAULT_MAX_TOKENS,
    })
    .returning({ id: aiAgents.id });
  if (!row) throw new Error('agent not stored');
  await audit(tx, a, {
    workspaceId: co.id,
    action: 'ai_agent.create',
    targetType: 'ai_agent',
    targetId: row.id,
    detail: { name },
  });
  return row;
}

async function agentRow(tx: Tx, a: AiActor, id: string, lock = false) {
  const q = tx.select().from(aiAgents).where(eq(aiAgents.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.workspaceId);
  return row;
}

export async function getAiAgent(tx: Tx, a: AiActor, id: string): Promise<AiAgentDetail> {
  const row = await agentRow(tx, a, id);
  return fullDetail(tx, row);
}

export interface AiAgentDraft {
  connectionId: string;
  model: string;
  instructions: string;
  temperature: number | null;
  maxTokens: number;
}

/** Validates an agent's settings (criterion 18); shared by save and "Test". */
export async function checkAgentDraft(
  tx: Tx,
  workspaceId: string,
  draft: AiAgentDraft,
): Promise<AiAgentDraft> {
  if (!(await holdConnection(tx, workspaceId, draft.connectionId)))
    throw new InboxError(400, 'invalid_connection');
  const model = cleanModel(draft.model, true) as string;
  if (draft.instructions.length > INSTRUCTIONS_MAX)
    throw new InboxError(400, 'invalid_instructions');
  const t = draft.temperature;
  if (
    t !== null &&
    (!Number.isFinite(t) || t < 0 || t > 2 || Math.abs(Math.round(t * 100) - t * 100) > 1e-6)
  ) {
    throw new InboxError(400, 'invalid_temperature');
  }
  if (
    !Number.isInteger(draft.maxTokens) ||
    draft.maxTokens < 1 ||
    draft.maxTokens > MAX_TOKENS_MAX
  ) {
    throw new InboxError(400, 'invalid_max_tokens');
  }
  return { ...draft, model };
}

export interface AiAgentPatch {
  name?: string;
  connectionId?: string;
  model?: string;
  instructions?: string;
  temperature?: number | null;
  maxTokens?: number;
  tools?: string[];
  toolsOff?: string[];
  crm?: AgentCrmIn;
  skillIds?: string[];
  mcpTools?: McpPick[];
  readImages?: boolean;
  checkReplies?: boolean;
}

export async function updateAiAgent(
  tx: Tx,
  a: AiActor,
  id: string,
  patch: AiAgentPatch,
): Promise<AiAgentDetail> {
  const row = await agentRow(tx, a, id, true);
  const name = patch.name !== undefined ? cleanName(patch.name) : row.name;
  if (name !== row.name && (await agentNameTaken(tx, row.workspaceId, name, id))) {
    throw new InboxError(409, 'name_taken');
  }
  const draft = await checkAgentDraft(tx, row.workspaceId, {
    connectionId: patch.connectionId ?? row.connectionId,
    model: patch.model ?? row.model,
    instructions: patch.instructions ?? row.instructions,
    temperature:
      patch.temperature !== undefined
        ? patch.temperature
        : row.temperature === null
          ? null
          : Number(row.temperature),
    maxTokens: patch.maxTokens ?? row.maxTokens,
  });
  const fields = Object.keys(patch).filter(
    (k) => (patch as Record<string, unknown>)[k] !== undefined,
  );
  const toolsIn = {
    // a request with one of the lists takes its tools out of the other (a panel from before AD-120)
    tools: patch.tools ?? row.tools.filter((t) => !patch.toolsOff?.includes(t)),
    toolsOff: patch.toolsOff ?? forcedOff(row).filter((t) => !patch.tools?.includes(t)),
    // picks that still exist; a request may only add ones that do (review 1)
    crm: await livePicks(
      tx,
      row.workspaceId,
      // a panel from before the deal's data does not send them: they stay (87-bot-deal-fields 9)
      patch.crm
        ? agentCrmOf({ ...patch.crm, dealFields: patch.crm.dealFields ?? row.crm?.dealFields })
        : agentCrmOf(row.crm),
      agentCrmOf(row.crm),
    ),
    skillIds: patch.skillIds ?? (await agentSkillIds(tx, id)),
  };
  const skills = await checkAgentTools(tx, row.workspaceId, toolsIn);
  if (patch.skillIds !== undefined) await setAgentSkills(tx, row, skills);
  if (patch.mcpTools !== undefined) {
    const mcp = await checkAgentMcp(tx, row, patch.mcpTools, await agentMcpPicks(tx, id));
    await setAgentMcp(tx, row, mcp);
  }
  const [updated] = await tx
    .update(aiAgents)
    .set({
      name,
      ...draft,
      tools: toolsIn.tools,
      toolsOff: toolsIn.toolsOff,
      crm: toolsIn.crm,
      readImages: patch.readImages ?? row.readImages,
      checkReplies: patch.checkReplies ?? row.checkReplies,
      updatedAt: new Date(),
    })
    .where(eq(aiAgents.id, id))
    .returning();
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'ai_agent.update',
    targetType: 'ai_agent',
    targetId: id,
    detail: { name, fields },
  });
  return fullDetail(tx, updated ?? row);
}

export async function duplicateAiAgent(tx: Tx, a: AiActor, id: string): Promise<{ id: string }> {
  const src = await agentRow(tx, a, id);
  const co = await lockWorkspaceAgents(tx, src.workspaceId);
  const taken = new Set(
    (
      await tx.select({ name: aiAgents.name }).from(aiAgents).where(eq(aiAgents.workspaceId, co.id))
    ).map((r) => r.name),
  );
  let name = '';
  for (let i = 1; i < 1000 && !name; i++) {
    const suffix = i === 1 ? ' (cópia)' : ` (cópia ${i})`;
    const candidate = `${src.name.slice(0, AI_NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) name = candidate;
  }
  const [row] = await tx
    .insert(aiAgents)
    .values({
      workspaceId: src.workspaceId,
      name,
      connectionId: src.connectionId,
      model: src.model,
      instructions: src.instructions,
      temperature: src.temperature,
      maxTokens: src.maxTokens,
      tools: src.tools,
      toolsOff: src.toolsOff,
      crm: src.crm,
      readImages: src.readImages,
      checkReplies: src.checkReplies,
    })
    .returning({ id: aiAgents.id });
  if (!row) throw new Error('agent not stored');
  const links = await tx
    .select({ skillId: aiAgentSkills.skillId, globalSkillId: aiAgentSkills.globalSkillId })
    .from(aiAgentSkills)
    .where(eq(aiAgentSkills.agentId, src.id));
  await setAgentSkills(
    tx,
    { ...src, id: row.id },
    {
      workspace: links.flatMap((l) => (l.skillId ? [l.skillId] : [])),
      global: links.flatMap((l) => (l.globalSkillId ? [l.globalSkillId] : [])),
    },
  );
  // 35-mcp-servers criterion 21: the copy keeps the MCP picks
  await setAgentMcp(tx, { ...src, id: row.id }, await agentMcpPicks(tx, src.id));
  await audit(tx, a, {
    workspaceId: src.workspaceId,
    action: 'ai_agent.create',
    targetType: 'ai_agent',
    targetId: row.id,
    detail: { name, duplicateOf: src.id },
  });
  return row;
}

export async function deleteAiAgent(tx: Tx, a: AiActor, id: string): Promise<void> {
  const row = await agentRow(tx, a, id, true);
  // a flow step that names it would break silently (16-ai-step criterion 31)
  const flows = await flowsUsingAiAgent(tx, row.workspaceId, id);
  if (flows > 0) throw new InboxError(409, 'agent_in_use', { flows });
  await tx.delete(aiAgents).where(eq(aiAgents.id, id));
  await audit(tx, a, {
    workspaceId: row.workspaceId,
    action: 'ai_agent.delete',
    targetType: 'ai_agent',
    targetId: id,
    detail: { name: row.name },
  });
}

// ------------------------------------------------------------------ "Test" input (criterion 23)

export interface TestMessage {
  role: 'user' | 'assistant';
  content: string;
}

export function checkTranscript(messages: TestMessage[]): void {
  if (
    messages.length < 1 ||
    messages.length > TRANSCRIPT_MAX ||
    messages.some((m) => !m.content.trim() || m.content.length > MESSAGE_MAX) ||
    messages.at(-1)?.role !== 'user'
  ) {
    throw new InboxError(400, 'invalid_messages');
  }
}

// ------------------------------------------------------------------ auto-fill switch (34-ai-extra-tools criterion 9)

export interface AiAutofill {
  workspaceId: string;
  enabled: boolean;
}

/** The workspace's "AI autofill" (admins of the workspace and masters). */
export async function getAiAutofill(tx: Tx, a: AiActor, workspaceId: string): Promise<AiAutofill> {
  requireAdminOf(a, workspaceId);
  const [co] = await tx
    .select({ id: workspaces.id, enabled: workspaces.aiAutofill })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!co) throw new InboxError(404, 'not_found');
  return { workspaceId: co.id, enabled: co.enabled };
}

/** Saves the switch; a real change writes one `workspace.ai_autofill` audit row. */
export async function putAiAutofill(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
  enabled: boolean,
): Promise<AiAutofill> {
  requireAdminOf(a, workspaceId);
  const [co] = await tx
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('update');
  if (!co) throw new InboxError(404, 'not_found');
  if (co.aiAutofill !== enabled) {
    await tx
      .update(workspaces)
      .set({ aiAutofill: enabled, updatedAt: new Date() })
      .where(eq(workspaces.id, workspaceId));
    await audit(tx, a, {
      workspaceId: co.id,
      action: 'workspace.ai_autofill',
      targetType: 'workspace',
      targetId: co.id,
      detail: { from: co.aiAutofill, to: enabled },
    });
  }
  return { workspaceId: co.id, enabled };
}
