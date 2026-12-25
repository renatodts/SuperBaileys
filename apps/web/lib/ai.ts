// AI connections and AI agents (13-ai-agents): shapes of the api and the texts of its codes.

import { numberText } from './dates';
import type { Translate } from './i18n';
import { numberToSend, wholeNumber } from './i18n/numbers';
import { joinNames } from './join-names';
import type { McpPickView } from './mcp';
import { sameModel } from './models';
import { providerName, simulatedResult, toolName } from './server-text';

export interface Preset {
  id: string;
  label: string;
  baseUrl: string;
  baseUrlHint?: string;
}

export type KeyState = 'ok' | 'none' | 'unreadable';

export interface Connection {
  id: string;
  name: string;
  preset: string;
  baseUrl: string;
  keyState: KeyState;
  keyHint: string | null;
  defaultModel: string | null;
  monthlyTokensPerWorkspace: number;
  /** 27-audio-transcription criterion 25 */
  monthlyAudioMinutesPerWorkspace: number;
  /** 76-ai-vision: models that accept images, marked by a master and declared by the provider. */
  imageModels: string[];
  knownImageModels: string[];
  /** In active workspaces alone, like the transcriptions. */
  agents: number;
  transcriptions: number;
  searches: number;
  workspaceIds: string[];
  updatedAt: string;
  keyDropped?: boolean;
}

/** A connection of the platform that a workspace may use: its key and limits are not the workspace's. */
export type SharedConnection = Pick<
  Connection,
  'id' | 'name' | 'preset' | 'agents' | 'transcriptions' | 'searches'
>;

/** `GET /workspaces/:id/ai-connections` (AD-151). */
export interface WorkspaceConnections {
  connections: Connection[];
  shared: SharedConnection[];
  usage: { month: string; rows: UsageRow[] };
}

/** Where the connections of an owner are in the api: of a workspace, or of the platform (null). */
export const connectionsPath = (workspaceId: string | null) =>
  workspaceId ? `/workspaces/${workspaceId}/ai-connections` : '/admin/ai/connections';

/**
 * The address a provider starts with. A workspace reaches only public ones, so a server of one's own
 * does not come filled in for it (131 criterion 16).
 */
export const presetAddress = (preset: Preset | undefined, ofWorkspace: boolean): string =>
  !preset || (ofWorkspace && preset.baseUrl.startsWith('http:')) ? '' : preset.baseUrl;

/** Whether a provider has an address of each one's own, which nobody can fill in for them. */
export const ownAddress = (preset: string) =>
  ['cloudflare', 'custom', 'litellm', 'ollama'].includes(preset);

/** An active workspace of the platform, which may be given a connection. */
export interface ConnectionWorkspace {
  id: string;
  name: string;
}

/** Whether a workspace that works may use it; in Personal, the one there is (`only`). */
export const connectionActive = (
  c: Pick<Connection, 'workspaceIds'>,
  workspaces: ConnectionWorkspace[],
  personal: boolean,
): boolean =>
  // Personal with its workspace archived: there is nowhere to activate it, so it stays editable
  (personal && workspaces.length === 0) || workspaces.some((w) => c.workspaceIds.includes(w.id));

/** What is wrong with the key, if anything: a server of one's own may have none. */
export function keyProblem(
  tr: Translate,
  c: Pick<Connection, 'preset' | 'keyState'>,
): string | null {
  if (c.keyState === 'unreadable') return tr('connections.unreadableKeyEnterItAgain');
  return c.keyState === 'none' && !['litellm', 'ollama', 'custom'].includes(c.preset)
    ? tr('connections.noKey')
    : null;
}

/** Who uses a connection, in one line. */
export function connectionUse(
  tr: Translate,
  c: Pick<Connection, 'agents' | 'transcriptions' | 'searches'>,
): string {
  const { agents, transcriptions, searches } = c;
  if (searches > 0) {
    return agents > 0 || transcriptions > 0
      ? tr('connections.useAndSearch', { use: connectionUse(tr, { ...c, searches: 0 }) })
      : tr('connections.usedBySearch');
  }
  if (agents > 0)
    return tr(
      transcriptions > 0 ? 'connections.usedByAgentsAndAudio' : 'connections.usedByAgents',
      { agents },
    );
  return tr(transcriptions > 0 ? 'connections.usedByAudio' : 'connections.notUsedYet');
}

