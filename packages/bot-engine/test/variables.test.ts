import { describe, expect, it } from 'vitest';
import type { Flow, Step } from '../src/index.js';
import {
  missingIn,
  missingVariables,
  type Outside,
  outsideVariables,
  splitVariables,
} from '../src/variables.js';

// 96-flow-variables criteria 2, 5, 6: which variables a step can use.

const flow = (steps: Record<string, Step>, start = 'a'): Flow => ({ version: 2, start, steps });
const say = (text: string, next?: string): Step => ({ type: 'message', text, next });
const ask = (name: string, next?: string): Step => ({
  type: 'question',
  text: '?',
  save: { to: 'var', name },
  next,
});
const none: Outside = { vars: [], loops: false };
const missing = (f: Flow, outside = none, keys: string[] = []) =>
  missingVariables(f, outside, keys).map((m) => `${m.stepId}:${m.name}`);

describe('the variables of a text', () => {
  it('reads them as the engine does, and tells an invalid name', () => {
    expect(splitVariables('Oi {{ Nome }}, {{x y}}!')).toEqual([
      { text: 'Oi ', from: 0 },
      { text: '{{ Nome }}', from: 3, variable: { name: 'nome' } },
      { text: ', ', from: 13 },
      { text: '{{x y}}', from: 15, variable: { name: null } },
      { text: '!', from: 22 },
    ]);
    const known = new Set(['nome']);
    expect(missingIn('{{nome}} {{cpf}} {{cpf}} {{1}}', known)).toEqual(['{{cpf}}', '{{1}}']);
    expect(missingIn('{{cpf}} {{1}}', known, true)).toEqual(['{{cpf}}']);
  });
});

describe('what a step can use', () => {
  it('is the name, the fields and what an earlier step saved, not what a later one saves', () => {
    const f = flow({
      a: say('{{nome}} {{cidade}} {{pedido}}', 'b'),
      b: ask('pedido', 'c'),
      c: say('{{pedido}}'),
    });
    expect(missing(f, none, ['cidade'])).toEqual(['a:{{pedido}}']);
    // the same answer comes back in a circle
    f.steps.c = say('{{pedido}}', 'a');
    expect(missing(f, none, ['cidade'])).toEqual([]);
  });

  it('keeps the fields of a route on its path, and what a response saves on both outputs', () => {
    const f = flow({
      a: {
        type: 'ai',
        agentId: 'x',
        goal: 'g',
        routes: [
          { name: 'sim', when: 'w', fields: [{ name: 'produto' }], next: 'h' },
          { name: 'nao', when: 'w', next: 'c' },
        ],
      },
      h: {
        type: 'http',
        method: 'POST',
        url: 'https://a.com/{{produto}}',
        body: '{"t": "{{1}} {{status}}"}',
        save: [{ path: '', name: 'status' }],
        next: 'd',
        error: 'e',
      },
      c: say('{{produto}}'),
      d: say('{{status}}'),
      e: say('{{status}}'),
    });
    expect(missing(f)).toEqual(['h:{{status}}', 'c:{{produto}}']);
  });

  it('offers everything to a step nothing leads to yet', () => {
    expect(missing(flow({ a: ask('x', 'b'), b: say(''), solta: say('{{x}} {{y}}') }))).toEqual([
      'solta:{{y}}',
    ]);
  });

  it('counts a field answer as a variable, and reads a condition by the exact name', () => {
    const when = (key: string): Step => ({
      type: 'condition',
      when: { source: 'var', key, op: 'filled' },
      yes: 'fim',
      no: 'fim',
    });
    const f = flow({
      a: { type: 'question', text: '?', save: { to: 'field', key: 'cpf' }, next: 'b' },
      b: when('cpf'),
      c: when('Cpf'),
      fim: say('{{cpf}}'),
    });
    expect(missing(f)).toEqual(['c:Cpf']);
    // `nome` is one only when a step saves it
    expect(missing(flow({ a: ask('nome', 'b'), b: when('nome'), fim: say('') }))).toEqual([]);
    expect(missing(flow({ a: when('nome'), fim: say('{{cpf\n}}') }))).toEqual([
      'a:nome',
      'fim:{{cpf}}',
    ]);
    // a contact field is not a variable of the run
    expect(missing(flow({ a: when('cidade'), fim: say('') }), none, ['cidade'])).toEqual([
      'a:cidade',
    ]);
  });
});

describe('what comes from outside', () => {
  const bridge = (flowId: string): Step => ({ type: 'bridge', flowId });
  it('follows bridges the start reaches, with what is there at the bridge', () => {
    const flows = [
      {
        id: 'main',
        name: 'Vendas',
        flow: flow({ a: ask('x', 'b'), b: bridge('mid'), c: ask('late', 'a') }),
      },
      {
        id: 'mid',
        name: 'Meio',
        flow: flow({ a: ask('y', 'b'), b: bridge('self'), z: bridge('other') }),
      },
      { id: 'other', name: 'Outro', flow: flow({ a: ask('w'), z: bridge('self') }) },
      { id: 'self', name: 'Este', flow: flow({ a: say('') }) },
    ];
    const hooks = [
      { agentId: 'main', name: 'Loja', vars: [{ name: 'pedido' }] },
      { agentId: 'self', name: 'Meu', vars: [{ name: 'nota' }] },
      { agentId: 'other', name: 'Nada', vars: [{ name: 'nada' }] },
    ];
    expect(outsideVariables('self', flows, hooks)).toEqual({
      loops: false,
      vars: [
        { name: 'nota', from: 'webhook', label: 'Meu', own: true },
        { name: 'y', from: 'flow', label: 'Meio' },
        { name: 'x', from: 'flow', label: 'Vendas' },
        { name: 'pedido', from: 'webhook', label: 'Loja' },
      ],
    });
  });

  it('a bridge back brings what this flow saved', () => {
    const self = flow({ a: say('{{x}}', 'b'), b: ask('x', 'c'), c: bridge('other') });
    const flows = [
      { id: 'self', name: 'Este', flow: self },
      { id: 'other', name: 'Outro', flow: flow({ a: bridge('self') }) },
    ];
    const outside = outsideVariables('self', flows, []);
    expect(outside.loops).toBe(true);
    expect(missing(self, outside)).toEqual([]);
    expect(missing(self)).toEqual(['a:{{x}}']);
  });
});
