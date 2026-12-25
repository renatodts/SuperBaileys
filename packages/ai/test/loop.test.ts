import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAiClient, imageMessage, runToolLoop } from '../src/index.js';
import { type FakeProvider, startFakeProvider } from './fake-provider.js';

// 18-ai-tools door 4: the tool loop (criteria 8, 8a, 14).

let provider: FakeProvider;
const client = () => createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 });
const conn = () => ({ preset: 'custom', baseUrl: provider.url, apiKey: 'sk-x', publicOnly: false });
const request = () => ({
  model: 'm',
  messages: [{ role: 'user' as const, content: 'oi' }],
  maxTokens: 100,
  tools: [
    { name: 'route_fim', description: 'fim', parameters: { type: 'object', properties: {} } },
    { name: 'calculator', description: 'c', parameters: { type: 'object', properties: {} } },
  ],
});
const answer = (calls: { name: string; id?: string }[], content: string | null = null) => ({
  json: {
    choices: [
      {
        message: {
          role: 'assistant',
          content,
          tool_calls: calls.map((c) => ({
            ...(c.id ? { id: c.id } : {}),
            type: 'function',
            function: { name: c.name, arguments: '{}' },
          })),
        },
      },
    ],
  },
});

beforeAll(async () => {
  provider = await startFakeProvider();
});
afterAll(() => provider.close());
beforeEach(() => {
  provider.requests.length = 0;
  provider.reset('/chat/completions');
});

describe('runToolLoop', () => {
  it('a route in the same answer wins and the other tool never runs (8)', async () => {
    provider.on('/chat/completions', answer([{ name: 'calculator' }, { name: 'route_fim' }]));
    const ran: string[] = [];
    const r = await runToolLoop({
      client: client(),
      conn: conn(),
      request: request(),
      isFinal: (n) => n.startsWith('route_'),
      execute: async (c) => {
        ran.push(c.function.name);
        return { content: 'x', ok: true };
      },
    });
    expect(r.kind).toBe('answer');
    expect(ran).toEqual([]);
    expect(provider.requests).toHaveLength(1);
  });

  it('a stop from a tool ends the turn at once (14)', async () => {
    provider.on('/chat/completions', answer([{ name: 'calculator', id: 'k1' }]));
    const r = await runToolLoop({
      client: client(),
      conn: conn(),
      request: request(),
      isFinal: (n) => n.startsWith('route_'),
      execute: async () => ({ content: '', ok: false, stop: true }),
    });
    expect(r.kind).toBe('stopped');
    expect(provider.requests).toHaveLength(1);
  });

  it('gives ids to calls without one and keeps the provider ids (8a)', async () => {
    let n = 0;
    provider.on('/chat/completions', () =>
      ++n === 1
        ? answer([{ name: 'calculator' }, { name: 'calculator', id: 'prov-2' }])
        : { json: { choices: [{ message: { role: 'assistant', content: 'ok' } }] } },
    );
    const r = await runToolLoop({
      client: client(),
      conn: conn(),
      request: request(),
      isFinal: (x) => x.startsWith('route_'),
      execute: async () => ({ content: '2', ok: true }),
    });
    expect(r.kind).toBe('answer');
    const body = JSON.parse(provider.requests[1]?.body ?? '{}');
    const ids = body.messages[1].tool_calls.map((c: { id: string }) => c.id);
    expect(ids).toEqual(['call00001', 'prov-2']);
    expect(body.messages.slice(2).map((m: { tool_call_id: string }) => m.tool_call_id)).toEqual([
      'call00001',
      'prov-2',
    ]);
  });

  it('ends with ai_timeout past the deadline (8)', async () => {
    provider.on('/chat/completions', answer([{ name: 'calculator', id: 'a' }]));
    let t = 0;
    const r = await runToolLoop({
      client: client(),
      conn: conn(),
      request: request(),
      isFinal: (x) => x.startsWith('route_'),
      execute: async () => ({ content: '2', ok: true }),
      now: () => (t += 40_000),
    });
    expect(r).toMatchObject({ kind: 'error', code: 'ai_timeout' });
    expect(provider.requests).toHaveLength(1);
  });

  it('runs no tool once the 60 s are spent (review 4)', async () => {
    provider.on('/chat/completions', answer([{ name: 'calculator', id: 'a' }]));
    let t = 0;
    let ran = 0;
    const r = await runToolLoop({
      client: client(),
      conn: conn(),
      request: request(),
      isFinal: (x) => x.startsWith('route_'),
      execute: async () => {
        ran++;
        return { content: '2', ok: true };
      },
      // the model call starts at 30 s, the tool would start at 61 s
      now: () => (t += t === 0 ? 30_000 : 31_000),
    });
    expect(ran).toBe(0);
    expect(r.tools).toEqual([
      {
        name: 'calculator',
        ok: false,
        simulated: false,
        content: 'erro: limite de tempo do turno',
      },
    ]);
  });
});

