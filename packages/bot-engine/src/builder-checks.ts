import { dealUsesAi } from './deal.js';
import { type Flow, type Step, targetsOf } from './flow.js';
import { STEPS_PER_TURN } from './run.js';

// What can be told about a proposed flow without a model (104-builder-review criterion 2), and its
// paths in words for the model that checks it. Pure, and unaware of the builder's draft.

/** `runFrom` goes on by itself after these; any other step ends its count of steps. */
const goesOn = (s: Step): boolean =>
  s.type === 'message' ||
  s.type === 'tag' ||
  s.type === 'condition' ||
  (s.type === 'deal' && !dealUsesAi(s));

const reached = (flow: Flow): Set<string> => {
  const seen = new Set<string>();
  const stack = [flow.start];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    const step = flow.steps[id];
    if (!step || seen.has(id)) continue;
    seen.add(id);
    stack.push(...targetsOf(step));
  }
  return seen;
};

export const unreachableIn = (flow: Flow): string[] => {
  const seen = reached(flow);
  return Object.keys(flow.steps).filter((id) => !seen.has(id));
};

/**
 * Steps a run starts from and never gets past: more than `STEPS_PER_TURN` in one go, or a circle.
 * A circle with a condition in it is left to the reader: what the circle does may be its way out.
 */
export function endlessIn(flow: Flow): string[] {
  const starts = new Set([flow.start]);
  const live = reached(flow);
  for (const id of live) {
    const step = flow.steps[id] as Step;
    if (!goesOn(step)) for (const t of targetsOf(step)) starts.add(t);
  }
  const stuck = (id: string, path: string[]): boolean => {
    const at = path.indexOf(id);
    if (at >= 0) return !path.slice(at).some((p) => flow.steps[p]?.type === 'condition');
    const step = flow.steps[id];
    if (!step) return false;
    if (path.length + 1 > STEPS_PER_TURN) return true;
    return goesOn(step) && targetsOf(step).some((t) => stuck(t, [...path, id]));
  };
  return [...starts].filter((id) => stuck(id, []));
}

const PATHS_MAX = 40;

/** The ways out of a step, as the customer or the engine takes them. */
function waysOf(step: Step): { by: string; to: string }[] {
  switch (step.type) {
    case 'menu':
      return step.options.map((o) => ({ by: `opção "${o.label}"`, to: o.next }));
    case 'condition':
      return [
        { by: 'se sim', to: step.yes },
        { by: 'se não', to: step.no },
      ];
    case 'ai':
      return [
        ...step.routes.map((r) => ({ by: `rota ${r.name}`, to: r.next })),
        ...(step.noDecision ? [{ by: 'sem decisão', to: step.noDecision }] : []),
      ];
    case 'http':
      return [
        ...(step.next ? [{ by: 'deu certo', to: step.next }] : []),
        ...(step.error ? [{ by: 'deu erro', to: step.error }] : []),
      ];
    default:
      return targetsOf(step).map((to) => ({ by: '', to }));
  }
}

/** Every path from the start, one per line: a model follows arrows better than step ids. */
export function flowPaths(flow: Flow): string[] {
  const out: string[] = [];
  const walk = (id: string, text: string, seen: string[]) => {
    if (out.length > PATHS_MAX) return;
    const step = flow.steps[id];
    if (!step) return;
    if (seen.includes(id)) {
      out.push(`${text}volta a ${id}`);
      return;
    }
    const here = `${text}${id} (${step.type})`;
    const ways = waysOf(step);
    if (ways.length === 0) {
      const over = !['handoff', 'department', 'end', 'bridge'].includes(step.type);
      out.push(over ? `${here} > acaba e um atendente assume` : here);
      return;
    }
    for (const w of ways) walk(w.to, `${here} > ${w.by ? `[${w.by}] ` : ''}`, [...seen, id]);
  };
  walk(flow.start, '', []);
  return out.length > PATHS_MAX ? [...out.slice(0, PATHS_MAX), '(há mais caminhos)'] : out;
}
