import {
  ATTENDANT_TOOL,
  botFollowUp,
  type CheckedCall,
  changesThings,
  claimsPhoto,
  correctionNotice,
  currentCall,
  HAND_OFF_TEXT,
  handOffSummary,
  KNOWLEDGE_TOOL,
  needsCheck,
  PRODUCTS_TOOL,
  photosOfCalls,
  photoText,
  type ReplyCheck,
  type ReplyProblem,
  readCorrection,
  readerMessages,
  readReplyVerdict,
  riskySentences,
  type ShopLook,
  SUMMARY_ARG,
  saysWrongPhoto,
  settleFollowUp,
  shopList,
  verdictTool,
} from '@superbaileys/bot-engine';
import { type ChatMessage, type ChatResult, withoutImages } from './client.js';
import { AiError } from './errors.js';
import {
  type CallUsage,
  type LoopInput,
  type LoopLimits,
  type LoopResult,
  runToolLoop,
  TOOL_LIMIT_TEXT,
  TOOL_TIME_TEXT,
  type ToolRun,
} from './loop.js';

// One turn of an AI agent, from the customer's message to the answer that leaves
// (114-check-before-answer, AD-137): the tool loop, the follow-up (AD-071), the check of the answer
// and its one correction. The worker and both "Test" chats run it, so what is tested is what a
// customer gets.

/** The reader's one call. */
export const CHECK_CALL_MS = 15_000;
/** The agent's correction: calls to look something up and answer. */
export const FIX_LIMITS: LoopLimits = { toolCalls: 4, modelCalls: 3, deadlineMs: 25_000 };
/** What the check may add to a turn; whoever holds a slot for the turn adds it. */
export const CHECK_MAX_MS = CHECK_CALL_MS + FIX_LIMITS.deadlineMs;
/** The reader's own limit: an agent's may be too short for a verdict. */
const VERDICT_TOKENS = 2_000;

export interface BotTurnInput extends Omit<LoopInput, 'followUp' | 'rename' | 'closes'> {
  /** Absent: the agent's switch is off. */
  check?: {
    /** Tokens the workspace may still spend this month before checks stop (criterion 6). */
    tokensLeft: number;
    /** MCP tools that change nothing, by model name. */
    readOnlyMcp: ReadonlySet<string>;
    /** The knowledge base, when the agent has it. */
    knowledge?: (query: string) => Promise<string>;
    /** The store of the workspace, as this turn read it or reads it now (AD-140). */
    shop?: ShopLook;
    /** Frees the places of the photos chosen so far: the reader refused them (AD-150). */
    dropPhotos?: () => void;
    /** Whether the turn is still the conversation's current one; asked before each step. */
    current?: () => Promise<boolean>;
    /** One usage row for each call of the check. */
    onCall?: (usage: CallUsage) => Promise<void>;
  };
}

export interface CheckSpent {
  calls: number;
  tokens: number;
}

export type BotTurnResult =
  | (Extract<LoopResult, { kind: 'answer' }> & {
      /** What the check did; absent when the answer needed none. */
      check?: ReplyCheck;
      checkSpent?: CheckSpent;
      /** Addresses of the store's photos that leave with the answer (AD-150). */
      photos: string[];
    })
  | Exclude<LoopResult, { kind: 'answer' }>;

const REFUSED: ToolRun = { content: 'erro: ferramenta indisponível', ok: false };

