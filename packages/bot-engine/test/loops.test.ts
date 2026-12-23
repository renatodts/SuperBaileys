import { describe, expect, it } from 'vitest';
import {
  type AiChoice,
  aiTurn,
  answerTurn,
  dealTurn,
  type Flow,
  heard,
  httpTurn,
  type RunContext,
  startTurn,
  type TurnResult,
} from '../src/index.js';

// 117-flow-loops: a flow that comes back to an AI step (criteria 1 to 4).

const AGENT = '11111111-1111-4111-8111-111111111111';
const ctx = (): RunContext => ({
  name: null,
  fields: {},
  currency: 'BRL',
  tagIds: new Set(),
  parseField: () => 'missing',
});
const ai = (next: string) => ({
  type: 'ai',
  agentId: AGENT,
  goal: 'g',
  routes: [{ name: 'r', when: 'w', next }],
});
const flowOf = (steps: Record<string, unknown>): Flow =>
  ({ version: 2, start: 'a', steps }) as unknown as Flow;
const say = (text: string, next: string) => ({ type: 'message', text, next });
const http = (next: string) => ({ type: 'http', method: 'GET', url: 'https://x.test', next });
const route: AiChoice = { kind: 'route', name: 'r', text: '', vars: {}, summary: null };
const go = (f: Flow, r: TurnResult) => aiTurn(f, r.state, route, ctx(), 'IA');
const called = (f: Flow, r: TurnResult) => httpTurn(f, r.state, { ok: true, vars: {} }, ctx());

/** Runs on while no customer is needed, every AI routing and every call answering. */
function run(f: Flow, from: TurnResult) {
  let r = from;
  const texts = [...r.texts];
  let calls = 0;
  let https = 0;
  while (!r.end && (r.awaitAi || r.awaitHttp) && calls < 5) {
    if (r.awaitHttp) https++;
    else calls++;
    r = r.awaitHttp ? called(f, r) : go(f, r);
    texts.push(...r.texts);
  }
  return { r, texts, calls, https };
}

describe('a loop back to an AI step', () => {
  // the flow of the screenshot: two AI steps, a message, and back to the first
  const legal = flowOf({ a: ai('b'), b: ai('m'), m: say('Você é legal.', 'a') });

  it('says a message once and waits where it would repeat it (1)', () => {
    const one = run(legal, startTurn(legal, ctx()));
    expect(one.texts).toEqual(['Você é legal.']);
    expect(one.calls).toBe(4);
    expect(one.r).toMatchObject({ state: { stepId: 'a' } });
    expect(one.r.awaitAi).toBeUndefined();
    expect(one.r.end).toBeUndefined();
    // the customer's answer calls the AI, and the message may be said again
    const two = run(legal, answerTurn(legal, one.r.state, 'e agora?', ctx()));
    expect(two.texts).toEqual(['Você é legal.']);
    expect(two.r.end).toBeUndefined();
  });

  it('does not hold an AI that comes back with something still to do (2)', () => {
    // "one moment", then the same AI looks it up with its tool; "noted", then its next question
    const moment = flowOf({ a: ai('m'), m: say('Um momento', 'a') });
    expect(go(moment, startTurn(moment, ctx())).awaitAi).toBe(true);
    const silent = flowOf({ a: ai('h'), h: http('a') });
    expect(called(silent, go(silent, startTurn(silent, ctx()))).awaitAi).toBe(true);
    const deal = flowOf({
      a: ai('m'),
      m: say('Registrando', 'd'),
      d: { type: 'deal', title: { from: 'ai' }, agentId: AGENT, next: 'a' },
    });
    const fill = go(deal, startTurn(deal, ctx()));
    expect(fill.state.stepId).toBe('d');
    expect(dealTurn(deal, fill.state, null, ctx()).awaitAi).toBe(true);
  });

  it('runs every step of the loop, and the answer of a call lets the AI speak (2)', () => {
    const f = flowOf({
      a: ai('m'),
      m: say('Consultando', 't'),
      t: { type: 'tag', tagId: AGENT, next: 'h' },
      h: http('a'),
    });
    const out = run(f, startTurn(f, ctx()));
    expect(out.texts).toEqual(['Consultando']);
    // up to the 5 AI turns in a row: every call ran
    expect([out.calls, out.https]).toEqual([5, 4]);
    expect(out.r.awaitHttp).toBe(true);
  });

  it('goes on after a call or a filled deal, whose news the customer has not heard (2)', () => {
    const f = flowOf({ a: ai('h'), h: http('m'), m: say('Consultei', 'a') });
    const once = called(f, go(f, startTurn(f, ctx())));
    expect(once.texts).toEqual(['Consultei']);
    const twice = called(f, go(f, once));
    expect(twice.texts).toEqual([]);
    expect(twice.awaitAi).toBe(true);
    // and after words the AI sent with its route
    const w = flowOf({ a: ai('m'), m: say('Certo', 'a') });
    const spoke = aiTurn(
      w,
      go(w, startTurn(w, ctx())).state,
      { ...route, text: 'Já vejo' },
      ctx(),
      'IA',
    );
    expect(spoke.texts).toEqual(['Já vejo']);
    expect(spoke.awaitAi).toBe(true);
  });

  it('a text that changed is said, and a loop of messages alone says each once (1, 5)', () => {
    const f = flowOf({ a: ai('m'), m: say('Total {{t}}', 'a') });
    const total = (r: TurnResult, t: string) =>
      aiTurn(f, { ...r.state, vars: { t } }, route, ctx(), 'IA');
    const first = total(startTurn(f, ctx()), '1');
    expect(first.texts).toEqual(['Total 1']);
    expect(total(first, '2').texts).toEqual(['Total 2']);
    const plain = flowOf({ a: say('x', 'b'), b: say('y', 'a') });
    const end = startTurn(plain, ctx());
    expect(end.texts).toEqual(['x', 'y']);
    expect(end.end?.reason).toBe('loop');
  });

  it('a customer message nobody answered yet is not a loop (4)', () => {
    const b = go(legal, startTurn(legal, ctx()));
    const before = go(legal, go(legal, b));
    const back = go(legal, { ...before, state: heard(before.state) });
    expect(back.awaitAi).toBe(true);
    expect(back.state.ai?.chain).toBe(1);
  });
});
