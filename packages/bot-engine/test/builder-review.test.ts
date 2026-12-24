import { describe, expect, it } from 'vitest';
import {
  type BuilderCatalog,
  type BuilderDraft,
  builderView,
  draftFaults,
} from '../src/builder.js';
import { endlessIn, flowPaths, unreachableIn } from '../src/builder-checks.js';
import { ownPart, readParts, readVerdict, reviewPoints } from '../src/builder-review.js';
import type { Flow, Step } from '../src/flow.js';
import { startTurn } from '../src/run.js';

// 104-builder-review: what is told about a proposal without a model, and reading what one says.

const flow = (start: string, steps: Record<string, Step>): Flow => ({ version: 2, start, steps });
const say = (next?: string): Step => ({ type: 'message', text: 'x', ...(next ? { next } : {}) });
const chain = (n: number, last: Step): Record<string, Step> => ({
  ...Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`m${i}`, say(i + 1 < n ? `m${i + 1}` : 'fim')]),
  ),
  fim: last,
});
const ctx = () => ({
  name: null,
  fields: {},
  tagIds: new Set<string>(),
  currency: 'BRL' as const,
  parseField: () => 'missing' as const,
});

describe('the computed checks (criterion 2)', () => {
  it('counts steps as the engine does', () => {
    for (const [n, stuck] of [
      [9, false],
      [10, true],
    ] as const) {
      const f = flow('m0', chain(n, { type: 'handoff' }));
      expect(startTurn(f, ctx()).end?.reason === 'loop').toBe(stuck);
      expect(endlessIn(f)).toEqual(stuck ? ['m0'] : []);
    }
  });

  it('starts the count again after a call to another system', () => {
    const f = flow('m0', {
      ...chain(6, { type: 'http', method: 'GET', url: 'https://a.com', next: 'n0' } as Step),
      n0: say('n1'),
      ...Object.fromEntries(
        [1, 2, 3, 4, 5].map((i) => [`n${i}`, say(i < 5 ? `n${i + 1}` : undefined)]),
      ),
    });
    expect(endlessIn(f)).toEqual([]);
  });

  it('finds a circle nobody can leave, not one that waits or has a condition', () => {
    const menu: Step = { type: 'menu', text: 'x', options: [{ label: 'a', next: 'a' }] };
    expect(endlessIn(flow('a', { a: say('b'), b: say('a') }))).toEqual(['a']);
    expect(endlessIn(flow('a', { a: say('b'), b: menu }))).toEqual([]);
    const cond: Step = {
      type: 'condition',
      when: { source: 'tag', key: 't', op: 'has_tag' },
      yes: 'e',
      no: 't',
    };
    const tag: Step = { type: 'tag', tagId: 't', next: 'c' };
    expect(endlessIn(flow('c', { c: cond, t: tag, e: { type: 'end' } }))).toEqual([]);
  });

  it('names steps no path reaches, and says every path in words', () => {
    const f = flow('a', {
      a: {
        type: 'menu',
        text: 'x',
        options: [
          { label: 'Preço', next: 'p' },
          { label: 'Voltar', next: 'a' },
        ],
      },
      p: say(),
      solto: { type: 'end' },
    });
    expect(unreachableIn(f)).toEqual(['solto']);
    expect(flowPaths(f)).toEqual([
      'a (menu) > [opção "Preço"] p (message) > acaba e um atendente assume',
      'a (menu) > [opção "Voltar"] volta a a',
    ]);
  });
});

describe('reading a verdict (criterion 1)', () => {
  const read = (x: unknown) => readVerdict(JSON.stringify(x));

  it('takes an unknown state as not done, and a problem as serious unless told otherwise', () => {
    expect(
      read({
        requests: [{ text: 'Vender', state: 'quase' }],
        problems: [{ what: 'Preço inventado.', fix: 'tire' }, { fix: 'sem o que' }],
      }),
    ).toEqual({
      requests: [{ text: 'Vender', state: 'not_done' }],
      problems: [{ what: 'Preço inventado.', fix: 'tire', serious: true }],
    });
  });

  it('is no check when it is empty or broken', () => {
    expect(read({ requests: [], problems: [] })).toBeNull();
    expect(read({ problems: [] })).toBeNull();
    expect(readVerdict('{"requests": [')).toBeNull();
  });
});

describe('what a check leaves (criteria 2, 3)', () => {
  const loose = flow('a', { a: say(), b: say() });
  const cat = {
    workspace: 'P',
    timezone: 'America/Sao_Paulo',
    flows: [{ id: 'f1', name: 'Loja', active: false, settings: { flow: loose } }],
    ...Object.fromEntries(
      'agents models tools defaultTools skills mcp fields tags pipelines stages dealFields people departments documents numbers credentials'
        .split(' ')
        .map((k) => [k, []]),
    ),
    hiddenNames: {},
  } as unknown as BuilderCatalog;
  const draft = (steps: Record<string, Step>, missing: string[] = []) =>
    ({
      summary: '',
      missing,
      items: [
        { kind: 'flow', id: 'f1', isNew: false, patch: { flow: flow('a', steps) } },
        { kind: 'agent', id: 'g1', alias: 'new:v', isNew: true, patch: { name: 'V' } },
      ],
    }) as unknown as BuilderDraft;

  it('blames the proposal only for what the stored flow did not have', () => {
    const faults = draftFaults(cat, draft({ ...loose.steps, c: say() }));
    expect(faults.map((f) => [f.code, f.steps])).toEqual([
      ['unreachable', ['c']],
      ['unusedAgent', undefined],
    ]);
  });

  it('takes "the account lacks it" only when the person is told, and counts what does not fit', () => {
    const verdict = { requests: [{ text: 'VIP', state: 'missing' as const }], problems: [] };
    const points = (missing: string[], v: Parameters<typeof reviewPoints>[2]) => {
      const d = draft(loose.steps, missing);
      return reviewPoints(builderView(cat, null, d), d, v).open;
    };
    expect(points(['Etiqueta VIP'], verdict)).toEqual([]);
    expect(points([], verdict)).toEqual(['Não ficou pronto: VIP']);
    const ten = Array.from({ length: 10 }, (_, i) => ({ what: `p${i}`, fix: '', serious: true }));
    const open = points([], { requests: [], problems: ten });
    expect(open).toHaveLength(8);
    expect(open.at(-1)).toContain('3');
  });
});

describe('the parts of a big request (criterion 7)', () => {
  const part = (target: string) => ({ target, brief: 'x' });
  it('takes 2 to 4 different agents', () => {
    const read = (...t: string[]) => readParts(JSON.stringify({ parts: t.map(part) }));
    expect(read('new:a', 'A1')).toHaveLength(2);
    for (const bad of [read('new:a'), read('new:a', 'NEW:a'), read('a', 'b', 'c', 'd', 'e')]) {
      expect(typeof bad).toBe('string');
    }
  });

  it('cuts a writer to its own agent', () => {
    const args = JSON.stringify({
      agents: [part('new:a'), part('new:b')],
      flows: [{}],
      discard: ['F1'],
    });
    expect(JSON.parse(ownPart(args, 'new:A') ?? '')).toEqual({ agents: [part('new:a')] });
    expect(ownPart(args, 'new:c')).toBeNull();
  });
});
