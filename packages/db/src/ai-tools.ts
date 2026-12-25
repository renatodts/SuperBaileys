import { normalizeBaseUrl } from '@superbaileys/ai/rules';
import {
  type AgentToolChoice,
  type AiToolSpec,
  AUTOFILL_TOOLS,
  CRM_TOOLS,
  type CrmTool,
  DEAL_TOOLS,
  DEFAULT_TOOLS,
  dealToolSpec,
  isCrmTool,
  isDefaultTool,
  KNOWLEDGE_TOOL,
  knowledgeToolSpec,
  PHOTO_TOOL,
  PRODUCTS_TOOL,
  photoToolSpec,
  resolveTools,
  SKILL_TOOL,
  SKILLS_PER_AGENT,
  skillToolSpec,
  TOOL_IDS,
  TOOLS,
  type ToolId,
  toolSpec,
  validTools,
} from '@superbaileys/bot-engine';
import { and, eq, inArray } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { AiActor } from './ai.js';
import { readHidden } from './ai-mcp.js';
import { dealDataSpec, picksOf, realPicks } from './bot-deal-data.js';
import type { Tx } from './client.js';
import { getCurrency } from './currency.js';
import { InboxError } from './inbox.js';
import { knowledgeTitles } from './knowledge.js';
import { workspaceFunnels } from './pipelines.js';
import {
  aiAgentSkills,
  aiGlobalSkills,
  aiSettings,
  aiSkills,
  customFields,
  tags,
  workspaces,
} from './schema.js';
import { storeIsOn } from './stores.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// Tools of AI agents (18-ai-tools, AD-038): the instance settings every runtime reads, the
// catalog with what is available, and the agent's tool, CRM and skill choices.

export interface AiSettingsRow {
  /** Default tools that are off by default. */
  disabledTools: string[];
  /** CRM tools that are on by default. */
  crmTools: string[];
  searchProvider: 'tavily' | 'searxng' | null;
  searchUrl: string | null;
  searchKey: Buffer | null;
  searchKeyHint: string | null;
  searchDailyPerWorkspace: number;
  searchMonthlyInstance: number;
}

const DEFAULT_SETTINGS: AiSettingsRow = {
  disabledTools: [],
  crmTools: [],
  searchProvider: null,
  searchUrl: null,
  searchKey: null,
  searchKeyHint: null,
  searchDailyPerWorkspace: 20,
  searchMonthlyInstance: 1000,
};

/** The instance's AI settings (row `id = 1`, created by migration 0021). */
export async function readAiSettings(tx: Tx): Promise<AiSettingsRow> {
  const [row] = await tx.select().from(aiSettings).where(eq(aiSettings.id, 1));
  if (!row) return DEFAULT_SETTINGS;
  return {
    disabledTools: row.disabledTools,
    crmTools: row.crmTools,
    searchProvider:
      row.searchProvider === 'tavily' || row.searchProvider === 'searxng'
        ? row.searchProvider
        : null,
    searchUrl: row.searchUrl,
    searchKey: row.searchKey,
    searchKeyHint: row.searchKeyHint,
    searchDailyPerWorkspace: row.searchDailyPerWorkspace,
    searchMonthlyInstance: row.searchMonthlyInstance,
  };
}

/** The tools an agent that does not say otherwise has on (AD-120). */
export const globalTools = (s: Pick<AiSettingsRow, 'disabledTools' | 'crmTools'>): Set<ToolId> =>
  new Set(
    TOOL_IDS.filter((id) =>
      isDefaultTool(id) ? !s.disabledTools.includes(id) : s.crmTools.includes(id),
    ),
  );

/** The tools an agent forces off: a version before AD-120 may have forced one on since, and that wins. */
export const forcedOff = (row: { tools: string[]; toolsOff: string[] }): string[] =>
  row.toolsOff.filter((t) => !row.tools.includes(t));

export type Unavailable = 'no_search_provider' | 'no_store' | 'hidden';

/** Why no agent of a workspace can use a tool right now, or null (criteria 1, 31). */
export function unavailableReason(
  id: ToolId,
  s: AiSettingsRow,
  storeOn: boolean,
): Unavailable | null {
  if (id === PRODUCTS_TOOL && !storeOn) return 'no_store';
  if (id === 'search_web') {
    if (!s.searchProvider) return 'no_search_provider';
    if (s.searchProvider === 'tavily' && !s.searchKey) return 'no_search_provider';
    if (s.searchProvider === 'searxng' && !s.searchUrl) return 'no_search_provider';
  }
  return null;
}

