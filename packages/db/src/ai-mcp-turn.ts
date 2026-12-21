import {
  ACTIONS_KEPT,
  clip,
  MCP_CALLS_KEPT,
  MCP_SAVED_RESULT_MAX,
  mcpRepeatText,
  type RunState,
} from '@superbaileys/bot-engine';
import { eq } from 'drizzle-orm';
import { type McpEntry, type McpHeader, mcpCallTarget } from './ai-mcp.js';
import { activeRun, event, isOneToOne, lockConversation } from './bot.js';
import type { AiTurnRef } from './bot-ai.js';
import type { Db } from './client.js';
import { NIL_UUID } from './groups.js';
import { botRuns, contacts } from './schema.js';
import { withTenant } from './tenant.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// One MCP call of a real AI turn (35-mcp-servers criteria 15, 16, 16a-16c). Before the request,
// under the conversation's lock: the turn checks of AD-038 criterion 14, the write ledger in the
// run and the history event of a write. After it: the ledger entry's end. The request itself runs
// outside any transaction (it may take 15 s).

export type McpBegin =
  | { kind: 'stop' }
  | { kind: 'repeat'; text: string }
  | { kind: 'unreadable' }
  | { kind: 'gone' }
  | { kind: 'go'; target: { url: string; headers: McpHeader[] } };

const ctxOf = (r: AiTurnRef) => ({ agencyId: r.agencyId, companyIds: [r.companyId] });

/**
 * Checks the turn and, for a tool that may change something (not `readOnlyHint`), records the
 * call as `started` with its `MCP <server>: <tool>` label in `aiActions` and the history, all in
 * one transaction (criterion 16a). A key already in the run makes no request (16b).
 */
export async function beginMcpCall(
  appDb: Db,
  cipher: AuthCipher,
  ref: AiTurnRef,
  entry: McpEntry,
  key: string,
  names: { flowName: string; aiAgentName: string },
  /**
   * A write deferred until its turn's messages left (56-bot-reevaluate criterion 12): the turn was
   * committed, so the run may have moved on or ended (a handoff); only the run itself is checked.
   */
  deferred = false,
): Promise<McpBegin> {
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    const c = await lockConversation(tx, ref.conversationId);
    if (!c) return { kind: 'stop' };
    let run: typeof botRuns.$inferSelect | null | undefined;
    if (deferred) {
      [run] = await tx.select().from(botRuns).where(eq(botRuns.id, ref.runId)).for('update');
      if (!run || run.conversationId !== c.id) return { kind: 'stop' };
    } else {
      if (c.ownerType !== 'bot' || c.botOff) return { kind: 'stop' };
      run = await activeRun(tx, c.id);
      if (!run || run.id !== ref.runId || run.turn !== ref.turn) return { kind: 'stop' };
    }
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(eq(contacts.id, c.contactId ?? NIL_UUID))
      .for('update');
    if (!contact || contact.botDisabled || !isOneToOne(contact)) return { kind: 'stop' };

    let target: Awaited<ReturnType<typeof mcpCallTarget>>;
    try {
      target = await mcpCallTarget(tx, cipher, entry);
    } catch (err) {
      if (err instanceof AuthKeyUnreadableError || err instanceof SyntaxError) {
        return { kind: 'unreadable' };
      }
      throw err;
    }
    if (!target) return { kind: 'gone' };
    if (entry.readOnly) return { kind: 'go', target };

    const state = run.state as RunState;
    const seen = (state.aiMcp ?? []).find((e) => e.key === key);
    if (seen) return { kind: 'repeat', text: mcpRepeatText(seen) };
    const aiMcp = [
      ...(state.aiMcp ?? []),
      { turn: run.turn, key, label: entry.label, status: 'started' as const },
    ].slice(-MCP_CALLS_KEPT);
    const aiActions = [...(state.aiActions ?? []), entry.label].slice(-ACTIONS_KEPT);
    await tx
      .update(botRuns)
      .set({ state: { ...state, aiMcp, aiActions } })
      .where(eq(botRuns.id, run.id));
    // the history shows the call even when the turn is discarded afterwards (16a)
    await event(tx, c, {
      event: 'bot_tools',
      agentName: names.flowName,
      aiAgentName: names.aiAgentName,
      tools: [entry.label],
    });
    return { kind: 'go', target };
  });
}

/**
 * Ends a write call's ledger entry (criterion 16a): `ok` with the first 300 characters of the
 * result, or `failed`. A call that may have run (timeout) stays `started` and is not ended. The
 * entry is found by run and key, whatever happened to the turn meanwhile.
 */
export async function endMcpCall(
  appDb: Db,
  ref: AiTurnRef,
  key: string,
  status: 'ok' | 'failed',
  result: string,
): Promise<void> {
  await withTenant(appDb, ctxOf(ref), async (tx) => {
    const [run] = await tx.select().from(botRuns).where(eq(botRuns.id, ref.runId)).for('update');
    if (!run) return;
    const state = run.state as RunState;
    const list = state.aiMcp ?? [];
    if (!list.some((e) => e.key === key && e.status === 'started')) return;
    const aiMcp = list.map((e) =>
      e.key === key && e.status === 'started'
        ? {
            ...e,
            status,
            ...(status === 'ok' ? { result: clip(result, MCP_SAVED_RESULT_MAX) } : {}),
          }
        : e,
    );
    await tx
      .update(botRuns)
      .set({ state: { ...state, aiMcp } })
      .where(eq(botRuns.id, run.id));
  });
}