/** Runs a turn; `answer` of the result is the one that leaves. */
export async function runBotTurn(input: BotTurnInput): Promise<BotTurnResult> {
  const { check, ...loopInput } = input;
  const offered = (input.request.tools ?? []).map((t) => t.name);
  const calls: CheckedCall[] = [];
  const loop = await runToolLoop({
    ...loopInput,
    rename: currentCall,
    followUp: botFollowUp(offered),
    execute: async (call) => {
      const r = await input.execute(call);
      calls.push({
        name: call.function.name,
        arguments: call.function.arguments,
        content: r.content,
        ok: r.ok,
        ...(r.simulated ? { simulated: true } : {}),
      });
      return r;
    },
  });
  const chosen = photosOfCalls(calls);
  // a photo was chosen and nothing said with it: the photo is the answer
  const first =
    loop.kind === 'error' && loop.code === 'empty_answer' && chosen.length > 0
      ? { ...loop, kind: 'answer' as const, answer: wordless() }
      : loop;
  if (first.kind !== 'answer') return first;
  // calls that the turn's own limits refused never ran, and count as refused
  for (const t of first.tools) {
    if (t.content === TOOL_LIMIT_TEXT || t.content === TOOL_TIME_TEXT) {
      calls.push({ name: t.name, arguments: '{}', content: t.content, ok: false });
    }
  }
  const said = settleFollowUp(first);
  const answer =
    chosen.length > 0 && !said.text.trim() && said.toolCalls.length === 0
      ? { ...said, text: photoText(chosen.length) }
      : said;
  const settled = { ...first, answer, photos: chosen };
  if (!check || !needsCheck(answer.text, calls, check.readOnlyMcp)) return settled;
  if (first.tokens >= check.tokensLeft) {
    return { ...settled, check: { status: 'skipped', problems: [], reason: 'limit' } };
  }

  const spent: CheckSpent = { calls: 0, tokens: 0 };
  const count = async (u: CallUsage) => {
    spent.calls += 1;
    spent.tokens += u.promptTokens + u.completionTokens;
    await check.onCall?.(u);
  };
  const current = check.current ?? (async () => true);

  let problems: ReplyProblem[] | null = null;
  let wrongPhoto = false;
  try {
    if (!(await current())) return settled;
    const verdict = await readReply(input, check, answer, calls, count);
    problems = verdict.problems;
    wrongPhoto = verdict.wrongPhoto;
  } catch {
    // whatever broke, the answer that was ready leaves (criterion 3)
  }
  if (!problems) {
    return {
      ...settled,
      check: { status: 'skipped', problems: [], reason: 'failed' },
      checkSpent: spent,
    };
  }
  const found = problems.map((p) => p.what);
  if (problems.length === 0) {
    return { ...settled, check: { status: 'ok', problems: [] }, checkSpent: spent };
  }

  /** The correction's loop, or null when it broke. */
  let fix: { loop: LoopResult; answer: ChatResult | null; photos: string[] } | null = null;
  try {
    if (!(await current())) return { ...settled, checkSpent: spent };
    if (wrongPhoto) check.dropPhotos?.();
    fix = await correct(input, first, answer, calls, problems, check.readOnlyMcp, count, {
      chosen,
      wrong: wrongPhoto,
    });
  } catch {
    // the first answer is known to be wrong: the fixed text below takes its place (criterion 5)
  }
  // a write it asked for was refused: the history must not list it as used
  const looked = (fix?.loop.tools ?? []).filter((t) => !changesThings(t.name, check.readOnlyMcp));
  const tools = [...first.tools, ...looked];
  const going = [...new Set([...(wrongPhoto ? [] : chosen), ...(fix?.photos ?? [])])];
  /** Its photo was refused and no other goes, but the text still shows one. */
  const promises = (text: string) => wrongPhoto && going.length === 0 && claimsPhoto(text);
  const end = (out: ChatResult, status: ReplyCheck['status']): BotTurnResult => ({
    ...settled,
    answer: out,
    tools,
    photos: status === 'handed_off' ? [] : going,
    check: {
      status,
      problems: found,
      ...(status === 'kept' ? {} : { first: answer.text }),
    },
    checkSpent: spent,
  });
  const next = fix?.answer;
  if (next) {
    const said = readCorrection(next.text);
    const text = said === 'text' ? next.text : '';
    if (next.toolCalls.length > 0) {
      // the customer always reads that someone is coming (AD-071)
      const toPerson = next.toolCalls.some((c) => c.function.name === ATTENDANT_TOOL);
      return end({ ...next, text: text || (toPerson ? HAND_OFF_TEXT : '') }, 'fixed');
    }
    if (said === 'kept' && !promises(answer.text)) return end(answer, 'kept');
    // the route it had chosen still stands
    if (text && !promises(text))
      return end({ ...next, text, toolCalls: answer.toolCalls }, 'fixed');
  }
  const attendant = input.isFinal(ATTENDANT_TOOL);
  return end(
    {
      ...answer,
      text: HAND_OFF_TEXT,
      finishReason: 'stop',
      toolCalls: attendant
        ? [
            {
              id: '',
              type: 'function',
              function: {
                name: ATTENDANT_TOOL,
                arguments: JSON.stringify({ [SUMMARY_ARG]: handOffSummary(problems) }),
              },
            },
          ]
        : [],
    },
    'handed_off',
  );
}

const wordless = (): ChatResult => ({
  text: '',
  toolCalls: [],
  finishReason: 'stop',
  promptTokens: 0,
  completionTokens: 0,
});

const routeOf = (input: BotTurnInput, answer: ChatResult) =>
  answer.toolCalls.find((c) => input.isFinal(c.function.name))?.function ?? null;

const contentText = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : '');

