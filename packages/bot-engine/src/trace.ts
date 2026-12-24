import type { Flow, Step } from './flow.js';
import type { RunContext, RunState } from './run.js';

// The trace of a flow while it is tested (116-flow-test-trace): what each step had, what it sent and
// why it left by one output. Only "Test" gives `RunContext.trace`; without it nothing is recorded, so
// a real run keeps no message text. Reasons are codes with their values: the panel writes the words.

/** What the step had when it began, copied: later steps write on the same objects. */
export interface TraceSeen {
  name: string | null;
  vars: Record<string, string>;
  fields: Record<string, unknown>;
  tagIds: string[];
}

/** An output the step could take. `when` is a route's condition. */
export interface TraceOut {
  via: string;
  label?: string;
  when?: string;
  to?: string;
}

/** A refused answer: which try it was, of how many. */
interface Refused {
  answer: string;
  attempt: number;
  max: number;
}

export type TraceWhy =
  /** One way out: it did its work and went on. */
  | { code: 'next' }
  /** A message the customer already got since they last wrote: it is not sent again. */
  | { code: 'said_before' }
  /** Waits for the customer. */
  | { code: 'asked' }
  /** The flow came back to this AI step with nothing new, so it waits for the customer. */
  | { code: 'loop_wait' }
  /** Waits for the AI or for the other system. */
  | { code: 'pending' }
  | { code: 'option'; answer: string; option: string }
  | ({ code: 'no_option' } & Refused)
  | { code: 'saved'; answer: string; to: 'name' | 'field' | 'var'; key?: string }
  | ({ code: 'refused'; reason: 'empty' | 'long' | 'field' } & Refused)
  | {
      code: 'condition';
      source: 'name' | 'field' | 'var' | 'tag';
      key?: string;
      op: string;
      expected?: string;
      /** What was there; absent for a tag. */
      found?: string;
      holds: boolean;
    }
  | { code: 'tag'; tagId: string; had: boolean }
  /** `handoff`, `department` or `end`: the step is the end. */
  | { code: 'end'; resolve?: boolean }
  | { code: 'ai_reply' }
  | { code: 'ai_route'; route: string; summary: string | null }
  | { code: 'ai_attendant'; summary: string | null }
  /** Its answers in this step ran out, so the AI was not asked. */
  | { code: 'ai_limit'; max: number }
  | { code: 'http'; ok: boolean }
  /** Too many AI turns in a row without the customer. */
  | { code: 'ai_chain'; max: number }
  /** The run's calls ran out. */
  | { code: 'http_limit' }
  /** `ai`: the AI looked for the data; `note` says why it found none. */
  | { code: 'deal'; ai: boolean; note?: string }
  | { code: 'bridge' }
  | { code: 'bridge_limit' }
  | { code: 'bridge_broken' }
  /** The customer asked for a person. */
  | { code: 'keyword'; answer: string; keyword: string }
  /** Too many steps for one message. */
  | { code: 'loop'; max: number }
  | { code: 'message_limit'; max: number };

export interface StepTrace {
  id: string;
  type: Step['type'];
  /** The saved flow a bridge moved the run to; absent = the flow being edited. */
  flow?: { id: string; name: string };
  seen: TraceSeen;
  /** What the step wrote to the customer. */
  sent: string[];
  /** The message limit came before what this step wrote. */
  unsent?: true;
  why: TraceWhy;
  via?: string;
  to?: string;
  outs: TraceOut[];
}

/** Every output of a step, in the order the block lists them. */
export function traceOuts(step: Step): TraceOut[] {
  const out = (via: string, to: string | undefined, more: Partial<TraceOut> = {}): TraceOut => ({
    via,
    ...more,
    ...(to ? { to } : {}),
  });
  switch (step.type) {
    case 'message':
    case 'question':
    case 'tag':
    case 'deal':
      return [out('next', step.next)];
    case 'menu':
      return step.options.map((o, i) => out(`opt:${i}`, o.next, { label: o.label }));
    case 'condition':
      return [out('yes', step.yes), out('no', step.no)];
    case 'http':
      return [out('next', step.next), out('error', step.error)];
    case 'ai':
      return [
        ...step.routes.map((r, i) => out(`route:${i}`, r.next, { label: r.name, when: r.when })),
        out('nodecision', step.noDecision),
      ];
    default:
      return [];
  }
}

export const seenNow = (state: RunState, ctx: RunContext): TraceSeen => ({
  name: ctx.name,
  vars: { ...state.vars },
  fields: { ...ctx.fields },
  tagIds: [...ctx.tagIds],
});

/** Records one entry; `seen` is what the step had, when the caller copied it earlier. */
export function traceStep(
  flow: Flow,
  id: string,
  state: RunState,
  ctx: RunContext,
  why: TraceWhy,
  more: { sent?: string[]; via?: string | undefined; seen?: TraceSeen | undefined } = {},
): void {
  const step = flow.steps[id];
  if (!ctx.trace || !step) return;
  const outs = traceOuts(step);
  const to = more.via ? outs.find((o) => o.via === more.via)?.to : undefined;
  ctx.trace.push({
    id,
    type: step.type,
    seen: more.seen ?? seenNow(state, ctx),
    sent: more.sent ?? [],
    why,
    ...(more.via ? { via: more.via } : {}),
    ...(to ? { to } : {}),
    outs,
  });
}

