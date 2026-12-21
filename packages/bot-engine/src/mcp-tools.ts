import { createHash } from 'node:crypto';
import type { AiToolSpec } from './ai.js';
import { clip } from './text.js';

// MCP tools of an AI agent as the model sees them (35-mcp-servers door 3, AD-052): names, specs,
// labels, arguments and the texts the executor answers. Pure: the client lives in packages/ai.

export const MCP_PREFIX = 'mcp_';
/** OpenAI-compatible function names: `^[a-zA-Z0-9_-]{1,64}$`. */
export const MCP_NAME_MAX = 64;
export const MCP_TOOLS_PER_AGENT = 30;
export const MCP_LABEL_MAX = 60;
/** Write calls remembered per run (criterion 16a). */
export const MCP_CALLS_KEPT = 20;
export const MCP_SAVED_RESULT_MAX = 300;

export const ERR_MCP_UNREACHABLE = 'erro: não consegui falar com o servidor MCP';
export const ERR_MCP_MAYBE_DONE =
  'erro: o servidor MCP não respondeu a tempo; a ação pode ter sido feita, não repita';
export const ERR_MCP_DAILY = 'erro: limite diário deste servidor atingido';

export const isMcpName = (name: string) => name.startsWith(MCP_PREFIX);

/** The server part of a model name: 6 hex of the id, `g` first for a global server. */
export const mcpServerKey = (serverId: string, global: boolean) =>
  `${global ? 'g' : ''}${serverId.replace(/-/g, '').slice(0, 6).toLowerCase()}`;

/** `mcp_<key>_<tool>`, or null when it would pass 64 characters (criterion 11). */
export function mcpModelName(serverId: string, global: boolean, tool: string): string | null {
  const name = `${MCP_PREFIX}${mcpServerKey(serverId, global)}_${tool.replace(/[^A-Za-z0-9_-]/g, '_')}`;
  return name.length <= MCP_NAME_MAX ? name : null;
}

export interface McpToolInfo {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  unusable?: 'schema';
}

/** The function the model is offered (criterion 13): server name first, no top-level `$schema`. */
export function mcpSpec(modelName: string, serverName: string, tool: McpToolInfo): AiToolSpec {
  const { $schema: _drop, ...parameters } = tool.inputSchema;
  const description = clip(
    `[MCP ${serverName}] ${tool.description || tool.title || tool.name}`,
    1100,
  );
  return {
    name: modelName,
    description,
    parameters: { type: 'object', ...parameters },
  };
}

/** "MCP <server>: <tool>" for the history and the testers (criterion 19). */
export const mcpLabel = (serverName: string, tool: { name: string; title: string | null }) =>
  clip(`MCP ${serverName}: ${tool.title || tool.name}`, MCP_LABEL_MAX);

/** The model's arguments as a JSON object, or null (criterion 15). */
export function mcpArgs(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** JSON with sorted keys, so the same arguments give the same key. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** The key of a write call (criterion 16a): sha256 of server, tool and canonical arguments. */
export const mcpCallKey = (serverId: string, tool: string, args: Record<string, unknown>) =>
  createHash('sha256')
    .update(`${serverId}\n${tool}\n${canonical(args)}`)
    .digest('hex');

/** A write call already made in this run (criterion 16b). */
export const mcpRepeatText = (entry: { status: string; result?: string }) =>
  entry.status === 'started'
    ? 'erro: esta chamada já foi feita nesta conversa; não sei se terminou'
    : `erro: esta chamada já foi feita nesta conversa; resultado: ${entry.result ?? ''}`;

/** "Testar" for a tool that may change something (criterion 20). */
export const mcpSimulatedText = (tool: string, server: string) =>
  `teste: nada foi executado (numa conversa real: chamaria ${tool} no servidor ${server})`;

/** The text the model reads for a `tools/call` result (criterion 15). */
export const mcpResultText = (r: { text: string; isError: boolean }) =>
  r.isError ? `erro: ${r.text || 'a ferramenta falhou'}` : r.text || '(sem conteúdo)';

/** A JSON-RPC error of the server (criterion 15). */
export const mcpRpcText = (message: string | undefined) =>
  `erro: o servidor MCP respondeu: ${clip(message ?? '', 300)}`;

/**
 * The model's text for a failed call (criteria 15, 16c): the server's JSON-RPC error, "may have
 * run" for a write that timed out or lost its connection, else "could not reach".
 */
export function mcpFailureText(code: string, serverMessage: string | undefined, write: boolean) {
  if (code === 'mcp_rpc') return mcpRpcText(serverMessage);
  if (write && (code === 'mcp_timeout' || code === 'mcp_unreachable')) return ERR_MCP_MAYBE_DONE;
  return ERR_MCP_UNREACHABLE;
}
