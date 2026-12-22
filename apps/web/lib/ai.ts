// AI connections and AI agents (13-ai-agents): shapes of the api and the texts of its codes.

import type { McpPickView } from './mcp';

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
  monthlyTokensPerCompany: number;
  /** 27-audio-transcription criterion 25 */
  monthlyAudioMinutesPerCompany: number;
  agents: number;
  updatedAt: string;
  keyDropped?: boolean;
}

export interface ConnectionChoice {
  id: string;
  name: string;
  preset: string;
}

export interface UsageRow {
  companyId: string;
  companyName: string;
  connectionId: string | null;
  connectionName: string | null;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  budget: number | null;
  /** 27-audio-transcription criterion 25 */
  audioSeconds: number;
  audioLimitMinutes: number | null;
}

export interface AiAgentItem {
  id: string;
  companyId: string;
  name: string;
  connection: { id: string; name: string };
  model: string;
  updatedAt: string;
}

export interface AiAgentDetail {
  id: string;
  companyId: string;
  name: string;
  connectionId: string;
  model: string;
  instructions: string;
  temperature: number | null;
  maxTokens: number;
  /** 18-ai-tools: ticked tools, the CRM fields and tags they may use, ticked skills. */
  tools: string[];
  crm: { fields: string[]; tags: string[] };
  skillIds: string[];
  /** 35-mcp-servers: ticked MCP tools, each available or why not. */
  mcpTools: McpPickView[];
  updatedAt: string;
}

/** `GET /ai-tools` (18-ai-tools criterion 1). */
export interface ToolItem {
  id: string;
  label: string;
  about: string;
  group: 'crm' | 'default';
  available: boolean;
  reason?: string;
  /** Hidden by the agency (35-mcp-servers criterion 25). */
  hidden?: boolean;
}

/** One tool call of a test turn (criterion 12). */
export interface ToolLine {
  name: string;
  label: string;
  ok: boolean;
  simulated: boolean;
  result: string;
}

/** The tester's line for a tool call: "Calculadora: 104.7", marked when simulated (12, 19). */
export const toolLineText = (t: ToolLine) =>
  `${t.label}${t.simulated ? ' (simulado)' : ''}: ${t.result}`;

