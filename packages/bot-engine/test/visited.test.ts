import { describe, expect, it } from 'vitest';
import {
  aiTurn,
  answerTurn,
  type Flow,
  type RunContext,
  STEPS_PER_TURN,
  startTurn,
} from '../src/index.js';

// 49-flow-canvas Shape 5 / door 3: `visited` lists the steps a turn ran and the output each left by.

const AGENT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TAG = '33333333-3333-4333-8333-333333333333';

const ctx = (): RunContext => ({
  name: 'Ana',
  fields: {},
  currency: 'BRL',
  tagIds: new Set(),
  parseField: () => 'missing',
});

const menuFlow: Flow = {
  version: 2,
  start: 'menu',
  steps: {
    menu: {
      type: 'menu',
      text: 'Escolha',
      options: [
        { label: 'Comprar', next: 'msg' },
        { label: 'Suporte', next: 'msg' },
      ],
    },
    msg: { type: 'message', text: 'Certo', next: 'cond' },
    cond: {
      type: 'condition',
      when: { source: 'name', op: 'filled' },
      yes: 'tag',
      no: 'fim',
    },
    tag: { type: 'tag', tagId: TAG, next: 'pergunta' },
    pergunta: { type: 'question', text: 'Seu e-mail?', save: { to: 'var', name: 'email' } },
    fim: { type: 'end' },
  },
};

describe('visited (49-flow-canvas)', () => {
  it('the first turn lists the waiting step without an output', () => {
    expect(startTurn(menuFlow, ctx()).visited).toEqual([{ id: 'menu' }]);
  });

  it('an answer starts with the answered step and the option taken', () => {
    const s = startTurn(menuFlow, ctx()).state;
    const r = answerTurn(menuFlow, s, '2', ctx());
    expect(r.visited).toEqual([
      { id: 'menu', via: 'opt:1' },
      { id: 'msg', via: 'next' },
      { id: 'cond', via: 'yes' },
      { id: 'tag', via: 'next' },
      { id: 'pergunta' },
    ]);
  });

  it('a condition that does not hold leaves by "no"', () => {
    const s = startTurn(menuFlow, ctx()).state;
    const r = answerTurn(menuFlow, s, '1', { ...ctx(), name: null });
    expect(r.visited?.map((v) => `${v.id}:${v.via ?? ''}`)).toEqual([
      'menu:opt:0',
      'msg:next',
      'cond:no',
      'fim:',
    ]);
  });

  it('a retry adds nothing', () => {
    const s = startTurn(menuFlow, ctx()).state;
    expect(answerTurn(menuFlow, s, 'banana', ctx()).visited).toBeUndefined();
  });

  it('an accepted question without next is listed without an output', () => {
    const s = { ...startTurn(menuFlow, ctx()).state, stepId: 'pergunta' };
    expect(answerTurn(menuFlow, s, 'a@b.c', ctx()).visited).toEqual([{ id: 'pergunta' }]);
  });

  it('a missing step and the loop limit are not listed', () => {
    const gone: Flow = { version: 2, start: 'a', steps: { a: { type: 'message', text: 'x' } } };
    const broken = { ...gone, steps: { a: { type: 'message', text: 'x', next: 'b' } } } as Flow;
    expect(startTurn(broken, ctx()).visited).toEqual([{ id: 'a', via: 'next' }]);
    const loop: Flow = {
      version: 2,
      start: 'a',
      steps: { a: { type: 'message', text: 'x', next: 'a' } },
    };
    expect(startTurn(loop, ctx()).visited).toHaveLength(STEPS_PER_TURN);
  });

  const aiFlow: Flow = {
    version: 2,
    start: 'vendas',
    steps: {
      vendas: {
        type: 'ai',
        agentId: AGENT,
        goal: 'Vender',
        routes: [
          { name: 'fechou', when: 'quando comprar', next: 'fim' },
          { name: 'suporte', when: 'reclamação', next: 'ponte' },
        ],
        noDecision: 'fim',
      },
      fim: { type: 'end' },
      ponte: { type: 'bridge', flowId: OTHER },
    },
  };

  it('an AI route and "No decision" lead with their output; a reply adds nothing', () => {
    const s = startTurn(aiFlow, ctx()).state;
    const route = aiTurn(
      aiFlow,
      s,
      { kind: 'route', name: 'suporte', text: '', vars: {}, summary: null },
      ctx(),
      'V',
    );
    expect(route.visited).toEqual([{ id: 'vendas', via: 'route:1' }, { id: 'ponte' }]);
    const none = aiTurn(aiFlow, s, { kind: 'no_decision' }, ctx(), 'V');
    expect(none.visited).toEqual([{ id: 'vendas', via: 'nodecision' }, { id: 'fim' }]);
    expect(aiTurn(aiFlow, s, { kind: 'reply', text: 'oi' }, ctx(), 'V').visited).toBeUndefined();
    expect(
      aiTurn(aiFlow, s, { kind: 'attendant', text: '', summary: null }, ctx(), 'V').visited,
    ).toBeUndefined();
  });
});
