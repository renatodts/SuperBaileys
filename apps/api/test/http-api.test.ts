import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAiClient, sendHttp } from '@superbaileys/ai';
import type { Flow } from '@superbaileys/bot-engine';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  HTTP_CIPHER_INFO,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { inOneMinute } from './one-minute.js';

// 51-http-integrations through the api: the vault's access and answers (criteria 1-4) and
// "Test" of an HTTP step (criterion 20). The call is pointed at a local server; the guard
// itself is covered in packages/ai.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const APP_SECRET = 'y'.repeat(40);
const TOKEN = 'tok-segredo-987654';
const PASSWORD = 'correct horse battery';
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let shop: Server;
let base = '';
const logs: string[] = [];
const seen: { method: string; url: string; auth: string | undefined; body: string }[] = [];
const id = { a: '', b: '', x: '', y: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  shop = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: req.headers.authorization,
        body,
      });
      res.statusCode = req.url?.startsWith('/falha') ? 503 : 200;
      res.end(
        JSON.stringify(
          req.url === '/entrar'
            ? { access_token: 'planted-77' }
            : { status: 'pago', eco: req.headers.authorization },
        ),
      );
    });
  });
  await new Promise<void>((r) => shop.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;

  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'Agência', slug: `a-${run}` },
        { name: 'Outra', slug: `b-${run}` },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: b.id, name: 'Mercado' },
      ])
      .returning();
    if (!x || !y) throw new Error('seed');
    const users = await tx
      .insert(schema.users)
      .values(
        ['Mara', 'Olga', 'Bruno', 'Ana', 'Yuri'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    const u = Object.fromEntries(users.map((r) => [r.name, r.id])) as Record<string, string>;
    await tx.insert(schema.agencyMembers).values([
      { agencyId: a.id, userId: u.Mara as string },
      { agencyId: b.id, userId: u.Olga as string },
    ]);
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.Bruno as string, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: u.Ana as string, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    Object.assign(id, { a: a.id, b: b.id, x: x.id, y: y.id });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      ai: {
        cfg: { cipher: createSecretCipher(APP_SECRET, 'ai_connections/v1'), privateHosts: [] },
        client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher(APP_SECRET, 'ai_settings/v1'),
        httpCipher: createSecretCipher(APP_SECRET, HTTP_CIPHER_INFO),
        sendHttp: (call, auth, o) => {
          const u = new URL(call.url);
          return u.hostname === 'api.loja.com'
            ? sendHttp({ ...call, url: `${base}${u.pathname}${u.search}` }, auth, {
                ...o,
                testHosts: ['127.0.0.1'],
              })
            : sendHttp(call, auth, o);
        },
      },
    },
  });
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logs.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  await app.ready();
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
  await new Promise((r) => shop.close(r));
});
beforeEach(() => {
  seen.length = 0;
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();
async function as(name: string) {
  let cookie = cookies.get(name) ?? '';
  if (!cookie) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...CSRF, 'x-forwarded-for': `10.9.6.${name.length}` },
      payload: { email: email(name.toLowerCase()), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    cookie = String(res.headers['set-cookie']).split(';')[0] as string;
    cookies.set(name, cookie);
  }
  const send = (method: 'POST' | 'PATCH' | 'DELETE') => (url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { cookie, ...CSRF },
      ...(method === 'DELETE' ? {} : { payload: (payload ?? {}) as object }),
    });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: send('POST'),
    patch: send('PATCH'),
    del: send('DELETE'),
  };
}

const credential = (name: string, over: Record<string, unknown> = {}) => ({
  companyId: id.x,
  name,
  kind: 'bearer',
  host: 'api.loja.com',
  secret: { value: TOKEN },
  ...over,
});

