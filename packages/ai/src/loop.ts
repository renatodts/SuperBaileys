import {
  type AiClient,
  type ChatMessage,
  type ChatRequest,
  type ChatResult,
  hasImages,
  type ToolCall,
  withoutImages,
} from './client.js';
import { AiError } from './errors.js';
import type { Connection } from './presets.js';

// The tool loop of one AI turn (18-ai-tools door 4, AD-038): call the model, run the tools it
// asks for, give it the results, call again, until it answers with text or a final (route) call
// or a limit is reached. The worker's real turn and the api's "Test" both run it.

export interface LoopLimits {
  /** Tool executions per turn (criterion 8). */
  toolCalls: number;
  /**
   * Model calls per turn, failures and empty answers included; the one that repeats a refused
   * request without its images may come after the limits (76-ai-vision criterion 7).
   */
  modelCalls: number;
  /** The whole turn, checked before each model call. */
  deadlineMs: number;
}

/** A tool call refused because the turn's 60 s are spent. */
export const TOOL_TIME_TEXT = 'erro: limite de tempo do turno';
export const TURN_LIMITS: LoopLimits = { toolCalls: 8, modelCalls: 6, deadlineMs: 60_000 };
/** A failed call is retried once; an empty answer once (16-ai-step criterion 18). */
export const LOOP_FAILURES = 2;
export const LOOP_EMPTIES = 2;
/** The longest a follow-up call may take unless the caller says otherwise (AD-071). */
export const FOLLOW_UP_MS = 15_000;
/** With less than this left in the turn there is no time to act on a follow-up and report it. */
const FOLLOW_UP_MIN_MS = 10_000;
export const TOOL_LIMIT_TEXT = 'erro: limite de ferramentas neste turno';

export interface ToolRun {
  content: string;
  ok: boolean;
  simulated?: boolean;
  /** What a simulated call was asked, for the person who tests. */
  args?: Record<string, string>;
  /** Stop the turn now: its answer must be discarded (18-ai-tools criterion 14). */
  stop?: boolean;
  /** End the turn after this call when no other call of the same answer follows it. */
  stopLast?: boolean;
}

export interface ToolTrace {
  name: string;
  ok: boolean;
  simulated: boolean;
  args?: Record<string, string>;
  content: string;
}

export interface CallUsage {
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  outcome: string;
}

export interface LoopInput {
  client: AiClient;
  conn: Connection;
  request: ChatRequest;
  /** True for a call that ends the turn (a route); such a call is never executed. */
  isFinal: (name: string) => boolean;
  /**
   * A tool that ends the work, never taken away by the limit of tool calls: it is all the model gets
   * after that limit and in the last model call, which bounds it (104-builder-review).
   */
  closes?: (name: string) => boolean;
  execute: (call: ToolCall) => Promise<ToolRun>;
  /** Each call of an answer before anything reads its name (95-english-terms criterion 8). */
  rename?: (call: ToolCall) => ToolCall;
  /** Before each model call: a code ends the turn as that error (a budget spent on the way). */
  beforeCall?: (tokens: number) => Promise<string | null>;
  /**
   * Before each model call that carries images: false sends it and the rest of the turn without
   * them (76-ai-vision criterion 8).
   */
  imagesFit?: (tokens: number) => boolean;
  /** After each model call, ok or failed (one `ai_usage` row each). */
  onCall?: (usage: CallUsage) => Promise<void>;
  limits?: LoopLimits;
  retryDelayMs?: number;
  now?: () => number;
  /** "Test" of an agent (13-ai-agents): one try per call, an empty text is an answer. */
  testing?: boolean;
  /**
   * Asked once per turn, for an answer with text and no tool call (AD-071): a string holds that
   * answer back and calls the model again with the string as a notice; null ends the turn.
   */
  followUp?: (answer: ChatResult, tools: readonly ToolTrace[]) => string | null;
  /** The longest the follow-up call itself may take; `FOLLOW_UP_MS` when absent. */
  followUpMs?: number;
}

export type LoopResult = LoopEnd & {
  /** The turn went on without its images: refused by the provider, or no longer fitting. */
  imagesDropped?: boolean;
  /** The turn's messages up to the last tool result; the answer that ended it is not among them. */
  messages: ChatMessage[];
};

