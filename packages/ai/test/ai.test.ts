import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AiError,
  chatBody,
  createAiClient,
  createGuardedAgent,
  errorMessage,
  guardedLookup,
  isBlockedAddress,
  modelNotFound,
  normalizeBaseUrl,
  PRESET_IDS,
  parseEmbeddings,
  parsePrivateHosts,
  presetBaseUrlOk,
  presetOf,
  redactProviderMessage,
  requestHeaders,
  transcribeForm,
  workersAiError,
  workersAiModelOk,
} from '../src/index.js';
import { type FakeProvider, startFakeProvider } from './fake-provider.js';

// 13-ai-agents: the URL guard (criteria 6, 8), the wire format (criteria 7, 12, 13, 22, 27, 37).

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as AiError).code;
  }
  return 'ok';
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return err instanceof AiError ? err.code : String(err);
  }
  return 'ok';
};

describe('normalizeBaseUrl (criteria 6, 8)', () => {
  it('accepts https and drops the trailing slash', () => {
    expect(normalizeBaseUrl('https://api.openai.com/v1/', [])).toBe('https://api.openai.com/v1');
    expect(normalizeBaseUrl('  https://openrouter.ai/api/v1 ', [])).toBe(
      'https://openrouter.ai/api/v1',
    );
  });

  it('refuses http, user info, query, fragment and long URLs', () => {
    expect(code(() => normalizeBaseUrl('http://api.example.com/v1', []))).toBe('invalid_url');
    expect(code(() => normalizeBaseUrl('https://user:pw@api.example.com', []))).toBe('invalid_url');
    expect(code(() => normalizeBaseUrl('https://api.example.com/v1?x=1', []))).toBe('invalid_url');
    expect(code(() => normalizeBaseUrl('https://api.example.com/v1#', []))).toBe('invalid_url');
    expect(code(() => normalizeBaseUrl('https://api.example.com/v1?', []))).toBe('invalid_url');
    expect(code(() => normalizeBaseUrl(`https://a.com/${'x'.repeat(300)}`, []))).toBe(
      'invalid_url',
    );
    expect(code(() => normalizeBaseUrl('not a url', []))).toBe('invalid_url');
  });

  it('refuses private literals and localhost names unless the host is listed', () => {
    for (const u of [
      'https://localhost/v1',
      'https://127.0.0.1/v1',
      'https://10.0.0.5/v1',
      'https://169.254.169.254/',
      'https://[::1]/v1',
      'https://[::]/v1',
      'https://[::ffff:10.0.0.1]/v1',
      'https://0.0.0.0/v1',
    ]) {
      expect(code(() => normalizeBaseUrl(u, []))).toBe('blocked_url');
    }
    expect(normalizeBaseUrl('http://litellm:4000/v1', ['litellm'])).toBe('http://litellm:4000/v1');
    expect(code(() => normalizeBaseUrl('http://postgres:5432/v1', ['litellm']))).toBe(
      'invalid_url',
    );
    expect(normalizeBaseUrl('https://8.8.8.8/v1', [])).toBe('https://8.8.8.8/v1');
  });

  it('refuses the names of the installation for a workspace (131 criterion 4)', () => {
    const of = (u: string) => code(() => normalizeBaseUrl(u, [], ['litellm']));
    expect(of('http://litellm:4000/v1')).toBe('invalid_url');
    expect(of('https://litellm/v1')).toBe('blocked_url');
    expect(of('https://LiteLLM./v1')).toBe('blocked_url');
    expect(of('https://ai.example.com/v1')).toBe('ok');
  });

  it('parses AI_PRIVATE_HOSTS', () => {
    expect(parsePrivateHosts(' litellm, Ollama ,,')).toEqual(['litellm', 'ollama']);
    expect(parsePrivateHosts(undefined)).toEqual([]);
  });
});