describe('the vault', () => {
  it('admins and masters manage it; agents, other companies and agencies do not (1)', async () => {
    const bruno = await as('Bruno');
    const made = await bruno.post('/http-credentials', credential('Loja'));
    expect(made.statusCode).toBe(201);
    const cid = made.json().id as string;
    const list = `/http-credentials?companyId=${id.x}`;
    expect((await bruno.get(list)).json().items).toHaveLength(1);
    expect((await (await as('Mara')).get(list)).statusCode).toBe(200);
    expect((await (await as('Ana')).get(list)).statusCode).toBe(403);
    expect((await (await as('Yuri')).get(list)).statusCode).toBe(404);
    expect((await (await as('Olga')).get(list)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: list })).statusCode).toBe(401);
    const { companyId: _, ...body } = credential('Nova');
    for (const [who, status] of [
      ['Ana', 403],
      ['Yuri', 404],
      ['Olga', 404],
    ] as const) {
      const s = await as(who);
      expect((await s.patch(`/http-credentials/${cid}`, body)).statusCode).toBe(status);
      expect((await s.del(`/http-credentials/${cid}`)).statusCode).toBe(status);
    }
    expect((await (await as('Ana')).post('/http-credentials', credential('N'))).statusCode).toBe(
      403,
    );
  });

  it('no answer carries the secret, and refusals have their codes (2, 3)', async () => {
    const mara = await as('Mara');
    const made = await mara.post(
      '/http-credentials',
      credential('Senha', {
        kind: 'basic',
        secret: { username: 'loja-user', password: TOKEN },
      }),
    );
    const cid = made.json().id as string;
    const { companyId: _, secret: __, ...blank } = credential('Senha 2', { kind: 'basic' });
    const edited = await mara.patch(`/http-credentials/${cid}`, blank);
    expect(edited.statusCode).toBe(200);
    const listed = await mara.get(`/http-credentials?companyId=${id.x}`);
    for (const r of [made, edited, listed]) expect(r.body).not.toMatch(/segredo|loja-user/);
    const moved = await mara.patch(`/http-credentials/${cid}`, { ...blank, host: 'mau.com' });
    expect([moved.statusCode, moved.json().error]).toEqual([400, 'secret_required']);
    const taken = await mara.post('/http-credentials', credential('SENHA 2'));
    expect([taken.statusCode, taken.json().error]).toEqual([409, 'name_taken']);
    const wrong = await mara.post('/http-credentials', credential('H', { host: 'a b' }));
    expect(wrong.json()).toMatchObject({ error: 'invalid_credential', field: 'host' });
    expect((await mara.del(`/http-credentials/${cid}`)).statusCode).toBe(200);
  });
});

