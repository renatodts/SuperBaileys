import {
  type AiClient,
  CHECK_MAX_MS,
  type ChatMessage,
  createAiClient,
  imageMessage,
  pageContent,
  parsePrivateHosts,
  readPage,
  runBotTurn,
  runToolLoop,
  searchContent,
  searchWeb,
  TURN_LIMITS,
  type WebOptions,
} from '@superbaileys/ai';
import {
  type AiPromptMessage,
  type CheckStatus,
  createToolExecutor,
  currentCall,
  isRouteCall,
  limitedSearch,
  productPhotos,
  productSearch,
  readAiAnswer,
  readLinkedPage,
  type ToolOutcome,
  WRITE_TOOLS,
} from '@superbaileys/bot-engine';
import {
  type AiCall,
  type AiResult,
  type AuthCipher,
  activeStore,
  applyAiTurn,
  applyDealFill,
  type BotOutcome,
  type CrmCall,
  type CrmOutcome,
  type Db,
  type DeferredCrm,
  type DeferredMcp,
  dealTouched,
  dryRunCrmTool,
  fillLoop,
  findKnowledge,
  prepareAiTurn,
  readFill,
  recordBotUsage,
  resumeRun,
  runCrmTool,
  searchConfigOf,
  turnIsCurrent,
  withTenant,
} from '@superbaileys/db';
import {
  BOT_AI_QUEUE,
  type BotAi,
  botAiSchema,
  botMcpSchema,
  takeSlot,
} from '@superbaileys/shared';
import { type StoreClientOptions, storeLook } from '@superbaileys/store';
import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { createMcpTurn, type McpTurn, type McpTurnOptions } from './bot-mcp.js';
import { processBotSummary } from './bot-summary.js';
import { PHOTOS_TIMEOUT_MS, type PhotoReader } from './images.js';
import { type ProductPhotoOptions, turnPhotos } from './product-photo.js';
import { type BotDeliveryOptions, conversationEvent, deliverBot, wasRetried } from './wa.js';

// The "AI chat" turn (16-ai-step, AD-036): the only place of the worker that calls a model
// (criterion 22). The answer is applied by `applyAiTurn`, which re-checks the run under lock.

/** AI turns in flight per workspace (criterion 20b, break H4). */
export const AI_IN_FLIGHT_PER_WORKSPACE = 2;
export const AI_BUSY_RETRY_MS = 3_000;
/** How often a turn looks again for a transcript or a photo it waits on (criterion 19). */
export const AI_MEDIA_WAIT_RETRY_MS = 2_000;
/** A bot call never waits longer than this (criterion 20b). */
export const AI_BOT_TIMEOUT_MS = 30_000;
/** Model calls in one turn, tool rounds, retries and empty answers included (18-ai-tools 8). */
export const AI_CALLS_PER_TURN = TURN_LIMITS.modelCalls;
export const AI_RETRY_DELAY_MS = 2_000;

export interface BotAiOptions extends BotDeliveryOptions {
  redis: Redis;
  client: AiClient;
  cipher: AuthCipher;
  retryDelayMs?: number;
  /** Tools that reach outside (18-ai-tools S2, S4); tests replace them. */
  tools?: TurnToolIo;
  /** MCP tools (35-mcp-servers); absent = an offered MCP tool answers "unavailable". */
  mcp?: McpTurnOptions;
  /** The workspace's store (119-store-product-search); absent = its tool answers an error. */
  store?: TurnStore;
  /** Where the store's photos go on their way to WhatsApp (AD-150); absent = none can be sent. */
  productPhotos?: ProductPhotoOptions;
  /** The customers' photos (76-ai-vision); absent = they stay as markers. */
  readPhoto?: PhotoReader;
  /** An earlier attempt of the job ran: a turn it stored may still owe its jobs (51 criterion 16). */
  retried?: boolean;
  /** No attempt comes after this one: a deal's fill that fails now goes on without the AI. */
  lastAttempt?: boolean;
}

/** The IO of a turn's tools besides the pure ones. */
export interface TurnToolIo {
  crm?: (
    db: Db,
    ref: BotAi,
    call: AiCall,
    tool: string,
    args: Record<string, string>,
  ) => Promise<CrmOutcome>;
  readPage?: (call: AiCall, url: string) => Promise<ToolOutcome>;
  search?: (call: AiCall, ref: BotAi, query: string) => Promise<ToolOutcome & { urls?: string[] }>;
}