type LoopEnd =
  | {
      kind: 'answer';
      answer: ChatResult;
      /** The answer a follow-up held back; it is `answer` itself when the follow-up failed. */
      held?: ChatResult;
      /** How many of `tools` ran before the hold: the rest ran after it. */
      heldAt?: number;
      tools: ToolTrace[];
      calls: number;
      tokens: number;
    }
  | {
      kind: 'error';
      code: string;
      /** The provider failure that ended the turn, when it was one. */
      error?: AiError;
      /** The answer a follow-up held back, older than a tool that ran after it. */
      held?: ChatResult;
      tools: ToolTrace[];
      calls: number;
      tokens: number;
    }
  | { kind: 'stopped'; tools: ToolTrace[]; calls: number; tokens: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runToolLoop(input: LoopInput): Promise<LoopResult> {
  const limits = input.limits ?? TURN_LIMITS;
  const now = input.now ?? Date.now;
  const started = now();
  let messages: ChatMessage[] = [...input.request.messages];
  let imagesDropped = false;
  /** A request with images just failed: the call without them is owed, past the limits too. */
  let owed = false;
  const dropImages = () => {
    messages = withoutImages(messages);
    imagesDropped = true;
  };
  const tools: ToolTrace[] = [];
  let toolCount = 0;
  let calls = 0;
  let failures = 0;
  let empties = 0;
  let tokens = 0;
  let idSeq = 0;
  let offerAll = true;
  const closes = input.closes ?? (() => false);
  const finalTools = (input.request.tools ?? []).filter(
    (t) => input.isFinal(t.name) || closes(t.name),
  );
  let held: ChatResult | null = null;
  let heldAt = 0;
  const done = <T extends object>(r: T) => ({
    ...r,
    ...(held ? { held, heldAt } : {}),
    ...(imagesDropped ? { imagesDropped } : {}),
    messages,
    tools,
    calls,
    tokens,
  });
  /** A follow-up that failed before any tool ran: the held answer stands, with no retry. */
  const kept = () =>
    held && tools.length === heldAt ? done({ kind: 'answer' as const, answer: held }) : null;

  for (;;) {
    if (calls >= limits.modelCalls || now() - started > limits.deadlineMs) {
      if (!owed) return kept() ?? done({ kind: 'error' as const, code: 'ai_timeout' });
      // the turn has no room left for a tool and its result: only an answer or a route
      offerAll = false;
    }
    owed = false;
    const refused = await input.beforeCall?.(tokens);
    if (refused) return kept() ?? done({ kind: 'error' as const, code: refused });
    if (input.imagesFit && hasImages(messages) && !input.imagesFit(tokens)) dropImages();
    calls += 1;
    if (input.closes && calls >= limits.modelCalls) offerAll = false;
    const t0 = now();
    let answer: ChatResult;
    const ceilings = [
      input.request.timeoutMs,
      held && tools.length === heldAt ? (input.followUpMs ?? FOLLOW_UP_MS) : undefined,
    ].filter((ms) => ms !== undefined);
    try {
      answer = await input.client.chat(input.conn, {
        ...input.request,
        messages,
        // a long call never runs past the turn's own limit (50-bot-builder criterion 4)
        ...(ceilings.length > 0
          ? {
              timeoutMs: Math.max(
                1_000,
                Math.min(...ceilings, limits.deadlineMs - (now() - started)),
              ),
            }
          : {}),
        tools: offerAll ? input.request.tools : finalTools,
      });
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      await input.onCall?.({
        promptTokens: 0,
        completionTokens: 0,
        durationMs: now() - t0,
        outcome: err.code,
      });
      // each provider refuses an image its own way, so anything but a refused key is asked again
      // without them; it says nothing about the model (76-ai-vision criterion 7)
      if (err.status !== 401 && hasImages(messages)) {
        dropImages();
        owed = true;
        continue;
      }
      const stands = kept();
      if (stands) return stands;
      failures += 1;
      if (failures >= (input.testing ? 1 : LOOP_FAILURES)) {
        return done({ kind: 'error' as const, code: err.code, error: err });
      }
      await sleep(input.retryDelayMs ?? 2_000);
      continue;
    }
    if (input.rename) answer = { ...answer, toolCalls: answer.toolCalls.map(input.rename) };
    tokens += answer.promptTokens + answer.completionTokens;
    await input.onCall?.({
      promptTokens: answer.promptTokens,
      completionTokens: answer.completionTokens,
      durationMs: now() - t0,
      outcome: 'ok',
    });
    // a route wins over anything else in the same answer (criterion 8)
    if (answer.toolCalls.some((c) => input.isFinal(c.function.name))) {
      return done({ kind: 'answer' as const, answer });
    }
    if (answer.toolCalls.length === 0) {
      if (!answer.text.trim()) {
        const stands = kept();
        if (stands) return stands;
      }
      if (
        !held &&
        answer.text.trim() &&
        offerAll &&
        input.request.tools?.length &&
        // one call to act, one to answer with the result
        limits.modelCalls - calls >= 2 &&
        limits.deadlineMs - (now() - started) >= FOLLOW_UP_MIN_MS
      ) {
        const notice = input.followUp?.(answer, tools);
        if (notice) {
          held = answer;
          heldAt = tools.length;
          messages.push(
            { role: 'assistant', content: answer.text },
            { role: 'user', content: notice },
          );
          continue;
        }
      }
      if (answer.text.trim() || input.testing) return done({ kind: 'answer' as const, answer });
      empties += 1;
      if (empties >= LOOP_EMPTIES) return done({ kind: 'error' as const, code: 'empty_answer' });
      continue;
    }
    // each call back exactly as the provider sent it, with an id (criterion 8a)
    const sent: ToolCall[] = answer.toolCalls.map((c) => {
      idSeq += 1;
      // 9 letters and digits: the only id form Mistral accepts back (AD-055)
      return c.id ? c : { ...c, id: `call${String(idSeq).padStart(5, '0')}` };
    });
    messages.push({ role: 'assistant', content: answer.text || null, tool_calls: sent });
    for (const call of sent) {
      let content: string;
      if (toolCount >= limits.toolCalls && !closes(call.function.name)) {
        content = TOOL_LIMIT_TEXT;
        tools.push({ name: call.function.name, ok: false, simulated: false, content });
      } else if (now() - started > limits.deadlineMs) {
        // the turn's time is spent: no tool runs past it (review 4)
        content = TOOL_TIME_TEXT;
        tools.push({ name: call.function.name, ok: false, simulated: false, content });
      } else {
        toolCount += 1;
        const r = await input.execute(call);
        tools.push({
          name: call.function.name,
          ok: r.ok,
          simulated: r.simulated ?? false,
          ...(r.args ? { args: r.args } : {}),
          content: r.content,
        });
        if (r.stop || (r.stopLast && call === sent.at(-1)))
          return done({ kind: 'stopped' as const });
        content = r.content;
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content });
    }
    if (toolCount >= limits.toolCalls) offerAll = false;
  }
}