/** The name of a connection's provider; the id itself until the list of providers is read. */
export const providerOf = (tr: Translate, presets: Preset[], preset: string): string =>
  providerName(tr, presets.find((p) => p.id === preset) ?? { id: preset, label: preset });

/** What a provider is for, for who has not activated it yet. */
export function providerLine(tr: Translate, preset: string): string {
  switch (preset) {
    case 'openai':
      return tr('connections.aboutOpenai');
    case 'anthropic':
      return tr('connections.aboutAnthropic');
    case 'gemini':
      return tr('connections.aboutGemini');
    case 'openrouter':
      return tr('connections.aboutOpenrouter');
    case 'groq':
      return tr('connections.aboutGroq');
    case 'mistral':
      return tr('connections.aboutMistral');
    case 'cloudflare':
      return tr('connections.aboutCloudflare');
    case 'litellm':
      return tr('connections.aboutLitellm');
    case 'ollama':
      return tr('connections.aboutOllama');
    default:
      return tr('connections.aboutCustom');
  }
}

export interface ConnectionChoice {
  id: string;
  name: string;
  preset: string;
  imageModels: string[];
  knownImageModels: string[];
  /** The workspace's, not one the platform shares with it. */
  own: boolean;
  /** Suggested for the knowledge base search; null when its provider has none (AD-152). */
  embeddingModel?: string | null;
}

/** Whether photos reach this model (76-ai-vision criterion 3); `said` is a newer provider's answer. */
export const seesImages = (
  model: string,
  c: Pick<ConnectionChoice, 'imageModels' | 'knownImageModels'>,
  said: string[] | null,
): boolean => [...c.imageModels, ...(said ?? c.knownImageModels)].some((m) => sameModel(m, model));

export interface UsageRow {
  workspaceId: string;
  workspaceName: string;
  connectionId: string | null;
  connectionName: string | null;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  /** Of the knowledge base search, with the same limit apart (AD-152). */
  embedTokens: number;
  budget: number | null;
  /** 27-audio-transcription criterion 25 */
  audioSeconds: number;
  audioLimitMinutes: number | null;
}

/** Whether a connection stopped for the month: a limit of its tokens or of its audio was reached. */
export const limitReached = (rows: UsageRow[], connectionId: string): boolean =>
  rows.some(
    (r) =>
      r.connectionId === connectionId &&
      ((r.budget !== null && r.promptTokens + r.completionTokens >= Math.max(1, r.budget)) ||
        (r.audioLimitMinutes !== null && r.audioSeconds >= Math.max(1, r.audioLimitMinutes * 60))),
  );

/** The use to show: in Personal, of its one workspace, never of archived ones, which it can't name. */
export const usageShown = (rows: UsageRow[], several: boolean, only: string | undefined) =>
  several ? rows : rows.filter((r) => r.workspaceId === only);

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
  /** 18-ai-tools: ticked tools, the CRM fields and tags they may use, ticked skills. */
  /** Forced on, forced off; a tool in neither follows the global default (AD-120). */
  tools: string[];
  toolsOff: string[];
  crm: { fields: string[]; tags: string[]; dealFields: string[] };
  skillIds: string[];
  /** 35-mcp-servers: ticked MCP tools, each available or why not. */
  mcpTools: McpPickView[];
  /** 76-ai-vision criterion 1 */
  readImages: boolean;
  checkReplies: boolean;
  updatedAt: string;
}

/** `GET /ai-tools` (18-ai-tools criterion 1). */
export interface ToolItem {
  id: string;
  label: string;
  about: string;
  group: 'crm' | 'default';
  available: boolean;
  /** The global default, which the agent follows until it says otherwise. */
  globalOn: boolean;
  reason?: string;
  reasonCode?: string;
  /** Hidden by the workspace (35-mcp-servers criterion 25). */
  hidden?: boolean;
}

export interface ToolForce {
  tools: string[];
  toolsOff: string[];
}

/** What a tool of the agent is now, and if that comes from the global default (AD-120). */
export function toolState(c: ToolForce, t: Pick<ToolItem, 'id' | 'globalOn'>) {
  const on = c.tools.includes(t.id);
  const follows = !on && !c.toolsOff.includes(t.id);
  return { on: follows ? t.globalOn : on, follows };
}

