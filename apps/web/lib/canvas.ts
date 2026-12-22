// The flow canvas (49-flow-canvas): pure helpers that turn a flow and its block positions into
// the board's blocks and arrows, and an edit on the board back into a flow. The board component
// only draws what these return, so the rules are tested here.

import {
  blankStep,
  type Flow,
  newStepId,
  removeStep,
  type Step,
  type StepType,
  siteOf,
  stepLabels,
  unreachableSteps,
} from './bots';
import { dealPreview } from './deal-step';
import type { Translate } from './i18n';

/** The fixed "Gatilho" block's id; also its key in the stored layout (door 1). */
export const TRIGGER_ID = '$trigger';
export const COORD_MAX = 100_000;

export interface Point {
  x: number;
  y: number;
}
export type Positions = Record<string, Point>;

/** The stored shape of `bot_agents.layout` (door 1). */
export interface FlowLayout {
  v: 1;
  nodes: Positions;
}

/** A path entry of "Testar" (door 3). */
export interface Visit {
  id: string;
  via?: string;
}

/** Blocks and arrows the board shows highlighted: a test's path now, a Builder proposal later. */
export interface Highlight {
  kind: 'test' | 'proposal';
  nodes: string[];
  edges: string[];
}

/** One output of a block: a handle on its right edge and at most one arrow. */
export interface Output {
  handle: string;
  label: string;
  /** Shown when nothing is connected. */
  emptyLabel?: string;
  target?: string;
  /** Without an arrow the flow cannot be saved. */
  required: boolean;
}

export const edgeId = (source: string, handle: string) => `${source}:${handle}`;

/** The outputs of a step, one per handle, in the order the block lists them (criterion 2). */
export function outputsOf(tr: Translate, step: Step): Output[] {
  const to = (t: string | undefined) => (t ? t : undefined);
  switch (step.type) {
    case 'message':
    case 'question':
    case 'tag':
    case 'deal':
      return [
        {
          handle: 'next',
          label: tr('flow.next'),
          emptyLabel: tr('flow.endOfTheFlowAttendantTakes'),
          target: to(step.next),
          required: false,
        },
      ];
    case 'menu':
      return step.options.map((o, i) => ({
        handle: `opt:${i}`,
        label: `${i + 1}. ${o.label.trim() || tr('flow.option')}`,
        target: to(o.next),
        required: true,
      }));
    case 'condition':
      return [
        { handle: 'yes', label: tr('common.yes'), target: to(step.yes), required: true },
        { handle: 'no', label: tr('common.no'), target: to(step.no), required: true },
      ];
    case 'ai':
      return [
        ...step.routes.map((r, i) => ({
          handle: `route:${i}`,
          label: r.name.trim() || tr('flow.routeI', { i: i + 1 }),
          target: to(r.next),
          required: true,
        })),
        {
          handle: 'nodecision',
          label: tr('flow.noDecision'),
          emptyLabel: tr('flow.noDecisionAttendant'),
          target: to(step.noDecision),
          required: false,
        },
      ];
    case 'http':
      return [
        {
          handle: 'next',
          label: tr('flow.succeeded'),
          emptyLabel: tr('flow.endOfTheFlowAttendantTakes'),
          target: to(step.next),
          required: false,
        },
        {
          handle: 'error',
          label: tr('flow.failed'),
          emptyLabel: tr('flow.attendantTakesOver'),
          target: to(step.error),
          required: false,
        },
      ];
    case 'handoff':
    case 'queue':
    case 'end':
    case 'bridge':
      return [];
  }
}

export const BLOCK_WIDTH = 240;
export const ROUTER_WIDTH = 300;
export const TRIGGER_SIZE = { w: 220, h: 76 };
const HEAD_H = 64;
const ROW_H = 28;

/** The size a block is drawn at (the CSS honours it), so a layout can avoid overlaps. */
export function blockSize(tr: Translate, step: Step): { w: number; h: number } {
  const rows = outputsOf(tr, step).length + (step.type === 'ai' ? 1 : 0);
  return {
    w: step.type === 'ai' ? ROUTER_WIDTH : BLOCK_WIDTH,
    h: HEAD_H + Math.max(rows, 0) * ROW_H + 12,
  };
}

const LINE_H = 22;

/**
 * A block's size with the warning lines it shows ("Nenhum bloco leva a este.", "Escolha para
 * onde vai"); `orphans` comes from unreachableSteps (review 3).
 */