const UNAVAILABLE: ToolOutcome = { content: 'erro: ferramenta indisponível', ok: false };

/** The guard's host list for pages and search (only this file imports `@superbaileys/ai`). */
export const webOptions = (privateHostsEnv: string): WebOptions => ({
  privateHosts: parsePrivateHosts(privateHostsEnv),
});

/**
 * "Read page" and "Web search" of real turns (18-ai-tools criteria 26-27, 31-33, 39): the link
 * rule, the contact's data and both limits around the guarded fetchers.
 */
export function webTools(o: {
  redis: Redis;
  settingsCipher: AuthCipher;
  web: WebOptions;
}): Required<Pick<TurnToolIo, 'readPage' | 'search'>> {
  return {
    readPage: (call, url) =>
      readLinkedPage(url, call.links, async (u) => {
        const r = await readPage(u, o.web);
        return r.ok ? { ok: true, content: pageContent(r) } : r;
      }),
    search: async (call, ref, query) => {
      const config = searchConfigOf(call.settings, o.settingsCipher);
      if (!config) return UNAVAILABLE;
      return limitedSearch({
        query,
        workspaceId: ref.workspaceId,
        limits: {
          dailyPerWorkspace: call.settings.searchDailyPerWorkspace,
          monthlyInstance: call.settings.searchMonthlyInstance,
        },
        privacy: call.privacy,
        counter: o.redis,
        now: new Date(),
        search: async (q) => {
          const r = await searchWeb(config, q, o.web);
          return r.ok
            ? { ok: true, content: searchContent(r.results), urls: r.results.map((h) => h.url) }
            : r;
        },
      });
    },
  };
}

/** What a turn reads of the workspace's store: the key's cipher and how its client behaves. */
export interface TurnStore {
  /** HKDF info `stores/v1`. */
  cipher: AuthCipher;
  client: StoreClientOptions;
  /** Ids and codes only (criterion 6). */
  onFail?: (storeId: string, code: string) => void;
}

export type BotAiStatus = 'busy' | 'wait' | 'skip' | 'done' | 'reply' | 'route' | 'error';

/** The client of bot turns: the same guard as the api, a 30 s ceiling (criterion 20b). */
export function createBotAiClient(privateHostsEnv: string, timeoutMs: number): AiClient {
  return createAiClient({
    privateHosts: parsePrivateHosts(privateHostsEnv),
    timeoutMs: Math.min(timeoutMs, AI_BOT_TIMEOUT_MS),
  });
}

export const slotsKey = (workspaceId: string) => `bot-ai:slots:${workspaceId}`;
// above the worst turn: 60 s of calls plus a last model call (capped at AI_BOT_TIMEOUT_MS, 30 s,
// whatever AI_TIMEOUT_MS says) and its tools (18 review 4, 21 review 1), then the check of the answer
const AI_SLOT_LIFETIME_MS = 240_000 + CHECK_MAX_MS;

/**
 * The turn's messages for the model, each photo beside its text. One that is not ready in time
 * leaves its message as text; the storage keys never go on.
 */
export async function withPhotos(
  messages: readonly AiPromptMessage[],
  read: PhotoReader | undefined,
  timeoutMs = PHOTOS_TIMEOUT_MS,
): Promise<{ messages: ChatMessage[]; images: number }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let images = 0;
  const out = await Promise.all(
    messages.map(async ({ image, ...text }): Promise<ChatMessage> => {
      const jpeg = image && read ? await read(image, signal).catch(() => null) : null;
      if (!jpeg) return text;
      images += 1;
      return imageMessage(text.content, jpeg);
    }),
  );
  return { messages: out, images };
}

