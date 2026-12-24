import { describe, expect, it } from 'vitest';
import { cleanFlow, type Flow } from '../lib/bots';
import {
  addBlock,
  autoLayout,
  blockDescription,
  blockProblems,
  blockSize,
  connect,
  disconnect,
  freeSpot,
  isBridgeArrow,
  lacksAgent,
  layoutOf,
  missingOutputs,
  outputsOf,
  pathLight,
  positionsFor,
  removeBlock,
  sameLayout,
  stepPalette,
  stepSize,
  TRIGGER_ID,
  waitingStep,
} from '../lib/canvas';
import { pt } from './tr';

// 49-flow-canvas: what the board draws and what an edit on it does (criteria 1-4, 6-9, 11, 12, 14).

const AGENT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const flow: Flow = {
  version: 2,
  start: 'menu',
  steps: {
    menu: {
      type: 'menu',
      text: 'Escolha',
      options: [
        { label: 'Comprar', next: 'ia' },
        { label: 'Suporte', next: 'ia' },
      ],
    },
    ia: {
      type: 'ai',
      agentId: AGENT,
      goal: 'Vender',
      routes: [
        { name: 'fechou', when: 'comprou', next: 'fim' },
        { name: 'suporte', when: 'reclamou', next: 'ponte' },
      ],
    },
    cond: {
      type: 'condition',
      when: { source: 'name', op: 'filled' },
      yes: 'fim',
      no: 'cond',
    },
    fim: { type: 'end', text: 'Tchau' },
    ponte: { type: 'bridge', flowId: OTHER },
    solto: { type: 'message', text: 'Ninguém chega aqui' },
  },
};

const overlap = (f: Flow, p: Record<string, { x: number; y: number }>) => {
  const ids = Object.keys(p).filter((k) => f.steps[k]);
  for (const a of ids)
    for (const b of ids) {
      if (a >= b) continue;
      const sa = blockSize(pt, f.steps[a] as never);
      const sb = blockSize(pt, f.steps[b] as never);
      const pa = p[a] as { x: number; y: number };
      const pb = p[b] as { x: number; y: number };
      if (pa.x < pb.x + sb.w && pb.x < pa.x + sa.w && pa.y < pb.y + sb.h && pb.y < pa.y + sa.h)
        return `${a}/${b}`;
    }
  return null;
};

describe('outputs (criterion 2)', () => {
  it('one handle per output of every step type', () => {
    expect(
      outputsOf(pt, flow.steps.menu as never).map((o) => [o.handle, o.label, o.target]),
    ).toEqual([
      ['opt:0', '1. Comprar', 'ia'],
      ['opt:1', '2. Suporte', 'ia'],
    ]);
    expect(outputsOf(pt, flow.steps.ia as never).map((o) => o.handle)).toEqual([
      'route:0',
      'route:1',
      'nodecision',
    ]);
    expect(outputsOf(pt, flow.steps.cond as never).map((o) => o.label)).toEqual(['Sim', 'Não']);
    const msg = outputsOf(pt, flow.steps.solto as never)[0];
    expect(msg).toMatchObject({ handle: 'next', label: 'Próximo', required: false });
    expect(msg?.target).toBeUndefined();
    expect(outputsOf(pt, flow.steps.fim as never)).toEqual([]);
    expect(outputsOf(pt, flow.steps.ponte as never)).toEqual([]);
  });

  it('marks a required output with no arrow; an optional one is fine', () => {
    expect(
      missingOutputs(pt, {
        type: 'condition',
        when: { source: 'name', op: 'filled' },
        yes: 'a',
        no: '',
      }),
    ).toBe(true);
    expect(missingOutputs(pt, { type: 'message', text: 'x' })).toBe(false);
  });

  it('says that an AI chat has no agent, with room for the line (112-ai-starter-flow 4)', () => {
    const ia = { type: 'ai' as const, agentId: '', goal: 'x', routes: [] };
    expect([lacksAgent(ia), lacksAgent({ ...ia, agentId: 'a' })]).toEqual([true, false]);
    // once, also after the api said it, and never asking to choose when there is none
    const said = 'Escolha um agente de IA deste workspace.';
    expect(blockProblems(pt, ia, [said, 'Outro'], false)).toEqual(['Outro', said]);
    expect(blockProblems(pt, ia, [said], true)).toEqual(['Crie um agente de IA primeiro.']);
    expect(blockProblems(pt, { ...ia, agentId: 'a' }, [said], false)).toEqual([said]);
    const h = (agentId: string) =>
      stepSize(pt, { version: 2, start: 'ia', steps: { ia: { ...ia, agentId } } }, 'ia', new Set())
        .h;
    expect(h('')).toBeGreaterThan(h('a'));
  });

  it('dashes arrows from an AI step to another AI step or a bridge', () => {
    expect(isBridgeArrow(flow, 'ia', 'ponte')).toBe(true);
    expect(isBridgeArrow(flow, 'ia', 'fim')).toBe(false);
    expect(isBridgeArrow(flow, 'menu', 'ia')).toBe(false);
  });

  it('describes each output for a screen reader (criterion 1)', () => {
    expect(blockDescription(pt, flow, 'ia')).toBe(
      'fechou → fim; suporte → ponte; Sem decisão → sem decisão → atendente; Atendente: sempre disponível',
    );
  });
});

