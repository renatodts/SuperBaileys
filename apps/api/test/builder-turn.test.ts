import {
  type AiClient,
  AiError,
  type ChatRequest,
  type ChatResult,
  type Connection,
} from '@superbaileys/ai';
import { type BuilderCatalog, type BuilderDraft, emptyDraft } from '@superbaileys/bot-engine';
import { describe, expect, it } from 'vitest';
import { runBuilderTurn, type TurnDeps } from '../src/builder-turn.js';

// 104-builder-review: what a turn keeps when one of its agents meets a limit or breaks. No
// database and no HTTP: the model is a function. The route is in builder-api.test.ts.

const catalog = (skills = 0) =>
  ({
    workspace: 'P',
    timezone: 'America/Sao_Paulo',
    flows: [],
    agents: [],
    models: [{ connectionId: 'c', model: 'm', connection: 'x' }],
    tools: [],
    defaultTools: [],
    skills: Array.from({ length: skills }, (_, i) => ({
      id: `s${i}`,
      name: `skill ${i}`,
      when: 'x'.repeat(190),
    })),
    mcp: [],
    fields: [],
    tags: [],
    pipelines: [],
    stages: [],
    dealFields: [],
    people: [],
    departments: [],
    documents: [],
    numbers: [],
    credentials: [],
    hiddenNames: {},
  }) as unknown as BuilderCatalog;

const calls = (...cs: [string, object][]): ChatResult =>
  ({
    text: '',
    toolCalls: cs.map(([name, args]) => ({
      id: '',
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    })),
    promptTokens: 5000,
    completionTokens: 500,
    finishReason: 'stop',
  }) as ChatResult;
const says = (text: string): ChatResult => ({ ...calls(), text });
const agent = (target: string) => ({ target, name: `Ag ${target.slice(4)}`, instructions: 'Oi.' });
const flow = {
  summary: 'Fluxo.',
  flows: [
    {
      target: 'new:b',
      name: 'Loja',
      start: 'ia',
      steps: [{ id: 'ia', type: 'ai', agentId: 'new:v', goal: 'g', routes: [] }],
    },
  ],
};
const verdict = (...problems: string[]) =>
  calls([
    'verdict',
    {
      requests: [{ text: 'x', state: 'done' }],
      problems: problems.map((what) => ({ what, fix: 'y', serious: true })),
    },
  ]);
const NAMES = ['new:v', 'new:t', 'new:q', 'new:z'];
const split = (n: number) =>
  calls(['delegate', { parts: NAMES.slice(0, n).map((target) => ({ target, brief: 'x' })) }]);

const offers = (r: ChatRequest, name: string) => (r.tools ?? []).some((t) => t.name === name);
const role = (r: ChatRequest) =>
  offers(r, 'verdict')
    ? 'reader'
    : r.messages.some((m) => String(m.content).includes('Sua parte do pedido'))
      ? 'writer'
      : 'builder';
const partOf = (r: ChatRequest) =>
  /Agente: (\S+)/.exec(r.messages.map((m) => String(m.content)).join('\n'))?.[1] ?? '';
const wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
const writes = async (r: ChatRequest) => {
  // the last one asked for is the first to finish
  await wait(40 - 10 * NAMES.indexOf(partOf(r)));
  return calls(['propose', { agents: [agent(partOf(r))] }]);
};

async function turn(
  answers: Partial<Record<'reader' | 'writer' | 'builder', (r: ChatRequest, n: number) => unknown>>,
  o: Partial<TurnDeps> & { draft?: BuilderDraft } = {},
) {
  const asked = { reader: [], writer: [], builder: [] } as Record<string, ChatRequest[]>;
  let running = 0;
  let peak = 0;
  const all = { reader: () => verdict(), writer: writes, ...answers };
  const { draft = emptyDraft(), ...deps } = o;
  const { result } = await runBuilderTurn(
    {
      workspaceId: 'c',
      focus: null,
      pair: { connectionId: 'c', model: 'm' },
      messages: [{ role: 'user', content: 'Quero vendas' }],
      draft,
    },
    {
      client: {
        chat: async (_: Connection, r: ChatRequest) => {
          const who = role(r);
          asked[who]?.push(r);
          running += 1;
          peak = Math.max(peak, running);
          try {
            return await all[who]?.(r, asked[who]?.length ?? 0);
          } finally {
            running -= 1;
          }
        },
      } as unknown as AiClient,
      conn: {} as Connection,
      cat: catalog(),
      trial: async () => null,
      budget: async () => null,
      record: async () => {},
      progress: () => {},
      failed: () => {},
      ...deps,
    },
  );
  return { ...result, asked, peak, names: result.draft.items.map((i) => i.alias) };
}

