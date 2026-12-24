import {
  callTool,
  McpError,
  type McpSession,
  type McpTarget,
  openSession,
  parsePrivateHosts,
} from '@superbaileys/ai';
import {
  ERR_MCP_DAILY,
  ERR_UNAVAILABLE,
  mcpCallKey,
  mcpFailureText,
  mcpResultText,
  type ToolOutcome,
} from '@superbaileys/bot-engine';
import {
  type AiCall,
  type AiTurnRef,
  type AuthCipher,
  beginMcpCall,
  type Db,
  endMcpCall,
  type McpEntry,
  recordMcpStatus,
  withTenant,
} from '@superbaileys/db';
import type { Redis } from 'ioredis';

// MCP tools of a real AI turn (35-mcp-servers criteria 15-17, 16a-16c, 22, 24a): one session per
// server per turn, the turn checked and a write recorded before each request, a global server's
// daily calls per workspace counted, a workspace server's status kept, failures logged by code only.

export type McpOpen = (target: McpTarget) => Promise<McpSession>;

export interface McpTurnOptions {
  redis: Redis;
  /** HKDF info `mcp_servers/v1`. */
  cipher: AuthCipher;
  /** `AI_PRIVATE_HOSTS`, allowed for global servers only (criterion 24). */
  privateHosts: readonly string[];
  /** Tests only: a session against a local server. */
  open?: McpOpen;
  log?: (fields: { serverId: string; tool: string; code: string }) => void;
}

export interface McpTurn {
  exec: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
  close: () => Promise<void>;
}

const STOP: ToolOutcome = { content: 'erro: a conversa mudou', ok: false, stop: true };

/** `mcp:daily:<server>:<workspace>:<yyyy-mm-dd>` (UTC), kept two days. */
export const mcpDailyKey = (serverId: string, workspaceId: string, now = new Date()) =>
  `mcp:daily:${serverId}:${workspaceId}:${now.toISOString().slice(0, 10)}`;

export function mcpTurnOptions(o: {
  redis: Redis;
  cipher: AuthCipher;
  privateHostsEnv: string;
}): McpTurnOptions {
  return { redis: o.redis, cipher: o.cipher, privateHosts: parsePrivateHosts(o.privateHostsEnv) };
}

export function createMcpTurn(
  db: Db,
  ref: AiTurnRef,
  call: Pick<AiCall, 'mcp' | 'flowName' | 'aiAgentName'>,
  o: McpTurnOptions,
  /** The deferred writes of a committed turn (56-bot-reevaluate criterion 12). */
  deferred = false,
): McpTurn {
  const open: McpOpen = o.open ?? ((t) => openSession(t));
  const sessions = new Map<string, Promise<McpSession>>();
  const byName = new Map(call.mcp.map((e) => [e.modelName, e]));
  const names = { flowName: call.flowName, aiAgentName: call.aiAgentName };

  const status = async (e: McpEntry, code: string) => {
    if (e.global) return;
    // the runtime role may write workspace rows only; its own transaction (break H1)
    await withTenant(db, { workspaceIds: [ref.workspaceId] }, (tx) =>
      recordMcpStatus(tx, e.serverId, code),
    ).catch(() => undefined);
  };

  const fail = async (e: McpEntry, code: string) => {
    o.log?.({ serverId: e.serverId, tool: e.tool, code });
    await status(e, code);
  };

  /** Counts the call in the server's day for the workspace; false past the limit (24a). */
  const withinDaily = async (e: McpEntry) => {
    if (!e.global || e.dailyPerWorkspace === null) return true;
    if (e.dailyPerWorkspace <= 0) return false;
    const key = mcpDailyKey(e.serverId, ref.workspaceId);
    const n = await o.redis.incr(key);
    if (n === 1) await o.redis.expire(key, 2 * 86_400);
    return n <= e.dailyPerWorkspace;
  };

  const exec = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    const e = byName.get(name);
    if (!e) return { content: ERR_UNAVAILABLE, ok: false };
    // the daily limit first: a refused call is not a call, so nothing is recorded (review 2)
    if (!(await withinDaily(e))) return { content: ERR_MCP_DAILY, ok: false };
    const key = mcpCallKey(e.serverId, e.tool, args);
    const begun = await beginMcpCall(db, o.cipher, ref, e, key, names, deferred);
    if (begun.kind === 'stop') return STOP;
    if (begun.kind === 'repeat') return { content: begun.text, ok: false };
    if (begun.kind === 'gone') return { content: ERR_UNAVAILABLE, ok: false };
    const write = !e.readOnly;
    const end = (s: 'ok' | 'failed', text: string) =>
      write ? endMcpCall(db, ref, key, s, text) : Promise.resolve();
    if (begun.kind === 'unreadable') {
      await fail(e, 'mcp_key_unreadable');
      await end('failed', '');
      return { content: mcpFailureText('mcp_key_unreadable', undefined, false), ok: false };
    }
    const target = begun.target;
    try {
      let session = sessions.get(e.serverId);
      if (!session) {
        session = open({ ...target, privateHosts: e.global ? o.privateHosts : [] });
        sessions.set(e.serverId, session);
        // a failed open is tried again by the next call of the turn
        session.catch(() => sessions.delete(e.serverId));
      }
      const r = await callTool(await session, e.tool, args);
      const text = mcpResultText(r);
      await end('ok', text);
      await status(e, 'ok');
      return { content: text, ok: !r.isError };
    } catch (err) {
      if (!(err instanceof McpError)) throw err;
      const code = err.statusCode;
      await fail(e, code);
      const text = mcpFailureText(err.code, err.serverMessage, write);
      // a write that may have run stays `started`: a retry answers "I don't know if it finished" (16c)
      const maybeDone = write && (err.code === 'mcp_timeout' || err.code === 'mcp_unreachable');
      if (!maybeDone) await end(err.code === 'mcp_rpc' ? 'ok' : 'failed', text);
      return { content: text, ok: false };
    }
  };

  const close = async () => {
    for (const s of sessions.values()) {
      await s.then((x) => x.close()).catch(() => undefined);
    }
  };

  return { exec, close };
}