describe('isBlockedAddress', () => {
  it('blocks private, loopback, link-local, unspecified and mapped addresses', () => {
    for (const a of [
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '127.0.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:192.168.0.1',
      '::ffff:c0a8:0001',
      // IPv4-translated (21-ai-review-fixes criterion 10)
      '::ffff:0:10.0.0.1',
      '::ffff:0:a00:1',
    ]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:0:808:808']) {
      expect(isBlockedAddress(a), a).toBe(false);
    }
  });

  it('refuses a name whose DNS answer is private, at connect time', async () => {
    const result = await new Promise<string>((resolve) => {
      guardedLookup([])('localhost', { all: true }, (err) =>
        resolve(err ? (err as unknown as AiError).code : 'ok'),
      );
    });
    expect(result).toBe('blocked_url');
    const allowed = await new Promise<string>((resolve) => {
      guardedLookup(['localhost'])('localhost', { all: true }, (err) =>
        resolve(err ? 'err' : 'ok'),
      );
    });
    expect(allowed).toBe('ok');
  });
});

describe('client against a fake provider', () => {
  let p: FakeProvider;
  const ai = () => createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
  const conn = (over: Partial<{ preset: string; apiKey: string | null }> = {}) => ({
    preset: 'custom',
    baseUrl: p.url,
    apiKey: 'sk-test-SECRET-1234',
    publicOnly: false,
    ...over,
  });

  beforeAll(async () => {
    p = await startFakeProvider();
  });
  afterAll(async () => {
    await p.close();
  });

  it('never reaches a listed host on a connection of a workspace (131 criterion 5)', async () => {
    const port = new URL(p.url).port;
    const client = createAiClient({
      privateHosts: ['127.0.0.1', 'inside.test'],
      timeoutMs: 1000,
      resolve: ((_h: string, _o: unknown, cb: (e: null, a: object[]) => void) =>
        cb(null, [{ address: '127.0.0.1', family: 4 }])) as never,
    });
    const ask = (baseUrl: string, publicOnly: boolean) =>
      codeOf(client.describeModels({ preset: 'openai', apiKey: null, baseUrl, publicOnly }));
    const path = new URL(p.url).pathname.replace(/\/$/, '');
    // by address, and by a name that points inside, also after the platform opened a socket to it
    for (const host of ['127.0.0.1', 'inside.test']) {
      expect(await ask(`http://${host}:${port}${path}`, false)).toBe('ok');
      expect(await ask(`http://${host}:${port}${path}`, true)).toBe('blocked_url');
    }
    expect(await ask(`https://inside.test:${port}${path}`, true)).toBe('blocked_url');
  });

  it('lists models sorted, with the key only in the Authorization header (criteria 7, 37)', async () => {
    expect(await ai().describeModels(conn({ preset: 'openai' }))).toEqual({
      models: ['a-model', 'b-model'],
      images: null,
      embeddings: [],
    });
    const last = p.requests.at(-1);
    expect(last?.headers.authorization).toBe('Bearer sk-test-SECRET-1234');
    expect(last?.body).toBe('');
  });

  it('lists Gemini by the name its calls take (133-model-picker criterion 12)', async () => {
    p.on('/models', { json: { data: [{ id: 'models/gemini-3' }] } });
    try {
      expect((await ai().describeModels(conn({ preset: 'gemini' }))).models).toEqual(['gemini-3']);
    } finally {
      p.reset('/models');
    }
  });

  it('says which models accept images, as each provider writes it (76-ai-vision criterion 11)', async () => {
    const images = async (preset: string, data: object[]) => {
      p.on('/models', { json: { data } });
      return (await ai().describeModels(conn({ preset }))).images;
    };
    try {
      expect(
        await images('openrouter', [
          { id: 'b/see', architecture: { input_modalities: ['text', 'image'] } },
          { id: 'a/see', architecture: { input_modalities: ['image'] } },
          { id: 'blind', architecture: { input_modalities: ['text'] } },
        ]),
      ).toEqual(['a/see', 'b/see']);
      expect(
        await images('mistral', [
          { id: 'pixtral', capabilities: { vision: true } },
          { id: 'codestral', capabilities: { vision: false } },
        ]),
      ).toEqual(['pixtral']);
      expect(
        await images('anthropic', [
          { id: 'claude', capabilities: { image_input: { supported: true } } },
          { id: 'old', capabilities: { image_input: { supported: false } } },
        ]),
      ).toEqual(['claude']);
      // all of them said no: known, and none; nobody said: not known
      expect(await images('mistral', [{ id: 'x', capabilities: { vision: false } }])).toEqual([]);
      expect(await images('openai', [{ id: 'gpt-4o' }])).toBeNull();
    } finally {
      p.reset('/models');
    }
  });

  it('asks LiteLLM in its own route; another server there does not say (76-ai-vision 11)', async () => {
    const images = async (preset: string) => (await ai().describeModels(conn({ preset }))).images;
    try {
      const info = (model_name: string, supports_vision: unknown) => ({
        model_name,
        model_info: { supports_vision },
      });
      p.on('/model/info', { json: { data: [info('gpt', true), info('emb', null)] } });
      expect(await images('litellm')).toEqual(['gpt']);
      expect(await images('custom')).toEqual(['gpt']);
      const before = p.requests.length;
      expect(await images('openai')).toBeNull();
      expect(p.requests.slice(before).map((r) => r.url)).toEqual(['/v1/models']);
      p.on('/model/info', { json: { data: [info('gpt', null)] } });
      expect(await images('litellm')).toBeNull();
      for (const status of [401, 404, 500]) {
        p.on('/model/info', { status, json: {} });
        expect(await ai().describeModels(conn())).toEqual({
          models: ['a-model', 'b-model'],
          images: null,
          // without the route nothing is said; a refusal is no answer
          embeddings: status === 404 ? [] : null,
        });
      }
    } finally {
      p.reset('/model/info');
    }
  });

  it('says which models make embeddings where the provider does (132-knowledge-by-meaning)', async () => {
    const said = async (preset: string) => ai().describeModels(conn({ preset }));
    const info = (model_name: string, mode: string | null) => ({
      model_name,
      model_info: { mode },
    });
    try {
      p.on('/model/info', {
        json: { data: [info('gpt', 'chat'), info('busca', 'embedding'), info('x', null)] },
      });
      expect((await said('litellm')).embeddings).toEqual(['busca']);
      // OpenRouter lists them apart
      p.on('/embeddings/models', { json: { data: [{ id: 'baai/bge-m3' }] } });
      expect(await said('openrouter')).toEqual({
        models: ['a-model', 'b-model', 'baai/bge-m3'],
        images: null,
        embeddings: ['baai/bge-m3'],
      });
      p.on('/embeddings/models', { status: 500, json: {} });
      expect(await said('openrouter')).toEqual({
        models: ['a-model', 'b-model'],
        images: null,
        embeddings: null,
      });
    } finally {
      p.reset('/model/info');
      p.reset('/embeddings/models');
    }
  });

  it('sends the Anthropic headers for the Anthropic preset', async () => {
    await ai().describeModels(conn({ preset: 'anthropic' }));
    const h = p.requests.at(-1)?.headers;
    expect(h?.['x-api-key']).toBe('sk-test-SECRET-1234');
    expect(h?.['anthropic-version']).toBe('2023-06-01');
  });

  it('chat leaves temperature out when empty and caps it per preset (criterion 22)', async () => {
    const r = await ai().chat(conn(), {
      model: 'm',
      messages: [{ role: 'user', content: 'oi' }],
      maxTokens: 50,
    });
    expect(r).toMatchObject({
      text: 'Olá!',
      promptTokens: 12,
      completionTokens: 3,
      finishReason: 'stop',
    });
    const body = JSON.parse(p.requests.at(-1)?.body ?? '{}');
    expect('temperature' in body).toBe(false);
    expect(body.max_tokens).toBe(50);
    expect(body).not.toHaveProperty('max_completion_tokens');
    expect(JSON.stringify(body)).not.toContain('SECRET');
    expect(
      chatBody(
        { preset: 'anthropic', baseUrl: '', apiKey: null, publicOnly: false },
        { model: 'm', messages: [], maxTokens: 1, temperature: 1.5 },
      ).temperature,
    ).toBe(1);
    expect(
      chatBody(
        { preset: 'openai', baseUrl: '', apiKey: null, publicOnly: false },
        { model: 'm', messages: [], maxTokens: 9, temperature: 0.3 },
      ),
    ).toMatchObject({ max_completion_tokens: 9, temperature: 0.3 });
  });

  it('maps provider statuses and redacts the message (criteria 12, 13)', async () => {
    p.on('/chat/completions', {
      status: 401,
      json: { error: { message: 'Incorrect API key provided: sk-test-SECRET-1234' } },
    });
    const e1 = (await ai()
      .chat(conn(), { model: 'm', messages: [], maxTokens: 1 })
      .catch((e: unknown) => e)) as AiError;
    expect(e1).toMatchObject({ code: 'ai_auth', status: 401 });
    expect(e1.providerMessage).not.toContain('SECRET');
    p.on('/chat/completions', { status: 404, json: { error: { message: 'model x' } } });
    expect(await codeOf(ai().chat(conn(), { model: 'm', messages: [], maxTokens: 1 }))).toBe(
      'ai_model_not_found',
    );
    p.on('/chat/completions', { status: 429, json: { error: { message: 'quota' } } });
    expect(await codeOf(ai().chat(conn(), { model: 'm', messages: [], maxTokens: 1 }))).toBe(
      'ai_rate_limited',
    );
    p.on('/chat/completions', {
      status: 400,
      json: { error: { message: 'No connected db.', type: 'no_db_connection' } },
    });
    const e4 = (await ai()
      .chat(conn(), { model: 'm', messages: [], maxTokens: 1 })
      .catch((e: unknown) => e)) as AiError;
    expect(e4.toJSON()).toEqual({
      ok: false,
      code: 'ai_provider_error',
      status: 400,
      message: 'No connected db.',
    });
    p.on('/chat/completions', { delayMs: 1500 });
    expect(await codeOf(ai().chat(conn(), { model: 'm', messages: [], maxTokens: 1 }))).toBe(
      'ai_timeout',
    );
    p.on('/chat/completions', { status: 302, headers: { location: 'http://169.254.169.254/' } });
    expect(await codeOf(ai().chat(conn(), { model: 'm', messages: [], maxTokens: 1 }))).toBe(
      'blocked_url',
    );
    p.on('/chat/completions', { text: 'not json' });
    expect(await codeOf(ai().chat(conn(), { model: 'm', messages: [], maxTokens: 1 }))).toBe(
      'ai_bad_response',
    );
    p.on('/chat/completions', {
      json: { choices: [{ message: { content: '' }, finish_reason: 'length' }] },
    });
    expect(await ai().chat(conn(), { model: 'm', messages: [], maxTokens: 1 })).toMatchObject({
      text: '',
      finishReason: 'length',
      promptTokens: 0,
    });
  });

  it('a missing models list is ai_models_unavailable, but 401/403/429 stay themselves (criterion 7)', async () => {
    p.on('/models', { status: 404, json: { error: { message: 'no' } } });
    expect(await codeOf(ai().describeModels(conn()))).toBe('ai_models_unavailable');
    p.on('/models', { status: 400, json: { error: { message: 'bad' } } });
    expect(await codeOf(ai().describeModels(conn()))).toBe('ai_models_unavailable');
    p.on('/models', { status: 401, json: {} });
    expect(await codeOf(ai().describeModels(conn()))).toBe('ai_auth');
  });

  it('refuses unlisted private hosts before connecting (criterion 8)', async () => {
    const before = p.requests.length;
    const guarded = createAiClient({ privateHosts: [], timeoutMs: 1000 });
    expect(await codeOf(guarded.describeModels(conn()))).toBe('blocked_url');
    // A name that passes the literal check but resolves to loopback: refused by the lookup.
    const port = new URL(p.url).port;
    const rebind = ((
      _h: string,
      _o: unknown,
      cb: (e: null, a: { address: string; family: number }[]) => void,
    ) =>
      cb(null, [
        { address: '127.0.0.1', family: 4 },
      ])) as unknown as typeof import('node:dns').lookup;
    const viaDns = createAiClient({
      privateHosts: [],
      timeoutMs: 1000,
      dispatcher: createGuardedAgent([], rebind),
    });
    const evil = { ...conn(), baseUrl: `https://evil.example:${port}/v1` };
    expect(await codeOf(viaDns.describeModels(evil))).toBe('blocked_url');
    expect(p.requests.length).toBe(before);
  });

  it('an unreachable host is ai_unreachable', async () => {
    const dead = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
    expect(
      await codeOf(
        dead.describeModels({
          preset: 'custom',
          baseUrl: 'http://127.0.0.1:1/v1',
          apiKey: null,
          publicOnly: false,
        }),
      ),
    ).toBe('ai_unreachable');
  });
});

