import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAiClient, runToolLoop } from '../src/index.js';
import { type FakeProvider, startFakeProvider } from './fake-provider.js';

// 18-ai-tools door 4: the tool loop (criteria 8, 8a, 14).

let provider: FakeProvider;
const client = () => createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 });
const conn = () => ({ preset: 'custom', baseUrl: provider.url, apiKey: 'sk-x' });
const request = () => ({
  model: 'm',
  messages: [{ role: 'user' as const, content: 'oi' }],
  maxTokens: 100,
  tools: [
    { name: 'route_fim', description: 'fim', parameters: { type: 'object', properties: {} } },
    { name: 'calculadora', description: 'c', parameters: { type: 'object', properties: {} } },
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
    provider.on('/chat/completions', answer([{ name: 'calculadora' }, { name: 'route_fim' }]));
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
    provider.on('/chat/completions', answer([{ name: 'calculadora', id: 'k1' }]));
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
        ? answer([{ name: 'calculadora' }, { name: 'calculadora', id: 'prov-2' }])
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
    provider.on('/chat/completions', answer([{ name: 'calculadora', id: 'a' }]));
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
    provider.on('/chat/completions', answer([{ name: 'calculadora', id: 'a' }]));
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
        name: 'calculadora',
        ok: false,
        simulated: false,
        content: 'erro: limite de tempo do turno',
      },
    ]);
  });
});