/** One `bot.ai` job. Logs and returns codes only, never prompt or reply text (criterion 22). */
export async function processBotAi(
  db: Db,
  data: unknown,
  options: BotAiOptions,
): Promise<{
  status: BotAiStatus;
  calls: number;
  tokens: number;
  code?: string;
  /** How many photos went with the turn, and whether it went on without them (76 criterion 9). */
  images?: number;
  imagesDropped?: boolean;
  /** What the check of the answer did, and what it spent (114 criterion 8). */
  check?: CheckStatus;
  checkCalls?: number;
  checkTokens?: number;
}> {
  const parsed = botAiSchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid bot.ai payload');
  const ref: BotAi = parsed.data;
  const release = await takeSlot(
    options.redis,
    slotsKey(ref.workspaceId),
    AI_IN_FLIGHT_PER_WORKSPACE,
    AI_SLOT_LIFETIME_MS,
  );
  if (!release) return { status: 'busy', calls: 0, tokens: 0 };
  // a committed AI note is shown even when the turn stops, is stale or throws (34 break H1)
  let noteAdded = false;
  let published = false;
  let mcpTurn: McpTurn | null = null;
  try {
    const prepared = await prepareAiTurn(db, options.cipher, ref);
    if (prepared.kind === 'skip') {
      const owed = options.retried
        ? await withTenant(db, { workspaceIds: [ref.workspaceId] }, (tx) => resumeRun(tx, ref))
        : null;
      if (!owed) return { status: 'skip', calls: 0, tokens: 0 };
      await deliverBot(owed, options);
      return { status: 'done', calls: 0, tokens: 0 };
    }
    if (prepared.kind === 'wait') return { status: 'wait', calls: 0, tokens: 0 };
    if (prepared.kind === 'done') {
      await deliverBot(prepared.outcome, options);
      return { status: 'done', calls: 0, tokens: 0 };
    }
    const usage = {
      workspaceId: ref.workspaceId,
      aiAgentId: prepared.call.aiAgentId,
      connectionId: prepared.call.connectionId,
      runId: ref.runId,
      model: prepared.call.model,
    };
    // the AI fills a deal's fields and says nothing (57-flow-deal-step criterion 7)
    if (prepared.kind === 'fill') {
      const loop = await runToolLoop({
        rename: currentCall,
        client: options.client,
        ...fillLoop(prepared.call),
        onCall: (u) => recordBotUsage(db, { ...usage, ...u }),
        retryDelayMs: options.retryDelayMs ?? AI_RETRY_DELAY_MS,
      });
      const { filled, note } = readFill(loop);
      const { calls, tokens } = loop;
      const applied = await applyDealFill(db, ref, prepared.call.stepId, filled, note);
      if (!applied) return { status: 'skip', calls, tokens };
      await deliverBot(applied, options);
      return { status: 'done', calls, tokens, ...(note ? { code: note } : {}) };
    }
    const call = prepared.call;
    const io = options.tools ?? {};
    const urls: string[] = [];
    let contactChanged = false;
    if (options.mcp && call.mcp.length > 0) mcpTurn = createMcpTurn(db, ref, call, options.mcp);
    const turnMcp = mcpTurn;
    // "Simulate an attendant": tool writes wait for the reply to leave (56-bot-reevaluate S3)
    const deferred: { crm: DeferredCrm[]; mcp: DeferredMcp[]; call: CrmCall } = {
      crm: [],
      mcp: [],
      call: {
        contactId: call.contactId,
        crm: call.crm,
        offered: call.offered,
        aiAgentName: call.aiAgentName,
        flowName: call.flowName,
      },
    };
    const mcpEntries = new Map(call.mcp.map((e) => [e.modelName, e]));
    const knowledge = (query: string) =>
      findKnowledge(
        (fn) => withTenant(db, { workspaceIds: [ref.workspaceId] }, fn),
        { cipher: options.cipher, embed: options.client.embed },
        ref.workspaceId,
        query,
      );
    const { store } = options;
    // one read for the turn, the tool's and the check's (119-store-product-search criterion 6)
    const shop = store
      ? storeLook({
          open: () =>
            withTenant(db, { workspaceIds: [ref.workspaceId] }, (tx) =>
              activeStore(tx, store.cipher, ref.workspaceId),
            ),
          redis: options.redis,
          client: store.client,
          ...(store.onFail ? { onFail: store.onFail } : {}),
        })
      : undefined;
    const going =
      store && call.photos && options.productPhotos
        ? turnPhotos(
            db,
            { workspaceId: ref.workspaceId, numberId: call.photos.numberId },
            store.client,
            options.productPhotos,
          )
        : null;
    const photo = shop
      ? productPhotos({
          look: shop,
          max: call.photos?.max ?? 0,
          prepare: async (p) => (going ? going.prepare(p) : false),
        })
      : null;
    const execute = createToolExecutor({
      offered: new Set(call.offered),
      skills: call.skills,
      timeZone: call.timeZone,
      now: () => new Date(),
      crm: async (tool, args) => {
        if (call.simulate && !io.crm && WRITE_TOOLS.includes(tool)) {
          const r = await dryRunCrmTool(db, ref, call, tool, args, deferred.crm);
          if (r.ok) {
            deferred.crm.push({
              tool,
              args,
              ...(r.pipelineId ? { pipelineId: r.pipelineId } : {}),
              ...(r.deal ? { deal: r.deal } : {}),
            });
          }
          return r;
        }
        const r = await (io.crm ?? runCrmTool)(db, ref, call, tool, args);
        if (r.contactChanged) contactChanged = true;
        if (r.noteAdded) noteAdded = true;
        // the boards open refresh as with a deal of the flow (87-bot-deal-fields criterion 15)
        const dealId = dealTouched(tool, r);
        if (dealId && call.contactId && options.realtime) {
          const { workspaceId } = ref;
          await options
            .realtime({ workspaceId, kind: 'deal', dealId, contactId: call.contactId })
            .catch(() => undefined);
        }
        return r;
      },
      readPage: async (url) => (io.readPage ? io.readPage(call, url) : UNAVAILABLE),
      search: async (query) => {
        if (!io.search) return UNAVAILABLE;
        const r = await io.search(call, ref, query);
        urls.push(...(r.urls ?? []));
        call.links.push(...(r.urls ?? []));
        return r;
      },
      // 36-knowledge-base criteria 9, 12: read only, under the conversation's tenant
      knowledge: async (query) => ({ content: await knowledge(query), ok: true }),
      ...(shop && photo
        ? {
            products: productSearch(shop),
            photo: photo.send,
          }
        : {}),
      ...(turnMcp
        ? {
            mcp: async (name: string, args: Record<string, unknown>) => {
              const e = mcpEntries.get(name);
              if (call.simulate && e && !e.readOnly && e.runMode === 'after_send') {
                if (deferred.mcp.length >= MCP_DEFERRED_MAX) {
                  return { content: 'erro: ações agendadas demais neste turno', ok: false };
                }
                deferred.mcp.push({ entry: e, args });
                return { content: MCP_DEFERRED_TEXT, ok: true };
              }
              return turnMcp.exec(name, args);
            },
          }
        : {}),
    });
    const seen = await withPhotos(call.messages, options.readPhoto);
    const loop = await runBotTurn({
      client: options.client,
      conn: call.conn,
      request: {
        model: call.model,
        messages: seen.messages,
        ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
        maxTokens: call.maxTokens,
        tools: call.tools,
      },
      isFinal: (name) => isRouteCall(call.step, name),
      execute,
      imagesFit: (tokens) => tokens < call.photoTokensLeft,
      onCall: (u) => recordBotUsage(db, { ...usage, ...u }),
      retryDelayMs: options.retryDelayMs ?? AI_RETRY_DELAY_MS,
      ...(call.checkTokensLeft !== undefined
        ? {
            check: {
              tokensLeft: call.checkTokensLeft,
              readOnlyMcp: new Set(call.mcp.filter((e) => e.readOnly).map((e) => e.modelName)),
              knowledge,
              ...(shop ? { shop } : {}),
              ...(photo ? { dropPhotos: photo.drop } : {}),
              current: () => turnIsCurrent(db, ref),
              onCall: (u) => recordBotUsage(db, { ...usage, ...u }, new Date(), 'check'),
            },
          }
        : {}),
    });
    const spent = {
      calls: loop.calls,
      tokens: loop.tokens,
      ...(seen.images > 0 ? { images: seen.images } : {}),
      ...(loop.imagesDropped ? { imagesDropped: true } : {}),
      ...(loop.kind === 'answer' && loop.check ? { check: loop.check.status } : {}),
      ...(loop.kind === 'answer' && loop.checkSpent
        ? { checkCalls: loop.checkSpent.calls, checkTokens: loop.checkSpent.tokens }
        : {}),
    };
    // a write tool found the conversation changed: nothing is applied (criterion 14)
    if (loop.kind === 'stopped') return { status: 'skip', ...spent };
    // the history names only tools this turn offered (review 3)
    const offered = new Set(call.offered);
    const used = loop.tools.filter((t) => offered.has(t.name)).map((t) => t.name);
    const photos = loop.kind === 'answer' ? (going?.take(loop.photos) ?? []) : [];
    const extras = { toolsUsed: used, urls, photos };
    let final: AiResult;
    if (loop.kind === 'error') final = { error: loop.code, ...extras };
    else {
      const choice = readAiAnswer(call.step, loop.answer);
      final = choice ? { choice, ...extras } : { error: 'empty_answer', ...extras };
    }
    const applied: BotOutcome = await applyAiTurn(db, ref, call, final, deferred);
    const outcome =
      contactChanged && !applied.contactId ? { ...applied, contactId: call.contactId } : applied;
    await deliverBot(outcome, options);
    if (outcome.changed) published = true;
    if ('error' in final) return { status: 'error', ...spent, code: final.error };
    return { status: final.choice.kind === 'reply' ? 'reply' : 'route', ...spent };
  } catch (err) {
    // the last attempt of a fill failed: the flow goes on with the written fields (57 criterion 7b)
    const applied = options.lastAttempt
      ? await applyDealFill(db, ref, undefined, null, 'ai_failed')
      : null;
    if (!applied) throw err;
    await deliverBot(applied, options);
    return { status: 'done', calls: 0, tokens: 0, code: 'ai_failed' };
  } finally {
    await mcpTurn?.close();
    if (noteAdded && !published && options.realtime) {
      await options.realtime(conversationEvent(ref, 'message')).catch(() => undefined);
    }
    await release();
  }
}