/** Forces a tool on or off in the agent; `null` gives it back to the global default. */
export function forceTool(c: ToolForce, id: string, on: boolean | null): ToolForce {
  const tools = c.tools.filter((x) => x !== id);
  const toolsOff = c.toolsOff.filter((x) => x !== id);
  if (on === null) return { tools, toolsOff };
  return on ? { tools: [...tools, id], toolsOff } : { tools, toolsOff: [...toolsOff, id] };
}

/** One tool call of a test turn (criterion 12). */
export interface ToolLine {
  name: string;
  label: string;
  ok: boolean;
  simulated: boolean;
  /** What a simulated tool was asked. */
  args?: Record<string, string>;
  result: string;
  /** More of what it returned, for the trace of a flow's test. */
  detail?: string;
}

/** The tester's line for a tool call: "Calculator: 104.7", marked when simulated (12, 19). */
export const toolLineText = (tr: Translate, t: ToolLine) =>
  `${toolName(tr, { id: t.name, label: t.label })}${t.simulated ? tr('ai.simulated') : ''}: ${t.simulated ? simulatedResult(tr, t) : t.result}`;

/** The photo of a product that a test turn would send (130-send-product-photo criterion 9). */
export const toolPhoto = (t: ToolLine): { photo?: string } =>
  t.name === 'send_product_photo' && t.simulated && t.args?.photo ? { photo: t.args.photo } : {};

/** What the workspace's "AI autofill" switches off for every agent (34-ai-extra-tools criterion 7). */
export const AUTOFILL_TOOL_IDS = ['save_field', 'add_tag', 'remove_tag', 'suggest_tag'];

export const CRM_TOOL_IDS = [
  'read_contact',
  'save_field',
  'add_tag',
  'remove_tag',
  'create_deal',
  'move_deal',
  'internal_note',
  'suggest_tag',
];

export interface AiFailure {
  ok: false;
  code: string;
  status?: number;
  message?: string;
  tools?: ToolLine[];
}

export type TestResult =
  { ok: true; via: 'models' | 'chat'; count: number; models: string[] } | AiFailure;

/** What the check of an answer did before it left (114-check-before-answer criterion 10). */
export interface ReplyCheck {
  status: 'ok' | 'fixed' | 'kept' | 'handed_off' | 'skipped';
  problems: string[];
  /** The answer before the correction. */
  first?: string;
  reason?: 'limit' | 'failed';
}

export type ChatResult =
  | {
      ok: true;
      reply: string;
      finishReason: string | null;
      promptTokens: number;
      completionTokens: number;
      durationMs: number;
      tools?: ToolLine[];
      check?: ReplyCheck;
    }
  | AiFailure;

export const lgpdNotice = (tr: Translate) => tr('ai.conversationsSentToThisAgentAre');

/** The text of an AI call's failure (criteria 12-14). */
export function aiFailureText(
  tr: Translate,
  f: AiFailure,
  /** Who reads it can change `AI_PRIVATE_HOSTS`. */
  ofPlatform = false,
): string {
  switch (f.code) {
    case 'ai_auth':
      return tr('ai.theProviderRefusedTheKey');
    case 'ai_model_not_found':
      return tr('ai.modelNotFoundInThisConnection');
    case 'ai_rate_limited':
      return tr('ai.theProviderRefusedBecauseOfA');
    case 'ai_quota_exhausted':
      return tr('ai.theProvidersFreeQuotaIsUsed');
    case 'ai_timeout':
      return tr('ai.theProviderDidntAnswerWithin60');
    case 'ai_unreachable':
      return tr('ai.couldntConnectToTheProvider');
    case 'blocked_url':
      return tr(ofPlatform ? 'ai.thisAddressPointsToAnInternal' : 'ai.addressNotReached');
    case 'ai_key_unreadable':
      return tr('ai.thisConnectionsKeyCantBeRead');
    case 'ai_models_unavailable':
      return tr('ai.thisProviderDoesntListModelsEnter');
    case 'ai_bad_response':
      return tr('ai.theProviderAnsweredInAnUnexpected');
    default:
      return tr('ai.theProviderRefusedTheRequestStatus', {
        status: f.status ?? '?',
        message: f.message ? ` ${f.message}` : '',
      });
  }
}

/** Names first, then "and N more" for the rest (46-aiconn-delete criterion 9). */
function listed(tr: Translate, names: string[], total: number): string {
  const rest = total - names.length;
  return rest > 0
    ? tr('ai.namesAndRestMore', { names: names.join(', '), rest })
    : joinNames(tr, names);
}

