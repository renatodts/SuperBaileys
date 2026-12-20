import type { Flow, Step } from './flow.js';

// Pure execution of a flow (11-bot criteria 7-9, 20, 22, 24-29). The caller (the worker through
// `packages/db/src/bot.ts`, or the editor's "Testar") owns persistence, ownership and sending.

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
}

export type ParsedField = { ok: true; value: string | number } | { ok: false } | 'missing';

export interface RunContext {
  name: string | null;
  fields: Record<string, unknown>;
  tagIds: Set<string>;
  /** Parses an answer for a custom field (the CRM's `parseFieldValue`); 'missing' if deleted. */
  parseField: (key: string, raw: string) => ParsedField;
}

export type Effect =
  | { type: 'setName'; value: string }
  | { type: 'setField'; key: string; value: string | number }
  | { type: 'addTag'; tagId: string };

export type EndReason = 'handoff' | 'end' | 'invalid_answer' | 'loop' | 'flow_changed';

export interface TurnResult {
  texts: string[];
  effects: Effect[];
  state: RunState;
  end?: { reason: EndReason; resolve: boolean };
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

function display(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
  }
  return String(v);
}

/** `{{nome}}` -> the contact's name, `{{key}}` -> the run variable or the field (criterion 29). */
export function render(text: string, ctx: RunContext, vars: Record<string, string>): string {
  // An empty variable also takes the comma or space before it: "Olá, {{nome}}!" becomes "Olá!".
  return text.replace(
    /(,?[ \t]*)\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/gi,
    (_, before: string, raw: string) => {
      const key = raw.toLowerCase();
      const value =
        key === 'nome'
          ? (ctx.name ?? '')
          : key in vars
            ? (vars[key] ?? '')
            : display(ctx.fields[key]);
      return value ? before + value : '';
    },
  );
}

function menuText(step: Extract<Step, { type: 'menu' }>, ctx: RunContext, vars: RunState['vars']) {
  const lines = step.options.map((o, i) => `${i + 1}. ${o.label}`);
  return `${render(step.text, ctx, vars)}\n${lines.join('\n')}`;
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
function normaliseAnswer(raw: string): string {
  const v = raw.trim();
  const m = DATE_BR.exec(v);
  return m
    ? `${m[3]}-${(m[2] as string).padStart(2, '0')}-${(m[1] as string).padStart(2, '0')}`
    : v;
}

function conditionHolds(
  when: Extract<Step, { type: 'condition' }>['when'],
  ctx: RunContext,
  vars: RunState['vars'],
): boolean {
  if (when.source === 'tag') return !!when.key && ctx.tagIds.has(when.key);
  const raw =
    when.source === 'name'
      ? ctx.name
      : when.source === 'var'
        ? vars[when.key ?? '']
        : ctx.fields[when.key ?? ''];
  const value = fold(display(raw));
  switch (when.op) {
    case 'filled':
      return value !== '';
    case 'equals':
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
function runFrom(flow: Flow, fromId: string, state: RunState, ctx: RunContext, out: TurnResult) {
  let id: string | undefined = fromId;
  let ran = 0;
  while (id !== undefined) {
    const step: Step | undefined = flow.steps[id];
    if (!step) {
      out.end = { reason: 'flow_changed', resolve: false };
      state.stepId = null;
      return;
    }
    ran += 1;
    if (ran > STEPS_PER_TURN) {
      out.end = { reason: 'loop', resolve: false };
      state.stepId = null;
      return;
    }
    switch (step.type) {
      case 'message':
        out.texts.push(render(step.text, ctx, state.vars));
        id = step.next;
        break;
      case 'menu':
        out.texts.push(menuText(step, ctx, state.vars));
        state.stepId = id;
        state.retries = 0;
        return;
      case 'question':
        out.texts.push(render(step.text, ctx, state.vars));
        state.stepId = id;
        state.retries = 0;
        return;
      case 'condition':
        id = conditionHolds(step.when, ctx, state.vars) ? step.yes : step.no;
        break;
      case 'tag':
        if (!ctx.tagIds.has(step.tagId)) {
          out.effects.push({ type: 'addTag', tagId: step.tagId });
          ctx.tagIds.add(step.tagId);
        }
        id = step.next;
        break;
      case 'handoff':
        if (step.text?.trim()) out.texts.push(render(step.text, ctx, state.vars));
        out.end = { reason: 'handoff', resolve: false };
        state.stepId = null;
        return;
      case 'end':
        if (step.text?.trim()) out.texts.push(render(step.text, ctx, state.vars));
        out.end = { reason: 'end', resolve: step.resolve === true };
        state.stepId = null;
        return;
    }
  }
  // a step with no `next`: the flow is over, a human takes it from here
  out.end = { reason: 'end', resolve: false };
  state.stepId = null;
}

const copy = (s: RunState): RunState => ({
  stepId: s.stepId,
  vars: { ...s.vars },
  answers: [...s.answers],
  retries: s.retries,
});

/** The first turn of a run: from `start` (criterion 7). */
export function startTurn(flow: Flow, ctx: RunContext): TurnResult {
  const state = emptyState();
  const out: TurnResult = { texts: [], effects: [], state };
  runFrom(flow, flow.start, state, ctx, out);
  return out;
}

/** A customer's answer to the step the run waits on (criteria 8, 22, 25-27). */
export function answerTurn(
  flow: Flow,
  previous: RunState,
  answer: string,
  ctx: RunContext,
): TurnResult {
  const state = copy(previous);
  const out: TurnResult = { texts: [], effects: [], state };
  const step = state.stepId ? flow.steps[state.stepId] : undefined;
  if (!step || (step.type !== 'menu' && step.type !== 'question')) {
    out.end = { reason: 'flow_changed', resolve: false };
    state.stepId = null;
    return out;
  }
  const retry = (text: string) => {
    state.retries += 1;
    if (state.retries >= MAX_RETRIES) {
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
    state.answers.push({ question: render(step.text, ctx, state.vars), answer: option.label });
    state.retries = 0;
    runFrom(flow, option.next, state, ctx, out);
    return out;
  }
  const value = clean(answer);
  const question = render(step.text, ctx, state.vars);
  const again = () => retry(`${INVALID_ANSWER_PREFIX} ${question}`);
  if (!value) {
    again();
    return out;
  }
  if (step.save.to === 'name') {
    if (value.length > 120) {
      again();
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
      state.vars[step.save.key] = value;
    } else if (!parsed.ok) {
      again();
      return out;
    } else {
      out.effects.push({ type: 'setField', key: step.save.key, value: parsed.value });
      ctx.fields[step.save.key] = parsed.value;
    }
  } else {
    if (value.length > 500) {
      again();
      return out;
    }
    state.vars[step.save.name] = value;
  }
  state.answers.push({ question, answer: value });
  state.retries = 0;
  if (!step.next) {
    out.end = { reason: 'end', resolve: false };
    state.stepId = null;
    return out;
  }
  runFrom(flow, step.next, state, ctx, out);
  return out;
}