describe('redactProviderMessage (criterion 13)', () => {
  it('removes the key, key-like runs and cuts to 300', () => {
    expect(redactProviderMessage('bad key abcd1234', ['abcd1234'])).toBe('bad key •••');
    expect(redactProviderMessage('Incorrect API key provided: sk-proj-abc***xyz')).toBe(
      'Incorrect API key provided: •••',
    );
    expect(redactProviderMessage('token AIzaSyD1234567890abcdefghijk was refused')).toBe(
      'token ••• was refused',
    );
    expect(redactProviderMessage('invalid_request_error happened')).toBe(
      'invalid_request_error happened',
    );
    expect(redactProviderMessage('x'.repeat(10) + ' y'.repeat(400)).length).toBe(300);
  });

  // 21-ai-review-fixes criteria 6, 7
  it.each([
    'gpt-4o-mini-2024-07-18',
    'claude-sonnet-4-5-20250929',
    'meta-llama/Llama-3.3-70B-Instruct',
    'mistralai/Mixtral-8x7B-Instruct-v0.1',
    'anthropic.claude-3-5-sonnet-20240620-v1:0',
    'gemini-2.5-flash',
    'gemini-2.5-flash-preview',
    'deepseek-ai/DeepSeek-R1',
    'deepseek-ai/DeepSeek-R1-Distill',
    'invalid_request_error',
    'invalid_request_error_happened',
  ])('keeps the model id %s readable', (id) => {
    expect(redactProviderMessage(`The model \`${id}\` does not exist`)).toBe(
      `The model \`${id}\` does not exist`,
    );
  });

  it.each([
    ['a Google key', 'AIzaSyD1234567890abcdefghijklmnopqrstu'],
    ['a Groq key', 'gsk_8fJ2kQ9xLmN4pR7sT1vW3yZ5aB6cD0eF'],
    ['an xAI key', 'xai-Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56'],
    ['a Tavily key', 'tvly-dev-a1B2c3D4e5F6g7H8i9J0k1L2'],
    ['a 32-character hex key', '9f86d081884c7d659a2feaa0c55ad015'],
    ['an all-letter mixed-case key', 'QwErTyUiOpAsDfGhJkLzXcVbNmQwErTy'],
    [
      'a JWT',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ],
    ['a UUID', '550e8400-e29b-41d4-a716-446655440000'],
    ['a grouped key', 'abcd1234-efgh5678-ijkl9012-mnop3456'],
    ['a base64 run', 'dGhpcyBpcyBhIHNlY3JldCBrZXk='],
  ])('replaces %s', (_name, secret) => {
    expect(redactProviderMessage(`bad credential ${secret} here`)).toBe('bad credential ••• here');
  });
});

