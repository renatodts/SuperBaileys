import { describe, expect, it } from 'vitest';
import type { Flow } from '../lib/bots';
import type { BlockNames } from '../lib/canvas';
import { addTurn, beforeEdit, isItem, onWaiting, traceBoxes, traceWhy } from '../lib/flow-trace';
import { translator } from '../lib/i18n';

// 116-flow-test-trace: the list a test leaves, and the box over each block.

const tr = translator('en');
const names: BlockNames = {
  agents: {},
  flows: {},
  tags: {},
  stages: {},
  pipelines: {},
  departments: {},
};
const flow = {
  version: 2,
  start: 'c',
  steps: {
    c: { type: 'condition', when: { source: 'var', key: 'plan', op: 'filled' }, yes: 'ia', no: '' },
    ia: { type: 'ai', agentId: 'a', goal: 'Sell', routes: [] },
  },
} as unknown as Flow;
const seen = { name: null, vars: {}, fields: {}, tagIds: [] };
const entry = (id: string, type: string, why: object, more: object = {}) =>
  ({ id, type, seen, sent: [], outs: [], why, ...more }) as never;

describe('the trace of a test', () => {
  const first = addTurn([], {
    trace: [
      entry('c', 'condition', {
        code: 'condition',
        source: 'var',
        key: 'plan',
        op: 'filled',
        found: 'Pro',
        holds: true,
      }),
      entry('ia', 'ai', { code: 'pending' }),
    ],
  });

  it('an answer completes the step that waited, and keeps its number', () => {
    expect(traceBoxes(tr, first, names, flow)).toEqual({
      c: { n: 1, text: 'Yes: plan is “Pro”', tone: 'done' },
      ia: { n: 2, text: 'AI is thinking…', tone: 'run' },
    });
    const ai = { agentName: 'Bia', promptTokens: 1, completionTokens: 1, durationMs: 1 };
    const done = addTurn(first, { trace: [entry('ia', 'ai', { code: 'ai_reply' })] }, { ai });
    expect(done.filter(isItem).map((i) => [i.n, i.step.why.code, i.ai?.agentName])).toEqual([
      [1, 'condition', undefined],
      [2, 'ai_reply', 'Bia'],
    ]);
    const failed = onWaiting(first, { failed: 'Wrong key' });
    expect(traceBoxes(tr, failed, names, flow).ia).toMatchObject({
      text: 'The AI did not answer',
      tone: 'bad',
    });
    expect(onWaiting(done, { failed: 'x' })).toEqual(done);
    // the flow was edited and the test went on: only what ran since has a box
    const after = addTurn(beforeEdit(done), { trace: [entry('ia', 'ai', { code: 'asked' })] });
    expect(Object.keys(traceBoxes(tr, after, names, flow))).toEqual(['ia']);
  });

  it('a step of another flow has no box, even with the id of one here', () => {
    const rows = addTurn([], {
      trace: [entry('c', 'message', { code: 'next' }, { flow: { id: 'f', name: 'Other' } })],
    });
    expect(traceBoxes(tr, rows, names, flow)).toEqual({});
    expect(rows).toHaveLength(1);
  });

  it('an old api leaves an empty trace', () => {
    expect(addTurn([], {})).toEqual([]);
  });

  it('says what the condition asked and found', () => {
    expect(traceWhy(tr, first.find(isItem) as never, names)).toEqual([
      'The condition asks if “plan” is filled in.',
      '“plan” was “Pro”, so it left by Yes.',
    ]);
  });
});
