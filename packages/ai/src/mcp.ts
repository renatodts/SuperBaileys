import { lookup as dnsLookup } from 'node:dns';
import { type Agent, fetch } from 'undici';
import { createGuardedAgent } from './client.js';
import { redactProviderMessage } from './errors.js';
import { assertHostAllowed } from './guard.js';
import { clip } from './text.js';

// A Streamable HTTP client for remote MCP servers (35-mcp-servers door 4, AD-052): `initialize`,
// `tools/list` and `tools/call` over guarded `fetch`, nothing else. Written by hand so every
// connection goes through the AD-034 guard; the official SDK server is only a test dependency.

export const MCP_PROTOCOL_VERSION = '2025-11-25';
export const MCP_ACCEPTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
export const MCP_TIMEOUT_MS = 15_000;
export const MCP_BODY_MAX = 1024 * 1024;
export const MCP_TOOLS_MAX = 100;
export const MCP_PAGES_MAX = 5;
export const MCP_DESCRIPTION_MAX = 1000;
export const MCP_SCHEMA_MAX = 16 * 1024;
export const MCP_MESSAGE_MAX = 300;

export type McpErrorCode =
  | 'invalid_url'
  | 'blocked_url'
  | 'mcp_timeout'
  | 'mcp_unreachable'
  | 'mcp_redirect'
  | 'mcp_unauthorized'
  | 'mcp_http'
  | 'mcp_version'
  | 'mcp_bad_response'
  | 'mcp_too_large'
  | 'mcp_rpc';

/** A failed MCP exchange; `message` is already redacted of the server's header values. */
export class McpError extends Error {
  constructor(
    readonly code: McpErrorCode,
    readonly status?: number,
    readonly serverMessage?: string,
  ) {
    super(code);
    this.name = 'McpError';
  }

  /** The code stored on the server row and mapped to Portuguese by the web (criterion 8). */
  get statusCode(): string {
    return this.code === 'mcp_http' && this.status ? `mcp_http_${this.status}` : this.code;
  }
}

export interface McpHeader {
  name: string;
  value: string;
}

export interface McpTarget {
  url: string;
  headers: readonly McpHeader[];
  /** Hosts exempt from the guard: empty for a company server, `AI_PRIVATE_HOSTS` for a global one. */
  privateHosts: readonly string[];
}

export interface McpOptions {
  timeoutMs?: number;
  /** Tests only: a DNS stub. */
  resolve?: typeof dnsLookup;
}

export interface McpTool {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  /** Set when the tool cannot be offered to a model (criterion 11). */
  unusable?: 'schema';
}

export interface McpCallResult {
  text: string;
  isError: boolean;
}

const agents = new Map<string, Agent>();
function agentFor(privateHosts: readonly string[], resolve?: typeof dnsLookup): Agent {
  const key = `${privateHosts.join(',')}|${resolve ? 'stub' : 'dns'}`;
  let a = resolve ? undefined : agents.get(key);
  if (!a) {
    a = createGuardedAgent(privateHosts, resolve ?? dnsLookup);
    if (!resolve) agents.set(key, a);
  }
  return a;
}

function networkError(err: unknown): McpError {
  if (err instanceof McpError) return err;
  const e = err as { name?: string; cause?: unknown };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return new McpError('mcp_timeout');
  let cause: unknown = e?.cause;
  for (let i = 0; i < 4 && cause; i++) {
    const c = cause as { name?: string; code?: string; cause?: unknown };
    if (c.code === 'blocked_url') return new McpError('blocked_url');
    if (c.name === 'TimeoutError') return new McpError('mcp_timeout');
    cause = c.cause;
  }
  return new McpError('mcp_unreachable');
}

/** Reads a body up to 1 MB (criterion 15); more is `mcp_too_large`. */
async function readCapped(res: Awaited<ReturnType<typeof fetch>>): Promise<string> {
  if (!res.body) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > MCP_BODY_MAX) throw new McpError('mcp_too_large', res.status);
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The JSON objects of the `data:` fields of an SSE body, in order. */
export function sseMessages(body: string): unknown[] {
  const out: unknown[] = [];
  for (const block of body.replace(/\r\n?/g, '\n').split('\n\n')) {
    const data = block
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data.trim()) continue;
    try {
      out.push(JSON.parse(data));
    } catch {
      // a keep-alive or a non-JSON event is ignored
    }
  }
  return out;
}