describe('the follow-up (55-ai-follow-through criteria 1, 2)', () => {
  const NOTICE = 'aviso';
  const says = (content: string) => answer([], content);
  const run = (over: Partial<Parameters<typeof runToolLoop>[0]> = {}) => {
    const asked: string[] = [];
    const outcomes: string[] = [];
    return runToolLoop({
      client: client(),
      conn: conn(),
      request: request(),
      isFinal: (n) => n.startsWith('route_'),
      execute: async () => ({ content: '4', ok: true }),
      onCall: async (u) => void outcomes.push(u.outcome),
      retryDelayMs: 1,
      followUp: (a) => {
        asked.push(a.text);
        return NOTICE;
      },
      ...over,
    }).then((r) => ({ r, asked, outcomes }));
  };
  const script = (...replies: object[]) => {
    let i = 0;
    provider.on('/chat/completions', () => replies[Math.min(i++, replies.length - 1)] as never);
  };
  const sent = (i: number) => JSON.parse(provider.requests[i]?.body ?? '{}');

  it('calls once more with the held answer and the notice, then runs the tool (1)', async () => {
    script(says('Vou ver'), answer([{ name: 'calculator', id: 'k' }]), says('São 4'));
    const { r, asked, outcomes } = await run();
    expect(r).toMatchObject({ kind: 'answer', calls: 3 });
    expect(r.kind === 'answer' && [r.answer.text, r.held?.text]).toEqual(['São 4', 'Vou ver']);
    expect(sent(1).messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'Vou ver' },
      { role: 'user', content: NOTICE },
    ]);
    expect(asked).toEqual(['Vou ver']);
    expect(outcomes).toEqual(['ok', 'ok', 'ok']);
  });

  it('never asks twice, and not at all without a notice (1)', async () => {
    script(says('A'), says('B'));
    expect((await run()).r).toMatchObject({ calls: 2, answer: { text: 'B' } });
    script(says('A'));
    const { r } = await run({ followUp: () => null });
    expect(r).toMatchObject({ calls: 1, answer: { text: 'A' } });
    expect(r).not.toHaveProperty('held');
  });

  it.each([true, false])(
    'a failed or empty follow-up returns the held answer, no retry (2, testing %s)',
    async (testing) => {
      for (const bad of [{ status: 500, json: {} }, says('')]) {
        script(says('A'), bad);
        expect((await run({ testing })).r).toMatchObject({
          kind: 'answer',
          calls: 2,
          answer: { text: 'A' },
        });
      }
    },
  );

  it('a refusal before the follow-up returns the held answer (2)', async () => {
    script(says('A'));
    let n = 0;
    const { r } = await run({ beforeCall: async () => (++n > 1 ? 'budget' : null) });
    expect(r).toMatchObject({ kind: 'answer', calls: 1, answer: { text: 'A' } });
  });

  it('after a tool ran, a failure is an error, never the older answer (2)', async () => {
    script(says('A'), answer([{ name: 'calculator', id: 'k' }]), { status: 500, json: {} });
    expect((await run()).r).toMatchObject({ kind: 'error', calls: 4, held: { text: 'A' } });
  });

  it('is skipped with no tools, fewer than two calls left or too little time (1)', async () => {
    script(says('A'));
    const { tools: _t, ...bare } = request();
    expect((await run({ request: bare })).asked).toEqual([]);
    const limits = { toolCalls: 8, modelCalls: 2, deadlineMs: 60_000 };
    expect((await run({ limits })).asked).toEqual([]);
    expect((await run({ limits: { ...limits, modelCalls: 6, deadlineMs: 4_000 } })).asked).toEqual(
      [],
    );
  });

  it('only the follow-up call itself has the shorter time limit (2)', async () => {
    const seen: (number | undefined)[] = [];
    const real = client();
    script(says('A'), answer([{ name: 'calculator', id: 'k' }]), says('B'));
    await run({
      client: {
        ...real,
        chat: (c, q) => {
          seen.push(q.timeoutMs);
          return real.chat(c, q);
        },
      },
    });
    expect(seen).toEqual([undefined, 15_000, undefined]);
  });
});

