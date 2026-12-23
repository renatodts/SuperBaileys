import { STEP_LIMIT as ENGINE_LIMIT } from '@superbaileys/bot-engine';
import { describe, expect, it } from 'vitest';
import type { Flow, Step } from '../lib/bots';
import {
  addConnected,
  type Board,
  type Clip,
  COORD_MAX,
  copyBlocks,
  forgetSteps,
  goesOn,
  insertBlock,
  moveBlocks,
  moveInto,
  pasteBlocks,
  removeBlocks,
  STEP_LIMIT,
  searchPalette,
  TRIGGER_ID,
} from '../lib/canvas';
import { HISTORY_MAX, NO_HISTORY, record, redo, typedField, undo } from '../lib/flow-history';
import { pt } from './tr';

// 98-flow-editor-full-page: what the gestures and keys of the editor do to a flow (criteria 4,
// 11, 13 to 15, 18).

/** a → b by option 1 and → c by option 2; b → c; c ends. */
const board = (): Board => ({
  flow: {
    version: 2,
    start: 'a',
    steps: {
      a: {
        type: 'menu',
        text: 'Oi',
        options: [
          { label: 'Um', next: 'b' },
          { label: 'Dois', next: 'c' },
        ],
      },
      b: { type: 'message', text: 'B', next: 'c' },
      c: { type: 'message', text: 'C' },
    },
  },
  positions: {
    [TRIGGER_ID]: { x: -300, y: 0 },
    a: { x: 0, y: 0 },
    b: { x: 300, y: 0 },
    c: { x: 600, y: 0 },
  },
});
const nexts = (s: Step | undefined) =>
  s?.type === 'menu' ? s.options.map((o) => o.next) : s && 'next' in s ? [s.next] : [];
const copied = (b: Board, ids: string[]) => copyBlocks(b, ids) as Clip;

describe('copy and paste (criterion 13)', () => {
  it('follows links inside the copy and keeps the ones to other blocks', () => {
    const b = board();
    const r = pasteBlocks(pt, b, copied(b, ['a', 'b', TRIGGER_ID]), { x: 40, y: 200 });
    expect(r?.ids).toEqual(['passo-1', 'passo-2']);
    expect(nexts(r?.flow.steps['passo-1'])).toEqual(['passo-2', 'c']);
    expect(nexts(r?.flow.steps['passo-2'])).toEqual(['c']);
    expect(r?.positions['passo-1']).toEqual({ x: 40, y: 200 });
    expect(r?.positions['passo-2']).toEqual({ x: 340, y: 200 });
    // the originals and the start are as they were
    expect(r?.flow.steps.a).toBe(b.flow.steps.a);
    expect(r?.flow.start).toBe('a');
  });

  it('drops a link to a step that left, also when a new block took its id', () => {
    const b = board();
    const clip = forgetSteps(pt, copied(b, ['a', 'b']), ['c']);
    const again: Board = {
      flow: { ...b.flow, steps: { ...b.flow.steps, c: { type: 'end' } } },
      positions: b.positions,
    };
    const r = pasteBlocks(pt, again, clip, { x: 0, y: 200 });
    expect(nexts(r?.flow.steps['passo-1'])).toEqual(['passo-2', '']);
    // a copied block that was removed is still in the copy: its links stay
    expect(forgetSteps(pt, copied(b, ['a', 'b']), ['b'])).toEqual(copied(b, ['a', 'b']));
  });

  it('never covers a block with its copy, and stops at the limit of steps', () => {
    const b = board();
    expect(pasteBlocks(pt, b, copied(b, ['b']), { x: 300, y: 0 })?.positions['passo-1']).toEqual({
      x: 330,
      y: 30,
    });
    // at the far end of the canvas there is no free place, and it still answers
    const end = { x: COORD_MAX, y: COORD_MAX };
    const far = { ...b, positions: { ...b.positions, b: end } };
    expect(pasteBlocks(pt, far, copied(far, ['b']), end)?.positions['passo-1']).toEqual(end);
    expect(STEP_LIMIT).toBe(ENGINE_LIMIT);
    const full: Flow = {
      ...b.flow,
      steps: Object.fromEntries(
        Array.from({ length: STEP_LIMIT - 1 }, (_, i) => [`s${i}`, { type: 'end' } as Step]),
      ),
    };
    const at = { x: 0, y: 0 };
    expect(pasteBlocks(pt, { ...b, flow: full }, copied(b, ['a', 'b']), at)).toBeNull();
    expect(pasteBlocks(pt, { ...b, flow: full }, copied(b, ['b']), at)).not.toBeNull();
  });
});