interface RpcResponse {
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** One MCP session: `initialize` done, requests carry the session id and protocol version. */
export interface McpSession {
  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
  /** Replaces every header value of this server by `***` (criterion 6). */
  redact?(text: string): string;
}

export async function openSession(target: McpTarget, o: McpOptions = {}): Promise<McpSession> {
  const url = new URL(target.url);
  const dispatcher = agentFor(target.privateHosts, o.resolve);
  const timeoutMs = o.timeoutMs ?? MCP_TIMEOUT_MS;
  const secrets = target.headers.map((h) => h.value);
  const hostCheck = () => {
    try {
      assertHostAllowed(url, target.privateHosts);
    } catch {
      throw new McpError('blocked_url');
    }
  };
  let seq = 0;
  let sessionId: string | null = null;
  let version: string | null = null;

  async function post(
    body: Record<string, unknown>,
    expectReply: boolean,
  ): Promise<RpcResponse | null> {
    hostCheck();
    const headers: Record<string, string> = {};
    for (const h of target.headers) headers[h.name] = h.value;
    headers.accept = 'application/json, text/event-stream';
    headers['content-type'] = 'application/json';
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (version) headers['mcp-protocol-version'] = version;
    let res: Awaited<ReturnType<typeof fetch>>;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'manual',
        dispatcher,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw isBlocked(err) ? new McpError('blocked_url') : networkError(err);
    }
    // a redirect could lead anywhere, the internal network included (criterion 4)
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw new McpError('mcp_redirect', res.status);
    }
    let text: string;
    try {
      text = await readCapped(res);
    } catch (err) {
      throw networkError(err);
    }
    if (res.status === 404 && sessionId) throw new SessionGone();
    if (res.status < 200 || res.status >= 300) {
      const message = redactProviderMessage(text, secrets) || undefined;
      if (res.status === 401 || res.status === 403) {
        throw new McpError('mcp_unauthorized', res.status, message);
      }
      throw new McpError('mcp_http', res.status, message);
    }
    if (!expectReply) return null;
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    const messages: unknown[] = type.includes('text/event-stream')
      ? sseMessages(text)
      : (() => {
          try {
            const v = JSON.parse(text);
            return Array.isArray(v) ? v : [v];
          } catch {
            throw new McpError('mcp_bad_response', res.status);
          }
        })();
    const reply = messages.find(
      (m): m is RpcResponse => isObject(m) && m.id === body.id && ('result' in m || 'error' in m),
    );
    if (!reply) throw new McpError('mcp_bad_response', res.status);
    const sid = res.headers.get('mcp-session-id');
    // only visible ASCII is a valid session id (transport spec, "Session Management")
    if (sid && body.method === 'initialize' && /^[\x21-\x7e]{1,1000}$/.test(sid)) sessionId = sid;
    return reply;
  }

  const rpcError = (e: RpcResponse['error']) =>
    new McpError(
      'mcp_rpc',
      undefined,
      // redacted before the cut, so a key crossing the cut cannot leak its start (review note)
      clip(redactProviderMessage(String(e?.message ?? ''), secrets), MCP_MESSAGE_MAX) || undefined,
    );

  async function initialize(): Promise<void> {
    sessionId = null;
    version = null;
    seq += 1;
    const reply = await post(
      {
        jsonrpc: '2.0',
        id: seq,
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'SuperBaileys', version: '1.0.0' },
        },
      },
      true,
    );
    if (!reply || reply.error || !isObject(reply.result)) throw new McpError('mcp_version');
    const v = reply.result.protocolVersion;
    if (typeof v !== 'string' || !(MCP_ACCEPTED_VERSIONS as readonly string[]).includes(v)) {
      throw new McpError('mcp_version');
    }
    version = v;
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, false);
  }

  await initialize();

  return {
    redact: (text: string) => redactValues(text, secrets),
    async request(method, params) {
      for (let attempt = 0; ; attempt++) {
        seq += 1;
        try {
          const reply = await post(
            { jsonrpc: '2.0', id: seq, method, ...(params ? { params } : {}) },
            true,
          );
          if (!reply) throw new McpError('mcp_bad_response');
          if (reply.error) throw rpcError(reply.error);
          if (!isObject(reply.result)) throw new McpError('mcp_bad_response');
          return reply.result;
        } catch (err) {
          // the server ended the session: a new `initialize`, once (criterion 15)
          if (err instanceof SessionGone && attempt === 0) {
            await initialize();
            continue;
          }
          if (err instanceof SessionGone) throw new McpError('mcp_http', 404);
          throw err;
        }
      }
    },
    async close() {
      if (!sessionId) return;
      const headers: Record<string, string> = { 'mcp-session-id': sessionId };
      for (const h of target.headers) headers[h.name] = h.value;
      if (version) headers['mcp-protocol-version'] = version;
      try {
        hostCheck();
        const res = await fetch(url, {
          method: 'DELETE',
          headers,
          redirect: 'manual',
          dispatcher,
          signal: AbortSignal.timeout(Math.min(timeoutMs, 5_000)),
        });
        await res.body?.cancel().catch(() => undefined);
      } catch {
        // a session that cannot be ended expires on the server (criterion 5)
      }
      sessionId = null;
    },
  };
}

