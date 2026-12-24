// MCP servers (35-mcp-servers): the shapes of `/mcp-servers`, `/admin/ai/mcp` and
// `/workspaces/:id/ai-hidden`, and the Portuguese text of every code they answer (criteria 8, 9).

import type { Translate } from './i18n';

export const MCP_NAME_MAX = 60;
export const MCP_HEADERS_MAX = 5;
export const MCP_DAILY_DEFAULT = 200;

export interface McpTool {
  name: string;
  title: string | null;
  description: string;
  readOnly: boolean;
  usable: boolean;
  reason?: string;
  reasonCode?: string;
}

export interface McpServer {
  id: string;
  name: string;
  url?: string;
  headers?: { name: string; hint: string }[];
  tools: McpTool[];
  toolsAt: string | null;
  status: string | null;
  statusAt: string | null;
  agents?: number;
  dailyPerWorkspace?: number;
  hidden?: boolean;
  headersDropped?: string[];
}

export interface McpLists {
  items: McpServer[];
  globals: McpServer[];
}

export interface HiddenLists {
  mcp: string[];
  skills: string[];
  tools: string[];
}

/** A default tool on the workspace's page (`GET /workspaces/:id/ai-hidden/tools`). */
export interface HiddenToolItem {
  id: string;
  label: string;
  about: string;
  hidden: boolean;
  /** On for an agent that does not say otherwise. */
  globalOn: boolean;
  reason?: string;
  reasonCode?: string;
}

/** One header row of the form; `keep` = a stored value the admin did not retype. */
export interface HeaderDraft {
  name: string;
  value: string;
  hint?: string;
}

export interface McpDraft {
  name: string;
  url: string;
  headers: HeaderDraft[];
  dailyPerWorkspace?: string;
}

/** The request body of a save: a stored header left blank is sent with no value (criterion 10). */
export function draftBody(d: McpDraft, global: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: d.name.trim(),
    url: d.url.trim(),
    headers: d.headers
      .filter((h) => h.name.trim() !== '')
      .map((h) =>
        h.value === '' && h.hint !== undefined
          ? { name: h.name.trim() }
          : { name: h.name.trim(), value: h.value },
      ),
  };
  if (global) {
    const raw = (d.dailyPerWorkspace ?? '').trim();
    // blank keeps the default (or the stored limit); anything not a whole number is refused there
    if (raw !== '') body.dailyPerWorkspace = /^\d+$/.test(raw) ? Number(raw) : -1;
  }
  return body;
}

/** "Authorization ••••wxyz" (criterion 2). */
export const headerLine = (h: { name: string; hint: string }) =>
  h.hint ? `${h.name} ••••${h.hint}` : h.name;

/** The text of a discovery status (criterion 8); null = nothing to say. */
export function mcpStatusText(tr: Translate, status: string | null): string | null {
  if (status === null) return tr('mcp.toolsNotDiscoveredYet');
  if (status === 'ok') return null;
  if (status === 'never') return tr('mcp.toolsFromThePreviousVersionDiscover');
  const http = /^mcp_http_(\d{3})$/.exec(status);
  if (http) return tr('mcp.theServerAnsweredHttp', { http: http[1] });
  return statuses(tr)[status] ?? tr('mcp.couldntDiscoverTheTools');
}

const statuses = (tr: Translate): Record<string, string> => ({
  mcp_unauthorized: tr('mcp.theServerRefusedAccessCheckThe'),
  mcp_timeout: tr('mcp.theServerDidntAnswerWithin15'),
  mcp_unreachable: tr('mcp.couldntConnectToTheServer'),
  mcp_redirect: tr('mcp.theServerTriedToRedirectTo'),
  mcp_version: tr('mcp.theServerDoesntSpeakAVersion'),
  mcp_bad_response: tr('mcp.theServerAnsweredInAFormat'),
  mcp_too_large: tr('mcp.theServersResponseWasOver1'),
  mcp_rpc: tr('mcp.theServerAnsweredWithAnError'),
  blocked_url: tr('mcp.thisAddressPointsToAnInternal'),
  invalid_url: tr('mcp.theServerAddressIsntValid'),
  mcp_key_unreadable: tr('mcp.theHeadersCantBeReadEnter'),
});

const errorTexts = (tr: Translate): Record<string, string> => ({
  invalid_mcp: tr('mcp.checkTheFieldsANameOf'),
  invalid_url: tr('mcp.useAValidHttpsAddressUp'),
  blocked_url: tr('mcp.thisAddressPointsToAnInternal'),
  mcp_limit: tr('mcp.limitOf20McpServersReached'),
  name_taken: tr('mcp.anMcpServerWithThisName'),
  discover_rate_limited: tr('mcp.tooManyDiscoveriesInARow'),
  invalid_hidden: tr('mcp.oneOfTheItemsNoLonger'),
  invalid_mcp_tools: tr('mcp.chooseUpTo30McpTools'),
  forbidden: tr('common.youDontHavePermissionToDo'),
  not_found: tr('mcp.serverNotFound'),
});

export const mcpErrorText = (tr: Translate, code?: string) =>
  (code && errorTexts(tr)[code]) || tr('common.couldntFinishTryAgain');

export const deleteServerQuestion = (tr: Translate, name: string, agents: number) =>
  agents > 0
    ? tr('mcp.deleteNameAgentsAgentSUse', { name, agents })
    : tr('mcp.deleteName', { name });

export const toolLabel = (t: McpTool) => t.title || t.name;

// ------------------------------------------------------------------ agent picks (S2)

export const MCP_TOOLS_PER_AGENT = 30;

export interface McpPick {
  serverId: string;
  global: boolean;
  tool: string;
  /** When a write runs with "Simulate an attendant" (56-bot-reevaluate); new picks: after the send. */
  runMode?: McpRunMode;
}

export type McpRunMode = 'now' | 'after_send';

/** Changes when one ticked tool runs, keeping the order. */
export function setRunMode(list: McpPick[], p: McpPick, runMode: McpRunMode): McpPick[] {
  const k = pickKey(p);
  return list.map((x) => (pickKey(x) === k ? { ...x, runMode } : x));
}

export interface McpPickView extends McpPick {
  serverName: string;
  label: string;
  available: boolean;
  reason?: string;
  reasonCode?: string;
}

export const pickKey = (p: McpPick) => `${p.global ? 'g' : 'c'}:${p.serverId}:${p.tool}`;

/** Ticks or unticks one tool, keeping the order of the others. */
export function togglePick(list: McpPick[], p: McpPick, on: boolean): McpPick[] {
  const k = pickKey(p);
  const rest = list.filter((x) => pickKey(x) !== k);
  return on
    ? [...rest, { serverId: p.serverId, global: p.global, tool: p.tool, runMode: 'after_send' }]
    : rest;
}

/** Hides or shows one global item in one workspace (criterion 25); its admins. */
export async function setHiddenItem(
  call: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>,
  workspaceId: string,
  kind: keyof HiddenLists,
  id: string,
  hide: boolean,
): Promise<HiddenLists> {
  const path = `/workspaces/${workspaceId}/ai-hidden`;
  const h = await call<HiddenLists>(path);
  const list = hide ? [...new Set([...h[kind], id])] : h[kind].filter((x) => x !== id);
  return call<HiddenLists>(path, { method: 'PUT', body: { ...h, [kind]: list } });
}