/** The model's answer to an MCP write that waits for the reply (56-bot-reevaluate criterion 12). */
export const MCP_DEFERRED_TEXT = 'agendado: será executado quando a resposta for enviada';
export const MCP_DEFERRED_MAX = 20;

/**
 * `bot.mcp`: the deferred MCP writes of a committed turn (56-bot-reevaluate criterion 12), each
 * through the run's write ledger, so a retried job never repeats one. Logs codes only.
 */
export async function processBotMcp(
  db: Db,
  data: unknown,
  options: BotAiOptions,
): Promise<{ status: 'done' | 'skip'; calls: number }> {
  const parsed = botMcpSchema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('invalid bot.mcp payload');
  const job = parsed.data;
  // a committed write must not vanish quietly: the job fails and stays a day (review 10)
  if (!options.mcp) throw new UnrecoverableError('mcp_unavailable');
  const ref = {
    workspaceId: job.workspaceId,
    conversationId: job.conversationId,
    runId: job.runId,
    turn: job.turn,
  };
  const turn = createMcpTurn(
    db,
    ref,
    { mcp: job.calls.map((c) => c.entry), flowName: job.flowName, aiAgentName: job.aiAgentName },
    options.mcp,
    true,
  );
  let calls = 0;
  try {
    for (const c of job.calls) {
      const r = await turn.exec(c.entry.modelName, c.args);
      calls += 1;
      if (r.stop) break;
    }
  } finally {
    await turn.close();
  }
  return { status: 'done', calls };
}

