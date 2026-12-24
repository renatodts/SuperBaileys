import type { Flow, Step } from './flow.js';

// The variables of a flow (96-flow-variables): where they are in a text, which ones each step can
// use and which ones nothing fills. The web imports this file by its own path, so it must keep
// having no runtime import: the screen and the api then answer the same.

export const VAR_NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** The contact's name, in every text. */
export const NAME_VARIABLE = 'nome';

/** The fields of a step this file reads; the editor's drafts fit it too. */
export type VariableFlow = Pick<Flow, 'start'> & { steps: Record<string, VariableStep> };
type Fill = { from: string; text?: string };
type VariableStep =
  | {
      type: 'deal';
      title: Fill;
      value?: Fill | undefined;
      stage?: Fill | undefined;
      owner?: Fill | undefined;
      closeOn?: Fill | undefined;
      fields?: { key: string; fill: Fill }[] | undefined;
      next?: string | undefined;
    }
  | Exclude<Step, { type: 'deal' }>;

/** A piece of a text: words, or a variable with its name (null when the name is not valid). */
export interface TextPart {
  text: string;
  from: number;
  variable?: { name: string | null };
}

/** Splits a text at its `{{x}}`, read as the engine reads them: spaces and capitals are fine. */
export function splitVariables(text: string): TextPart[] {
  const out: TextPart[] = [];
  let at = 0;
  for (const m of text.matchAll(/\{\{(\s*[a-z][a-z0-9_]*\s*|[^{}\n]*)\}\}/gi)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), from: at });
    const name = (m[1] as string).trim().toLowerCase();
    out.push({
      text: m[0],
      from: m.index,
      variable: { name: VAR_NAME.test(name) ? name : null },
    });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), from: at });
  return out;
}

/** The `{{x}}` of a text that are not in `known`, as written. `loose`: an invalid name is text. */
export function missingIn(text: string, known: ReadonlySet<string>, loose = false): string[] {
  const out = splitVariables(text).flatMap((p) => {
    if (!p.variable) return [];
    const { name } = p.variable;
    return name === null ? (loose ? [] : [p.text]) : known.has(name) ? [] : [`{{${name}}}`];
  });
  return [...new Set(out)];
}

/** The texts of a step where a variable is filled. */
export function variableTexts(step: VariableStep): string[] {
  const written = (f: Fill | undefined) => (f?.from === 'text' ? [f.text ?? ''] : []);
  switch (step.type) {
    case 'message':
    case 'question':
      return [step.text];
    case 'menu':
      return [step.text, step.invalid ?? ''];
    case 'handoff':
    case 'department':
    case 'end':
      return [step.text ?? ''];
    case 'ai':
      return [step.opening ?? ''];
    case 'http':
      return [step.url, ...(step.headers ?? []).map((h) => h.value), step.body ?? ''];
    case 'deal':
      return [
        ...[step.title, step.value, step.stage, step.owner, step.closeOn].flatMap(written),
        ...(step.fields ?? []).flatMap((f) => written(f.fill)),
      ];
    case 'condition':
    case 'tag':
    case 'bridge':
      return [];
  }
}

/** A variable a step saves. */
export interface SavedVariable {
  name: string;
  stepId: string;
  /** The key of a contact field: a variable only in a group or once the field is gone. */
  field?: true;
}

/** Where a step goes and what it saves when it leaves that way. */
function exits(id: string, step: VariableStep): { to: string; saves: SavedVariable[] }[] {
  const go = (to: string | undefined, saves: SavedVariable[] = []) => (to ? [{ to, saves }] : []);
  switch (step.type) {
    case 'message':
    case 'tag':
    case 'deal':
      return go(step.next);
    case 'question': {
      const { save } = step;
      if (save.to === 'var') return go(step.next, [{ name: save.name, stepId: id }]);
      if (save.to === 'field') return go(step.next, [{ name: save.key, stepId: id, field: true }]);
      return go(step.next);
    }
    case 'menu':
      return step.options.flatMap((o) => go(o.next));
    case 'condition':
      return [...go(step.yes), ...go(step.no)];
    case 'ai':
      return [
        ...step.routes.flatMap((r) =>
          go(
            r.next,
            (r.fields ?? []).map((f) => ({ name: f.name, stepId: id })),
          ),
        ),
        ...go(step.noDecision),
      ];
    case 'http': {
      const saves = (step.save ?? []).map((s) => ({ name: s.name, stepId: id }));
      return [...go(step.next, saves), ...go(step.error, saves)];
    }
    case 'handoff':
    case 'department':
    case 'end':
    case 'bridge':
      return [];
  }
}

const has = (flow: VariableFlow, id: string) => Object.hasOwn(flow.steps, id);

/** Every step a path from `from` reaches, `from` too. */
function reach(flow: VariableFlow, from: string): Set<string> {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (seen.has(id) || !has(flow, id)) continue;
    seen.add(id);
    stack.push(...exits(id, flow.steps[id] as VariableStep).map((e) => e.to));
  }
  return seen;
}

type Saved = Map<string, SavedVariable>;

function add(list: Saved | undefined, v: SavedVariable) {
  const same = list?.get(v.name);
  if (!same) list?.set(v.name, { ...v });
  // saved as a variable somewhere: no longer only a field's key
  else if (same.field && !v.field) {
    same.stepId = v.stepId;
    delete same.field;
  }
}