describe('images in a turn (76-ai-vision criteria 7, 8)', () => {
  const photo = () => imageMessage('[imagem] quanto custa?', Buffer.from('jpeg'));
  const withPhoto = () => ({
    ...request(),
    messages: [{ role: 'system' as const, content: 's' }, photo()],
  });
  const sent = (i: number) => JSON.parse(provider.requests[i]?.body ?? '{}').messages;
  const script = (...replies: object[]) => {
    let i = 0;
    provider.on('/chat/completions', () => replies[Math.min(i++, replies.length - 1)] as never);
  };
  const run = (over: Partial<Parameters<typeof runToolLoop>[0]> = {}) =>
    runToolLoop({
      client: client(),
      conn: conn(),
      request: withPhoto(),
      isFinal: (n) => n.startsWith('route_'),
      execute: async () => ({ content: '4', ok: true }),
      retryDelayMs: 1,
      ...over,
    });

  it('sends the text and the image as parts of one user message', async () => {
    script(answer([], 'É um fone'));
    expect(await run()).not.toHaveProperty('imagesDropped');
    expect(sent(0)[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '[imagem] quanto custa?' },
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}` },
        },
      ],
    });
  });

  it.each([400, 403, 404, 413, 429, 500, 503])(
    'a %s is asked again without them, and is no failure of the model (7)',
    async (status) => {
      // one more failure afterwards: only the second one of the text alone ends the turn
      script({ status, json: {} }, { status: 500, json: {} }, answer([], 'Me conta mais'));
      expect(await run()).toMatchObject({
        kind: 'answer',
        calls: 3,
        imagesDropped: true,
        answer: { text: 'Me conta mais' },
      });
      expect(sent(1)[1]).toEqual({ role: 'user', content: '[imagem] quanto custa?' });
    },
  );

  it('a timeout is asked again without them too (7)', async () => {
    script({ delayMs: 300, json: {} }, answer([], 'Oi'));
    const impatient = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 100 });
    expect(await run({ client: impatient })).toMatchObject({
      kind: 'answer',
      calls: 2,
      imagesDropped: true,
    });
  });

  it('failing on the last call or past the deadline, it is still asked once without them (7)', async () => {
    const tool = answer([{ name: 'calculator', id: 'k' }]);
    const refuses = () =>
      provider.on('/chat/completions', (q) => {
        const calls = provider.requests.length;
        if (!q.body.includes('image_url')) return answer([], 'Me conta mais') as never;
        return (calls < 3 ? tool : { status: 500, json: {} }) as never;
      });
    const lateBy = [
      { limits: { toolCalls: 8, modelCalls: 3, deadlineMs: 60_000 } },
      { now: () => (provider.requests.length < 3 ? 0 : 61_000) },
    ];
    for (const late of lateBy) {
      provider.requests.length = 0;
      refuses();
      expect(await run(late)).toMatchObject({
        kind: 'answer',
        calls: 4,
        imagesDropped: true,
        answer: { text: 'Me conta mais' },
      });
      const last = JSON.parse(provider.requests[3]?.body ?? '{}');
      expect(last.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
        'route_fim',
      ]);
    }
    // and only once: a second failure there ends the turn
    provider.requests.length = 0;
    provider.on('/chat/completions', { status: 500, json: {} });
    const limits = { toolCalls: 8, modelCalls: 1, deadlineMs: 60_000 };
    expect(await run({ limits })).toMatchObject({ kind: 'error', calls: 2 });
  });

  it('a refused key is not asked again without them (7)', async () => {
    script({ status: 401, json: {} });
    expect(await run()).toMatchObject({ kind: 'error', code: 'ai_auth', calls: 2 });
    expect(Array.isArray(sent(1)[1].content)).toBe(true);
  });

  it('checks before each call that they still fit the month (8)', async () => {
    script(
      {
        json: { ...answer([{ name: 'calculator', id: 'k' }]).json, usage: { prompt_tokens: 90 } },
      },
      answer([], 'pronto'),
    );
    const asked: number[] = [];
    const r = await run({
      imagesFit: (tokens) => {
        asked.push(tokens);
        return tokens < 50;
      },
    });
    expect(asked).toEqual([0, 90]);
    expect(r).toMatchObject({ kind: 'answer', calls: 2, imagesDropped: true });
    expect(Array.isArray(sent(0)[1].content)).toBe(true);
    expect(sent(1)[1].content).toBe('[imagem] quanto custa?');
  });

  it('a request without images is never asked about them', async () => {
    script(answer([], 'oi'));
    const r = await run({
      request: request(),
      imagesFit: () => {
        throw new Error('asked');
      },
    });
    expect(r).not.toHaveProperty('imagesDropped');
  });
});