describe('transcribe (27-audio-transcription criteria 4, 9, 12)', () => {
  let p: FakeProvider;
  beforeAll(async () => {
    p = await startFakeProvider();
  });
  afterAll(async () => {
    await p.close();
  });
  const conn = { preset: 'groq', baseUrl: '', apiKey: 'gsk-SECRET-1234', publicOnly: false };
  const req = {
    model: 'whisper-large-v3-turbo',
    file: Buffer.from('OggS-fake-audio'),
    fileName: 'audio.ogg',
    mimetype: 'audio/ogg',
  };

  it('posts multipart file, model and json format, no language, with the key in the header', async () => {
    p.on('/audio/transcriptions', { json: { text: 'quero agendar' } });
    const ai = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
    const r = await ai.transcribe({ ...conn, baseUrl: p.url }, req);
    expect(r).toEqual({ text: 'quero agendar' });
    const sent = p.requests.at(-1);
    expect(sent?.url).toBe('/v1/audio/transcriptions');
    expect(sent?.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(sent?.headers.authorization).toBe('Bearer gsk-SECRET-1234');
    expect(sent?.body).toContain('name="model"');
    expect(sent?.body).toContain('whisper-large-v3-turbo');
    expect(sent?.body).toContain('name="response_format"');
    expect(sent?.body).toMatch(/name="file"; filename="audio\.ogg"/);
    expect(sent?.body).toContain('OggS-fake-audio');
    expect(sent?.body).not.toContain('name="language"');
  });

  it('maps 404, 401, 429, 5xx and an answer without text', async () => {
    const ai = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
    const c = { ...conn, baseUrl: p.url };
    p.on('/audio/transcriptions', { status: 404, json: { error: { message: 'no route' } } });
    expect(await codeOf(ai.transcribe(c, req))).toBe('ai_model_not_found');
    p.on('/audio/transcriptions', { status: 401, json: {} });
    expect(await codeOf(ai.transcribe(c, req))).toBe('ai_auth');
    p.on('/audio/transcriptions', { status: 429, json: {} });
    expect(await codeOf(ai.transcribe(c, req))).toBe('ai_rate_limited');
    p.on('/audio/transcriptions', { status: 503, json: {} });
    expect(await codeOf(ai.transcribe(c, req))).toBe('ai_provider_error');
    p.on('/audio/transcriptions', { json: { result: 'x' } });
    expect(await codeOf(ai.transcribe(c, req))).toBe('ai_bad_response');
    p.on('/audio/transcriptions', { json: { text: 'x' }, delayMs: 300 });
    const slow = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 100 });
    expect(await codeOf(slow.transcribe(c, req))).toBe('ai_timeout');
  });

  it('goes through the guard: an internal address is refused', async () => {
    const guarded = createAiClient({ privateHosts: [], timeoutMs: 1000 });
    expect(await codeOf(guarded.transcribe({ ...conn, baseUrl: p.url }, req))).toBe('blocked_url');
  });
});