export function stepSize(
  tr: Translate,
  flow: Flow,
  id: string,
  orphans: Set<string>,
): { w: number; h: number } {
  const step = flow.steps[id] as Step;
  const size = blockSize(tr, step);
  const lines = (orphans.has(id) ? 1 : 0) + (missingOutputs(tr, step) ? 1 : 0);
  return { w: size.w, h: size.h + lines * LINE_H };
}

/** Measured heights by block id, from the board, so "Organizar" spaces what is really drawn. */
export type Heights = Record<string, number | undefined>;

const COL_GAP = 90;
const ROW_GAP = 44;

/**
 * Columns by distance from the start, left to right; steps no path reaches in a last column;
 * the trigger left of the start (criterion 4).
 */
export function autoLayout(tr: Translate, flow: Flow, heights: Heights = {}): Positions {
  const orphans = new Set(unreachableSteps(flow));
  const depth = new Map<string, number>();
  const order: string[] = [];
  if (flow.steps[flow.start]) {
    depth.set(flow.start, 0);
    const queue = [flow.start];
    while (queue.length > 0) {
      const id = queue.shift() as string;
      order.push(id);
      for (const o of outputsOf(tr, flow.steps[id] as Step)) {
        if (o.target && flow.steps[o.target] && !depth.has(o.target)) {
          depth.set(o.target, (depth.get(id) ?? 0) + 1);
          queue.push(o.target);
        }
      }
    }
  }
  const last = order.length ? Math.max(...depth.values()) + 1 : 0;
  for (const id of Object.keys(flow.steps)) {
    if (!depth.has(id)) {
      depth.set(id, last);
      order.push(id);
    }
  }
  const columns: string[][] = [];
  for (const id of order) {
    const d = depth.get(id) as number;
    const col = columns[d] ?? [];
    col.push(id);
    columns[d] = col;
  }
  const out: Positions = {};
  let x = TRIGGER_SIZE.w + COL_GAP;
  for (const col of columns) {
    if (!col) continue;
    let y = 0;
    let width = 0;
    for (const id of col) {
      const size = stepSize(tr, flow, id, orphans);
      out[id] = { x, y };
      y += Math.max(size.h, heights[id] ?? 0) + ROW_GAP;
      width = Math.max(width, size.w);
    }
    x += width + COL_GAP;
  }
  const startY = out[flow.start]?.y ?? 0;
  out[TRIGGER_ID] = { x: 0, y: startY };
  return out;
}

const sizeOf = (tr: Translate, flow: Flow, id: string, orphans: Set<string>) =>
  id === TRIGGER_ID ? TRIGGER_SIZE : stepSize(tr, flow, id, orphans);

function overlaps(a: Point, as: { w: number; h: number }, b: Point, bs: { w: number; h: number }) {
  return a.x < b.x + bs.w && b.x < a.x + as.w && a.y < b.y + bs.h && b.y < a.y + as.h;
}

/** The nearest place at or below `at` where a block of `id` overlaps no other (criterion 6). */
export function freeSpot(
  tr: Translate,
  flow: Flow,
  positions: Positions,
  id: string,
  at: Point,
): Point {
  const orphans = new Set(unreachableSteps(flow));
  const size = sizeOf(tr, flow, id, orphans);
  const others = Object.entries(positions).filter(
    ([k]) => k !== id && (k === TRIGGER_ID || flow.steps[k]),
  );
  const p = { x: Math.round(at.x), y: Math.round(at.y) };
  for (let i = 0; i < 400; i++) {
    const hit = others.find(([k, q]) => overlaps(p, size, q, sizeOf(tr, flow, k, orphans)));
    if (!hit) return p;
    p.y = hit[1].y + sizeOf(tr, flow, hit[0], orphans).h + ROW_GAP;
  }
  return p;
}

/**
 * Where each block is drawn: the stored position of each current step and the trigger, and a
 * free spot near its automatic place for the others (criteria 4, 14).
 */
export function positionsFor(
  tr: Translate,
  flow: Flow,
  layout: FlowLayout | null | undefined,
): Positions {
  const auto = autoLayout(tr, flow);
  const stored = layout?.nodes ?? {};
  const keep = Object.entries(stored).filter(([k]) => k === TRIGGER_ID || flow.steps[k]);
  if (keep.length === 0) return auto;
  const out: Positions = Object.fromEntries(keep.map(([k, p]) => [k, { x: p.x, y: p.y }]));
  for (const id of [TRIGGER_ID, ...Object.keys(flow.steps)]) {
    if (!Object.hasOwn(out, id)) out[id] = freeSpot(tr, flow, out, id, auto[id] as Point);
  }
  return out;
}