export const UNAVAILABLE_TEXT: Record<Unavailable, string> = {
  hidden: 'Escondida neste workspace',
  no_store: 'Ligue a loja virtual para usar esta ferramenta',
  no_search_provider: 'A busca na web precisa de um provedor configurado pelo administrador',
};

export interface HiddenToolItem {
  id: string;
  label: string;
  about: string;
  hidden: boolean;
  /** On for an agent that does not say otherwise. */
  globalOn: boolean;
  /** Why no agent can use it whatever the workspace picks (installation settings), if so. */
  reason?: string;
  /** The panel says it in the reader's language (65-i18n-web criterion 10). */
  reasonCode?: Unavailable;
}

/**
 * `GET /workspaces/:id/ai-hidden/tools`: the default tools with the workspace's hide flag, for
 * "Bots › AI agents › Default tools" (its admins).
 */
export async function getHiddenTools(
  tx: Tx,
  a: AiActor,
  workspaceId: string,
): Promise<HiddenToolItem[]> {
  const role = a.roleIn(workspaceId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
  const h = await readHidden(tx, workspaceId);
  const settings = await readAiSettings(tx);
  const on = globalTools(settings);
  const store = await storeIsOn(tx, workspaceId);
  return DEFAULT_TOOLS.map((id) => {
    const r = unavailableReason(id, settings, store);
    return {
      id,
      label: TOOLS[id].label,
      about: TOOLS[id].about,
      hidden: h.tool.has(id),
      globalOn: on.has(id),
      ...(r ? { reason: UNAVAILABLE_TEXT[r], reasonCode: r } : {}),
    };
  });
}

export interface ToolItem {
  id: ToolId;
  label: string;
  about: string;
  group: 'crm' | 'default';
  available: boolean;
  /** The installation's default, which an agent follows until it says otherwise (AD-120). */
  globalOn: boolean;
  reason?: string;
  reasonCode?: Unavailable;
  /** A default tool the workspace hid (35-mcp-servers criterion 27). */
  hidden?: boolean;
}

/**
 * `GET /ai-tools` (criterion 1): every tool, CRM first, with what is available; `hidden` = the
 * default tools the workspace hid (35-mcp-servers criteria 25, 27).
 */
export function toolCatalog(
  s: AiSettingsRow,
  hidden: ReadonlySet<string>,
  storeOn: boolean,
): ToolItem[] {
  const on = globalTools(s);
  return [...CRM_TOOLS, ...DEFAULT_TOOLS].map((id) => {
    const r = unavailableReason(id, s, storeOn) ?? (hidden.has(id) ? 'hidden' : null);
    return {
      id,
      label: TOOLS[id].label,
      about: TOOLS[id].about,
      group: TOOLS[id].group,
      available: r === null,
      globalOn: on.has(id),
      ...(r ? { reason: UNAVAILABLE_TEXT[r], reasonCode: r } : {}),
      ...(hidden.has(id) ? { hidden: true } : {}),
    };
  });
}

/** Of the tools an agent has on, those a turn offers (criteria 4, 7), without those the workspace hid. */
export function offeredTools(
  ticked: readonly string[],
  s: AiSettingsRow,
  hidden: ReadonlySet<string>,
  storeOn: boolean,
): ToolId[] {
  return TOOL_IDS.filter(
    (id) => ticked.includes(id) && unavailableReason(id, s, storeOn) === null && !hidden.has(id),
  );
}

export interface AgentCrm {
  fields: string[];
  tags: string[];
  /** `$owner`, `$closeOn` or a key of `deal_fields` (87-bot-deal-fields door 2). */
  dealFields: string[];
}
/** The stored or sent picks; those from before 87-bot-deal-fields have no `dealFields`. */
export type AgentCrmIn = Omit<AgentCrm, 'dealFields'> & { dealFields?: string[] | undefined };

export const agentCrmOf = (crm: Partial<AgentCrmIn> | null | undefined): AgentCrm => ({
  fields: crm?.fields ?? [],
  tags: crm?.tags ?? [],
  dealFields: crm?.dealFields ?? [],
});

export interface AgentToolsInput {
  tools: string[];
  toolsOff: string[];
  crm: AgentCrm;
  skillIds: string[];
}

/** The contact's name as a pseudo field in `crm.fields` (criterion 38). */
export const NAME_FIELD = 'nome';

/**
 * Checks an agent's tools, CRM choices and skills against its workspace (criteria 3, 13a, 23):
 * known tools, no repeats; field keys and tag ids of the workspace; at most 20 skills, each a
 * skill of the workspace or a global skill. Returns the skill ids split by source.
 */
export async function checkAgentTools(
  tx: Tx,
  workspaceId: string,
  input: AgentToolsInput,
): Promise<{ workspace: string[]; global: string[] }> {
  const said = [...input.tools, ...input.toolsOff];
  // no repeats: a tool is forced on, or off, or follows the default
  if (said.length > TOOL_IDS.length || !validTools(said)) {
    throw new InboxError(400, 'invalid_tools');
  }
  const fieldKeys = input.crm.fields;
  if (new Set(fieldKeys).size !== fieldKeys.length || fieldKeys.length > 200) {
    throw new InboxError(400, 'invalid_crm');
  }
  const realKeys = fieldKeys.filter((k) => k !== NAME_FIELD);
  if (realKeys.length > 0) {
    const rows = await tx
      .select({ key: customFields.key })
      .from(customFields)
      .where(and(eq(customFields.workspaceId, workspaceId), inArray(customFields.key, realKeys)));
    if (rows.length !== realKeys.length) throw new InboxError(400, 'invalid_crm');
  }
  const tagIds = input.crm.tags;
  if (new Set(tagIds).size !== tagIds.length || tagIds.length > 200) {
    throw new InboxError(400, 'invalid_crm');
  }
  if (tagIds.length > 0) {
    if (tagIds.some((t) => !/^[0-9a-f-]{36}$/i.test(t))) throw new InboxError(400, 'invalid_crm');
    const rows = await tx
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, tagIds)));
    if (rows.length !== tagIds.length) throw new InboxError(400, 'invalid_crm');
  }
  const picks = input.crm.dealFields;
  if (new Set(picks).size !== picks.length || picks.length > 200) {
    throw new InboxError(400, 'invalid_crm');
  }
  if ((await realPicks(tx, workspaceId, picks)).length !== picks.length) {
    throw new InboxError(400, 'invalid_crm');
  }
  const ids = input.skillIds;
  if (ids.length > SKILLS_PER_AGENT || new Set(ids).size !== ids.length) {
    throw new InboxError(400, 'invalid_skills');
  }
  if (ids.some((x) => !/^[0-9a-f-]{36}$/i.test(x))) throw new InboxError(400, 'invalid_skills');
  if (ids.length === 0) return { workspace: [], global: [] };
  const own = await tx
    .select({ id: aiSkills.id })
    .from(aiSkills)
    .where(and(eq(aiSkills.workspaceId, workspaceId), inArray(aiSkills.id, ids)));
  const ownIds = new Set(own.map((r) => r.id));
  const rest = ids.filter((x) => !ownIds.has(x));
  const glob =
    rest.length > 0
      ? await tx
          .select({ id: aiGlobalSkills.id })
          .from(aiGlobalSkills)
          .where(inArray(aiGlobalSkills.id, rest))
      : [];
  if (glob.length !== rest.length) throw new InboxError(400, 'invalid_skills');
  return { workspace: [...ownIds], global: glob.map((g) => g.id) };
}