describe('Mistral preset (39-mistral-preset criteria 1-5)', () => {
  const conn = {
    preset: 'mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    apiKey: 'mk-SECRET-1234',
    publicOnly: false,
  };
  const req = {
    model: 'voxtral-mini-latest',
    file: Buffer.from('OggS-fake-audio'),
    fileName: 'audio.ogg',
    mimetype: 'audio/ogg',
  };

  it('is a preset with the Mistral base URL and max_tokens', () => {
    expect(PRESET_IDS).toContain('mistral');
    const p = presetOf('mistral');
    expect(p).toMatchObject({
      label: 'Mistral AI',
      baseUrl: 'https://api.mistral.ai/v1',
      maxTokensParam: 'max_tokens',
    });
  });

  it('sends the key only as a Bearer header', () => {
    expect(requestHeaders(conn)).toEqual({
      accept: 'application/json',
      authorization: 'Bearer mk-SECRET-1234',
    });
  });

  it('caps temperature at 1 and uses max_tokens', () => {
    const body = chatBody(conn, {
      model: 'mistral-small-latest',
      messages: [{ role: 'user', content: 'oi' }],
      maxTokens: 100,
      temperature: 1.5,
    });
    expect(body.temperature).toBe(1);
    expect(body.max_tokens).toBe(100);
  });

  it('leaves response_format out for Mistral only', () => {
    const mistral = transcribeForm(req, presetOf('mistral'));
    expect(mistral.get('model')).toBe('voxtral-mini-latest');
    expect(mistral.has('response_format')).toBe(false);
    expect(mistral.has('language')).toBe(false);
    expect(mistral.has('file')).toBe(true);
    expect(transcribeForm(req, presetOf('groq')).get('response_format')).toBe('json');
    expect(transcribeForm(req).get('response_format')).toBe('json');
  });

  it("maps Mistral's 400 invalid_model to model not found, other 400s stay", () => {
    const invalid = JSON.stringify({
      object: 'error',
      message: 'Invalid model: voxtral-x',
      type: 'invalid_model',
      code: '1500',
    });
    expect(modelNotFound(400, invalid)?.code).toBe('ai_model_not_found');
    expect(modelNotFound(404, '')?.code).toBe('ai_model_not_found');
    expect(modelNotFound(400, '{"object":"error","message":"bad","type":"invalid_request"}')).toBe(
      null,
    );
    expect(modelNotFound(400, 'not json')).toBe(null);
    expect(modelNotFound(400, '{"error":{"type":"invalid_model","message":"x"}}')?.code).toBe(
      'ai_model_not_found',
    );
    expect(modelNotFound(400, '{"object":"error","message":"x","code":1500}')?.code).toBe(
      'ai_model_not_found',
    );
    // another provider's code 1500 is not a missing model
    expect(modelNotFound(400, '{"error":{"code":"1500","message":"x"}}')).toBe(null);
  });

  it('reads the message of a 422 detail body', () => {
    const detail = { detail: [{ loc: ['body', 'file'], msg: 'Field required', type: 'missing' }] };
    expect(errorMessage(JSON.stringify(detail))).toBe('Field required');
    expect(errorMessage(JSON.stringify({ object: 'error', message: detail, type: 'x' }))).toBe(
      'Field required',
    );
  });
});