export const CRM_TOOL_IDS = [
  'ler_contato',
  'salvar_campo',
  'adicionar_etiqueta',
  'remover_etiqueta',
  'criar_negocio',
  'mover_negocio',
  'nota_interna',
  'sugerir_etiqueta',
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

export type ChatResult =
  | {
      ok: true;
      reply: string;
      finishReason: string | null;
      promptTokens: number;
      completionTokens: number;
      durationMs: number;
      tools?: ToolLine[];
    }
  | AiFailure;

export const LGPD_NOTICE =
  'As conversas enviadas a este agente serão processadas pelo provedor escolhido, com a chave e a conta da sua agência.';

/** The text of an AI call's failure (criteria 12-14). */
export function aiFailureText(f: AiFailure): string {
  switch (f.code) {
    case 'ai_auth':
      return 'A chave foi recusada pelo provedor.';
    case 'ai_model_not_found':
      return 'Modelo não encontrado nesta conexão.';
    case 'ai_rate_limited':
      return 'O provedor recusou por limite de uso ou de crédito.';
    case 'ai_quota_exhausted':
      return 'A cota gratuita do provedor acabou por hoje.';
    case 'ai_timeout':
      return 'O provedor não respondeu em 60 segundos.';
    case 'ai_unreachable':
      return 'Não foi possível conectar ao provedor.';
    case 'blocked_url':
      return 'Este endereço aponta para uma rede interna e não é permitido.';
    case 'ai_key_unreadable':
      return 'A chave desta conexão não pode ser lida. Informe a chave de novo.';
    case 'ai_models_unavailable':
      return 'Este provedor não lista modelos. Informe o modelo padrão e teste de novo.';
    case 'ai_bad_response':
      return 'O provedor respondeu num formato inesperado.';
    default:
      return `O provedor recusou o pedido (${f.status ?? '?'}).${f.message ? ` ${f.message}` : ''}`;
  }
}

/** "a, b e c" (Portuguese list). */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

/** Names first, then "e mais N" for the rest (46-aiconn-delete criterion 9). */
function listed(names: string[], total: number): string {
  const rest = total - names.length;
  return rest > 0 ? `${names.join(', ')} e mais ${rest}` : joinNames(names);
}

/** What still holds a connection the master tried to delete (46-aiconn-delete criteria 2-5, 9). */
export function inUseText(body: Record<string, unknown>): string {
  if (body.hidden) {
    return 'Ainda em uso numa empresa arquivada. Desarquive a empresa, troque a conexão dela e tente de novo.';
  }
  const agents = Number(body.agents ?? 0);
  const transcriptions = Number(body.transcriptions ?? 0);
  const agentNames = Array.isArray(body.agentNames)
    ? (body.agentNames as { name?: unknown; company?: unknown }[]).map(
        (x) => `${String(x.name ?? '')} (${String(x.company ?? '')})`,
      )
    : [];
  const companies = Array.isArray(body.companies) ? body.companies.map(String) : [];
  const parts: string[] = [];
  if (agents > 0) {
    parts.push(
      agentNames.length > 0
        ? `${agents === 1 ? 'pelo agente' : 'pelos agentes'} ${listed(agentNames, agents)}`
        : `por ${agents} ${agents === 1 ? 'agente' : 'agentes'}`,
    );
  }
  if (transcriptions > 0) {
    parts.push(
      companies.length > 0
        ? `pela transcrição de áudio de ${listed(companies, transcriptions)}`
        : `pela transcrição de áudio de ${transcriptions} ${transcriptions === 1 ? 'empresa' : 'empresas'}`,
    );
  }
  if (parts.length === 0) return 'Esta conexão ainda está em uso. Recarregue a página.';
  // after an "e mais N" a second "e" would run on: a semicolon separates the two holders
  const sep = agents > agentNames.length && agentNames.length > 0 ? '; e ' : ' e ';
  return `Em uso ${parts.join(sep)}. Troque a conexão antes de excluir.`;
}

/** The text of an api error code on these screens. */
export function aiErrorText(
  code: string | undefined,
  body: Record<string, unknown> = {},
  kind: 'connection' | 'agent' = 'agent',
): string {
  switch (code) {
    case 'invalid_name':
      return 'Dê um nome de 1 a 60 caracteres.';
    case 'invalid_url':
      return 'Use um endereço https:// válido.';
    case 'cloudflare_account_url':
      return 'Use https://api.cloudflare.com/client/v4/accounts/<ID da conta>/ai/v1 com o ID da sua conta Cloudflare.';
    case 'blocked_url':
      return 'Este endereço aponta para uma rede interna e não é permitido.';
    case 'invalid_key':
      return 'A chave tem espaços ou é longa demais.';
    case 'invalid_budget':
      return 'O limite mensal vai de 0 a 1.000.000.000 tokens.';
    case 'invalid_audio_minutes':
      return 'O limite de áudio vai de 0 a 100.000 minutos.';
    case 'invalid_model':
      return 'Informe o modelo (até 200 caracteres, sem espaços).';
    case 'invalid_instructions':
      return 'As instruções podem ter até 20.000 caracteres.';
    case 'invalid_temperature':
      return 'A temperatura vai de 0 a 2, com até duas casas decimais, ou fica vazia.';
    case 'invalid_max_tokens':
      return 'O máximo de tokens vai de 1 a 8.000.';
    case 'invalid_connection':
      return 'Escolha uma conexão da agência.';
    case 'invalid_tools':
      return 'Uma das ferramentas não existe. Recarregue a página.';
    case 'invalid_crm':
      return 'Um campo ou etiqueta escolhido não existe mais. Recarregue a página.';
    case 'invalid_skills':
      return 'Escolha até 20 skills que existam.';
    case 'invalid_run_mode':
      return 'Escolha quando cada ferramenta MCP executa: na hora ou depois do envio.';
    case 'invalid_mcp_tools':
      return 'Escolha até 30 ferramentas MCP de servidores que existam. Recarregue a página e tente de novo.';
    case 'name_taken':
      return kind === 'connection'
        ? 'Já existe uma conexão com esse nome.'
        : 'Já existe um agente com esse nome.';
    case 'agent_in_use':
      return `Usado em ${String(body.flows ?? '')} fluxo(s). Tire o agente das etapas antes de excluir.`;
    case 'empty_answer':
      return '(o modelo não respondeu com texto)';
    case 'connection_in_use':
      return inUseText(body);
    case 'no_connection':
      return 'Peça ao master da agência para adicionar uma conexão de IA.';
    case 'limit_reached':
      return kind === 'connection'
        ? 'Limite de 20 conexões por agência.'
        : 'Limite de 50 agentes de IA por empresa.';
    case 'test_rate_limited':
      return 'Muitos testes seguidos. Aguarde um minuto.';
    case 'models_rate_limited':
      return 'Muitas consultas de modelos. Aguarde um minuto.';
    case 'test_busy':
      return 'Aguarde o teste anterior terminar.';
    case 'budget_exhausted':
      return 'Esta empresa atingiu o limite mensal de tokens desta conexão. Peça ao master da agência para aumentar.';
    case 'invalid_messages':
      return 'A conversa de teste passou do limite (30 mensagens de até 4.000 caracteres).';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Não encontrado.';
    default:
      return 'Não foi possível concluir. Tente de novo.';
  }
}

export const formatTokens = (n: number) => n.toLocaleString('pt-BR');

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, 1));
  return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** A typed number field: `null` when blank, `undefined` when it is not a number (review fix). */
function parseNumber(raw: string): number | null | undefined {
  const t = raw.trim();
  if (!t) return null;
  if (!/^-?\d+([.,]\d+)?$/.test(t)) return undefined;
  return Number(t.replace(',', '.'));
}

/** "Temperatura": blank is no temperature; anything else must be a number (criterion 18). */
export function parseTemperature(raw: string): { ok: true; value: number | null } | { ok: false } {
  const n = parseNumber(raw);
  return n === undefined ? { ok: false } : { ok: true, value: n };
}

/** "Máximo de tokens": a whole number; blank or text is refused on screen (criterion 18). */
export function parseMaxTokens(raw: string): number | undefined {
  const t = raw.trim().replace(/\./g, '');
  return /^\d+$/.test(t) ? Number(t) : undefined;
}

/** "Limite mensal de tokens por empresa": digits, with or without thousands dots (criterion 33). */
export function parseBudget(raw: string): number | undefined {
  const t = raw.trim().replace(/[.\s]/g, '');
  return /^\d+$/.test(t) ? Number(t) : undefined;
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
