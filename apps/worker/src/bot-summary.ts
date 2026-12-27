import { AiError } from '@superbaileys/ai';
import { type Db, prepareSummary, recordBotUsage, storeSummary } from '@superbaileys/db';
import { botSummarySchema, takeSlot } from '@superbaileys/shared';
import { UnrecoverableError } from 'bullmq';
import {
  AI_BOT_TIMEOUT_MS,
  AI_IN_FLIGHT_PER_WORKSPACE,
  type BotAiOptions,
  slotsKey,
} from './bot-ai.js';
import { conversationEvent } from './wa.js';

/**
 * `bot.summary`: one model call that sums up a service the bot closed by itself (134-continuous-bot
 * criteria 6, 7). A provider's failure stores nothing: the next service still has the quoted
 * messages. Logs and returns codes only.
 */
export async function processBotSummary(
  db: Db,
  data: unknown,
  options: BotAiOptions,
): Promise<{ status: 'busy' | 'skip' | 'done' | 'error'; tokens: number; code?: string }> {
  const parsed = botSummarySchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid bot.summary payload');
  const ref = parsed.data;
  const release = await takeSlot(
    options.redis,
    slotsKey(ref.workspaceId),
    AI_IN_FLIGHT_PER_WORKSPACE,
    // above the only call of the job
    2 * AI_BOT_TIMEOUT_MS,
  );
  if (!release) return { status: 'busy', tokens: 0 };
  try {
    const call = await prepareSummary(db, options.cipher, ref);
    if (!call) return { status: 'skip', tokens: 0 };
    const started = Date.now();
    const usage = (outcome: string, promptTokens = 0, completionTokens = 0) =>
      recordBotUsage(db, {
        workspaceId: ref.workspaceId,
        aiAgentId: call.aiAgentId,
        connectionId: call.connectionId,
        runId: ref.runId,
        model: call.model,
        promptTokens,
        completionTokens,
        durationMs: Date.now() - started,
        outcome,
      });
    try {
      const r = await options.client.chat(call.conn, {
        model: call.model,
        messages: call.messages,
        ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
        maxTokens: call.maxTokens,
      });
      await usage('ok', r.promptTokens, r.completionTokens);
      const tokens = r.promptTokens + r.completionTokens;
      const changed = await storeSummary(db, ref, r.text);
      if (!changed) return { status: 'skip', tokens };
      await options.realtime?.(conversationEvent(changed, 'message')).catch(() => undefined);
      return { status: 'done', tokens };
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      await usage(err.code);
      return { status: 'error', tokens: 0, code: err.code };
    }
  } finally {
    await release();
  }
}