/** What still holds a connection (46-aiconn-delete criteria 2-5, 9): kept from being deleted, or taken from a workspace. */
export function inUseText(
  tr: Translate,
  body: Record<string, unknown>,
  taking: 'all' | 'workspace' = 'all',
  /** In Personal no workspace is named, except an archived one, which nothing else shows. */
  personal = false,
): string {
  const archived = Array.isArray(body.archived) ? body.archived.map(String) : [];
  const named = (workspace: string) => !personal || archived.includes(workspace);
  const agents = Number(body.agents ?? 0);
  const transcriptions = Number(body.transcriptions ?? 0);
  const agentNames = Array.isArray(body.agentNames)
    ? (body.agentNames as { name?: unknown; workspace?: unknown }[]).map((x) => {
        const workspace = String(x.workspace ?? '');
        return `${String(x.name ?? '')}${named(workspace) ? ` (${workspace})` : ''}`;
      })
    : [];
  const workspaces = Array.isArray(body.workspaces) ? body.workspaces.map(String) : [];
  const parts: string[] = [];
  if (agents > 0) {
    parts.push(
      agentNames.length > 0
        ? `${agents === 1 ? tr('ai.byTheAgent') : tr('ai.byTheAgents')} ${listed(tr, agentNames, agents)}`
        : tr('ai.byAgentsAgent', { agents }),
    );
  }
  if (transcriptions > 0) {
    parts.push(
      !workspaces.every(named)
        ? tr('ai.byTheAudioTranscription')
        : workspaces.length > 0
          ? tr('ai.byTheAudioTranscriptionOfListed', {
              listed: listed(tr, workspaces, transcriptions),
            })
          : tr('ai.byTheAudioTranscriptionOfTranscriptions', { transcriptions }),
    );
  }
  const searches = Array.isArray(body.searchWorkspaces) ? body.searchWorkspaces.map(String) : [];
  if (searches.length > 0) {
    parts.push(
      searches.every(named)
        ? tr('ai.byTheKnowledgeSearchOf', {
            listed: listed(tr, searches, Number(body.searches ?? searches.length)),
          })
        : tr('ai.byTheKnowledgeSearch'),
    );
  }
  if (parts.length === 0) return tr('ai.thisConnectionIsStillInUse');
  const second = parts.length > 1 ? parts.at(-1) : undefined;
  const first = (second === undefined ? parts : parts.slice(0, -1)).join(', ');
  // after an "and N more" a second "and" would run on: a semicolon separates the two holders
  const join =
    agents > agentNames.length && agentNames.length > 0
      ? 'ai.firstApartFromSecond'
      : 'ai.firstAndSecond';
  const held = second === undefined ? first : tr(join, { first, second });
  const text =
    taking === 'all'
      ? tr('ai.inUsePartsChangeTheConnection', { parts: held })
      : tr(personal ? 'ai.inUsePartsChooseAnotherFirst' : 'ai.inUsePartsChooseAnother', {
          parts: held,
        });
  return archived.length === 0
    ? text
    : `${text} ${tr(personal ? 'ai.unarchiveInWorkspacesMode' : 'ai.unarchiveFirst', { names: joinNames(tr, archived), n: archived.length })}`;
}

