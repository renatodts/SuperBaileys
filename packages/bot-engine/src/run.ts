import type { Currency } from './currency.js';
import {
  DEAL_FILLS_PER_RUN,
  type DealEffect,
  type DealFilled,
  dealEffect,
  dealStepOf,
  dealUsesAi,
  parseMoney,
} from './deal.js';
import { shownText } from './field-text.js';
import { AI_TURNS_DEFAULT, type AiStep, type Flow, type Step } from './flow.js';
import type { HttpStep } from './http.js';
import { type StepTrace, seenNow, type TraceWhy, traceStep } from './trace.js';

// Pure execution of a flow (11-bot criteria 7-9, 20, 22, 24-29). The caller (the worker through
// `packages/db/src/bot.ts`, or the editor's "Test") owns persistence, ownership and sending.

/** Steps run for one customer message before the run hands off as a loop (criterion 20). */
export const STEPS_PER_TURN = 10;
/** Invalid answers in a row before the run hands off (criteria 8, 27). */
export const MAX_RETRIES = 3;
export const DEFAULT_MENU_INVALID = 'Não entendi. Responda com o número de uma das opções.';
export const INVALID_ANSWER_PREFIX = 'Resposta inválida.';
export const CUSTOMER_ASKED_TEXT = 'Certo, vou chamar um atendente.';
export const DEFAULT_HANDOFF_KEYWORDS = ['atendente', 'humano', 'pessoa'];

export interface Answer {
  question: string;
  answer: string;
}

export interface RunState {
  /** The step waiting for the customer's answer; null before the first turn. */
  stepId: string | null;
  vars: Record<string, string>;
  answers: Answer[];
  retries: number;
  /** The flow the run is in after a bridge (16-ai-step door 2); absent = the run's own agent. */
  flowId?: string;
  /** Bridges taken so far (criterion 29). */
  bridges?: number;
  /** While on an `ai` step: AI replies in this visit, AI turns since the last customer message. */
  ai?: { turns: number; chain: number };
  /**
   * Since the last customer message: the `ai` steps the run got to and what its message steps said,
   * to tell a flow going round (117-flow-loops criterion 1).
   */
  loop?: { seen: string[]; said: string[] };
  /** The run's turn whose `bot-ai` job is owed (set and cleared by the db layer on every turn). */
  aiQueued?: number;
  /** Committed tool writes of the run, shown to later AI turns (18-ai-tools criterion 17a). */
  aiActions?: string[];
  /** URLs the run's searches returned, readable by `read_page` (18-ai-tools criterion 26a). */
  aiUrls?: string[];
  /** MCP write calls of the run, never repeated with the same key (35-mcp-servers criterion 16a). */
  aiMcp?: {
    turn: number;
    key: string;
    label: string;
    status: 'started' | 'ok' | 'failed';
    result?: string;
  }[];
  /** The run's turn whose `bot-http` job is owed (set and cleared by the db layer). */
  httpQueued?: number;
  /** The turn whose call may have left already: a retry never repeats it (51 criterion 16). */
  httpSent?: number;
  /** HTTP calls of the run so far (51-http-integrations criterion 17). */
  httpCalls?: number;
  /** The site of the last recorded call, and the turn whose history event was written (18). */
  httpSite?: string;
  httpLogged?: number;
  /** AI fills of deal steps so far (57-flow-deal-step criterion 7). */
  dealFills?: number;
  /** A webhook run: a customer message got no answer, so a person must see it (51 criterion 32). */
  missed?: boolean;
  /** The department the conversation waits in if the run ends now (74-flow-queue-step). */
  departmentId?: string;
  /** The "Transfer to department" block chose it, so the department's own bot may start (75-queue-bot). */
  departmentBot?: true;
  /** This end closed the service, so the bot answers whoever comes back (134-continuous-bot). */
  closed?: true;
  /** Variables holding a call's answer: never written in the summary (51 criterion 14). */
  httpVars?: string[];
  /** "Test" only: variables read from a secret of an answer, whatever their name (116). */
  secretVars?: string[];
}