/** The `bot-ai` consumer; a busy workspace's job goes back to delayed (criterion 20b). */
export function startBotAiWorker(db: Db, options: BotAiOptions & { concurrency?: number }): Worker {
  return new Worker(
    BOT_AI_QUEUE,
    async (job: Job, token?: string) => {
      if ((job.data as { type?: string } | null)?.type === 'bot.mcp') {
        return processBotMcp(db, job.data, options);
      }
      if ((job.data as { type?: string } | null)?.type === 'bot.summary') {
        const done = await processBotSummary(db, job.data, options);
        if (done.status !== 'busy') return done;
        await job.moveToDelayed(Date.now() + AI_BUSY_RETRY_MS, token);
        throw new DelayedError();
      }
      const r = await processBotAi(db, job.data, {
        ...options,
        retried: wasRetried(job),
        lastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      });
      if (r.status === 'busy') {
        await job.moveToDelayed(Date.now() + AI_BUSY_RETRY_MS, token);
        throw new DelayedError();
      }
      // a customer's audio is still being transcribed (27-audio-transcription criterion 19) or a
      // photo downloaded (76-ai-vision criterion 6)
      if (r.status === 'wait') {
        await job.moveToDelayed(Date.now() + AI_MEDIA_WAIT_RETRY_MS, token);
        throw new DelayedError();
      }
      return r;
    },
    {
      connection: options.redis.duplicate(),
      prefix: options.prefix,
      concurrency: options.concurrency ?? 10,
    },
  );
}