const clamp = (n: number) => Math.max(-COORD_MAX, Math.min(COORD_MAX, Math.round(n)));

/** The layout to store: current steps and the trigger only, whole numbers within bounds (door 1). */
export function layoutOf(flow: Flow, positions: Positions): FlowLayout {
  const nodes: Positions = {};
  for (const [k, p] of Object.entries(positions)) {
    if (k === TRIGGER_ID || flow.steps[k]) nodes[k] = { x: clamp(p.x), y: clamp(p.y) };
  }
  return { v: 1, nodes };
}

/** Two layouts place the same blocks at the same spots. */
export function sameLayout(a: FlowLayout, b: FlowLayout): boolean {
  const ka = Object.keys(a.nodes);
  if (ka.length !== Object.keys(b.nodes).length) return false;
  return ka.every((k) => {
    const p = a.nodes[k] as Point;
    const q = Object.hasOwn(b.nodes, k) ? b.nodes[k] : undefined;
    return q !== undefined && p.x === q.x && p.y === q.y;
  });
}

/** Points an output at `target`; from the trigger, `target` becomes the start (criterion 7). */
export function connect(flow: Flow, source: string, handle: string, target: string): Flow {
  if (!flow.steps[target] || source === target) return flow;
  if (source === TRIGGER_ID) return { ...flow, start: target };
  const step = flow.steps[source];
  if (!step) return flow;
  return { ...flow, steps: { ...flow.steps, [source]: setOutput(step, handle, target) } };
}

/** Removes an output's arrow: optional outputs end the flow, required ones are left to fix. */
export function disconnect(flow: Flow, source: string, handle: string): Flow {
  const step = flow.steps[source];
  if (source === TRIGGER_ID || !step) return flow;
  return { ...flow, steps: { ...flow.steps, [source]: setOutput(step, handle, '') } };
}

function setOutput(step: Step, handle: string, target: string): Step {
  const [kind, n] = handle.split(':');
  const i = Number(n);
  switch (step.type) {
    case 'message':
    case 'question':
    case 'tag':
    case 'deal': {
      if (handle !== 'next') return step;
      if (target) return { ...step, next: target };
      const { next: _drop, ...rest } = step;
      return rest as Step;
    }
    case 'menu':
      if (kind !== 'opt' || !step.options[i]) return step;
      return {
        ...step,
        options: step.options.map((o, j) => (j === i ? { ...o, next: target } : o)),
      };
    case 'condition':
      if (handle === 'yes') return { ...step, yes: target };
      if (handle === 'no') return { ...step, no: target };
      return step;
    case 'ai': {
      if (handle === 'nodecision') {
        if (target) return { ...step, noDecision: target };
        const { noDecision: _drop, ...rest } = step;
        return rest as Step;
      }
      if (kind !== 'route' || !step.routes[i]) return step;
      return {
        ...step,
        routes: step.routes.map((r, j) => (j === i ? { ...r, next: target } : r)),
      };
    }
    case 'http': {
      if (handle !== 'next' && handle !== 'error') return step;
      if (target) return { ...step, [handle]: target };
      const { [handle]: _drop, ...rest } = step;
      return rest as Step;
    }
    default:
      return step;
  }
}

/** A new block of `type` near `at` (criterion 6); the first step of an empty flow is the start. */
export function addBlock(
  tr: Translate,
  flow: Flow,
  positions: Positions,
  type: StepType,
  at: Point,
): { flow: Flow; positions: Positions; id: string } {
  const id = newStepId(flow);
  const next: Flow = {
    ...flow,
    start: flow.steps[flow.start] ? flow.start : id,
    steps: { ...flow.steps, [id]: blankStep(type) },
  };
  const p = freeSpot(tr, next, positions, id, at);
  return { flow: next, positions: { ...positions, [id]: p }, id };
}

/** Removes a block and its position (criterion 8); links to it become empty, as before. */
export function removeBlock(
  flow: Flow,
  positions: Positions,
  id: string,
): { flow: Flow; positions: Positions } {
  const { [id]: _drop, ...rest } = positions;
  return { flow: removeStep(flow, id), positions: rest };
}

/**
 * What a test path lights (criterion 11): every block of the path that is still a step, and the
 * arrow each entry left by when that output still exists and points somewhere.
 */
export function pathLight(tr: Translate, flow: Flow, path: Visit[]): Highlight {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  for (const v of path) {
    const step = flow.steps[v.id];
    if (!step) continue;
    nodes.add(v.id);
    if (!v.via) continue;
    const out = outputsOf(tr, step).find((o) => o.handle === v.via);
    if (out?.target && flow.steps[out.target]) edges.add(edgeId(v.id, v.via));
  }
  return { kind: 'test', nodes: [...nodes], edges: [...edges] };
}

