// MCP servers (35-mcp-servers): the shapes of `/mcp-servers`, `/admin/ai/mcp` and
// `/agency-ai-hidden`, and the Portuguese text of every code they answer (criteria 8, 9).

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
  dailyPerCompany?: number;
  hidden?: boolean;
  headersDropped?: string[];
}

export interface McpLists {
  items: McpServer[];
  globals: McpServer[];
  canHide: boolean;
}

export interface HiddenLists {
  mcp: string[];
  skills: string[];
  tools: string[];
}

/** A default tool on the agency panel (`GET /agency-ai-hidden/tools`). */
export interface AgencyToolItem {
  id: string;
  label: string;
  about: string;
  hidden: boolean;
  reason?: string;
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
  dailyPerCompany?: string;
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
    const raw = (d.dailyPerCompany ?? '').trim();
    // blank keeps the default (or the stored limit); anything not a whole number is refused there
    if (raw !== '') body.dailyPerCompany = /^\d+$/.test(raw) ? Number(raw) : -1;
  }
  return body;
}

/** "Authorization ••••wxyz" (criterion 2). */
export const headerLine = (h: { name: string; hint: string }) =>
  h.hint ? `${h.name} ••••${h.hint}` : h.name;

/** The text of a discovery status (criterion 8); null = nothing to say. */
export function mcpStatusText(status: string | null): string | null {
  if (status === null) return 'Ferramentas ainda não descobertas.';
  if (status === 'ok') return null;
  if (status === 'never') return 'Ferramentas da versão anterior; descubra de novo.';
  const http = /^mcp_http_(\d{3})$/.exec(status);
  if (http) return `O servidor respondeu ${http[1]}.`;
  return STATUS[status] ?? 'Não foi possível descobrir as ferramentas.';
}

const STATUS: Record<string, string> = {
  mcp_unauthorized: 'O servidor recusou o acesso. Confira os cabeçalhos (por exemplo a chave).',
  mcp_timeout: 'O servidor não respondeu em 15 segundos.',
  mcp_unreachable: 'Não foi possível conectar ao servidor.',
  mcp_redirect: 'O servidor tentou redirecionar para outro endereço, o que não é permitido.',
  mcp_version: 'O servidor não fala uma versão do MCP que o SuperBaileys aceite.',
  mcp_bad_response: 'O servidor respondeu num formato que não é MCP.',
  mcp_too_large: 'A resposta do servidor passou de 1 MB.',
  mcp_rpc: 'O servidor respondeu com um erro.',
  blocked_url: 'Este endereço aponta para uma rede interna e não é permitido.',
  invalid_url: 'O endereço do servidor não é válido.',
  mcp_key_unreadable: 'Os cabeçalhos não podem ser lidos. Informe os valores de novo.',
};

const ERRORS: Record<string, string> = {
  invalid_mcp:
    'Confira os campos: nome de 1 a 60 caracteres, até 5 cabeçalhos com nome válido e valor de até 2.000 caracteres.',
  invalid_url: 'Use um endereço https:// válido (até 500 caracteres, sem usuário e senha).',
  blocked_url: 'Este endereço aponta para uma rede interna e não é permitido.',
  mcp_limit: 'Limite de 20 servidores MCP atingido.',
  name_taken: 'Já existe um servidor MCP com esse nome.',
  discover_rate_limited: 'Muitas descobertas seguidas. Aguarde um minuto.',
  invalid_hidden: 'Um dos itens não existe mais. Recarregue a página.',
  invalid_mcp_tools:
    'Escolha até 30 ferramentas MCP de servidores que existam. Recarregue a página e tente de novo.',
  forbidden: 'Você não tem permissão para isso.',
  not_found: 'Servidor não encontrado.',
};

export const mcpErrorText = (code?: string) =>
  (code && ERRORS[code]) || 'Não foi possível concluir. Tente de novo.';

export const deleteServerQuestion = (name: string, agents: number) =>
  agents > 0
    ? `Excluir "${name}"? ${agents} agente(s) usam este servidor e perdem as ferramentas dele.`
    : `Excluir "${name}"?`;

export const toolLabel = (t: McpTool) => t.title || t.name;

// ------------------------------------------------------------------ agent picks (S2)

export const MCP_TOOLS_PER_AGENT = 30;

export interface McpPick {
  serverId: string;
  global: boolean;
  tool: string;
  /** When a write runs with "Simular atendente" (56-bot-reevaluate); new picks: after the send. */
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

/** Hides or shows one global item for the whole agency (criterion 25); masters only. */
export async function setHiddenItem(
  call: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>,
  kind: keyof HiddenLists,
  id: string,
  hide: boolean,
): Promise<HiddenLists> {
  const h = await call<HiddenLists>('/agency-ai-hidden');
  const list = hide ? [...new Set([...h[kind], id])] : h[kind].filter((x) => x !== id);
  return call<HiddenLists>('/agency-ai-hidden', { method: 'PUT', body: { ...h, [kind]: list } });
}