describe('connect and disconnect (criterion 7, 8)', () => {
  it('points each handle kind at a block', () => {
    let f = connect(flow, 'menu', 'opt:1', 'fim');
    expect((f.steps.menu as { options: { next: string }[] }).options[1]?.next).toBe('fim');
    f = connect(f, 'cond', 'no', 'solto');
    expect(f.steps.cond).toMatchObject({ yes: 'fim', no: 'solto' });
    f = connect(f, 'ia', 'route:0', 'solto');
    f = connect(f, 'ia', 'nodecision', 'fim');
    expect(f.steps.ia).toMatchObject({ noDecision: 'fim' });
    expect((f.steps.ia as { routes: { next: string }[] }).routes[0]?.next).toBe('solto');
    f = connect(f, 'solto', 'next', 'fim');
    expect(f.steps.solto).toMatchObject({ next: 'fim' });
    f = connect(f, TRIGGER_ID, 'start', 'cond');
    expect(f.start).toBe('cond');
  });

  it('refuses a self-connection and an unknown target', () => {
    expect(connect(flow, 'solto', 'next', 'solto')).toBe(flow);
    expect(connect(flow, 'solto', 'next', 'nada')).toBe(flow);
  });

  it('a removed arrow ends an optional output and empties a required one', () => {
    let f = connect(flow, 'solto', 'next', 'fim');
    f = disconnect(f, 'solto', 'next');
    expect('next' in (f.steps.solto as object)).toBe(false);
    f = disconnect(f, 'menu', 'opt:0');
    expect((f.steps.menu as { options: { next: string }[] }).options[0]?.next).toBe('');
    f = disconnect(connect(f, 'ia', 'nodecision', 'fim'), 'ia', 'nodecision');
    expect('noDecision' in (f.steps.ia as object)).toBe(false);
    expect(disconnect(f, TRIGGER_ID, 'start')).toBe(f);
  });
});