describe('Mistral transcription over the wire (39-mistral-preset criterion 3)', () => {
  let p: FakeProvider;
  beforeAll(async () => {
    p = await startFakeProvider();
  });
  afterAll(async () => {
    await p.close();
  });

  it('posts model and file without response_format and returns the text', async () => {
    p.on('/audio/transcriptions', {
      json: { model: 'voxtral-mini-2507', text: 'bom dia', segments: [] },
    });
    const ai = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
    const r = await ai.transcribe(
      { preset: 'mistral', baseUrl: p.url, apiKey: 'mk-SECRET-1234', publicOnly: false },
      {
        model: 'voxtral-mini-latest',
        file: Buffer.from('OggS'),
        fileName: 'audio.ogg',
        mimetype: 'audio/ogg',
      },
    );
    expect(r).toEqual({ text: 'bom dia' });
    const sent = p.requests.at(-1);
    expect(sent?.headers.authorization).toBe('Bearer mk-SECRET-1234');
    expect(sent?.body).not.toContain('name="response_format"');
    expect(sent?.body).toMatch(/name="file"; filename="audio\.ogg"/);
  });

  it('a 400 invalid_model becomes ai_model_not_found', async () => {
    p.on('/audio/transcriptions', {
      status: 400,
      json: { object: 'error', message: 'Invalid model: x', type: 'invalid_model', code: '1500' },
    });
    const ai = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
    const err = await ai
      .transcribe(
        { preset: 'mistral', baseUrl: p.url, apiKey: 'k', publicOnly: false },
        { model: 'x', file: Buffer.from('OggS'), fileName: 'audio.ogg', mimetype: 'audio/ogg' },
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe('ai_model_not_found');
  });

  it('a chat 400 invalid_model becomes ai_model_not_found', async () => {
    p.on('/chat/completions', {
      status: 400,
      json: { object: 'error', message: 'Invalid model: x', type: 'invalid_model', code: '1500' },
    });
    const ai = createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });
    const err = await ai
      .chat(
        { preset: 'mistral', baseUrl: p.url, apiKey: 'k', publicOnly: false },
        { model: 'x', messages: [{ role: 'user', content: 'oi' }], maxTokens: 10 },
      )
      .catch((e: unknown) => e);
    expect((err as AiError).code).toBe('ai_model_not_found');
  });
});