/** Everything a step saves, its unconnected outputs too. */
function savesOf(id: string, step: VariableStep): SavedVariable[] {
  const names = (list: { name: string }[]) => list.map(({ name }) => ({ name, stepId: id }));
  if (step.type === 'http') return names(step.save ?? []);
  if (step.type === 'ai') return step.routes.flatMap((r) => names(r.fields ?? []));
  if (step.type !== 'question' || step.save.to === 'name') return [];
  return step.save.to === 'var'
    ? names([step.save])
    : [{ name: step.save.key, stepId: id, field: true }];
}

/**
 * What each step can use of what the flow itself saves: a step gives its variables to every step
 * reached from the output that saves them. When a bridge leads back to this flow (`loops`) every
 * step has them all; a step nothing leads to yet is offered what any step saves.
 */
export function savedVariables(flow: VariableFlow, loops = false): Map<string, SavedVariable[]> {
  const out = new Map<string, Saved>(Object.keys(flow.steps).map((id) => [id, new Map()]));
  const connected = reach(flow, flow.start);
  const any: Saved = new Map();
  for (const [id, step] of Object.entries(flow.steps)) {
    for (const v of savesOf(id, step)) {
      add(any, v);
      if (loops && connected.has(id)) for (const to of connected) add(out.get(to), v);
    }
    // a step nothing leads to never runs, so it gives nothing to the ones that do
    if (!connected.has(id)) continue;
    for (const e of exits(id, step)) {
      if (e.saves.length === 0) continue;
      for (const to of reach(flow, e.to)) for (const v of e.saves) add(out.get(to), v);
    }
  }
  return new Map([...out].map(([id, v]) => [id, [...(connected.has(id) ? v : any).values()]]));
}

/** A variable that is there when the flow starts. */
export interface OutsideVariable {
  name: string;
  from: 'webhook' | 'flow';
  /** The webhook's or the flow's name. */
  label: string;
  /** From a webhook of this very flow. */
  own?: true;
}
export interface Outside {
  vars: OutsideVariable[];
  /** A bridge leads back to this flow, with everything it saved. */
  loops: boolean;
}

/**
 * What a flow may start with: its webhooks' variables and, for every flow that leads to it by a
 * bridge its start reaches, directly or through others, its webhooks' and what it has at that bridge.
 */
export function outsideVariables(
  selfId: string,
  flows: { id: string; name: string; flow: VariableFlow }[],
  webhooks: { agentId: string; name: string; vars: { name: string }[] }[],
): Outside {
  const vars: OutsideVariable[] = [];
  const put = (v: OutsideVariable) => {
    if (!vars.some((x) => x.name === v.name && x.label === v.label && x.from === v.from))
      vars.push(v);
  };
  const seen = new Set<string>();
  const targets = [selfId];
  let loops = false;
  while (targets.length > 0) {
    const target = targets.pop() as string;
    if (seen.has(target)) continue;
    seen.add(target);
    for (const w of webhooks) {
      if (w.agentId !== target) continue;
      for (const v of w.vars)
        put({
          name: v.name,
          from: 'webhook',
          label: w.name,
          ...(target === selfId ? { own: true } : {}),
        });
    }
    for (const f of flows) {
      const connected = reach(f.flow, f.flow.start);
      const bridges = Object.entries(f.flow.steps).filter(
        ([id, s]) => s.type === 'bridge' && s.flowId === target && connected.has(id),
      );
      if (bridges.length === 0) continue;
      if (f.id === selfId) {
        loops = true;
        continue;
      }
      const saved = savedVariables(f.flow);
      for (const [id] of bridges)
        for (const v of saved.get(id) ?? []) put({ name: v.name, from: 'flow', label: f.name });
      targets.push(f.id);
    }
  }
  return { vars, loops };
}

/** The names each step's texts can use, for `missingIn`. */
export function knownVariables(
  flow: VariableFlow,
  outside: Outside,
  fieldKeys: Iterable<string>,
): Map<string, Set<string>> {
  return runVariables(flow, outside, [NAME_VARIABLE, ...fieldKeys]);
}

/** The variables the run may have at each step, the only ones a condition reads; `more` are added. */
export function runVariables(
  flow: VariableFlow,
  outside: Outside,
  more: string[] = [],
): Map<string, Set<string>> {
  const always = [...more, ...outside.vars.map((v) => v.name)];
  return new Map(
    [...savedVariables(flow, outside.loops)].map(([id, saved]) => [
      id,
      new Set([...always, ...saved.map((v) => v.name)]),
    ]),
  );
}

/** What a step uses and cannot have, in its texts and as the variable of a condition. */
export function missingVariables(
  flow: VariableFlow,
  outside: Outside,
  fieldKeys: string[],
): { stepId: string; name: string }[] {
  const known = knownVariables(flow, outside, fieldKeys);
  const runOnly = runVariables(flow, outside);
  return Object.entries(flow.steps).flatMap(([stepId, step]) => {
    const names = variableTexts(step).flatMap((t) =>
      missingIn(t, known.get(stepId) as Set<string>, step.type === 'http'),
    );
    if (step.type === 'condition' && step.when.source === 'var' && step.when.key) {
      // a condition reads the run's variables only, by the exact name
      const { key } = step.when;
      if (!runOnly.get(stepId)?.has(key)) names.push(key);
    }
    return [...new Set(names)].map((name) => ({ stepId, name }));
  });
}