const stored = (n: number, open?: string[]): BuilderDraft => ({
  ...emptyDraft(),
  items: Array.from({ length: n }, (_, i) => ({
    kind: 'agent' as const,
    alias: `new:k${i}`,
    id: `11111111-1111-4111-8111-1111111111${10 + i}`,
    isNew: true,
    base: null,
    patch: { name: `K${i}`, instructions: 'i', connectionId: 'c', model: 'm' },
  })) as BuilderDraft['items'],
  ...(open ? { open } : {}),
});

describe('the reader', () => {
  it('still gives its verdict after opening all the items it may', async () => {
    const r = await turn({
      builder: () => calls(['propose', { ...flow, agents: [agent('new:v')] }]),
      reader: (_, n) =>
        n > 1 ? verdict() : calls(...[1, 2, 3, 4].map(() => ['view_item', {}] as [string, object])),
    });
    expect(r.asked.reader?.[1]?.tools?.map((t) => t.name)).toEqual(['verdict']);
    expect(r.check?.status).toBe('ok');
  });

  it('is what the correction follows: a point it cleared is not in the prompt', async () => {
    const r = await turn(
      {
        builder: () => calls(['propose', { summary: 's', agents: [agent('new:k0')] }]),
        reader: (_, n) => (n > 1 ? verdict() : verdict('NOVO')),
      },
      { draft: stored(1, ['ANTIGO']) },
    );
    const prompts = r.asked.builder?.map((x) => JSON.stringify(x.messages)) ?? [];
    expect(prompts[0]).toContain('ANTIGO');
    expect(prompts[1]).toContain('NOVO');
    expect(prompts[1]).not.toContain('ANTIGO');
  });
});

describe('writers', () => {
  it('work at once and come in the order asked, waiting when there is no room for all', async () => {
    const run = (skills: number) =>
      turn(
        { builder: (_, n) => (n > 1 ? calls(['propose', flow]) : split(4)) },
        {
          cat: catalog(skills),
        },
      );
    const small = await run(0);
    expect(small.peak).toBeGreaterThan(1);
    expect(small.names).toEqual([...NAMES, 'new:b']);
    const big = await run(130);
    expect(big.peak).toBeLessThan(4);
    expect(big.names).toEqual([...NAMES, 'new:b']);
  });

  it('that break cost only their own part', async () => {
    let n = 0;
    const r = await turn(
      { builder: (_, k) => (k > 1 ? calls(['propose', flow]) : split(3)) },
      {
        // the second call recorded is the first writer to finish
        record: async () => {
          n += 1;
          if (n === 2) throw new Error('db');
        },
      },
    );
    expect(r.error).toBeUndefined();
    expect(r.names).toEqual(['new:v', 'new:t', 'new:b']);
  });

  it('never take the proposal past what "Apply" accepts', async () => {
    const r = await turn(
      { builder: (_, n) => (n > 1 ? says('Pronto.') : split(4)) },
      { draft: stored(18) },
    );
    expect(r.names).toHaveLength(20);
  });

  it('leave their agents beside an error, also after an unfinished proposal', async () => {
    const fail = () => {
      throw new AiError('ai_auth');
    };
    const half = calls([
      'propose',
      {
        flows: [{ ...flow.flows[0], steps: [{ id: 'ia', type: 'message', text: 'oi' }] }],
        more: true,
      },
    ]);
    for (const first of [[split(2)], [half, split(2)]]) {
      const r = await turn({ builder: (_, n) => first[n - 1] ?? fail() });
      expect(r.error?.code).toBe('ai_auth');
      expect(r.names).toEqual(['new:v', 'new:t']);
      expect(r.check?.status).toBe('skipped');
    }
  });

  it('are not a finished proposal when the flow never works', async () => {
    const r = await turn(
      {
        builder: (_, n) => (n === 1 ? split(2) : n === 2 ? calls(['propose', flow]) : says('Fiz.')),
        reader: () => says('nada'),
      },
      { trial: async (d) => (d.items.some((i) => i.kind === 'flow') ? 'não pode' : null) },
    );
    expect(r.replyCode).toBe('agents_only');
    expect(r.draft.open).toHaveLength(1);
    expect(r.names).toEqual(['new:v', 'new:t']);
  });
});
