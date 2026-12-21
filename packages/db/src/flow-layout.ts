import { STEP_ID, STEP_LIMIT } from '@superbaileys/bot-engine';

// Where the flow canvas draws each block (49-flow-canvas door 1, AD-063). Stored per bot in
// `bot_agents.layout`, never inside the flow JSON: the engine never reads it.

export const LAYOUT_VERSION = 1;
/** The key of the canvas's fixed "Gatilho" block. */
export const TRIGGER_KEY = '$trigger';
export const LAYOUT_COORD_MAX = 100_000;

export interface FlowLayout {
  v: 1;
  nodes: Record<string, { x: number; y: number }>;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const coord = (n: unknown): number | null =>
  typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= LAYOUT_COORD_MAX
    ? Math.round(n)
    : null;

/**
 * Validates a layout from a request and keeps only the trigger and the ids in `stepIds`
 * (criterion 13): coordinates are rounded, a key that is no step is dropped, so stale positions
 * never pile up. Returns null when the shape breaks a bound (400 for the caller).
 */
export function checkLayout(raw: unknown, stepIds: Iterable<string>): FlowLayout | null {
  if (!isPlain(raw) || raw.v !== LAYOUT_VERSION || !isPlain(raw.nodes)) return null;
  const keys = Object.keys(raw);
  if (keys.some((k) => k !== 'v' && k !== 'nodes')) return null;
  const entries = Object.entries(raw.nodes);
  if (entries.length > STEP_LIMIT + 1) return null;
  const steps = new Set(stepIds);
  const kept: [string, { x: number; y: number }][] = [];
  for (const [id, pos] of entries) {
    if (id !== TRIGGER_KEY && !STEP_ID.test(id)) return null;
    if (!isPlain(pos) || Object.keys(pos).some((k) => k !== 'x' && k !== 'y')) return null;
    const x = coord(pos.x);
    const y = coord(pos.y);
    if (x === null || y === null) return null;
    if (id === TRIGGER_KEY || steps.has(id)) kept.push([id, { x, y }]);
  }
  // fromEntries defines own keys, so an id like `__proto__` stays a position (review 8)
  return { v: LAYOUT_VERSION, nodes: Object.fromEntries(kept) };
}

/** Two layouts draw the same blocks at the same places (audit only on a real change). */
export function sameLayout(a: FlowLayout | null, b: FlowLayout | null): boolean {
  if (a === null || b === null) return a === b;
  const ka = Object.keys(a.nodes);
  if (ka.length !== Object.keys(b.nodes).length) return false;
  return ka.every((k) => {
    const p = a.nodes[k] as { x: number; y: number };
    const q = Object.hasOwn(b.nodes, k) ? b.nodes[k] : undefined;
    return q !== undefined && p.x === q.x && p.y === q.y;
  });
}
