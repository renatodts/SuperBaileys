import { normalizeBaseUrl } from '@superbaileys/ai/rules';
import {
  type AiToolSpec,
  AUTOFILL_TOOLS,
  CRM_TOOLS,
  type CrmTool,
  DEAL_TOOLS,
  DEFAULT_TOOLS,
  dealToolSpec,
  isDefaultTool,
  KNOWLEDGE_TOOL,
  knowledgeToolSpec,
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
import { companyFunnels } from './pipelines.js';
import {
  aiAgentSkills,
  aiGlobalSkills,
  aiSettings,
  aiSkills,
  companies,
  customFields,
  tags,
} from './schema.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// Tools of AI agents (18-ai-tools, AD-038): the instance settings every runtime reads, the
// catalog with what is available, and the agent's tool, CRM and skill choices.

export interface AiSettingsRow {
  disabledTools: string[];
  searchProvider: 'tavily' | 'searxng' | null;
  searchUrl: string | null;
  searchKey: Buffer | null;
  searchKeyHint: string | null;
  searchDailyPerCompany: number;
  searchMonthlyInstance: number;
}

const DEFAULT_SETTINGS: AiSettingsRow = {
  disabledTools: [],
  searchProvider: null,
  searchUrl: null,
  searchKey: null,
  searchKeyHint: null,
  searchDailyPerCompany: 20,
  searchMonthlyInstance: 1000,
};

/** The instance's AI settings (row `id = 1`, created by migration 0021). */
export async function readAiSettings(tx: Tx): Promise<AiSettingsRow> {
  const [row] = await tx.select().from(aiSettings).where(eq(aiSettings.id, 1));
  if (!row) return DEFAULT_SETTINGS;
  return {
    disabledTools: row.disabledTools,
    searchProvider:
      row.searchProvider === 'tavily' || row.searchProvider === 'searxng'
        ? row.searchProvider
        : null,
    searchUrl: row.searchUrl,
    searchKey: row.searchKey,
    searchKeyHint: row.searchKeyHint,
    searchDailyPerCompany: row.searchDailyPerCompany,
    searchMonthlyInstance: row.searchMonthlyInstance,
  };
}

export type Unavailable = 'disabled' | 'no_search_provider' | 'hidden';

/** Why a tool is not offered right now, or null (criteria 1, 29, 31). */
export function unavailableReason(id: ToolId, s: AiSettingsRow): Unavailable | null {
  if (isDefaultTool(id) && s.disabledTools.includes(id)) return 'disabled';
  if (id === 'search_web') {
    if (!s.searchProvider) return 'no_search_provider';
    if (s.searchProvider === 'tavily' && !s.searchKey) return 'no_search_provider';
    if (s.searchProvider === 'searxng' && !s.searchUrl) return 'no_search_provider';
  }
  return null;
}

export const UNAVAILABLE_TEXT: Record<Unavailable, string> = {
  disabled: 'Desligada pelo administrador da instalação',
  hidden: 'Escondida pela agência',
  no_search_provider: 'A busca na web precisa de um provedor configurado pelo administrador',
};

export interface AgencyToolItem {
  id: string;
  label: string;
  about: string;
  hidden: boolean;
  /** Why no agent can use it whatever the agency picks (installation settings), if so. */
  reason?: string;
  /** The panel says it in the reader's language (65-i18n-web criterion 10). */
  reasonCode?: Unavailable;
}

/**
 * `GET /agency-ai-hidden/tools`: the default tools with the agency's hide flag, for the
 * agency-wide panel on "Bots › AI agents › Default tools" (masters only; no company needed).
 */
export async function getHiddenTools(tx: Tx, a: AiActor): Promise<AgencyToolItem[]> {
  if (!a.isMaster) throw new InboxError(403, 'forbidden');
  const h = await readHidden(tx, a.agencyId);
  const settings = await readAiSettings(tx);
  return DEFAULT_TOOLS.map((id) => {
    const r = unavailableReason(id, settings);
    return {
      id,
      label: TOOLS[id].label,
      about: TOOLS[id].about,
      hidden: h.tool.has(id),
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
  reason?: string;
  reasonCode?: Unavailable;
  /** A default tool the agency hid (35-mcp-servers criterion 27). */
  hidden?: boolean;
}

/**
 * `GET /ai-tools` (criterion 1): every tool, CRM first, with what is available; `hidden` = the
 * default tools the agency hid (35-mcp-servers criteria 25, 27).
 */
export function toolCatalog(s: AiSettingsRow, hidden: ReadonlySet<string> = new Set()): ToolItem[] {
  return [...CRM_TOOLS, ...DEFAULT_TOOLS].map((id) => {
    const r = unavailableReason(id, s) ?? (hidden.has(id) ? 'hidden' : null);
    return {
      id,
      label: TOOLS[id].label,
      about: TOOLS[id].about,
      group: TOOLS[id].group,
      available: r === null,
      ...(r ? { reason: UNAVAILABLE_TEXT[r], reasonCode: r } : {}),
      ...(hidden.has(id) ? { hidden: true } : {}),
    };
  });
}

/** The ticked tools offered in a turn (criteria 4, 7, 29), without those the agency hid. */
export function offeredTools(
  ticked: readonly string[],
  s: AiSettingsRow,
  hidden: ReadonlySet<string> = new Set(),
): ToolId[] {
  return TOOL_IDS.filter(
    (id) => ticked.includes(id) && unavailableReason(id, s) === null && !hidden.has(id),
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
  crm: AgentCrm;
  skillIds: string[];
}

/** The contact's name as a pseudo field in `crm.fields` (criterion 38). */
export const NAME_FIELD = 'nome';

/**
 * Checks an agent's tools, CRM choices and skills against its company (criteria 3, 13a, 23):
 * known tools, no repeats; field keys and tag ids of the company; at most 20 skills, each a
 * skill of the company or a global skill. Returns the skill ids split by source.
 */
export async function checkAgentTools(
  tx: Tx,
  companyId: string,
  input: AgentToolsInput,
): Promise<{ company: string[]; global: string[] }> {
  if (input.tools.length > TOOL_IDS.length || !validTools(input.tools)) {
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
      .where(and(eq(customFields.companyId, companyId), inArray(customFields.key, realKeys)));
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
      .where(and(eq(tags.companyId, companyId), inArray(tags.id, tagIds)));
    if (rows.length !== tagIds.length) throw new InboxError(400, 'invalid_crm');
  }
  const picks = input.crm.dealFields;
  if (new Set(picks).size !== picks.length || picks.length > 200) {
    throw new InboxError(400, 'invalid_crm');
  }
  if ((await realPicks(tx, companyId, picks)).length !== picks.length) {
    throw new InboxError(400, 'invalid_crm');
  }
  const ids = input.skillIds;
  if (ids.length > SKILLS_PER_AGENT || new Set(ids).size !== ids.length) {
    throw new InboxError(400, 'invalid_skills');
  }
  if (ids.some((x) => !/^[0-9a-f-]{36}$/i.test(x))) throw new InboxError(400, 'invalid_skills');
  if (ids.length === 0) return { company: [], global: [] };
  const own = await tx
    .select({ id: aiSkills.id })
    .from(aiSkills)
    .where(and(eq(aiSkills.companyId, companyId), inArray(aiSkills.id, ids)));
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
  return { company: [...ownIds], global: glob.map((g) => g.id) };
}

/**
 * Drops from `wanted` the stored picks whose field or tag was deleted, so an agent stays savable
 * (criterion 13a, review 1); a pick the request adds is still checked by `checkAgentTools`.
 */
export async function livePicks(
  tx: Tx,
  companyId: string,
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
            .where(and(eq(customFields.companyId, companyId), inArray(customFields.key, keys)))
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
            .where(and(eq(tags.companyId, companyId), inArray(tags.id, tagIds)))
        ).map((r) => r.id)
      : [],
  );
  const staleKeys = new Set(stored.fields.filter((k) => k !== NAME_FIELD && !liveKeys.has(k)));
  const staleTags = new Set(stored.tags.filter((t) => !liveTags.has(t)));
  const livePicked = await realPicks(tx, companyId, stored.dealFields);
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
  agent: { id: string; agencyId: string; companyId: string },
  skills: { company: string[]; global: string[] },
): Promise<void> {
  await tx.delete(aiAgentSkills).where(eq(aiAgentSkills.agentId, agent.id));
  const rows = [
    ...skills.company.map((skillId) => ({ skillId, globalSkillId: null })),
    ...skills.global.map((globalSkillId) => ({ skillId: null, globalSkillId })),
  ].map((r) => ({ ...r, agentId: agent.id, agencyId: agent.agencyId, companyId: agent.companyId }));
  if (rows.length > 0) await tx.insert(aiAgentSkills).values(rows);
}

/** The agent's ticked skill ids, company and global (no meaningful order). */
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
  /** A global skill's id: an agency may hide it (35-mcp-servers criterion 25). */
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

/** The skills of the given ids, company or global (the agent "Test" draft, criterion 24). */
export async function skillsByIds(
  tx: Tx,
  companyId: string,
  ids: { company: string[]; global: string[] },
): Promise<LoadedSkill[]> {
  const own =
    ids.company.length > 0
      ? await tx
          .select({ name: aiSkills.name, when: aiSkills.when, content: aiSkills.content })
          .from(aiSkills)
          .where(and(eq(aiSkills.companyId, companyId), inArray(aiSkills.id, ids.company)))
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
 * Offered tools (skill tool included), their specs and the company timezone of one turn. The
 * company's auto-fill switch applies to every caller, the contact's only when a real turn passes
 * it (34-ai-extra-tools criteria 7, 7a).
 */
export async function toolSetup(
  tx: Tx,
  companyId: string,
  ticked: readonly string[],
  ticks: LoadedSkill[],
  options: { contactAutofillOff?: boolean; dealFields?: readonly string[] } = {},
) {
  const settings = await readAiSettings(tx);
  const [co] = await tx
    .select({
      timezone: companies.timezone,
      aiAutofill: companies.aiAutofill,
      agencyId: companies.agencyId,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  const hidden = co ? await readHidden(tx, co.agencyId) : null;
  const autofill = (co?.aiAutofill ?? true) && !options.contactAutofillOff;
  const offered: string[] = offeredTools(ticked, settings, hidden?.tool).filter(
    (t) => autofill || !AUTOFILL_TOOLS.includes(t as CrmTool),
  );
  // 36-knowledge-base criterion 8: no document, no search tool in this turn
  const titles = offered.includes(KNOWLEDGE_TOOL) ? await knowledgeTitles(tx, companyId) : [];
  if (titles.length === 0) {
    const at = offered.indexOf(KNOWLEDGE_TOOL);
    if (at >= 0) offered.splice(at, 1);
  }
  // a global skill the agency hid is not offered; its tick stays (35-mcp-servers criterion 25)
  const skills = ticks.filter((sk) => !sk.globalId || !hidden?.skill.has(sk.globalId));
  if (skills.length > 0) offered.push(SKILL_TOOL);
  const deals = offered.some((t) => DEAL_TOOLS.includes(t as ToolId));
  const funnels = deals ? await companyFunnels(tx, companyId) : [];
  const dealData = deals
    ? await dealDataSpec(tx, companyId, picksOf(options.dealFields ?? []))
    : undefined;
  const currency = await getCurrency(tx);
  const specs: AiToolSpec[] = offered.map((t) =>
    t === SKILL_TOOL
      ? skillToolSpec(skills.map((sk) => sk.name))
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
  if (s.disabledTools.includes('search_web')) return null;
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
  search: {
    provider: 'tavily' | 'searxng' | null;
    url: string | null;
    keyHint: string | null;
    dailyPerCompany: number;
    monthlyInstance: number;
  };
}

/** `GET /admin/ai` (criterion 28): never the key, only its last 4 characters. */
export function adminAiView(s: AiSettingsRow): AdminAiView {
  return {
    disabledTools: s.disabledTools,
    search: {
      provider: s.searchProvider,
      url: s.searchUrl,
      keyHint: s.searchKey ? s.searchKeyHint : null,
      dailyPerCompany: s.searchDailyPerCompany,
      monthlyInstance: s.searchMonthlyInstance,
    },
  };
}

export interface AiSettingsPatch {
  disabledTools?: string[];
  search?: {
    provider: 'none' | 'tavily' | 'searxng';
    url?: string;
    key?: string;
    dailyPerCompany?: number;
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
  const sp = patch.search;
  if (sp) {
    const daily = sp.dailyPerCompany ?? row.searchDailyPerCompany;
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
    set.searchDailyPerCompany = daily;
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
      agencyId: null,
      action: 'ai_settings.update',
      targetType: 'ai_settings',
      targetId: null,
      // names only: never the key or its hint
      detail: {
        changed,
        provider: ('searchProvider' in set ? set.searchProvider : row.searchProvider) ?? null,
        disabledTools: set.disabledTools ?? row.disabledTools,
      },
    });
  }
  return adminAiView(await readAiSettings(tx));
}