export type ParsedField =
  { ok: true; value: string | number | string[] } | { ok: false } | 'missing';

export interface RunContext {
  name: string | null;
  fields: Record<string, unknown>;
  tagIds: Set<string>;
  /** A group run: no contact, so no deal (57-flow-deal-step criterion 11). */
  group?: true;
  /** What amounts are written and read in (103-platform-currency). */
  currency: Currency;
  /** Keys of the fields of an amount, shown as one (61-crm-tools criterion 18). */
  moneyFields?: ReadonlySet<string>;
  /** Parses an answer for a custom field (the CRM's `parseFieldValue`); 'missing' if deleted. */
  parseField: (key: string, raw: string) => ParsedField;
  /** "Test" only: where each step says what it did and why (116-flow-test-trace). */
  trace?: StepTrace[];
}

export type Effect =
  | { type: 'setName'; value: string }
  | { type: 'setField'; key: string; value: string | number | string[] }
  | { type: 'addTag'; tagId: string }
  | DealEffect;

export type EndReason =
  'handoff' | 'end' | 'invalid_answer' | 'loop' | 'flow_changed' | 'http_error';

/**
 * A step a turn ran (49-flow-canvas door 3): `via` is the output it left by (`next`, `opt:<i>`,
 * `yes`, `no`, `route:<i>`, `nodecision`, `error`); absent when the turn stopped there. Output only: the
 * editor's "Test" lights the path, the worker ignores it.
 */
export interface Visit {
  id: string;
  via?: string;
}

export interface TurnResult {
  texts: string[];
  effects: Effect[];
  state: RunState;
  end?: { reason: EndReason; resolve: boolean };
  /** The run waits on an `ai` step, or on a `deal` step the AI fills: its turn is due now. */
  awaitAi?: boolean;
  /** The deal of that `deal` step without the AI, when the run ends before it (57 criterion 7). */
  owedDeal?: DealEffect;
  /** The run waits on an `http` step and its call is due now (51-http-integrations criterion 10). */
  awaitHttp?: boolean;
  /** The run reached a bridge: the caller continues in that flow (criterion 28). */
  bridge?: { flowId: string };
  /** Steps run in this turn, in order (49-flow-canvas criterion 11). */
  visited?: Visit[];
}

function visit(out: TurnResult, id: string, via?: string): Visit {
  const v: Visit = via === undefined ? { id } : { id, via };
  if (out.visited) out.visited.push(v);
  else out.visited = [v];
  return v;
}

export const emptyState = (): RunState => ({ stepId: null, vars: {}, answers: [], retries: 0 });

