import { describe, expect, it } from 'vitest';
import { checkFlow, type Flow } from '../src/flow.js';
import { type AiChoice, aiTurn, type RunContext, startTurn, withStepQueue } from '../src/run.js';

// 74-flow-queue-step: the step's rules and where a run says its conversation waits.

const AGENT = '00000000-0000-4000-8000-000000000001';
const SALES = '00000000-0000-4000-8000-0000000000a1';
const HELP = '00000000-0000-4000-8000-0000000000a2';
const ctx = (): RunContext => ({
  name: 'Bia',
  fields: {},
  currency: 'BRL',
  tagIds: new Set(),
  parseField: () => 'missing',
});
const flowOf = (steps: Record<string, unknown>, start: string) =>
  ({ version: 2, start, steps }) as Flow;
const chat = (over: Record<string, unknown> = {}) =>
  flowOf(
    {
      ia: {
        type: 'ai',
        agentId: AGENT,
        goal: 'Vender',
        queueId: SALES,
        routes: [
          { name: 'ajuda', when: 'problema', next: 'f' },
          { name: 'dados', when: 'dados', next: 'm' },
        ],
        ...over,
      },
      f: { type: 'queue', queueId: HELP, text: 'Um momento, {{nome}}' },
      m: { type: 'message', text: 'Anotado' },
    },
    'ia',
  );
const problems = (flow: Flow) => {
  const r = checkFlow(flow);
  return r.ok ? [] : r.problems;
};
const attendant: AiChoice = { kind: 'attendant', text: '', summary: null };
const route = (name: string): AiChoice => ({
  kind: 'route',
  name,
  text: '',
  vars: {},
  summary: null,
});

describe('the step (3, 4)', () => {
  it('needs a queue and keeps the text limit', () => {
    expect(problems(chat())).toEqual([]);
    expect(problems(flowOf({ f: { type: 'queue', queueId: '' } }, 'f'))).toEqual([
      { stepId: 'f', code: 'missing_queue' },
    ]);
    expect(
      problems(flowOf({ f: { type: 'queue', queueId: HELP, text: 'x'.repeat(4097) } }, 'f')),
    ).toEqual([{ stepId: 'f', code: 'text_too_long' }]);
  });

  it('says its text, ends as a handoff and names the queue', () => {
    const r = startTurn(
      flowOf({ f: { type: 'queue', queueId: HELP, text: 'Oi {{nome}}' } }, 'f'),
      ctx(),
    );
    expect(r).toMatchObject({
      texts: ['Oi Bia'],
      end: { reason: 'handoff', resolve: false },
      state: { queueId: HELP, stepId: null, queueBot: true },
      visited: [{ id: 'f' }],
    });
  });
});

describe('the queue of an AI chat (8)', () => {
  const at = (flow: Flow) => startTurn(flow, ctx()).state;
  it('is in view while the run is on the chat and gone after a route', () => {
    const flow = chat();
    expect(at(flow).queueId).toBe(SALES);
    const turn = (c: AiChoice, f = flow) => aiTurn(f, at(f), c, ctx(), 'Lia');
    expect(turn(attendant)).toMatchObject({
      end: { reason: 'handoff' },
      state: { queueId: SALES },
    });
    expect(turn({ kind: 'no_decision' }).state.queueId).toBe(SALES);
    expect(turn({ kind: 'no_decision' }, chat({ noDecision: 'm' })).state.queueId).toBeUndefined();
    // the bot of the queue starts after the block, never after the chat's own queue (75-queue-bot)
    expect(turn(route('ajuda')).state).toMatchObject({ queueId: HELP, queueBot: true });
    expect(turn(attendant).state).not.toHaveProperty('queueBot');
    expect(turn(route('dados')).state.queueId).toBeUndefined();
  });

  it('is the one the flow has now', () => {
    const before = at(chat());
    expect(withStepQueue(chat({ queueId: HELP }), before).queueId).toBe(HELP);
    expect(withStepQueue(chat({ queueId: undefined }), before)).not.toHaveProperty('queueId');
    // the step is no longer an AI chat, or no longer there
    expect(withStepQueue(chat(), { ...before, stepId: 'm' })).not.toHaveProperty('queueId');
    expect(withStepQueue(chat(), { ...before, stepId: 'x' })).not.toHaveProperty('queueId');
    // a run past its last step keeps the one it ended with
    expect(withStepQueue(chat(), { ...before, stepId: null }).queueId).toBe(SALES);
  });
});