describe('"Test" of a call (20)', () => {
  let cid = '';
  const flow = (over: Record<string, unknown> = {}) =>
    ({
      version: 2,
      start: 'h',
      steps: {
        h: {
          type: 'http',
          method: 'GET',
          url: 'https://api.loja.com/pedidos/7',
          credentialId: cid,
          save: [{ path: 'status', name: 'status' }],
          next: 'ok',
          ...over,
        },
        ok: { type: 'end', text: 'Status: {{status}}.' },
      },
    }) as Flow;
  const start = async (f: Flow) => {
    const r = await (await as('Bruno')).post('/bot-agents/simulate', { companyId: id.x, flow: f });
    expect(r.statusCode).toBe(200);
    return r.json();
  };
  const test = async (f: Flow, state: unknown, send = true, who = 'Bruno') =>
    (await as(who)).post('/bot-agents/simulate-http', { companyId: id.x, flow: f, state, send });

  beforeAll(async () => {
    cid = (await (await as('Bruno')).post('/http-credentials', credential('Teste'))).json().id;
  });

  it('makes the call, stores the values and masks the credential', async () => {
    const first = await start(flow());
    expect(first.awaitingHttp).toEqual({ method: 'GET', site: 'api.loja.com' });
    const r = await test(flow(), first.state);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      replies: ['Status: pago.'],
      call: { method: 'GET', site: 'api.loja.com', sent: true, ok: true, status: 200 },
      path: [{ id: 'h', via: 'next' }, { id: 'ok' }],
    });
    expect(r.json().call.saved).toEqual({ status: 'pago' });
    expect(seen).toEqual([{ method: 'GET', url: '/pedidos/7', auth: `Bearer ${TOKEN}`, body: '' }]);
    expect(r.body).not.toContain(TOKEN);
    expect(r.json().call.preview).toContain('•••');
  });

  it('simulates an answer without a request', async () => {
    const f = flow({ method: 'DELETE' });
    const first = await start(f);
    const r = (await test(f, first.state, false)).json();
    expect(r).toMatchObject({ replies: ['Status:.'], call: { sent: false, ok: true } });
    expect(seen).toEqual([]);
    await test(f, first.state, true);
    expect(seen).toMatchObject([{ method: 'DELETE' }]);
  });

  it('shows a failure in words and takes "Failed"', async () => {
    const f = flow({ url: 'https://api.loja.com/falha' });
    const r = (await test(f, (await start(f)).state)).json();
    expect(r.ended).toMatchObject({ reason: 'http_error' });
    expect(r.call).toMatchObject({ ok: false, status: 503, message: 'O sistema respondeu 503.' });
    const inside = flow({ url: 'https://127.0.0.1/', credentialId: undefined });
    const blocked = (await test(inside, (await start(inside)).state)).json();
    expect(blocked.call.message).toBe('O endereço não é permitido.');
  });

  it('traces a call, the condition after it and a bridge, and never shows a kept secret (116: 5, 6, 8)', async () => {
    const bruno = await as('Bruno');
    const made = await bruno.post('/bot-agents', { companyId: id.x, name: 'Pós-venda' });
    const other = made.json().id as string;
    await bruno.patch(`/bot-agents/${other}`, {
      flow: {
        version: 2,
        start: 'h',
        steps: {
          h: { type: 'question', text: 'Certo?', save: { to: 'var', name: 'x' } },
        },
      },
    });
    const f = {
      version: 2,
      start: 'h',
      steps: {
        h: {
          type: 'http',
          method: 'GET',
          url: 'https://api.loja.com/entrar',
          save: [{ path: 'access_token', name: 'acesso' }],
          next: 'c',
        },
        c: {
          type: 'condition',
          when: { source: 'var', key: 'acesso', op: 'filled' },
          yes: 'm',
          no: 'b',
        },
        m: { type: 'message', text: 'Chave {{acesso}}', next: 'b' },
        b: { type: 'bridge', flowId: other },
      },
    } as unknown as Flow;
    const r = (await test(f, (await start(f)).state)).json();
    expect(r.state.run.vars.acesso).toBe('planted-77');
    expect(r.call.saved).toEqual({ acesso: '••••' });
    const next = await bruno.post('/bot-agents/simulate', {
      companyId: id.x,
      flow: f,
      state: r.state,
      text: 'é planted-77',
    });
    const trace = [...r.trace, ...next.json().trace];
    expect(trace.map((e) => [e.id, e.why.code, e.via, e.flow?.name])).toEqual([
      ['h', 'http', 'next', undefined],
      ['c', 'condition', 'yes', undefined],
      ['m', 'next', 'next', undefined],
      ['b', 'bridge', undefined, undefined],
      ['h', 'asked', undefined, 'Pós-venda'],
      ['h', 'saved', undefined, 'Pós-venda'],
    ]);
    expect(trace[1].why).toMatchObject({ found: '••••', holds: true });
    expect(trace[2].sent).toEqual(['Chave ••••']);
    expect(JSON.stringify([trace, r.call])).not.toContain('planted-77');
  });

  it('traces the keyword that calls a person and the message limit (116: 5)', async () => {
    const f = {
      version: 2,
      start: 'm',
      steps: {
        m: { type: 'message', text: 'Oi', next: 'q' },
        q: { type: 'question', text: 'Nome?', save: { to: 'name' } },
      },
    } as unknown as Flow;
    const bruno = await as('Bruno');
    const go = async (more: Record<string, unknown>) =>
      (await bruno.post('/bot-agents/simulate', { companyId: id.x, flow: f, ...more })).json();
    const { state } = await start(f);
    const called = await go({ state, text: 'quero um humano' });
    expect(called.trace.map((e: { why: unknown }) => e.why)).toEqual([
      { code: 'keyword', answer: 'quero um humano', keyword: 'humano' },
    ]);
    const cut = await go({ state: { ...state, messagesSent: 1 }, text: '', maxMessages: 1 });
    expect(cut.trace).toMatchObject([
      { why: { code: 'refused' }, unsent: true },
      { why: { code: 'message_limit', max: 1 } },
    ]);
  });

  it('the 21st call of one test never leaves (17)', async () => {
    const { state } = await start(flow());
    const spent = { ...state, run: { ...state.run, httpCalls: 20 } };
    const r = (await test(flow(), spent)).json();
    expect(r.ended).toMatchObject({ reason: 'loop' });
    expect(r.call).toMatchObject({ sent: false, ok: false });
    expect(seen).toEqual([]);
  });

  it('refuses agents, other companies and a run that waits on nothing', async () => {
    const first = await start(flow());
    expect((await test(flow(), first.state, true, 'Ana')).statusCode).toBe(403);
    expect((await test(flow(), first.state, true, 'Yuri')).statusCode).toBe(404);
    const idle = { ...first.state, run: { ...first.state.run, stepId: null } };
    expect((await test(flow(), idle)).statusCode).toBe(409);
    expect(seen).toEqual([]);
  });

  it('stops at 20 calls a minute per company', () =>
    inOneMinute(async () => {
      const { state } = await start(flow());
      let last = 200;
      for (let i = 0; i < 25 && last === 200; i++) last = (await test(flow(), state)).statusCode;
      expect(last).toBe(429);
    }));

  it('logs nothing of a call (34)', () => {
    expect(logs.join('')).not.toMatch(/segredo|pedidos\/7|loja-user/);
  });
});