/** Lower case, accents removed, spaces collapsed: how answers and keywords are compared. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether a keyword appears as a whole word, ignoring case and accents (criterion 24). */
export function wantsHuman(text: string, keywords: string[]): boolean {
  const words = new Set(
    fold(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
  return keywords.some((k) => {
    const kw = fold(k);
    if (!kw) return false;
    if (!kw.includes(' ')) return words.has(kw);
    // a phrase: whole words in sequence
    return ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${kw} `);
  });
}

/** `{{nome}}` -> the contact's name, `{{key}}` -> the run variable or the field (criterion 29). */
export function render(text: string, ctx: RunContext, vars: Record<string, string>): string {
  // An empty variable also takes the comma or space before it: "Hello, {{nome}}!" becomes "Hello!".
  return text.replace(
    /(,?[ \t]*)\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/gi,
    (_, before: string, raw: string) => {
      const key = raw.toLowerCase();
      const value =
        key === 'nome'
          ? (ctx.name ?? '')
          : key in vars
            ? (vars[key] ?? '')
            : shownText(ctx.fields[key], ctx.moneyFields?.has(key) && ctx.currency);
      return value ? before + value : '';
    },
  );
}

function menuText(step: Extract<Step, { type: 'menu' }>, ctx: RunContext, vars: RunState['vars']) {
  const lines = step.options.map((o, i) => `${i + 1}. ${o.label}`);
  return `${render(step.text, ctx, vars)}\n${lines.join('\n')}`;
}

/** A question as the summary shows it: values that came from a call are left out (51 criterion 14). */
function summaryQuestion(text: string, ctx: RunContext, state: RunState): string {
  const hidden = Object.fromEntries((state.httpVars ?? []).map((name) => [name, '']));
  return render(text, ctx, { ...state.vars, ...hidden });
}

/** Stores a value the customer or the AI gave; a call's value under the same name is gone. */
function setVar(state: RunState, name: string, value: string): void {
  state.vars[name] = value;
  if (state.httpVars) state.httpVars = state.httpVars.filter((v) => v !== name);
}

/** The option a customer's answer picks: its number, or its label ignoring case and accents. */
export function pickOption(step: Extract<Step, { type: 'menu' }>, answer: string): number | null {
  const a = fold(answer);
  const num = /^(\d{1,2})\s*[.)-]?$/.exec(a);
  if (num) {
    const i = Number(num[1]) - 1;
    return i >= 0 && i < step.options.length ? i : null;
  }
  const i = step.options.findIndex((o) => fold(o.label) === a);
  return i >= 0 ? i : null;
}

const DATE_BR = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** Answers for a date field are typed `DD/MM/AAAA`; stored as `YYYY-MM-DD` (criterion 27). */
export function normaliseAnswer(raw: string): string {
  const v = raw.trim();
  const m = DATE_BR.exec(v);
  return m
    ? `${m[3]}-${(m[2] as string).padStart(2, '0')}-${(m[1] as string).padStart(2, '0')}`
    : v;
}

/** What a condition finds; null for a tag, which is there or not. */
function conditionFinds(
  when: Extract<Step, { type: 'condition' }>['when'],
  ctx: RunContext,
  vars: RunState['vars'],
): string | null {
  if (when.source === 'tag') return null;
  const raw =
    when.source === 'name'
      ? ctx.name
      : when.source === 'var'
        ? vars[when.key ?? '']
        : ctx.fields[when.key ?? ''];
  const money = when.source === 'field' && ctx.moneyFields?.has(when.key ?? '');
  return shownText(raw, money && ctx.currency);
}

function conditionHolds(
  when: Extract<Step, { type: 'condition' }>['when'],
  ctx: RunContext,
  vars: RunState['vars'],
): boolean {
  const found = conditionFinds(when, ctx, vars);
  if (found === null) return !!when.key && ctx.tagIds.has(when.key);
  const money = when.source === 'field' && ctx.moneyFields?.has(when.key ?? '');
  const value = fold(found);
  switch (when.op) {
    case 'filled':
      return value !== '';
    case 'equals':
      // "1234,56" and "R$ 1.234,56" are the same amount
      if (money && value !== '') {
        const wanted = parseMoney(when.value ?? '', ctx.currency);
        return wanted !== null && parseMoney(value, ctx.currency) === wanted;
      }
      return value === fold(when.value ?? '');
    case 'contains':
      return value !== '' && value.includes(fold(when.value ?? ''));
    default:
      return false;
  }
}

function clean(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are never stored
  return raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
}

/**
 * Runs from `fromId` until a step waits for an answer, the flow ends, or `STEPS_PER_TURN` steps
 * ran (a loop). Mutates `ctx` with the run's own writes so later steps see them.
 */
function runFrom(
  flow: Flow,
  fromId: string,
  state: RunState,
  ctx: RunContext,
  out: TurnResult,
  /** Something came that the AI has not seen: a call's answer, a filled deal, a text before a bridge. */
  news = false,
) {
  let id: string | undefined = fromId;
  let ran = 0;
  /** A message step had nothing new to say. */
  let repeated = false;
  while (id !== undefined) {
    const step: Step | undefined = flow.steps[id];
    if (!step) {
      out.end = { reason: 'flow_changed', resolve: false };
      state.stepId = null;
      return;
    }
    ran += 1;
    if (ran > STEPS_PER_TURN) {
      traceStep(flow, id, state, ctx, { code: 'loop', max: STEPS_PER_TURN });
      out.end = { reason: 'loop', resolve: false };
      state.stepId = null;
      return;
    }
    const v = visit(out, id);
    const at: string = id;
    const seen = ctx.trace && seenNow(state, ctx);
    const said = out.texts.length;
    // an output that leads nowhere was still the one taken
    const note = (why: TraceWhy, via = v.via) =>
      traceStep(flow, at, state, ctx, why, { sent: out.texts.slice(said), via, seen });
    switch (step.type) {
      case 'message': {
        const text = render(step.text, ctx, state.vars);
        if (firstTime(state, 'said', `${id}:${textKey(text)}`)) out.texts.push(text);
        else repeated = true;
        if (step.next) v.via = 'next';
        note({ code: out.texts.length > said ? 'next' : 'said_before' }, 'next');
        id = step.next;
        break;
      }
      case 'menu':
        out.texts.push(menuText(step, ctx, state.vars));
        note({ code: 'asked' });
        state.stepId = id;
        state.retries = 0;
        return;
      case 'question':
        out.texts.push(render(step.text, ctx, state.vars));
        note({ code: 'asked' });
        state.stepId = id;
        state.retries = 0;
        return;
      case 'condition': {
        const holds = conditionHolds(step.when, ctx, state.vars);
        v.via = holds ? 'yes' : 'no';
        const found = conditionFinds(step.when, ctx, state.vars);
        note({
          code: 'condition',
          source: step.when.source,
          op: step.when.op ?? 'filled',
          holds,
          ...(step.when.key ? { key: step.when.key } : {}),
          ...(step.when.value !== undefined ? { expected: step.when.value } : {}),
          ...(found !== null ? { found } : {}),
        });
        id = holds ? step.yes : step.no;
        break;
      }
      case 'tag': {
        const had = ctx.tagIds.has(step.tagId);
        if (!had) {
          out.effects.push({ type: 'addTag', tagId: step.tagId });
          ctx.tagIds.add(step.tagId);
        }
        if (step.next) v.via = 'next';
        note({ code: 'tag', tagId: step.tagId, had }, 'next');
        id = step.next;
        break;
      }
      case 'handoff':
        if (step.text?.trim()) out.texts.push(render(step.text, ctx, state.vars));
        note({ code: 'end' });
        out.end = { reason: 'handoff', resolve: false };
        state.stepId = null;
        return;
      case 'department':
        if (step.text?.trim()) out.texts.push(render(step.text, ctx, state.vars));
        note({ code: 'end' });
        out.end = { reason: 'handoff', resolve: false };
        state.departmentId = step.departmentId;
        state.departmentBot = true;
        state.stepId = null;
        return;
      case 'end':
        if (step.text?.trim()) out.texts.push(render(step.text, ctx, state.vars));
        note({ code: 'end', resolve: step.resolve === true });
        out.end = { reason: 'end', resolve: step.resolve === true };
        state.stepId = null;
        return;
      case 'ai': {
        state.stepId = id;
        state.retries = 0;
        const again = !firstTime(state, 'seen', id);
        state.ai = { turns: 0, chain: state.ai?.chain ?? 0 };
        setDepartment(state, step.departmentId);
        if (step.opening?.trim()) out.texts.push(render(step.opening, ctx, state.vars));
        // going round with nothing new for the customer nor for the AI: it waits for them
        else if (!(again && repeated && !news && out.texts.length === 0)) out.awaitAi = true;
        if (out.awaitAi) note({ code: 'pending' });
        else note({ code: step.opening?.trim() ? 'asked' : 'loop_wait' });
        return;
      }
      case 'http':
        note({ code: 'pending' });
        state.stepId = id;
        state.retries = 0;
        out.awaitHttp = true;
        return;
      case 'deal':
        // the AI fills it first; past the cap the written fields make the deal (57 criterion 7)
        if (!ctx.group && dealUsesAi(step) && (state.dealFills ?? 0) < DEAL_FILLS_PER_RUN) {
          state.stepId = id;
          state.retries = 0;
          out.awaitAi = true;
          out.owedDeal = dealEffect(step, ctx, state.vars, {}, ['message_limit']);
          note({ code: 'pending' });
          return;
        }
        if (!ctx.group) {
          const notes = dealUsesAi(step) ? ['ai_limit'] : [];
          out.effects.push(dealEffect(step, ctx, state.vars, {}, notes));
        }
        if (step.next) v.via = 'next';
        note(
          { code: 'deal', ai: false, ...(dealUsesAi(step) ? { note: 'ai_limit' } : {}) },
          'next',
        );
        id = step.next;
        break;
      case 'bridge':
        note({ code: 'bridge' });
        state.stepId = null;
        out.bridge = { flowId: step.flowId };
        return;
    }
  }
  // a step with no `next`: the flow is over, a human takes it from here
  out.end = { reason: 'end', resolve: false };
  state.stepId = null;
}

const loopOf = (state: RunState) => state.loop ?? { seen: [], said: [] };

/** Notes a step in `state.loop`; false when it was there since the last customer message. */
function firstTime(state: RunState, list: 'seen' | 'said', key: string): boolean {
  const known = loopOf(state);
  const own = `${state.flowId ?? ''}:${key}`;
  if (known[list].includes(own)) return false;
  state.loop = { ...known, [list]: [...known[list], own] };
  return true;
}

/** A short key for a text (FNV-1a), so the run's state keeps no copy of what was said. */
function textKey(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/**
 * The customer wrote and no step answers it yet (a call, a fill or a planned message is due): what
 * comes next is not a loop, and the AI must read them (117-flow-loops criterion 4). As at an
 * answer, the AI turns in a row start again.
 */
export function heard(state: RunState): RunState {
  const { loop: _loop, ...rest } = state;
  return rest.ai ? { ...rest, ai: { ...rest.ai, chain: 0 } } : rest;
}

function setDepartment(state: RunState, departmentId: string | undefined): void {
  if (departmentId) state.departmentId = departmentId;
  else delete state.departmentId;
  delete state.departmentBot;
}

/**
 * The state with the department of the step it waits on as the flow says now (only an `ai` step has
 * one), since an admin may have changed the flow after the run got there (74-flow-queue-step
 * criterion 8). A run past its last step keeps the department it ended with.
 */
export function withStepDepartment(flow: Flow, state: RunState): RunState {
  if (!state.stepId) return state;
  const now = { ...state };
  setDepartment(now, aiStepOf(flow, state)?.departmentId);
  return now;
}

const copy = (s: RunState): RunState => ({
  ...s,
  vars: { ...s.vars },
  answers: [...s.answers],
  ...(s.ai ? { ai: { ...s.ai } } : {}),
  ...(s.loop ? { loop: { seen: [...s.loop.seen], said: [...s.loop.said] } } : {}),
});

/**
 * The first turn of a run: from `start` (criterion 7). With `carry`, a bridge continues in
 * `flow` keeping the run's variables, answers and counters (16-ai-step criterion 28).
 */
export function startTurn(
  flow: Flow,
  ctx: RunContext,
  carry?: RunState,
  /** The turn already said something before the bridge. */
  news = false,
): TurnResult {
  const state = carry ? { ...copy(carry), stepId: null, retries: 0 } : emptyState();
  const out: TurnResult = { texts: [], effects: [], state };
  runFrom(flow, flow.start, state, ctx, out, news);
  return out;
}

/** A customer's answer to the step the run waits on (criteria 8, 22, 25-27). */
export function answerTurn(
  flow: Flow,
  previous: RunState,
  answer: string,
  ctx: RunContext,
): TurnResult {
  const state = withStepDepartment(flow, copy(previous));
  const out: TurnResult = { texts: [], effects: [], state };
  const step = state.stepId ? flow.steps[state.stepId] : undefined;
  delete state.loop;
  if (step?.type === 'ai') {
    firstTime(state, 'seen', state.stepId as string);
    // the AI answers it (criterion 12); a customer message restarts the chain (criterion 20)
    state.ai = { turns: state.ai?.turns ?? 0, chain: 0 };
    out.awaitAi = true;
    traceStep(flow, previous.stepId as string, state, ctx, { code: 'pending' });
    return out;
  }
  if (!step || (step.type !== 'menu' && step.type !== 'question')) {
    out.end = { reason: 'flow_changed', resolve: false };
    state.stepId = null;
    return out;
  }
  const here = previous.stepId as string;
  const seen = ctx.trace && seenNow(state, ctx);
  const retry = (text: string, reason?: 'empty' | 'long' | 'field') => {
    state.retries += 1;
    const last = state.retries >= MAX_RETRIES;
    const tried = { answer, attempt: state.retries, max: MAX_RETRIES };
    traceStep(
      flow,
      here,
      state,
      ctx,
      reason ? { code: 'refused', reason, ...tried } : { code: 'no_option', ...tried },
      { sent: last ? [] : [text], seen },
    );
    if (last) {
      out.end = { reason: 'invalid_answer', resolve: false };
      state.stepId = null;
      return;
    }
    out.texts.push(text);
  };
  if (step.type === 'menu') {
    const i = pickOption(step, answer);
    if (i === null) {
      const invalid = step.invalid?.trim() ? step.invalid : DEFAULT_MENU_INVALID;
      retry(`${render(invalid, ctx, state.vars)}\n\n${menuText(step, ctx, state.vars)}`);
      return out;
    }
    const option = step.options[i] as { label: string; next: string };
    state.answers.push({ question: summaryQuestion(step.text, ctx, state), answer: option.label });
    state.retries = 0;
    visit(out, here, `opt:${i}`);
    traceStep(
      flow,
      here,
      state,
      ctx,
      { code: 'option', answer, option: option.label },
      { via: `opt:${i}`, seen },
    );
    runFrom(flow, option.next, state, ctx, out);
    return out;
  }
  const value = clean(answer);
  const question = summaryQuestion(step.text, ctx, state);
  const again = (reason: 'empty' | 'long' | 'field') =>
    retry(`${INVALID_ANSWER_PREFIX} ${render(step.text, ctx, state.vars)}`, reason);
  if (!value) {
    again('empty');
    return out;
  }
  if (step.save.to === 'name') {
    if (value.length > 120) {
      again('long');
      return out;
    }
    out.effects.push({ type: 'setName', value });
    ctx.name = value;
  } else if (step.save.to === 'field') {
    // A date typed DD/MM/AAAA is tried as AAAA-MM-DD only when the answer as typed does not fit
    // the field, so text and select fields keep exactly what the customer wrote.
    const asTyped = ctx.parseField(step.save.key, value);
    const iso = normaliseAnswer(value);
    const parsed =
      asTyped !== 'missing' && !asTyped.ok && iso !== value.trim()
        ? ctx.parseField(step.save.key, iso)
        : asTyped;
    if (parsed === 'missing') {
      // the field was deleted meanwhile: keep the answer in the run only
      setVar(state, step.save.key, value);
    } else if (!parsed.ok) {
      again('field');
      return out;
    } else {
      out.effects.push({ type: 'setField', key: step.save.key, value: parsed.value });
      ctx.fields[step.save.key] = parsed.value;
    }
  } else {
    if (value.length > 500) {
      again('long');
      return out;
    }
    setVar(state, step.save.name, value);
  }
  state.answers.push({ question, answer: value });
  state.retries = 0;
  visit(out, here, step.next ? 'next' : undefined);
  const { save } = step;
  traceStep(
    flow,
    here,
    state,
    ctx,
    {
      code: 'saved',
      answer: value,
      to: save.to,
      ...(save.to === 'field' ? { key: save.key } : save.to === 'var' ? { key: save.name } : {}),
    },
    { via: 'next', seen },
  );
  if (!step.next) {
    out.end = { reason: 'end', resolve: false };
    state.stepId = null;
    return out;
  }
  runFrom(flow, step.next, state, ctx, out);
  return out;
}

/** The turn goes on without the customer: a call or a fill is due, so the AI chain is kept. */
const waitsOnMachine = (out: TurnResult) => out.awaitHttp === true || out.awaitAi === true;

/** The `ai` step the run waits on, or null (criteria 5-9). */
export function aiStepOf(flow: Flow, state: RunState): AiStep | null {
  const step = state.stepId ? flow.steps[state.stepId] : undefined;
  return step?.type === 'ai' ? step : null;
}

export const maxTurnsOf = (step: AiStep) => step.maxTurns ?? AI_TURNS_DEFAULT;

/** What the model decided for one AI turn (`readAiAnswer`), or the limits did. */
export type AiChoice =
  | { kind: 'reply'; text: string }
  | {
      kind: 'route';
      name: string;
      /** Text the model sent with the call (criterion 7). */
      text: string;
      vars: Record<string, string>;
      summary: string | null;
    }
  | { kind: 'attendant'; text: string; summary: string | null }
  | { kind: 'no_decision' };

/**
 * Applies one AI turn to the run waiting on an `ai` step (criteria 7-9, 25): a reply waits for
 * the customer; a route stores its fields as variables and its summary as an answer, then runs
 * the flow from the route's step; "Attendant" hands off; "No decision" follows `noDecision`.
 */
export function aiTurn(
  flow: Flow,
  previous: RunState,
  choice: AiChoice,
  ctx: RunContext,
  agentName: string,
): TurnResult {
  const state = withStepDepartment(flow, copy(previous));
  const out: TurnResult = { texts: [], effects: [], state };
  const step = aiStepOf(flow, state);
  if (!step) {
    out.end = { reason: 'flow_changed', resolve: false };
    state.stepId = null;
    return out;
  }
  const ai = { turns: state.ai?.turns ?? 0, chain: (state.ai?.chain ?? 0) + 1 };
  state.ai = ai;
  const here = previous.stepId as string;
  const note = (why: TraceWhy, sent = '', via?: string) =>
    traceStep(flow, here, state, ctx, why, { sent: sent ? [sent] : [], via, seen });
  const seen = ctx.trace && seenNow(state, ctx);
  const summarise = (summary: string | null) => {
    if (summary) state.answers.push({ question: `Resumo da IA (${agentName})`, answer: summary });
  };
  switch (choice.kind) {
    case 'reply':
      out.texts.push(choice.text);
      ai.turns += 1;
      note({ code: 'ai_reply' }, choice.text);
      return out;
    case 'attendant':
      if (choice.text) out.texts.push(choice.text);
      summarise(choice.summary);
      note({ code: 'ai_attendant', summary: choice.summary }, choice.text);
      out.end = { reason: 'handoff', resolve: false };
      state.stepId = null;
      delete state.ai;
      return out;
    case 'no_decision':
      delete state.ai;
      note({ code: 'ai_limit', max: maxTurnsOf(step) }, '', 'nodecision');
      if (!step.noDecision) {
        out.end = { reason: 'handoff', resolve: false };
        state.stepId = null;
        return out;
      }
      delete state.departmentId;
      visit(out, here, 'nodecision');
      runFrom(flow, step.noDecision, state, ctx, out);
      return out;
    case 'route': {
      const index = step.routes.findIndex((r) => r.name === choice.name);
      const route = step.routes[index];
      if (!route) {
        out.end = { reason: 'flow_changed', resolve: false };
        state.stepId = null;
        return out;
      }
      if (choice.text) out.texts.push(choice.text);
      summarise(choice.summary);
      for (const f of route.fields ?? []) {
        const v = choice.vars[f.name];
        if (v !== undefined) {
          setVar(state, f.name, v);
          state.answers.push({ question: f.name, answer: v });
        }
      }
      const chain = ai.chain;
      delete state.ai;
      // keep the chain across steps so AI-to-AI routes stay bounded (criterion 20)
      state.ai = { turns: 0, chain };
      delete state.departmentId;
      visit(out, here, `route:${index}`);
      note(
        { code: 'ai_route', route: route.name, summary: choice.summary },
        choice.text,
        `route:${index}`,
      );
      runFrom(flow, route.next, state, ctx, out);
      if (!aiStepOf(flow, state) && !waitsOnMachine(out)) delete state.ai;
      return out;
    }
  }
}

/** The `http` step the run waits on, or null (51-http-integrations criteria 10, 15). */
export function httpStepOf(flow: Flow, state: RunState): HttpStep | null {
  const step = state.stepId ? flow.steps[state.stepId] : undefined;
  return step?.type === 'http' ? step : null;
}

/**
 * Goes on after a call (51-http-integrations criteria 10, 14): its values become variables, never
 * answers of the summary; a failure follows "Failed", or hands off when the step has none.
 */
export function httpTurn(
  flow: Flow,
  previous: RunState,
  result: { ok: boolean; vars: Record<string, string> },
  ctx: RunContext,
): TurnResult {
  const state = copy(previous);
  const out: TurnResult = { texts: [], effects: [], state };
  const step = httpStepOf(flow, state);
  if (!step) {
    out.end = { reason: 'flow_changed', resolve: false };
    state.stepId = null;
    return out;
  }
  const seen = ctx.trace && seenNow(state, ctx);
  Object.assign(state.vars, result.vars);
  state.httpVars = [...new Set([...(state.httpVars ?? []), ...Object.keys(result.vars)])];
  const to = result.ok ? step.next : step.error;
  const via = to ? (result.ok ? 'next' : 'error') : undefined;
  visit(out, previous.stepId as string, via);
  traceStep(
    flow,
    previous.stepId as string,
    state,
    ctx,
    { code: 'http', ok: result.ok },
    { via: result.ok ? 'next' : 'error', seen },
  );
  if (!to) {
    out.end = { reason: result.ok ? 'end' : 'http_error', resolve: false };
    state.stepId = null;
    return out;
  }
  runFrom(flow, to, state, ctx, out, true);
  // the AI chain survives a call, so AI and HTTP steps in a circle stay bounded
  if (!aiStepOf(flow, state) && !waitsOnMachine(out)) delete state.ai;
  return out;
}

/**
 * Goes on after the AI filled a `deal` step (57-flow-deal-step criteria 7, 8): the deal of what is
 * known becomes an effect and the flow continues, whatever happened to the AI (`note` says why).
 */
export function dealTurn(
  flow: Flow,
  previous: RunState,
  filled: DealFilled | null,
  ctx: RunContext,
  note?: string,
): TurnResult {
  const state = copy(previous);
  const out: TurnResult = { texts: [], effects: [], state };
  const step = dealStepOf(flow, state);
  if (!step) {
    out.end = { reason: 'flow_changed', resolve: false };
    state.stepId = null;
    return out;
  }
  state.dealFills = (state.dealFills ?? 0) + 1;
  if (!ctx.group) {
    out.effects.push(dealEffect(step, ctx, state.vars, filled ?? {}, note ? [note] : []));
  }
  const via = step.next ? 'next' : undefined;
  visit(out, previous.stepId as string, via);
  traceStep(
    flow,
    previous.stepId as string,
    state,
    ctx,
    { code: 'deal', ai: true, ...(note ? { note } : {}) },
    { via: 'next' },
  );
  if (!step.next) {
    out.end = { reason: 'end', resolve: false };
    state.stepId = null;
    return out;
  }
  runFrom(flow, step.next, state, ctx, out, true);
  // the AI chain survives a fill, so AI and deal steps in a circle stay bounded
  if (!aiStepOf(flow, state) && !waitsOnMachine(out)) delete state.ai;
  return out;
}