/**
 * Drops from `wanted` the stored picks whose field or tag was deleted, so an agent stays savable
 * (criterion 13a, review 1); a pick the request adds is still checked by `checkAgentTools`.
 */
export async function livePicks(
  tx: Tx,
  workspaceId: string,
  wanted: AgentCrm,
  stored: AgentCrm,
): Promise<AgentCrm> {
  const keys = stored.fields.filter((k) => k !== NAME_FIELD);
  const liveKeys = new Set(
    keys.length > 0
      ? (
          await tx
            .select({ key: customFields.key })
            .from(customFields)
            .where(and(eq(customFields.workspaceId, workspaceId), inArray(customFields.key, keys)))
        ).map((r) => r.key)
      : [],
  );
  const tagIds = stored.tags.filter((t) => /^[0-9a-f-]{36}$/i.test(t));
  const liveTags = new Set(
    tagIds.length > 0
      ? (
          await tx
            .select({ id: tags.id })
            .from(tags)
            .where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, tagIds)))
        ).map((r) => r.id)
      : [],
  );
  const staleKeys = new Set(stored.fields.filter((k) => k !== NAME_FIELD && !liveKeys.has(k)));
  const staleTags = new Set(stored.tags.filter((t) => !liveTags.has(t)));
  const livePicked = await realPicks(tx, workspaceId, stored.dealFields);
  const stalePicks = new Set(stored.dealFields.filter((k) => !livePicked.includes(k)));
  return {
    fields: wanted.fields.filter((k) => !staleKeys.has(k)),
    tags: wanted.tags.filter((t) => !staleTags.has(t)),
    dealFields: wanted.dealFields.filter((k) => !stalePicks.has(k)),
  };
}