describe('layout (criteria 4, 9, 14)', () => {
  it('auto layout puts columns by distance, unreachable last, trigger first, no overlap', () => {
    const p = autoLayout(pt, flow);
    expect(p[TRIGGER_ID]?.x).toBe(0);
    const x = (id: string) => (p[id] as { x: number }).x;
    expect(x('menu')).toBeLessThan(x('ia'));
    expect(x('ia')).toBeLessThan(x('fim'));
    expect(x('fim')).toBe(x('ponte'));
    expect(x('solto')).toBeGreaterThan(x('fim'));
    expect(x('cond')).toBe(x('solto'));
    expect(overlap(flow, p)).toBeNull();
  });

  it('keeps stored positions, ignores stale ids and places the rest in a free spot', () => {
    const p = positionsFor(pt, flow, {
      v: 1,
      nodes: { menu: { x: 5, y: 6 }, velho: { x: 1, y: 1 }, ia: { x: 400, y: 0 } },
    });
    expect(p.menu).toEqual({ x: 5, y: 6 });
    expect(p.velho).toBeUndefined();
    expect(Object.keys(p).sort()).toEqual([TRIGGER_ID, ...Object.keys(flow.steps)].sort());
    expect(overlap(flow, p)).toBeNull();
    expect(positionsFor(pt, flow, null)).toEqual(autoLayout(pt, flow));
  });

  it('stores only current steps, rounded and clamped', () => {
    const l = layoutOf(flow, {
      menu: { x: 1.4, y: 2e6 },
      velho: { x: 0, y: 0 },
      [TRIGGER_ID]: { x: -3, y: 0 },
    });
    expect(l).toEqual({
      v: 1,
      nodes: { menu: { x: 1, y: 100_000 }, [TRIGGER_ID]: { x: -3, y: 0 } },
    });
    expect(
      sameLayout(l, { v: 1, nodes: { [TRIGGER_ID]: { x: -3, y: 0 }, menu: { x: 1, y: 100_000 } } }),
    ).toBe(true);
    expect(sameLayout(l, { v: 1, nodes: {} })).toBe(false);
  });

  it('a new block lands at a free spot and is the start of an empty flow (criterion 6)', () => {
    const empty: Flow = { version: 2, start: '', steps: {} };
    const a = addBlock(pt, empty, {}, 'message', { x: 10, y: 10 });
    expect(a.id).toBe('passo-1');
    expect(a.flow.start).toBe('passo-1');
    expect(a.positions['passo-1']).toEqual({ x: 10, y: 10 });
    const b = addBlock(pt, a.flow, a.positions, 'menu', { x: 10, y: 10 });
    expect(b.flow.start).toBe('passo-1');
    expect(b.positions['passo-2']?.y).toBeGreaterThan(10);
    expect(freeSpot(pt, b.flow, b.positions, 'passo-2', { x: 10, y: 10 })).toEqual(
      b.positions['passo-2'],
    );
  });

  it('removing a block drops its position and empties links to it', () => {
    const r = removeBlock(flow, autoLayout(pt, flow), 'fim');
    expect(r.positions.fim).toBeUndefined();
    expect(r.flow.steps.fim).toBeUndefined();
    expect(r.flow.steps.cond).toMatchObject({ yes: '' });
  });
});

describe('round trip (criterion 3)', () => {
  it('a flow drawn and saved without an edit is what the list editor saved', () => {
    const v1: Flow = {
      version: 1,
      start: 'a',
      steps: { a: { type: 'message', text: 'oi', next: 'b' }, b: { type: 'handoff' } },
    };
    for (const f of [flow, v1]) {
      const drawn = structuredClone(f);
      layoutOf(drawn, positionsFor(pt, drawn, null));
      expect(cleanFlow(drawn)).toEqual(cleanFlow(f));
    }
  });
});

describe('"Test" light (criteria 11, 12)', () => {
  it('lights blocks and the arrows taken, even when two outputs share a target', () => {
    const h = pathLight(pt, flow, [
      { id: 'menu' },
      { id: 'menu', via: 'opt:1' },
      { id: 'ia', via: 'route:1' },
      { id: 'ponte' },
    ]);
    expect(h.kind).toBe('test');
    expect(h.nodes.sort()).toEqual(['ia', 'menu', 'ponte']);
    expect(h.edges.sort()).toEqual(['ia:route:1', 'menu:opt:1']);
  });

  it('skips steps and outputs the draft no longer has', () => {
    const edited = removeBlock(flow, {}, 'ponte').flow;
    const h = pathLight(pt, edited, [{ id: 'ia', via: 'route:1' }, { id: 'ponte' }]);
    expect(h).toEqual({ kind: 'test', nodes: ['ia'], edges: [] });
  });

  it('waits only on a step of this flow while the test runs', () => {
    const s = (over: object) => ({ ended: false, run: { stepId: 'menu', ...over } });
    expect(waitingStep(flow, s({}))).toBe('menu');
    expect(waitingStep(flow, { ...s({}), ended: true })).toBeNull();
    expect(waitingStep(flow, s({ flowId: OTHER }))).toBeNull();
    expect(waitingStep(flow, s({ stepId: 'nada' }))).toBeNull();
    expect(waitingStep(flow, null)).toBeNull();
  });
});

describe('stepPalette (criterion 6)', () => {
  it('lists the approved blocks in order', () => {
    expect(stepPalette(pt).map((t) => t.label)).toEqual([
      'Mensagem',
      'Pergunta',
      'Menu',
      'Chat com IA',
      'Condição',
      'Requisição HTTP',
      'Etiqueta',
      'Negócio',
      'Transferir para atendente',
      'Transferir para setor',
      'Encerrar',
      'Ir para outro bot',
    ]);
  });
});
