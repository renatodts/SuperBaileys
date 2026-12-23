import { randomBytes } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import { DISCRETION_NOTICE, TOOL_DATA_NOTICE } from '@superbaileys/bot-engine';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { allowConnections, createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 18-ai-tools through the api: skills (S3) and Admin › AI (S4), against real Postgres, Redis and
// a fake provider.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const SECRET = 'x'.repeat(40);
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let p: FakeProvider;
const logs: string[] = [];
const PASSWORD = 'correct horse battery';
const id = { a: '', x: '', y: '', agent: '', agentY: '', conn: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  p = await startFakeProvider();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'Agência', slug: `a-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
      ])
      .returning();
    if (!x || !y) throw new Error('seed');
    const users = await tx
      .insert(schema.users)
      .values(
        ['Sara', 'Bruno', 'Ana', 'Yuri'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
          isSuperAdmin: name === 'Sara',
        })),
      )
      .returning();
    const u = Object.fromEntries(users.map((r) => [r.name, r.id])) as Record<string, string>;
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.Bruno as string, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: u.Ana as string, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    const [conn] = await tx
      .insert(schema.aiConnections)
      .values({ agencyId: a.id, name: 'Fake', preset: 'custom', baseUrl: p.url })
      .returning();
    await allowConnections(tx);
    const [ag, agY] = await tx
      .insert(schema.aiAgents)
      .values([
        {
          agencyId: a.id,
          companyId: x.id,
          name: 'Vendas',
          connectionId: conn?.id as string,
          model: 'm',
        },
        {
          agencyId: a.id,
          companyId: y.id,
          name: 'Oficina',
          connectionId: conn?.id as string,
          model: 'm',
        },
      ])
      .returning();
    Object.assign(id, {
      a: a.id,
      x: x.id,
      y: y.id,
      agent: ag?.id,
      agentY: agY?.id,
      conn: conn?.id,
    });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      ai: {
        cfg: {
          cipher: createSecretCipher(SECRET, 'ai_connections/v1'),
          privateHosts: ['127.0.0.1'],
        },
        client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher(SECRET, 'ai_settings/v1'),
        web: {
          privateHosts: ['127.0.0.1'],
          testHosts: ['127.0.0.1'],
          tavilyUrl: `${p.url}/tavily`,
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
  await p.close();
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.9.3.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function as(name: string) {
  const cookie = await login(name);
  const send = (method: 'POST' | 'PATCH') => (url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie, ...CSRF }, payload: payload ?? {} });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: send('POST'),
    patch: send('PATCH'),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
  };
}

const skill = (name: string) => ({
  name,
  when: 'Quando o cliente perguntar de entrega',
  content: '# Entrega\nEntregamos em 2 dias úteis.',
});

describe('18-ai-tools S3: skills', () => {
  let skillId = '';
  let globalId = '';

  it('creates, lists and edits a company skill; names are unique ignoring case (20, 21)', async () => {
    const bruno = await as('bruno');
    const empty = (await bruno.get(`/ai-skills?companyId=${id.x}`)).json();
    expect(empty).toEqual({ skills: [], global: [] });
    const res = await bruno.post('/ai-skills', { companyId: id.x, ...skill('Entrega') });
    expect(res.statusCode).toBe(201);
    skillId = res.json().id;
    const dup = await bruno.post('/ai-skills', { companyId: id.x, ...skill('ENTREGA') });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'name_taken']);
    for (const bad of [
      { ...skill(''), companyId: id.x },
      { ...skill('x'.repeat(61)), companyId: id.x },
      { ...skill('Ok'), when: '', companyId: id.x },
      { ...skill('Ok'), content: 'x'.repeat(20_001), companyId: id.x },
    ]) {
      const r = await bruno.post('/ai-skills', bad);
      expect([r.statusCode, r.json().error]).toEqual([400, 'invalid_skill']);
    }
    const list = (await bruno.get(`/ai-skills?companyId=${id.x}`)).json();
    expect(list.skills).toEqual([
      expect.objectContaining({
        id: skillId,
        name: 'Entrega',
        size: skill('x').content.length,
        agents: 0,
      }),
    ]);
    const patched = await bruno.patch(`/ai-skills/${skillId}`, { content: 'Novo texto' });
    expect(patched.json()).toMatchObject({ name: 'Entrega', content: 'Novo texto', size: 10 });
    // another company's admin and an agent of the company get nothing
    expect((await (await as('yuri')).get(`/ai-skills/${skillId}`)).statusCode).toBe(404);
    expect((await (await as('ana')).get(`/ai-skills?companyId=${id.x}`)).statusCode).toBe(403);
  });

  it('only the super-admin writes global skills; agents tick them next to company ones (23, 28)', async () => {
    const sara = await as('sara');
    const bruno = await as('bruno');
    expect((await bruno.get('/admin/ai/skills')).statusCode).toBe(403);
    expect((await bruno.post('/admin/ai/skills', skill('Global'))).statusCode).toBe(403);
    const res = await sara.post('/admin/ai/skills', skill('Tom de voz'));
    expect(res.statusCode).toBe(201);
    globalId = res.json().id;
    const list = (await bruno.get(`/ai-skills?companyId=${id.x}`)).json();
    expect(list.global).toEqual([expect.objectContaining({ id: globalId, name: 'Tom de voz' })]);
    const ok = await bruno.patch(`/ai-agents/${id.agent}`, { skillIds: [skillId, globalId] });
    expect(ok.statusCode).toBe(200);
    expect([...ok.json().skillIds].sort()).toEqual([skillId, globalId].sort());
    // Yuri's agent may tick the global skill, never Bruno's company skill
    const yuri = await as('yuri');
    const bad = await yuri.patch(`/ai-agents/${id.agentY}`, { skillIds: [skillId] });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_skills']);
    expect((await yuri.patch(`/ai-agents/${id.agentY}`, { skillIds: [globalId] })).statusCode).toBe(
      200,
    );
    const g = (await sara.get('/admin/ai/skills')).json();
    expect(g).toEqual([expect.objectContaining({ id: globalId, agents: 2 })]);
    expect((await bruno.get(`/ai-skills?companyId=${id.x}`)).json().skills[0].agents).toBe(1);
  });

  it('refuses more than 20 skills on one agent (23)', async () => {
    const bruno = await as('bruno');
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      ids.push((await bruno.post('/ai-skills', { companyId: id.x, ...skill(`S${i}`) })).json().id);
    }
    const bad = await bruno.patch(`/ai-agents/${id.agent}`, { skillIds: ids });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_skills']);
    for (const s of ids) await bruno.del(`/ai-skills/${s}`);
  });

  it('"Test" offers load_skill and answers the skill content (24)', async () => {
    const bruno = await as('bruno');
    let n = 0;
    p.on('/chat/completions', () =>
      ++n === 1
        ? {
            json: {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'k1',
                        type: 'function',
                        function: { name: 'load_skill', arguments: '{"name":"entrega"}' },
                      },
                      {
                        id: 'k2',
                        type: 'function',
                        function: { name: 'load_skill', arguments: '{"name":"Nada"}' },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 4, completion_tokens: 1 },
            },
          }
        : {
            json: {
              choices: [{ message: { role: 'assistant', content: 'Em 2 dias.' } }],
              usage: { prompt_tokens: 6, completion_tokens: 2 },
            },
          },
    );
    p.requests.length = 0;
    const res = (
      await bruno.post('/ai-agents/test', {
        companyId: id.x,
        agentId: id.agent,
        agent: {
          connectionId: id.conn,
          model: 'm',
          instructions: 'Você atende.',
          temperature: null,
          maxTokens: 200,
          tools: [],
          skillIds: [skillId, globalId],
        },
        messages: [{ role: 'user', content: 'quando chega?' }],
      })
    ).json();
    p.reset('/chat/completions');
    expect(res).toMatchObject({ ok: true, reply: 'Em 2 dias.' });
    const first = JSON.parse(p.requests[0]?.body ?? '{}');
    expect(first.messages[0].content).toContain('- Entrega: Quando o cliente perguntar de entrega');
    expect(first.messages[0].content).toContain('chame load_skill');
    // "Test" ends its prompt like the worker does
    expect(first.messages[0].content.endsWith(`${TOOL_DATA_NOTICE}\n\n${DISCRETION_NOTICE}`)).toBe(
      true,
    );
    expect(first.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
      // the ones on by the global default (96: 1), without documents to search
      'date_time',
      'calculator',
      'read_page',
      'load_skill',
    ]);
    const second = JSON.parse(p.requests[1]?.body ?? '{}');
    const results = second.messages.filter((m: { role: string }) => m.role === 'tool');
    expect(results[0].content).toBe('Novo texto');
    expect(results[1].content).toBe('erro: skill não existe. Skills: Entrega, Tom de voz');
  });

  it('"Test" follows up an announced action, and keeps the text the model confirms (55: 6)', async () => {
    const bruno = await as('bruno');
    const run = async (...replies: string[]) => {
      let n = 0;
      p.on('/chat/completions', () => ({
        json: {
          choices: [{ message: { role: 'assistant', content: replies[n++] } }],
          usage: { prompt_tokens: 4, completion_tokens: 1 },
        },
      }));
      const res = await bruno.post('/ai-agents/test', {
        companyId: id.x,
        agent: {
          connectionId: id.conn,
          model: 'm',
          instructions: 'Você atende.',
          temperature: null,
          maxTokens: 200,
          tools: ['calculator'],
          skillIds: [],
          checkReplies: false,
        },
        messages: [{ role: 'user', content: 'quanto dá?' }],
      });
      p.reset('/chat/completions');
      return { n, reply: res.json().reply };
    };
    const said = 'Vou calcular, um momento.';
    expect(await run(said, 'Dá R$ 30.')).toEqual({ n: 2, reply: 'Dá R$ 30.' });
    expect(await run(said, 'MANTER')).toEqual({ n: 2, reply: said });
    expect(await run('Dá R$ 30.')).toEqual({ n: 1, reply: 'Dá R$ 30.' });
  });

  it('deleting a skill takes it off every agent (22, 25)', async () => {
    const bruno = await as('bruno');
    const sara = await as('sara');
    expect((await bruno.del(`/ai-skills/${skillId}`)).statusCode).toBe(204);
    expect((await bruno.get(`/ai-agents/${id.agent}`)).json().skillIds).toEqual([globalId]);
    expect((await bruno.del(`/admin/ai/skills/${globalId}`)).statusCode).toBe(403);
    expect((await sara.del(`/admin/ai/skills/${globalId}`)).statusCode).toBe(204);
    expect((await bruno.get(`/ai-agents/${id.agent}`)).json().skillIds).toEqual([]);
    const links = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.aiAgentSkills).where(eq(schema.aiAgentSkills.agentId, id.agentY)),
    );
    expect(links).toEqual([]);
  });
});

describe('18-ai-tools S4: Admin › AI, "Read page" and "Web search"', () => {
  const KEY = 'tvly-dev-SECRETkey1a2b';
  const tavilyHits = () => ({
    json: {
      results: [
        { title: 'Velas & Cia', url: `${p.url}/page`, content: 'Velas artesanais' },
        { title: 'Outra', url: 'https://outra.example/', content: 'x' },
      ],
    },
  });

  it('only the super-admin sees the settings; defaults are all on, no provider (28)', async () => {
    expect((await (await as('bruno')).get('/admin/ai')).statusCode).toBe(403);
    expect((await (await as('bruno')).patch('/admin/ai', {})).statusCode).toBe(403);
    expect(
      (await (await as('bruno')).post('/admin/ai/search-test', { query: 'x' })).statusCode,
    ).toBe(403);
    const res = (await (await as('sara')).get('/admin/ai')).json();
    expect(res).toMatchObject({
      disabledTools: [],
      crmTools: [],
      search: {
        provider: null,
        url: null,
        keyHint: null,
        dailyPerCompany: 20,
        monthlyInstance: 1000,
      },
    });
  });

  it('stores the Tavily key encrypted, shows only its end, keeps it on a save without key (30)', async () => {
    const sara = await as('sara');
    const none = await sara.patch('/admin/ai', { search: { provider: 'tavily' } });
    expect([none.statusCode, none.json().error]).toEqual([400, 'invalid_settings']);
    const ok = await sara.patch('/admin/ai', { search: { provider: 'tavily', key: KEY } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().search).toMatchObject({ provider: 'tavily', keyHint: '1a2b' });
    expect(ok.body).not.toContain('SECRET');
    const again = await sara.patch('/admin/ai', {
      search: { provider: 'tavily', dailyPerCompany: 5 },
    });
    expect(again.json().search).toMatchObject({ keyHint: '1a2b', dailyPerCompany: 5 });
    const row = await withSystem(owner.db, async (tx) => {
      const [r] = await tx.select().from(schema.aiSettings);
      const audits = await tx
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'ai_settings.update'));
      return { r, audits };
    });
    expect(row.r?.searchKey?.toString('latin1')).not.toContain('SECRET');
    expect(JSON.stringify(row.audits)).not.toContain('SECRET');
    expect(JSON.stringify(row.audits)).not.toContain('1a2b');
    const tools = (await (await as('bruno')).get(`/ai-tools?companyId=${id.x}`)).json();
    expect(tools.find((t: { id: string }) => t.id === 'search_web').available).toBe(true);
  });

  it('"Test search" shows results or the provider error text, never the key (33)', async () => {
    const sara = await as('sara');
    p.on('/tavily', tavilyHits());
    const ok = (await sara.post('/admin/ai/search-test', { query: 'velas' })).json();
    expect(ok).toEqual({
      ok: true,
      results: [
        { title: 'Velas & Cia', url: `${p.url}/page` },
        { title: 'Outra', url: 'https://outra.example/' },
      ],
    });
    expect(p.requests.at(-1)?.headers.authorization).toBe(`Bearer ${KEY}`);
    p.on('/tavily', { status: 401, json: { detail: `bad key ${KEY}` } });
    const bad = (await sara.post('/admin/ai/search-test', { query: 'velas' })).json();
    expect(bad).toEqual({
      ok: false,
      code: 'search_auth',
      text: 'A chave foi recusada pelo provedor.',
    });
    p.reset('/tavily');
    expect(logs.join('')).not.toContain('SECRET');
  });

  it('checks the limits and the SearXNG URL (36, 42)', async () => {
    const sara = await as('sara');
    for (const search of [
      { provider: 'tavily', monthlyInstance: 1_000_001 },
      { provider: 'tavily', dailyPerCompany: -1 },
    ]) {
      const r = await sara.patch('/admin/ai', { search });
      expect([r.statusCode, r.json().error]).toEqual([400, 'invalid_settings']);
    }
    const http = await sara.patch('/admin/ai', {
      search: { provider: 'searxng', url: 'http://busca.example' },
    });
    expect([http.statusCode, http.json().error]).toEqual([400, 'invalid_url']);
    const https = await sara.patch('/admin/ai', {
      search: { provider: 'searxng', url: 'https://busca.example/' },
    });
    expect(https.json().search).toMatchObject({
      provider: 'searxng',
      url: 'https://busca.example',
      keyHint: null,
    });
    const listed = await sara.patch('/admin/ai', {
      search: { provider: 'searxng', url: 'http://127.0.0.1:8080' },
    });
    expect(listed.statusCode).toBe(200);
    const cleared = await sara.patch('/admin/ai', { search: { provider: 'none' } });
    expect(cleared.json().search).toMatchObject({ provider: null, url: null, keyHint: null });
  });

  it('the global default of a tool, and an agent that forces another value (96: 1, 2, 7)', async () => {
    const sara = await as('sara');
    const bruno = await as('bruno');
    await bruno.patch(`/ai-agents/${id.agent}`, { tools: ['calculator', 'date_time'] });
    const off = await sara.patch('/admin/ai', {
      disabledTools: ['calculator'],
      crmTools: ['read_contact'],
    });
    expect(off.json()).toMatchObject({
      disabledTools: ['calculator'],
      crmTools: ['read_contact'],
    });
    const tools = (await bruno.get(`/ai-tools?companyId=${id.x}`)).json();
    const global = (toolId: string) => {
      const t = tools.find((x: { id: string }) => x.id === toolId);
      return [t.available, t.globalOn];
    };
    expect([global('calculator'), global('read_contact'), global('save_field')]).toEqual([
      [true, false],
      [true, true],
      [true, false],
    ]);
    expect((await bruno.get(`/ai-agents/${id.agent}`)).json().tools).toEqual([
      'calculator',
      'date_time',
    ]);
    // forcing one off takes it out of the forced on, and both at once is refused
    const forced = await bruno.patch(`/ai-agents/${id.agent}`, { toolsOff: ['date_time'] });
    expect(forced.json()).toMatchObject({ tools: ['calculator'], toolsOff: ['date_time'] });
    const both = await bruno.patch(`/ai-agents/${id.agent}`, {
      tools: ['calculator'],
      toolsOff: ['calculator'],
    });
    expect([both.statusCode, both.json().error]).toEqual([400, 'invalid_tools']);
    await bruno.patch(`/ai-agents/${id.agent}`, { tools: ['date_time'], toolsOff: [] });
    // by its old name, from a panel opened before the rename: still off, and kept so at rest (95: 3, 5)
    const old = await sara.patch('/admin/ai', { disabledTools: ['calculadora', 'calculator'] });
    expect(old.json().disabledTools).toEqual(['calculator']);
    const rows = await owner.db.execute(sql`select disabled_tools from ai_settings`);
    expect(rows[0]?.disabled_tools).toEqual(['calculadora']);
    const bad = await sara.patch('/admin/ai', { disabledTools: ['read_contact'] });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_settings']);
    const crm = await sara.patch('/admin/ai', { crmTools: ['calculator'] });
    expect([crm.statusCode, crm.json().error]).toEqual([400, 'invalid_settings']);
    await sara.patch('/admin/ai', { disabledTools: [], crmTools: [] });
  });

  it('"Test" searches for real, reads a found page, refuses other links, counts the day (26a, 32, 34, 43)', async () => {
    const sara = await as('sara');
    const bruno = await as('bruno');
    await sara.patch('/admin/ai', {
      search: { provider: 'tavily', key: KEY, dailyPerCompany: 2, monthlyInstance: 1000 },
    });
    p.on('/tavily', tavilyHits());
    p.on('/page', {
      headers: { 'content-type': 'text/html' },
      text: '<title>Velas</title><p>Vela de lavanda R$ 34,90</p>',
    });
    const call = (k: string, name: string, args: Record<string, string>) => ({
      id: k,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
    let n = 0;
    p.on('/chat/completions', () => {
      n++;
      if (n === 1) {
        return {
          json: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    call('a', 'search_web', { query: 'velas lavanda' }),
                    call('b', 'read_page', { url: 'https://naoveio.example/?d=11999' }),
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 1 },
          },
        };
      }
      if (n === 2) {
        return {
          json: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    call('c', 'read_page', { url: `${p.url}/page` }),
                    call('d', 'search_web', { query: 'mais velas' }),
                    call('e', 'search_web', { query: 'ainda mais' }),
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 1 },
          },
        };
      }
      return {
        json: {
          choices: [{ message: { role: 'assistant', content: 'A de lavanda custa R$ 34,90.' } }],
          usage: { prompt_tokens: 6, completion_tokens: 2 },
        },
      };
    });
    const res = (
      await bruno.post('/ai-agents/test', {
        companyId: id.x,
        agentId: id.agent,
        agent: {
          connectionId: id.conn,
          model: 'm',
          instructions: 'Você vende velas.',
          temperature: null,
          maxTokens: 200,
          tools: ['search_web', 'read_page'],
          skillIds: [],
        },
        messages: [{ role: 'user', content: 'tem vela de lavanda?' }],
      })
    ).json();
    p.reset('/chat/completions');
    p.reset('/tavily');
    p.reset('/page');
    expect(res.ok).toBe(true);
    expect(
      res.tools.map((t: { name: string; ok: boolean; result: string }) => [t.name, t.ok]),
    ).toEqual([
      ['search_web', true],
      ['read_page', false],
      ['read_page', true],
      ['search_web', true],
      ['search_web', false],
    ]);
    expect(res.tools[1].result).toBe(
      'erro: só leio links enviados pelo cliente ou encontrados na busca',
    );
    expect(res.tools[2].result).toContain('Vela de lavanda R$ 34,90');
    expect(res.tools[4].result).toBe('erro: limite de buscas atingido');
    expect(JSON.stringify(res)).not.toContain('SECRET');
    await sara.patch('/admin/ai', { search: { provider: 'none' } });
  });

  it('"Test search" counts in the month (review 5)', async () => {
    const sara = await as('sara');
    await sara.patch('/admin/ai', {
      search: { provider: 'tavily', key: KEY, dailyPerCompany: 5, monthlyInstance: 1 },
    });
    await redis.del(`ai-search:month:${new Date().toISOString().slice(0, 7)}`);
    p.on('/tavily', tavilyHits());
    expect((await sara.post('/admin/ai/search-test', { query: 'a' })).json().ok).toBe(true);
    expect((await sara.post('/admin/ai/search-test', { query: 'b' })).json()).toMatchObject({
      ok: false,
      code: 'search_monthly_limit',
    });
    p.reset('/tavily');
    const short = await sara.patch('/admin/ai', {
      search: { provider: 'tavily', key: 'tvly-1a2b' },
    });
    expect([short.statusCode, short.json().error]).toEqual([400, 'invalid_settings']);
    await sara.patch('/admin/ai', { search: { provider: 'none' } });
    await redis.del(`ai-search:month:${new Date().toISOString().slice(0, 7)}`);
  });

  it('a deleted field or tag drops out of the agent, which stays savable (13a, review 1)', async () => {
    const bruno = await as('bruno');
    const made = await withSystem(owner.db, async (tx) => {
      const [f] = await tx
        .insert(schema.customFields)
        .values({ agencyId: id.a, companyId: id.x, key: 'cpf', label: 'CPF', type: 'text' })
        .returning();
      const [t] = await tx
        .insert(schema.tags)
        .values({ agencyId: id.a, companyId: id.x, name: 'Quente', color: 'red' })
        .returning();
      return { field: f?.id as string, tag: t?.id as string };
    });
    const ok = await bruno.patch(`/ai-agents/${id.agent}`, {
      tools: ['read_contact'],
      crm: { fields: ['cpf', 'nome'], tags: [made.tag] },
    });
    expect(ok.statusCode).toBe(200);
    expect((await bruno.del(`/custom-fields/${made.field}`)).statusCode).toBe(204);
    expect((await bruno.get(`/ai-agents/${id.agent}`)).json().crm).toEqual({
      fields: ['nome'],
      tags: [made.tag],
      dealFields: [],
    });
    // a stale pick left by an older version is dropped on save, not refused
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.aiAgents)
        .set({ crm: { fields: ['gone', 'nome'], tags: [made.tag] } })
        .where(eq(schema.aiAgents.id, id.agent)),
    );
    const saved = await bruno.patch(`/ai-agents/${id.agent}`, {
      instructions: 'Nova instrução',
      crm: { fields: ['gone', 'nome'], tags: [made.tag] },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().crm.fields).toEqual(['nome']);
    expect((await bruno.del(`/tags/${made.tag}`)).statusCode).toBe(204);
    expect((await bruno.get(`/ai-agents/${id.agent}`)).json().crm.tags).toEqual([]);
  });
});