class SessionGone extends Error {}

function isBlocked(err: unknown): boolean {
  let c: unknown = err;
  for (let i = 0; i < 6 && c; i++) {
    if ((c as { code?: string }).code === 'blocked_url') return true;
    if ((c as { message?: string }).message === 'blocked_url') return true;
    c = (c as { cause?: unknown }).cause;
  }
  return false;
}

/** A tool as stored from `tools/list` (criteria 5, 11); null when it has no usable name. */
export function readTool(raw: unknown): McpTool | null {
  if (!isObject(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const name = raw.name.slice(0, 200);
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? clip(raw.title.trim(), 100)
      : isObject(raw.annotations) && typeof raw.annotations.title === 'string'
        ? clip(raw.annotations.title.trim(), 100) || null
        : null;
  const description =
    typeof raw.description === 'string' ? clip(raw.description.trim(), MCP_DESCRIPTION_MAX) : '';
  const readOnly = isObject(raw.annotations) && raw.annotations.readOnlyHint === true;
  const schema = raw.inputSchema;
  let inputSchema: Record<string, unknown> = { type: 'object', properties: {} };
  let unusable: McpTool['unusable'];
  if (isObject(schema) && (schema.type === undefined || schema.type === 'object')) {
    const size = Buffer.byteLength(JSON.stringify(schema));
    if (size <= MCP_SCHEMA_MAX) inputSchema = schema;
    else unusable = 'schema';
  } else {
    unusable = 'schema';
  }
  return { name, title, description, inputSchema, readOnly, ...(unusable ? { unusable } : {}) };
}

/** "Descobrir ferramentas" (criterion 5): `tools/list` pages, at most 100 tools kept. */
export async function discoverTools(target: McpTarget, o: McpOptions = {}): Promise<McpTool[]> {
  const session = await openSession(target, o);
  try {
    const tools: McpTool[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MCP_PAGES_MAX && tools.length < MCP_TOOLS_MAX; page++) {
      const result = await session.request('tools/list', cursor ? { cursor } : undefined);
      if (!Array.isArray(result.tools)) throw new McpError('mcp_bad_response');
      for (const raw of result.tools) {
        const t = readTool(raw);
        if (!t || seen.has(t.name)) continue;
        seen.add(t.name);
        tools.push(t);
        if (tools.length >= MCP_TOOLS_MAX) break;
      }
      cursor =
        typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  } finally {
    await session.close();
  }
}

/**
 * Every header value, and the token of a `<scheme> <token>` value, replaced by `***`; the text
 * keeps its length and line breaks otherwise (tool results are long and formatted).
 */
export function redactValues(text: string, secrets: readonly string[]): string {
  let out = text;
  const parts = secrets.flatMap((v) => {
    const token = /^\S+\s+(\S+)$/.exec(v.trim())?.[1];
    return token ? [v, token] : [v];
  });
  for (const v of parts.sort((a, b) => b.length - a.length)) {
    if (v.length >= 4) out = out.split(v).join('***');
  }
  return out;
}

/** A `tools/call` result as the text the model reads (criterion 15). */
export function callResultText(result: Record<string, unknown>): McpCallResult {
  const parts: string[] = [];
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (!isObject(item)) continue;
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
    else if (item.type === 'image') parts.push('[imagem]');
    else if (item.type === 'audio') parts.push('[áudio]');
    else if (item.type === 'resource' && isObject(item.resource)) {
      parts.push(typeof item.resource.text === 'string' ? item.resource.text : '[arquivo]');
    } else if (item.type === 'resource_link') parts.push('[arquivo]');
  }
  let text = parts.join('\n\n').trim();
  if (!text && result.structuredContent !== undefined) {
    text = JSON.stringify(result.structuredContent);
  }
  return { text, isError: result.isError === true };
}

/** `tools/call` on an open session; the arguments are passed as the model sent them. */
export async function callTool(
  session: McpSession,
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const r = callResultText(await session.request('tools/call', { name, arguments: args }));
  // a server may echo a header value in its result, an error result above all (review 1)
  return session.redact ? { ...r, text: session.redact(r.text) } : r;
}
