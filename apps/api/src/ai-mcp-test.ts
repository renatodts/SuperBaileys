import { callTool, McpError, type McpSession, type McpTarget, openSession } from '@superbaileys/ai';
import {
  mcpFailureText,
  mcpResultText,
  mcpSimulatedText,
  type ToolOutcome,
} from '@superbaileys/bot-engine';
import {
  type AuthCipher,
  AuthKeyUnreadableError,
  type McpEntry,
  mcpCallTarget,
  type Tx,
} from '@superbaileys/db';

// MCP tools in "Testar" (35-mcp-servers criterion 20): a company server's read-only tool runs
// for real, one session per server per test; any other tool, and every global server's tool,
// only says what it would call (a global key is not spent on tests, break H2).

export type McpOpen = (target: McpTarget) => Promise<McpSession>;

export function createTestMcp(o: {
  entries: McpEntry[];
  cipher: AuthCipher | undefined;
  read: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  open?: McpOpen;
}) {
  const open: McpOpen = o.open ?? ((t) => openSession(t));
  const sessions = new Map<string, Promise<McpSession>>();
  const byName = new Map(o.entries.map((e) => [e.modelName, e]));

  const exec = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    const e = byName.get(name);
    if (!e) return { content: 'erro: ferramenta indisponível', ok: false };
    if (e.global || !e.readOnly || !o.cipher) {
      return { content: mcpSimulatedText(e.tool, e.serverName), ok: true, simulated: true };
    }
    const cipher = o.cipher;
    try {
      let session = sessions.get(e.serverId);
      if (!session) {
        session = o
          .read((tx) => mcpCallTarget(tx, cipher, e))
          .then((t) => {
            if (!t) throw new McpError('mcp_unreachable');
            return open({ ...t, privateHosts: [] });
          });
        sessions.set(e.serverId, session);
      }
      const r = await callTool(await session, e.tool, args);
      return { content: mcpResultText(r), ok: !r.isError };
    } catch (err) {
      if (err instanceof McpError) {
        return { content: mcpFailureText(err.code, err.serverMessage, false), ok: false };
      }
      if (err instanceof AuthKeyUnreadableError) {
        return { content: mcpFailureText('mcp_key_unreadable', undefined, false), ok: false };
      }
      throw err;
    }
  };

  const close = async () => {
    for (const s of sessions.values()) {
      await s.then((x) => x.close()).catch(() => undefined);
    }
  };

  const labels = new Map(o.entries.map((e) => [e.modelName, e.label]));
  return { exec, close, labels };
}