describe('blocks on arrows (criterion 11)', () => {
  it('goes between two blocks, by its first output', () => {
    const r = insertBlock(pt, board(), 'a', 'opt:1', 'condition', { x: 300, y: 200 });
    expect(nexts(r.flow.steps.a)).toEqual(['b', r.id]);
    expect(r.flow.steps[r.id]).toMatchObject({ yes: 'c', no: '' });
  });

  it('becomes the start on the arrow of the trigger', () => {
    const r = insertBlock(pt, board(), TRIGGER_ID, 'start', 'message', { x: 0, y: 200 });
    expect(r.flow.start).toBe(r.id);
    expect(nexts(r.flow.steps[r.id])).toEqual(['a']);
  });

  it('is linked where an arrow was dropped, and only kinds that go on fit in the middle', () => {
    const r = addConnected(pt, board(), 'c', 'next', 'end', { x: 900, y: 0 });
    expect(nexts(r.flow.steps.c)).toEqual([r.id]);
    expect(goesOn(pt, 'message')).toBe(true);
    expect(goesOn(pt, 'handoff')).toBe(false);
  });
});

describe('several blocks (criteria 14, 18)', () => {
  it('are removed with their arrows; the trigger stays', () => {
    const r = removeBlocks(board(), ['b', 'c', TRIGGER_ID]);
    expect(Object.keys(r.flow.steps)).toEqual(['a']);
    expect(nexts(r.flow.steps.a)).toEqual(['', '']);
    expect(Object.keys(r.positions).sort()).toEqual([TRIGGER_ID, 'a']);
  });

  it('move together', () => {
    const p = moveBlocks(board().positions, ['a', 'b'], -10, 50);
    expect([p.a, p.b, p.c]).toEqual([
      { x: -10, y: 50 },
      { x: 290, y: 50 },
      { x: 600, y: 0 },
    ]);
  });
});

it('the search of blocks ignores accents and case (criterion 11)', () => {
  expect(searchPalette(pt, 'NEGOCIO').map((t) => t.type)).toEqual(['deal']);
  expect(searchPalette(pt, 'xyz')).toEqual([]);
});

it('a block moves only as far as the free part of the canvas (criterion 4)', () => {
  const free = { x: 20, y: 80, w: 800, h: 500 };
  expect(moveInto({ x: 100, y: 100, w: 240, h: 90 }, free)).toEqual({ x: 0, y: 0 });
  expect(moveInto({ x: 900, y: 0, w: 240, h: 90 }, free)).toEqual({ x: -320, y: 80 });
  // larger than the free part: its top left corner
  expect(moveInto({ x: 100, y: 300, w: 240, h: 900 }, free)).toEqual({ x: 0, y: -220 });
});

describe('undo and redo (criterion 15)', () => {
  const states = (n: number) =>
    Array.from({ length: n }, (_, i): Board => ({ ...board(), positions: { a: { x: i, y: 0 } } }));

  it('walks back and forward, and a new edit clears what was undone', () => {
    const [s0, s1, s2, s3] = states(4) as [Board, Board, Board, Board];
    let h = record(record(NO_HISTORY, s0, 0), s1, 10);
    const back = undo(h, s2);
    expect(back?.board).toBe(s1);
    h = back?.history ?? h;
    expect(redo(h, s1)?.board).toBe(s2);
    h = record(h, s1, 20);
    expect(redo(h, s3)).toBeNull();
    expect(undo(NO_HISTORY, s0)).toBeNull();
  });

  it('is one step for typing in one field, until a pause of a second or another field', () => {
    const [s0, s1, s2, s3, s4] = states(5) as [Board, Board, Board, Board, Board];
    let h = record(NO_HISTORY, s0, 0, 'a text');
    h = record(h, s1, 1000, 'a text');
    expect(h.past).toEqual([s0]);
    h = record(h, s2, 2001, 'a text');
    expect(h.past).toEqual([s0, s2]);
    h = record(h, s3, 2100, 'b text');
    h = record(h, s4, 2200);
    expect(h.past).toEqual([s0, s2, s3, s4]);
    // typing after an undo is a new edit
    const back = undo(record(NO_HISTORY, s0, 0, 'a text'), s1);
    expect(record(back?.history ?? NO_HISTORY, s0, 100, 'a text').past).toEqual([s0]);
  });

  it('keeps at least a hundred edits', () => {
    let h = NO_HISTORY;
    for (const s of states(HISTORY_MAX + 5)) h = record(h, s, 0);
    expect(h.past.length).toBe(HISTORY_MAX);
    expect(HISTORY_MAX).toBeGreaterThanOrEqual(100);
    expect(h.past[0]?.positions.a?.x).toBe(5);
  });

  it('knows the one text that changed', () => {
    const a = board().flow.steps.a as Extract<Step, { type: 'menu' }>;
    const [one, two] = a.options as [
      { label: string; next: string },
      { label: string; next: string },
    ];
    expect(typedField(a, { ...a, options: [one, { ...two, label: 'Dois!' }] })).toBe(
      'options.1.label',
    );
    expect(typedField(a, { ...a, options: [one] })).toBeNull();
    expect(typedField(a, { ...a, text: 'x', options: [{ ...one, label: 'y' }, two] })).toBeNull();
    expect(typedField({ type: 'end', text: 'a' }, { type: 'end' })).toBe('text');
  });
});