/** The second reader: one call with a clean context; `problems` is null when it gave no usable verdict. */
async function readReply(
  input: BotTurnInput,
  check: NonNullable<BotTurnInput['check']>,
  answer: ChatResult,
  calls: readonly CheckedCall[],
  count: (u: CallUsage) => Promise<void>,
): Promise<{ problems: ReplyProblem[] | null; wrongPhoto: boolean }> {
  const now = input.now ?? Date.now;
  const tools = input.request.tools ?? [];
  const query = riskySentences(answer.text).join(' ') || answer.text;
  const passages =
    check.knowledge && tools.some((t) => t.name === KNOWLEDGE_TOOL)
      ? await check.knowledge(query)
      : null;
  const shop = await shopPart(input, check.shop, answer.text);
  const route = routeOf(input, answer);
  const about = tools.find((t) => t.name === route?.name)?.description ?? '';
  const t0 = now();
  let r: ChatResult;
  try {
    r = await input.client.chat(input.conn, {
      model: input.request.model,
      messages: readerMessages({
        messages: withoutImages(input.request.messages).map((m) => ({
          role: m.role,
          content: contentText(m),
        })),
        calls,
        passages,
        shop,
        reply: answer.text,
        route: route ? { ...route, about } : null,
      }),
      maxTokens: VERDICT_TOKENS,
      tools: [verdictTool(photosOfCalls(calls).length > 0)],
      timeoutMs: CHECK_CALL_MS,
    });
  } catch (err) {
    if (err instanceof AiError) {
      await count({
        promptTokens: 0,
        completionTokens: 0,
        durationMs: now() - t0,
        outcome: err.code,
      });
    }
    throw err;
  }
  await count({
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    durationMs: now() - t0,
    outcome: 'ok',
  });
  return { problems: readReplyVerdict(r.toolCalls), wrongPhoto: saysWrongPhoto(r.toolCalls) };
}

/** The store's products for the reader; null when the turn has no store or it does not answer. */
async function shopPart(
  input: BotTurnInput,
  look: ShopLook | undefined,
  reply: string,
): Promise<string | null> {
  if (!look || !(input.request.tools ?? []).some((t) => t.name === PRODUCTS_TOOL)) return null;
  const r = await look();
  if (!r.ok) return null;
  const customer = input.request.messages.filter((m) => m.role === 'user').slice(-3);
  const said = withoutImages(customer).map(contentText);
  return shopList(r.products, r.currency, [reply, ...said].join(' '));
}

/** The agent answers once more, from what it already knows, with tools that change nothing. */
async function correct(
  input: BotTurnInput,
  first: LoopResult,
  answer: ChatResult,
  calls: readonly CheckedCall[],
  problems: readonly ReplyProblem[],
  readOnlyMcp: ReadonlySet<string>,
  onCall: (u: CallUsage) => Promise<void>,
  photos: { chosen: readonly string[]; wrong: boolean },
) {
  const { imagesFit } = input;
  const looked: CheckedCall[] = [];
  const changes = (name: string) => changesThings(name, readOnlyMcp);
  const loop = await runToolLoop({
    client: input.client,
    conn: input.conn,
    request: {
      ...input.request,
      // the text alone: a route call with no result after it is refused by providers
      messages: [
        ...first.messages,
        { role: 'assistant', content: answer.text },
        {
          role: 'user',
          content: correctionNotice({
            problems,
            route: routeOf(input, answer),
            writes: calls.filter((c) => c.ok && changes(c.name)),
            attendant: input.isFinal(ATTENDANT_TOOL),
            ...(photos.chosen.length > 0
              ? { photos: photos.wrong ? ('dropped' as const) : ('go' as const) }
              : {}),
          }),
        },
      ],
      tools: (input.request.tools ?? []).filter((t) => !changes(t.name)),
      timeoutMs: FIX_LIMITS.deadlineMs,
    },
    limits: FIX_LIMITS,
    isFinal: input.isFinal,
    // the model may still name a tool it saw earlier in the turn
    execute: async (call) => {
      if (changes(call.function.name)) return REFUSED;
      const r = await input.execute(call);
      looked.push({ ...call.function, content: r.content, ok: r.ok });
      return r;
    },
    rename: currentCall,
    ...(imagesFit ? { imagesFit: (tokens: number) => imagesFit(first.tokens + tokens) } : {}),
    onCall,
    ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
    ...(input.now ? { now: input.now } : {}),
  });
  return {
    loop,
    answer: loop.kind === 'answer' ? loop.answer : null,
    photos: photosOfCalls(looked),
  };
}