/** The step a test waits on, when it can be shown on this board (criterion 11). */
export function waitingStep(
  flow: Flow,
  state: { ended: boolean; run: { stepId: string | null; flowId?: string } } | null,
): string | null {
  if (!state || state.ended || state.run.flowId || !state.run.stepId) return null;
  return flow.steps[state.run.stepId] ? state.run.stepId : null;
}

/** A one-line preview of a block's content. */
export function previewOf(tr: Translate, step: Step, names: BlockNames): string {
  const cut = (s: string) => {
    const t = s.replace(/\s+/g, ' ').trim();
    return t.length > 60 ? `${t.slice(0, 59)}…` : t;
  };
  switch (step.type) {
    case 'message':
    case 'menu':
    case 'question':
      return cut(step.text);
    case 'handoff':
    case 'end':
      return cut(step.text ?? '');
    case 'queue':
      return step.queueId ? cut(names.queues[step.queueId] ?? tr('flow.queueNotFound')) : '';
    case 'condition':
      return conditionText(tr, step.when, names.tags);
    case 'tag':
      return step.tagId ? (names.tags[step.tagId] ?? tr('flow.tagNotFound')) : '';
    case 'ai':
      return cut(step.goal);
    case 'bridge':
      return step.flowId ? (names.flows[step.flowId] ?? tr('flow.flowNotFound')) : '';
    case 'http':
      return siteOf(step.url) ? cut(`${step.method} ${siteOf(step.url)}`) : '';
    case 'deal':
      return cut(dealPreview(tr, step, names.stages, names.pipelines));
  }
}

export type Names = Record<string, string>;
/** Names of what blocks point at, by id. */
export type BlockNames = Record<
  'agents' | 'flows' | 'tags' | 'stages' | 'pipelines' | 'queues',
  Names
>;

function conditionText(
  tr: Translate,
  w: Extract<Step, { type: 'condition' }>['when'],
  tags: Names,
): string {
  if (w.source === 'tag')
    return w.key ? tr('flow.hasTheTagTags', { tags: tags[w.key] ?? '?' }) : '';
  const what = w.source === 'name' ? tr('common.name') : w.key || '?';
  if (w.op === 'filled') return tr('flow.whatIsFilledIn', { what });
  const op = w.op === 'contains' ? tr('flow.contains') : tr('flow.isEqualTo');
  return `${what} ${op} ${w.value ?? ''}`.trim();
}

/** Outputs that must point somewhere and do not ("Escolha para onde vai", criterion 1). */
export function missingOutputs(tr: Translate, step: Step): boolean {
  return outputsOf(tr, step).some((o) => o.required && !o.target);
}

/** The arrow is a bridge to another agent or flow: drawn dashed (criterion 2). */
export function isBridgeArrow(flow: Flow, source: string, target: string): boolean {
  const from = flow.steps[source];
  const to = flow.steps[target];
  return from?.type === 'ai' && (to?.type === 'ai' || to?.type === 'bridge');
}

/** The accessible description of a block: one line per output (criterion 1). */
export function blockDescription(tr: Translate, flow: Flow, id: string): string {
  const step = flow.steps[id];
  if (!step) return '';
  const lines = outputsOf(tr, step).map(
    (o) =>
      `${o.label} → ${o.target ?? (o.emptyLabel ?? tr('flow.chooseWhereItGoes')).toLowerCase()}`,
  );
  if (step.type === 'ai') lines.push(tr('flow.attendantAlwaysAvailable'));
  return lines.join('; ');
}

/** The palette, in the order the approved prototype lists it (criterion 6). */
export const stepPalette = (tr: Translate): { type: StepType; label: string }[] => [
  { type: 'message', label: stepLabels(tr).message },
  { type: 'question', label: stepLabels(tr).question },
  { type: 'menu', label: stepLabels(tr).menu },
  { type: 'ai', label: stepLabels(tr).ai },
  { type: 'condition', label: stepLabels(tr).condition },
  { type: 'http', label: stepLabels(tr).http },
  { type: 'tag', label: stepLabels(tr).tag },
  { type: 'deal', label: stepLabels(tr).deal },
  { type: 'handoff', label: stepLabels(tr).handoff },
  { type: 'queue', label: stepLabels(tr).queue },
  { type: 'end', label: stepLabels(tr).end },
  { type: 'bridge', label: stepLabels(tr).bridge },
];

export { unreachableSteps };