/** The text of an api error code on these screens. */
export function aiErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
  /** `own`: a connection of a workspace, which reaches only public addresses. */
  kind: 'connection' | 'own' | 'agent' = 'agent',
): string {
  switch (code) {
    case 'invalid_name':
      return tr('ai.enterANameOf1To');
    case 'invalid_url':
      return tr(kind === 'own' ? 'ai.useAPublicHttpsAddress' : 'ai.useAValidHttpsAddress');
    case 'cloudflare_account_url':
      return tr('ai.useHttpsApiCloudflareComClient');
    case 'blocked_url':
      return tr(kind === 'own' ? 'ai.useAPublicHttpsAddress' : 'ai.thisAddressPointsToAnInternal');
    case 'invalid_key':
      return tr('ai.theKeyHasSpacesOrIs');
    case 'invalid_budget':
      return tr('ai.theMonthlyLimitGoesFrom0');
    case 'invalid_audio_minutes':
      return tr('ai.theAudioLimitGoesFrom0');
    case 'invalid_image_models':
      return tr('ai.markUpTo50ModelsThatAccept');
    case 'invalid_model':
      return tr('ai.enterTheModelUpTo200');
    case 'invalid_instructions':
      return tr('ai.theInstructionsCanHaveUpTo');
    case 'invalid_temperature':
      return tr('ai.theTemperatureGoesFrom0To');
    case 'invalid_max_tokens':
      return tr('ai.theMaximumNumberOfTokensGoes');
    case 'invalid_connection':
      return tr('ai.chooseOneOfTheConnections');
    case 'invalid_tools':
      return tr('ai.oneOfTheToolsDoesntExist');
    case 'invalid_crm':
      return tr('ai.aChosenFieldOrTagNo');
    case 'invalid_skills':
      return tr('ai.chooseUpTo20SkillsThat');
    case 'invalid_run_mode':
      return tr('ai.chooseWhenEachMcpToolRuns');
    case 'invalid_mcp_tools':
      return tr('ai.chooseUpTo30McpTools');
    case 'name_taken':
      return kind === 'agent'
        ? tr('ai.anAgentWithThisNameAlready')
        : tr('ai.aConnectionWithThisNameAlready');
    case 'agent_in_use':
      return tr('ai.usedInFlowsFlowSRemove', { flows: String(body.flows ?? '') });
    case 'empty_answer':
      return tr('ai.theModelDidntAnswerWithText');
    case 'connection_in_use':
      return inUseText(tr, body);
    case 'no_connection':
      return tr('ai.noAiConnectionYet');
    case 'limit_reached':
      return kind === 'agent'
        ? tr('ai.limitOf50AiAgentsPer')
        : tr('ai.limitOfMaxConnections', { max: Number(body.max ?? 100) });
    case 'test_rate_limited':
      return tr('ai.tooManyTestsInARow');
    case 'models_rate_limited':
      return tr('ai.tooManyModelRequestsWaitA');
    case 'test_busy':
      return tr('ai.waitForThePreviousTestTo');
    case 'budget_exhausted':
      return tr('ai.thisWorkspaceHasReachedTheMonthly');
    case 'invalid_messages':
      return tr('ai.theTestConversationIsOverThe');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('ai.notFound');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

export const formatTokens = (tr: Translate, n: number) => numberText(tr, n);

/** A typed number field: `null` when blank, `undefined` when it is not a number (review fix). */
function parseNumber(tr: Translate, raw: string): number | null | undefined {
  const t = raw.trim();
  if (!t) return null;
  if (!/^-?\d+([.,]\d+)?$/.test(t)) return undefined;
  const n = numberToSend(t, tr.locale);
  return n === null ? undefined : Number(n.replace(',', '.'));
}

/** "Temperature": blank is no temperature; anything else must be a number (criterion 18). */
export function parseTemperature(
  tr: Translate,
  raw: string,
): { ok: true; value: number | null } | { ok: false } {
  const n = parseNumber(tr, raw);
  return n === undefined ? { ok: false } : { ok: true, value: n };
}

/** "Maximum tokens": a whole number; blank or text is refused on screen (criterion 18). */
export function parseMaxTokens(tr: Translate, raw: string): number | undefined {
  return wholeNumber(raw.trim(), tr.locale);
}

/** "Monthly token limit per workspace": digits, with or without thousands dots (criterion 33). */
export function parseBudget(tr: Translate, raw: string): number | undefined {
  return wholeNumber(raw.replace(/\s/g, ''), tr.locale);
}

/**
 * The chips of a restricted pick list (48-screen-layout criterion 10): the stored ids in their
 * order with the choice's label; an id no choice has any more (a deleted field or tag) keeps a
 * chip labelled by the id, so saving the list never drops it silently.
 */
export function pickedChips(
  choices: readonly { id: string; label: string }[],
  ids: readonly string[],
): { id: string; label: string }[] {
  return ids.map((id) => choices.find((c) => c.id === id) ?? { id, label: id });
}

export type AgentTab = 'instructions' | 'tools' | 'advanced';

/** The tab of an AI agent's page with the field an error is about; null for one of no field. */
export function agentTabOf(code: string | undefined): AgentTab | null {
  switch (code) {
    case 'invalid_name':
    case 'name_taken':
    case 'invalid_connection':
    case 'invalid_model':
    case 'invalid_instructions':
      return 'instructions';
    case 'invalid_tools':
    case 'invalid_crm':
    case 'invalid_skills':
    case 'invalid_run_mode':
    case 'invalid_mcp_tools':
      return 'tools';
    case 'invalid_temperature':
    case 'invalid_max_tokens':
      return 'advanced';
    default:
      return null;
  }
}
