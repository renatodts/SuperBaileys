// A department was called an inbox queue up to v0.1.0, and what is stored keeps those names until the
// version after, so v0.1.0 reads and writes it while an update runs and after going back
// (124-departments). This file is the only one that knows both names. Each pair reads either name:
// `current…` gives this version's, `stored…` the ones at rest.
//
// The column types of `packages/db/src/schema.ts` call these, so only raw SQL sees a stored name:
// raw SQL never names a department inside `flow`, `state`, `payload`, `items`, `trigger` or the log.

type Plain = Record<string, unknown>;
type Names = Readonly<Record<string, string>>;
type Change = (v: unknown) => unknown;

/** A `Date` of an answer is none: it is written as it is. */
const isPlain = (v: unknown): v is Plain =>
  !!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const flipped = (names: Names): Names =>
  Object.fromEntries(Object.entries(names).map(([a, b]) => [b, a]));
const said = (names: Names, v: unknown): unknown =>
  typeof v === 'string' && Object.hasOwn(names, v) ? names[v] : v;

/** Stored key -> key of now, inside a flow, a run, a message's event and a row of the log. */
const KEYS: Names = {
  queueId: 'departmentId',
  queueBot: 'departmentBot',
  droppedQueueId: 'droppedDepartmentId',
  queueName: 'departmentName',
  queueGone: 'departmentGone',
  queueBotLimit: 'departmentBotLimit',
};
/** A flow's step, a message's event, a run's trigger and the log's kind of thing. */
const KIND: Names = { queue: 'department' };
const ACTIONS: Names = {
  'queue.created': 'department.created',
  'queue.updated': 'department.updated',
  'queue.deleted': 'department.deleted',
  'number.queue': 'number.department',
};

/** Its own keys in the other names, then what `inside` says of some of them. */
function renamed(v: Plain, keys: Names, inside: Record<string, Change> = {}): Plain {
  const out: Plain = {};
  for (const [k, value] of Object.entries(v)) {
    const to = Object.hasOwn(keys, k) ? (keys[k] as string) : k;
    // both names of one thing: the one asked for wins
    if (to !== k && Object.hasOwn(v, to)) continue;
    out[to] = Object.hasOwn(inside, to) ? (inside[to] as Change)(value) : value;
  }
  return out;
}

function ways(keys: Names, kind: Names, actions: Names) {
  const kindOf: Change = (v) => said(kind, v);
  const flow: Change = (v) => {
    if (!isPlain(v) || !isPlain(v.steps)) return v;
    const steps = Object.entries(v.steps).map(([id, step]) => [
      id,
      isPlain(step) ? renamed(step, keys, { type: kindOf }) : step,
    ]);
    return { ...v, steps: Object.fromEntries(steps) };
  };
  const event: Change = (v) => (isPlain(v) && v.event ? renamed(v, keys, { event: kindOf }) : v);
  const run: Change = (v) => (isPlain(v) ? renamed(v, keys) : v);
  const state: Change = (v) =>
    isPlain(v)
      ? renamed(v, keys, {
          pending: (p) =>
            isPlain(p)
              ? {
                  ...p,
                  ...(p.next ? { next: run(p.next) } : {}),
                  ...(Array.isArray(p.events) ? { events: p.events.map(event) } : {}),
                }
              : p,
        })
      : v;
  /** What an apply of the bot builder replaced holds a whole flow. */
  const applied: Change = (v) =>
    Array.isArray(v)
      ? v.map((i) =>
          isPlain(i) && isPlain(i.before) && i.before.flow
            ? { ...i, before: { ...i.before, flow: flow(i.before.flow) } }
            : i,
        )
      : v;
  return {
    flow,
    state,
    event,
    applied,
    kind: (v: string) => kindOf(v) as string,
    action: (v: string) => said(actions, v) as string,
    detail: ((v) => (isPlain(v) ? renamed(v, keys) : v)) as Change,
  };
}

export const currentDepartments = ways(KEYS, KIND, ACTIONS);
export const storedDepartments = ways(flipped(KEYS), flipped(KIND), flipped(ACTIONS));

// ------------------------------------------------------------------ between a page and the api

/** What the answers of the api say besides what is stored. */
const WIRE_KEYS: Names = { ...KEYS, queue: 'department', queues: 'departments' };
const WIRE_CODES: Names = {
  missing_queue: 'missing_department',
  invalid_queue: 'invalid_department',
  toQueue: 'toDepartment',
  attendantQueue: 'attendantDepartment',
};
/** Names a person or a flow gives: never read as ours. */
const FREE: ReadonlySet<string> = new Set([
  'fields',
  'vars',
  'variables',
  'args',
  'input',
  'schema',
  'inputSchema',
  'headers',
  'sample',
  'saved',
  'layout',
]);

function wire(keys: Names, codes: Names, to: ReturnType<typeof ways>): Change {
  const inWire = (k: string, v: unknown): unknown => {
    if (k === 'flow' && isPlain(v) && v.steps) return to.flow(v);
    if (typeof v !== 'string') return FREE.has(k) ? v : walk(v);
    if (k === 'type' || k === 'event' || k === 'targetType') return to.kind(v);
    if (k === 'action') return to.action(v);
    return k === 'code' || k === 'error' ? said(codes, v) : v;
  };
  const walk: Change = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isPlain(v)) return v;
    const out: Plain = {};
    for (const [k, value] of Object.entries(v)) {
      out[k] = inWire(k, value);
      const other = Object.hasOwn(keys, k) ? (keys[k] as string) : undefined;
      if (other && !Object.hasOwn(v, other)) out[other] = out[k];
    }
    return out;
  };
  return walk;
}

/** An answer as a page of before reads it: the old keys beside the new ones, old values alone. */
export const withQueueNames = wire(flipped(WIRE_KEYS), flipped(WIRE_CODES), storedDepartments);
/** The other way: an answer, or a draft kept, that has the names of before. */
export const withDepartmentNames = wire(WIRE_KEYS, WIRE_CODES, currentDepartments);