/** Replaces the agent's skill links (criterion 23). */
export async function setAgentSkills(
  tx: Tx,
  agent: { id: string; workspaceId: string },
  skills: { workspace: string[]; global: string[] },
): Promise<void> {
  await tx.delete(aiAgentSkills).where(eq(aiAgentSkills.agentId, agent.id));
  const rows = [
    ...skills.workspace.map((skillId) => ({ skillId, globalSkillId: null })),
    ...skills.global.map((globalSkillId) => ({ skillId: null, globalSkillId })),
  ].map((r) => ({ ...r, agentId: agent.id, workspaceId: agent.workspaceId }));
  if (rows.length > 0) await tx.insert(aiAgentSkills).values(rows);
}

/** The agent's ticked skill ids, workspace and global (no meaningful order). */
export async function agentSkillIds(tx: Tx, agentId: string): Promise<string[]> {
  const rows = await tx
    .select({ skillId: aiAgentSkills.skillId, globalSkillId: aiAgentSkills.globalSkillId })
    .from(aiAgentSkills)
    .where(eq(aiAgentSkills.agentId, agentId))
    .orderBy(aiAgentSkills.createdAt, aiAgentSkills.id);
  return rows.map((r) => (r.skillId ?? r.globalSkillId) as string);
}

export interface LoadedSkill {
  name: string;
  when: string;
  content: string;
  /** A global skill's id: a workspace may hide it (35-mcp-servers criterion 25). */
  globalId?: string;
}