// ------------------------------------------------------------------ secrets

export const HIDDEN = '••••';
/** Shorter than this, a value is hidden only where it is the whole text: "1" is in every price. */
const WITHIN_MIN = 4;
const SECRET =
  /token|senha|passw|passcode|secret|segredo|api[-_ ]?key|authori[sz]ation|autoriza[cç]|credencia|credential|bearer|jwt|cookie|signature|session[-_]?id|(access|private|secret)[-_ ]?key|chave[-_ ]?(de[-_ ]?)?(api|acesso|secreta|privada)|c[oó]digo[-_ ]?(de[-_ ]?)?acesso|^chave$|(^|[^a-z])(cvv|cvc|pin|pwd|auth|otp)([^a-z]|$)/i;
/** "tokens": 5000 is a count, and hiding it would hide every other 5000. */
const COUNT = /tokens$|count$/i;

/** A variable, a field or a key of an answer whose value is never shown. */
export const isSecretName = (name: string): boolean => SECRET.test(name);
const isSecret = (name: string, value: unknown): boolean =>
  isSecretName(name) && !(COUNT.test(name) && /^\d+$/.test(String(value)));

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null;

/** The values under keys that name a secret, in an answer that may not be JSON, or hold texts that are. */
export function secretsIn(text: string): string[] {
  const found: string[] = [];
  const read = (s: string): void => {
    const json = parsed(s);
    if (isObject(json)) {
      walk(json, false);
      return;
    }
    // a page, a form, an address or a cut JSON: `name: value` and `name=value`. Only the name is
    // consumed: the value of one (`https:`) may hold the next
    for (const m of s.matchAll(
      /([\w-]{2,60})(?=["']?\s*[:=>]\s*["']?(?:(?:Bearer|Basic|Token)\s+)?([^\s"'&,;<>]{1,4000}))/gi,
    ))
      if (isSecret(m[1] as string, m[2])) found.push(m[2] as string);
  };
  const walk = (v: unknown, hidden: boolean): void => {
    if (typeof v === 'string' || typeof v === 'number') {
      if (hidden) found.push(String(v));
      else if (typeof v === 'string') read(v);
    } else if (Array.isArray(v)) for (const x of v) walk(x, hidden);
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) walk(x, hidden || isSecret(k, x));
  };
  read(text);
  return found;
}

/**
 * Whether a call keeps a secret in a variable: it reads a secret key, or its text is, holds or begins
 * one (`readSaves` cuts long values, so a token may be kept only in part).
 */
export function savesSecret(path: string, value: string, secrets: readonly string[]): boolean {
  if (!value) return false;
  if (path.split('.').some((k) => isSecret(k, value))) return true;
  // a cut object may end in the middle of a secret
  if (/^[[{]/.test(value) && secrets.length > 0 && !isObject(parsed(value))) return true;
  return secrets.some(
    (s) =>
      s === value ||
      (s.length >= WITHIN_MIN && value.includes(s)) ||
      (value.length >= WITHIN_MIN && s.startsWith(value)),
  );
}

/** The secret values a test holds: by the name of what keeps them, or marked when they were read. */
export function secretsOf(
  state: Pick<RunState, 'vars' | 'secretVars'>,
  fields: Record<string, unknown> = {},
): string[] {
  const marked = new Set(state.secretVars ?? []);
  return [
    ...Object.entries(state.vars).filter(([k, v]) => marked.has(k) || isSecret(k, v)),
    ...Object.entries(fields).filter(([k, v]) => isSecret(k, v)),
  ].flatMap(([, v]) => (Array.isArray(v) ? v.map(String) : v === null ? [] : [String(v)]));
}

/** The same object with every secret value hidden, wherever it was copied to. */
export function maskSecrets<T>(value: T, secrets: readonly string[]): T {
  const all = new Set<string>();
  for (const s of secrets) {
    const v = s.trim();
    if (!v) continue;
    all.add(v);
    // as it is written inside a JSON text or an address
    const json = JSON.stringify(v).slice(1, -1);
    all
      .add(json)
      .add(json.replaceAll('/', '\\/'))
      .add(encodeURIComponent(v.replace(/[\ud800-\udfff]/gu, '')));
  }
  // the longest first, so a value inside another does not leave a piece of it
  const long = [...all].filter((s) => s.length >= WITHIN_MIN).sort((a, b) => b.length - a.length);
  const mask = (s: string): string => {
    if (all.has(s.trim())) return HIDDEN;
    let out = s;
    for (const v of long) out = out.replaceAll(v, HIDDEN);
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return mask(v);
    if (typeof v === 'number') return all.has(String(v)) ? HIDDEN : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return all.size > 0 ? (walk(value) as T) : value;
}

/**
 * A call's answer for the person who tests, with its secrets hidden before it is cut (criterion 8). A
 * JSON is hidden by its keys in the values read and written again, so no escape of the raw text and
 * no short or rounded value gets through.
 */
export function maskedPreview(text: string, secrets: readonly string[], max: number): string {
  const all = [...secretsIn(text), ...secrets];
  const json = parsed(text);
  if (!isObject(json)) return maskSecrets(text, all).slice(0, max);
  const hide = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(hide);
    if (isObject(v))
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, x !== null && isSecret(k, x) ? HIDDEN : hide(x)]),
      );
    return v;
  };
  return JSON.stringify(maskSecrets(hide(json), all)).slice(0, max);
}