describe('Cloudflare Workers AI preset (42-cloudflare-preset criteria 1-6)', () => {
  let p: FakeProvider;
  beforeAll(async () => {
    p = await startFakeProvider();
  });
  afterAll(async () => {
    await p.close();
  });
  const account =
    'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789ABCDEF/ai/v1';
  const conn = () => ({
    preset: 'cloudflare',
    baseUrl: `${p.url.replace(/\/v1$/, '')}/ai/v1`,
    apiKey: 'cf-SECRET-TOKEN-9999',
    publicOnly: false,
  });
  const req = {
    model: '@cf/openai/whisper-large-v3-turbo',
    file: Buffer.from('ID3-fake-mp3'),
    fileName: 'audio.mp3',
    mimetype: 'audio/mpeg',
  };
  const ai = () => createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 1000 });

  it('accepts only an account AI base URL', () => {
    expect(presetBaseUrlOk('cloudflare', account)).toBe(true);
    expect(
      presetBaseUrlOk('cloudflare', 'https://api.cloudflare.com/client/v4/accounts/x/ai/v1'),
    ).toBe(false);
    expect(
      presetBaseUrlOk(
        'cloudflare',
        'https://evil.example/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1',
      ),
    ).toBe(false);
    expect(presetBaseUrlOk('openai', 'https://api.openai.com/v1')).toBe(true);
    expect(presetOf('cloudflare').baseUrlHint).toContain('/accounts/');
  });

  it('accepts only @cf model ids without path tricks', () => {
    expect(workersAiModelOk('@cf/openai/whisper-large-v3-turbo')).toBe(true);
    expect(workersAiModelOk('@cf/../../user')).toBe(false);
    expect(workersAiModelOk('@cf/x?y=1')).toBe(false);
    expect(workersAiModelOk('@cf/x%2e%2e')).toBe(false);
    expect(workersAiModelOk('whisper-large-v3-turbo')).toBe(false);
  });

  it('posts base64 JSON to the account run route and reads result.text', async () => {
    p.on('/ai/run/@cf/openai/whisper-large-v3-turbo', {
      json: { result: { text: 'olá, tudo bem', word_count: 3 }, success: true, errors: [] },
    });
    const r = await ai().transcribe(conn(), req);
    expect(r).toEqual({ text: 'olá, tudo bem' });
    const sent = p.requests.at(-1);
    expect(sent?.url).toBe('/ai/run/@cf/openai/whisper-large-v3-turbo');
    expect(sent?.headers.authorization).toBe('Bearer cf-SECRET-TOKEN-9999');
    expect(sent?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(sent?.body ?? '{}')).toEqual({
      audio: Buffer.from('ID3-fake-mp3').toString('base64'),
    });
  });

  it('a bad model id fails without a call', async () => {
    const before = p.requests.length;
    expect(await codeOf(ai().transcribe(conn(), { ...req, model: '@cf/../x' }))).toBe(
      'ai_model_not_found',
    );
    expect(p.requests.length).toBe(before);
  });

  it('maps Cloudflare codes and reads their message', async () => {
    const path = '/ai/run/@cf/openai/whisper-large-v3-turbo';
    p.on(path, {
      status: 400,
      json: { success: false, errors: [{ code: 5007, message: 'No such model' }] },
    });
    expect(await codeOf(ai().transcribe(conn(), req))).toBe('ai_model_not_found');
    p.on(path, {
      status: 429,
      json: { success: false, errors: [{ code: 3036, message: 'daily free allocation used' }] },
    });
    const err = (await ai()
      .transcribe(conn(), req)
      .catch((e: unknown) => e)) as AiError;
    expect(err.code).toBe('ai_quota_exhausted');
    expect(err.providerMessage).toBe('daily free allocation used');
    p.on(path, { json: { success: false, errors: [], result: null } });
    expect(await codeOf(ai().transcribe(conn(), req))).toBe('ai_bad_response');
    expect(
      errorMessage(JSON.stringify({ errors: [{ code: 1, message: 'Authentication error' }] })),
    ).toBe('Authentication error');
  });

  it('lists models from the account search route', async () => {
    p.on('/ai/models/search?per_page=100&page=1', {
      json: {
        success: true,
        result: [
          { name: '@cf/openai/whisper-large-v3-turbo' },
          { name: '@cf/meta/llama-3.1-8b-instruct', task: { name: 'Text Generation' } },
          { name: '@cf/baai/bge-m3', task: { name: 'Text Embeddings' } },
        ],
      },
    });
    const list = await ai().describeModels(conn());
    expect(list.models).toEqual([
      '@cf/baai/bge-m3',
      '@cf/meta/llama-3.1-8b-instruct',
      '@cf/openai/whisper-large-v3-turbo',
    ]);
    expect(list.embeddings).toEqual(['@cf/baai/bge-m3']);
  });

  it('other presets keep the OpenAI multipart wire (criterion 6)', () => {
    expect(transcribeForm(req, presetOf('groq')).get('response_format')).toBe('json');
  });
});

describe('embeddings (132-knowledge-by-meaning)', () => {
  const input = ['a', 'b'];
  it('gives one vector for each text, in order, and refuses anything else', () => {
    const at = (index: number, embedding: unknown) => ({ index, embedding });
    expect(
      parseEmbeddings({ data: [at(1, [3, 4]), at(0, [1, 2])], usage: { prompt_tokens: 7 } }, input),
    ).toEqual({
      vectors: [
        [1, 2],
        [3, 4],
      ],
      tokens: 7,
    });
    for (const data of [
      null,
      [at(0, [1, 2])],
      [at(0, [1, 2]), at(1, [1])],
      [at(0, [1, 2]), at(1, ['x', 'y'])],
      [at(0, [1, 2]), at(1, [0, 0])],
      [at(0, [1, 2]), at(1, [1, 2]), at(2, [1, 2])],
    ]) {
      expect(() => parseEmbeddings({ data }, input)).toThrow('ai_bad_response');
    }
  });

  it("knows Cloudflare's spent quota in both of its shapes", () => {
    for (const body of [{ errors: [{ code: 3036 }] }, { error: { code: '3036' } }]) {
      expect(workersAiError(429, JSON.stringify(body))?.code).toBe('ai_quota_exhausted');
    }
  });
});