/** The skills an AI turn may load (criterion 24): only those the agent ticked. */
export async function agentSkills(tx: Tx, agentId: string): Promise<LoadedSkill[]> {
  const own = await tx
    .select({ name: aiSkills.name, when: aiSkills.when, content: aiSkills.content })
    .from(aiAgentSkills)
    .innerJoin(aiSkills, eq(aiSkills.id, aiAgentSkills.skillId))
    .where(eq(aiAgentSkills.agentId, agentId));
  const glob = await tx
    .select({
      name: aiGlobalSkills.name,
      when: aiGlobalSkills.when,
      content: aiGlobalSkills.content,
      globalId: aiGlobalSkills.id,
    })
    .from(aiAgentSkills)
    .innerJoin(aiGlobalSkills, eq(aiGlobalSkills.id, aiAgentSkills.globalSkillId))
    .where(eq(aiAgentSkills.agentId, agentId));
  return [...own, ...glob].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/** The skills of the given ids, workspace or global (the agent "Test" draft, criterion 24). */
export async function skillsByIds(
  tx: Tx,
  workspaceId: string,
  ids: { workspace: string[]; global: string[] },
): Promise<LoadedSkill[]> {
  const own =
    ids.workspace.length > 0
      ? await tx
          .select({ name: aiSkills.name, when: aiSkills.when, content: aiSkills.content })
          .from(aiSkills)
          .where(and(eq(aiSkills.workspaceId, workspaceId), inArray(aiSkills.id, ids.workspace)))
      : [];
  const glob =
    ids.global.length > 0
      ? await tx
          .select({
            name: aiGlobalSkills.name,
            when: aiGlobalSkills.when,
            content: aiGlobalSkills.content,
            globalId: aiGlobalSkills.id,
          })
          .from(aiGlobalSkills)
          .where(inArray(aiGlobalSkills.id, ids.global))
      : [];
  return [...own, ...glob].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Offered tools (skill tool included), their specs and the workspace timezone of one turn. The
 * workspace's auto-fill switch applies to every caller, the contact's only when a real turn passes
 * it (34-ai-extra-tools criteria 7, 7a).
 */
export async function toolSetup(
  tx: Tx,
  workspaceId: string,
  choice: AgentToolChoice,
  ticks: LoadedSkill[],
  options: {
    contactAutofillOff?: boolean;
    dealFields?: readonly string[];
    /** A group turn never gets the CRM tools, whatever the default (25-group-bots criterion 26). */
    noCrm?: boolean;
  } = {},
) {
  const settings = await readAiSettings(tx);
  const [co] = await tx
    .select({
      timezone: workspaces.timezone,
      aiAutofill: workspaces.aiAutofill,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const hidden = co ? await readHidden(tx, workspaceId) : null;
  const autofill = (co?.aiAutofill ?? true) && !options.contactAutofillOff;
  const on = resolveTools(choice, globalTools(settings)).filter(
    (t) => !options.noCrm || !isCrmTool(t),
  );
  const offered: string[] = offeredTools(
    on,
    settings,
    hidden?.tool ?? new Set(),
    on.includes(PRODUCTS_TOOL) && (await storeIsOn(tx, workspaceId)),
  ).filter((t) => autofill || !AUTOFILL_TOOLS.includes(t as CrmTool));
  // the photo comes with the search (130-send-product-photo criterion 1)
  if (offered.includes(PRODUCTS_TOOL)) offered.push(PHOTO_TOOL);
  // 36-knowledge-base criterion 8: no document, no search tool in this turn
  const titles = offered.includes(KNOWLEDGE_TOOL) ? await knowledgeTitles(tx, workspaceId) : [];
  if (titles.length === 0) {
    const at = offered.indexOf(KNOWLEDGE_TOOL);
    if (at >= 0) offered.splice(at, 1);
  }
  // a global skill the workspace hid is not offered; its tick stays (35-mcp-servers criterion 25)
  const skills = ticks.filter((sk) => !sk.globalId || !hidden?.skill.has(sk.globalId));
  if (skills.length > 0) offered.push(SKILL_TOOL);
  const deals = offered.some((t) => DEAL_TOOLS.includes(t as ToolId));
  const funnels = deals ? await workspaceFunnels(tx, workspaceId) : [];
  const dealData = deals
    ? await dealDataSpec(tx, workspaceId, picksOf(options.dealFields ?? []))
    : undefined;
  const currency = await getCurrency(tx);
  const specs: AiToolSpec[] = offered.map((t) =>
    t === SKILL_TOOL
      ? skillToolSpec(skills.map((sk) => sk.name))
      : t === PHOTO_TOOL
        ? photoToolSpec()
        : t === KNOWLEDGE_TOOL
          ? knowledgeToolSpec(titles)
          : DEAL_TOOLS.includes(t as ToolId)
            ? dealToolSpec(t as ToolId, funnels, currency, dealData)
            : toolSpec(t as ToolId),
  );
  const timeZone = co?.timezone ?? 'America/Sao_Paulo';
  return { settings, offered, skills, specs, currency, timeZone };
}

// ------------------------------------------------------------------ Platform › AI (criteria 28-36, 42)

export const SETTINGS_CIPHER_INFO = 'ai_settings/v1';
export const SEARCH_KEY_AAD = 'ai_settings:search_key';
export const SEARCH_KEY_MAX = 500;
/** The hint shows 4 characters: a short key would be mostly visible (review 11). */
export const SEARCH_KEY_MIN = 16;
export const DAILY_SEARCHES_MAX = 10_000;
export const MONTHLY_SEARCHES_MAX = 1_000_000;

export type SearchConfig =
  { provider: 'tavily'; key: string } | { provider: 'searxng'; url: string };

/** The provider a search call may use, the key decrypted; null when none is usable. */
export function searchConfigOf(s: AiSettingsRow, cipher: AuthCipher): SearchConfig | null {
  if (s.searchProvider === 'searxng' && s.searchUrl) {
    return { provider: 'searxng', url: s.searchUrl };
  }
  if (s.searchProvider === 'tavily' && s.searchKey) {
    try {
      return {
        provider: 'tavily',
        key: cipher.decrypt(s.searchKey, SEARCH_KEY_AAD).toString('utf8'),
      };
    } catch (err) {
      if (err instanceof AuthKeyUnreadableError) return null;
      throw err;
    }
  }
  return null;
}

export interface AdminAiView {
  disabledTools: string[];
  crmTools: string[];
  search: {
    provider: 'tavily' | 'searxng' | null;
    url: string | null;
    keyHint: string | null;
    dailyPerWorkspace: number;
    monthlyInstance: number;
  };
}

/** `GET /admin/ai` (criterion 28): never the key, only its last 4 characters. */
export function adminAiView(s: AiSettingsRow): AdminAiView {
  return {
    disabledTools: s.disabledTools,
    crmTools: s.crmTools,
    search: {
      provider: s.searchProvider,
      url: s.searchUrl,
      keyHint: s.searchKey ? s.searchKeyHint : null,
      dailyPerWorkspace: s.searchDailyPerWorkspace,
      monthlyInstance: s.searchMonthlyInstance,
    },
  };
}

export interface AiSettingsPatch {
  disabledTools?: string[];
  crmTools?: string[];
  search?: {
    provider: 'none' | 'tavily' | 'searxng';
    url?: string;
    key?: string;
    dailyPerWorkspace?: number;
    monthlyInstance?: number;
  };
}

const invalidSettings = () => new InboxError(400, 'invalid_settings');

/**
 * `PATCH /admin/ai` (criteria 29, 30, 36, 42), inside `withSystem`. "None" clears provider, URL
 * and key; Tavily keeps the stored key unless a new one comes; SearXNG's URL passes the guard
 * (http only for a host of AI_PRIVATE_HOSTS).
 */
export async function updateAiSettings(
  tx: Tx,
  actor: AuditActor,
  cipher: AuthCipher,
  privateHosts: readonly string[],
  patch: AiSettingsPatch,
): Promise<AdminAiView> {
  await tx.insert(aiSettings).values({ id: 1 }).onConflictDoNothing();
  const [row] = await tx.select().from(aiSettings).where(eq(aiSettings.id, 1)).for('update');
  if (!row) throw new Error('ai_settings row missing');
  const set: Partial<typeof aiSettings.$inferInsert> = {};
  const changed: string[] = [];
  if (patch.disabledTools) {
    const d = patch.disabledTools;
    if (new Set(d).size !== d.length || d.some((t) => !isDefaultTool(t))) throw invalidSettings();
    set.disabledTools = DEFAULT_TOOLS.filter((t) => d.includes(t));
    changed.push('disabledTools');
  }
  if (patch.crmTools) {
    const on = patch.crmTools;
    if (new Set(on).size !== on.length || on.some((t) => !isCrmTool(t))) throw invalidSettings();
    set.crmTools = CRM_TOOLS.filter((t) => on.includes(t));
    changed.push('crmTools');
  }
  const sp = patch.search;
  if (sp) {
    const daily = sp.dailyPerWorkspace ?? row.searchDailyPerWorkspace;
    const monthly = sp.monthlyInstance ?? row.searchMonthlyInstance;
    if (
      !Number.isInteger(daily) ||
      daily < 0 ||
      daily > DAILY_SEARCHES_MAX ||
      !Number.isInteger(monthly) ||
      monthly < 0 ||
      monthly > MONTHLY_SEARCHES_MAX
    ) {
      throw invalidSettings();
    }
    set.searchDailyPerWorkspace = daily;
    set.searchMonthlyInstance = monthly;
    if (sp.provider === 'none') {
      Object.assign(set, {
        searchProvider: null,
        searchUrl: null,
        searchKey: null,
        searchKeyHint: null,
      });
    } else if (sp.provider === 'tavily') {
      const key = sp.key?.trim();
      if (key !== undefined && key !== '') {
        if (key.length < SEARCH_KEY_MIN || key.length > SEARCH_KEY_MAX || /\s/.test(key)) {
          throw invalidSettings();
        }
        set.searchKey = cipher.encrypt(Buffer.from(key, 'utf8'), SEARCH_KEY_AAD);
        set.searchKeyHint = key.slice(-4);
      } else if (!row.searchKey || row.searchProvider !== 'tavily') {
        throw invalidSettings();
      }
      Object.assign(set, { searchProvider: 'tavily', searchUrl: null });
    } else if (sp.provider === 'searxng') {
      let url: string;
      try {
        url = normalizeBaseUrl(sp.url ?? '', privateHosts);
      } catch {
        throw new InboxError(400, 'invalid_url');
      }
      Object.assign(set, {
        searchProvider: 'searxng',
        searchUrl: url,
        searchKey: null,
        searchKeyHint: null,
      });
    } else {
      throw invalidSettings();
    }
    changed.push('search');
  }
  if (changed.length > 0) {
    await tx
      .update(aiSettings)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(aiSettings.id, 1));
    await audit(tx, actor, {
      action: 'ai_settings.update',
      targetType: 'ai_settings',
      targetId: null,
      // names only: never the key or its hint
      detail: {
        changed,
        provider: ('searchProvider' in set ? set.searchProvider : row.searchProvider) ?? null,
        disabledTools: set.disabledTools ?? row.disabledTools,
        crmTools: set.crmTools ?? row.crmTools,
      },
    });
  }
  return adminAiView(await readAiSettings(tx));
}
