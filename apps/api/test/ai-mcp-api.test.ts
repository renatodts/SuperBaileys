import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAiClient, discoverTools, openSession } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  MCP_CIPHER_INFO,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { inOneMinute } from './one-minute.js';

// 35-mcp-servers S1 and S3 through the api: company servers, global servers, hidden items,
// against real Postgres and Redis and a fake MCP server. Discovery is pointed at the fake server
// by path (the guard itself is covered in packages/ai), so company URLs stay public names.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const SECRET = 'y'.repeat(40);
const TOKEN = 'Bearer abc123secretwxyz';
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let mcp: Server;
let mcpBase = '';
const logs: string[] = [];
const seen: { path: string; auth: string | undefined; method: string }[] = [];
const called: { tool: string; args: unknown }[] = [];
let p: FakeProvider;
const PASSWORD = 'correct horse battery';
const id = { a: '', b: '', x: '', y: '', agent: '', conn: '' };
const email = (n: string) => `${n}-${run}@x.com`;

const TOOLS = [
  {
    name: 'consultar_estoque',
    title: 'Consultar estoque',
    description: 'Quantidade em estoque.',
    inputSchema: { type: 'object', properties: { produto: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  { name: 'reservar', description: 'Reserva.', inputSchema: { type: 'object' } },
];

beforeAll(async () => {
  mcp = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0] ?? '';
      seen.push({ path, auth: req.headers.authorization, method: req.method ?? '' });
      if (path === '/deny') {
        res.statusCode = 401;
        res.end(`invalid token ${req.headers.authorization ?? ''}`);
        return;
      }
      if (req.method === 'DELETE') {
        res.statusCode = 204;
        res.end();
        return;
      }
      const body = JSON.parse(raw || '{}') as { id?: number; method?: string };
      if (body.id === undefined) {
        res.statusCode = 202;
        res.end();
        return;
      }
      const call = body as { params?: { name: string; arguments: unknown } };
      if (body.method === 'tools/call') {
        called.push({ tool: call.params?.name ?? '', args: call.params?.arguments });
      }
      const result =
        body.method === 'tools/call'
          ? { content: [{ type: 'text', text: '14 unidades' }] }
          : body.method === 'initialize'
            ? {
                protocolVersion: '2025-11-25',
                capabilities: { tools: {} },
                serverInfo: { name: 'f' },
              }
            : { tools: TOOLS };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    });
  });
  await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', r));
  mcpBase = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}`;

  p = await startFakeProvider();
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
        ['Sara', 'Mara', 'Olga', 'Bruno', 'Ana', 'Yuri'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
          isSuperAdmin: name === 'Sara',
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
    const [conn] = await tx
      .insert(schema.aiConnections)
      .values({ agencyId: a.id, name: 'Fake', preset: 'custom', baseUrl: p.url })
      .returning();
    const [ag] = await tx
      .insert(schema.aiAgents)
      .values({
        agencyId: a.id,
        companyId: x.id,
        name: 'Vendas',
        connectionId: conn?.id as string,
        model: 'm',
      })
      .returning();
    Object.assign(id, { a: a.id, b: b.id, x: x.id, y: y.id, agent: ag?.id, conn: conn?.id });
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
          privateHosts: ['litellm', '127.0.0.1'],
        },
        client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher(SECRET, 'ai_settings/v1'),
        mcpCipher: createSecretCipher(SECRET, MCP_CIPHER_INFO),
        mcpDiscover: (t) =>
          discoverTools(
            { ...t, url: `${mcpBase}${new URL(t.url).pathname}`, privateHosts: ['127.0.0.1'] },
            { timeoutMs: 2000 },
          ),
        mcpOpen: (t) =>
          openSession(
            { ...t, url: `${mcpBase}${new URL(t.url).pathname}`, privateHosts: ['127.0.0.1'] },
            { timeoutMs: 2000 },
          ),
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
  await new Promise((r) => mcp.close(r));
  await p.close();
});

beforeEach(async () => {
  // discovery rate keys are per company and per minute: start each test with a fresh window
  const keys = await redis.keys('ai:mcpdiscover:*');
  if (keys.length > 0) await redis.del(...keys);
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.9.5.${name.length}` },
    payload: { email: email(name.toLowerCase()), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function as(name: string) {
  const cookie = await login(name);
  const send = (method: 'POST' | 'PATCH' | 'PUT') => (url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie, ...CSRF }, payload: payload ?? {} });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: send('POST'),
    patch: send('PATCH'),
    put: send('PUT'),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
  };
}

const server = (name: string, url = 'https://mcp.loja.com/ok') => ({
  companyId: id.x,
  name,
  url,
  headers: [{ name: 'Authorization', value: TOKEN }],
});

describe('35-mcp-servers S1: company servers', () => {
  it('stores a server, discovers its tools at once and never shows a header value (2, 5, 6)', async () => {
    const bruno = await as('Bruno');
    const res = await bruno.post('/mcp-servers', server('Estoque'));
    expect(res.statusCode).toBe(201);
    const item = res.json();
    expect(item.status).toBe('ok');
    expect(item.headers).toEqual([{ name: 'Authorization', hint: 'wxyz' }]);
    expect(item.tools.map((t: { name: string }) => t.name)).toEqual([
      'consultar_estoque',
      'reservar',
    ]);
    expect(item.tools[0].readOnly).toBe(true);
    expect(res.body).not.toContain('abc123');
    expect(seen.some((s) => s.auth === TOKEN)).toBe(true);

    const list = await bruno.get(`/mcp-servers?companyId=${id.x}`);
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(1);
    expect(list.body).not.toContain('abc123');

    const [audit, row] = await withSystem(owner.db, async (tx) => [
      await tx
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'mcp_server.create')),
      await tx.select().from(schema.mcpServers).where(eq(schema.mcpServers.id, item.id)),
    ]);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('abc123');
    expect(Buffer.from(row[0]?.headers ?? []).toString('utf8')).not.toContain('abc123');
    expect(logs.join('')).not.toContain('abc123');
  });

  it('refuses bad and private URLs and duplicate names (2, 3)', async () => {
    const bruno = await as('Bruno');
    const code = async (body: unknown) => {
      const r = await bruno.post('/mcp-servers', body);
      return `${r.statusCode} ${r.json().error ?? r.json().code ?? ''}`;
    };
    expect(await code(server('A', 'http://mcp.loja.com/mcp'))).toMatch(/^400 invalid_url/);
    expect(await code(server('A', 'https://10.0.0.5/mcp'))).toMatch(/^400 blocked_url/);
    expect(await code(server('A', 'https://litellm/mcp'))).toMatch(/^400 blocked_url/);
    expect(await code(server('estoque'))).toMatch(/^409 name_taken/);
    const ok = await bruno.post(
      '/mcp-servers',
      server('Porta', 'https://mcp.loja.com:8443/ok?x=1'),
    );
    expect(ok.statusCode).toBe(201);
  });

  it('keeps servers inside the company and away from attendants (1, 7)', async () => {
    const bruno = await as('Bruno');
    const list = await bruno.get(`/mcp-servers?companyId=${id.x}`);
    const sid = list.json().items[0].id as string;
    expect((await (await as('Ana')).get(`/mcp-servers?companyId=${id.x}`)).statusCode).toBe(403);
    for (const who of ['Yuri', 'Olga']) {
      const u = await as(who);
      expect((await u.get(`/mcp-servers/${sid}`)).statusCode).toBe(404);
      expect((await u.patch(`/mcp-servers/${sid}`, { name: 'x' })).statusCode).toBe(404);
      expect((await u.post(`/mcp-servers/${sid}/discover`)).statusCode).toBe(404);
      expect((await u.del(`/mcp-servers/${sid}`)).statusCode).toBe(404);
    }
    expect((await (await as('Mara')).get(`/mcp-servers/${sid}`)).statusCode).toBe(200);
  });

  it('a failed discovery keeps the tools and stores a code with no header value (6, 8)', async () => {
    const bruno = await as('Bruno');
    const created = (await bruno.post('/mcp-servers', server('Negado'))).json();
    expect(created.tools).toHaveLength(2);
    const res = await bruno.patch(`/mcp-servers/${created.id}`, {
      url: 'https://mcp.loja.com/deny',
      headers: [{ name: 'Authorization' }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('mcp_unauthorized');
    expect(res.json().tools).toHaveLength(2);
    expect(res.json().headersDropped).toEqual([]);
    expect(res.body).not.toContain('abc123');
  });

  it('drops header values when the origin changes, unless sent again (10, 10a)', async () => {
    const bruno = await as('Bruno');
    const created = (await bruno.post('/mcp-servers', server('Origem'))).json();
    seen.length = 0;
    const res = await bruno.patch(`/mcp-servers/${created.id}`, {
      url: 'https://outro.com/ok',
      headers: [{ name: 'Authorization' }],
    });
    expect(res.json().headersDropped).toEqual(['Authorization']);
    expect(res.json().headers).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.auth === undefined)).toBe(true);
  });

  it('limits discovery to 10 per minute per company (Surface)', () =>
    inOneMinute(async () => {
      const bruno = await as('Bruno');
      const sid = (await bruno.get(`/mcp-servers?companyId=${id.x}`)).json().items[0].id as string;
      for (let i = 0; i < 10; i++) {
        expect((await bruno.post(`/mcp-servers/${sid}/discover`)).statusCode).toBe(200);
      }
      const r = await bruno.post(`/mcp-servers/${sid}/discover`);
      expect(r.statusCode).toBe(429);
      expect(r.body).toContain('discover_rate_limited');
    }));

  it('deletes a server (10)', async () => {
    const bruno = await as('Bruno');
    const created = (await bruno.post('/mcp-servers', server('Apagar'))).json();
    expect((await bruno.del(`/mcp-servers/${created.id}`)).statusCode).toBe(204);
    expect((await bruno.get(`/mcp-servers/${created.id}`)).statusCode).toBe(404);
  });
});

describe('35-mcp-servers S3: global servers and hidden items', () => {
  let gid = '';

  it('only the super-admin manages global servers; private hosts allowed (23, 24, 24a)', async () => {
    const body = {
      name: 'Catálogo',
      url: `http://127.0.0.1/ok`,
      headers: [{ name: 'X-Key', value: 'globalsecret99' }],
      dailyPerCompany: 50,
    };
    expect((await (await as('Bruno')).post('/admin/ai/mcp', body)).statusCode).toBe(403);
    expect((await (await as('Mara')).get('/admin/ai/mcp')).statusCode).toBe(403);
    const sara = await as('Sara');
    const res = await sara.post('/admin/ai/mcp', body);
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe('ok');
    expect(res.json().dailyPerCompany).toBe(50);
    expect(res.body).not.toContain('globalsecret99');
    gid = res.json().id;
    expect((await sara.post(`/admin/ai/mcp/${gid}/discover`)).statusCode).toBe(200);
    const list = await sara.get('/admin/ai/mcp');
    expect(list.json().items[0].url).toBe('http://127.0.0.1/ok');
  });

  it('company admins see a global server without URL or headers (26)', async () => {
    const res = await (await as('Bruno')).get(`/mcp-servers?companyId=${id.x}`);
    const g = res.json().globals.find((s: { id: string }) => s.id === gid);
    expect(g.tools).toHaveLength(2);
    expect(g.url).toBeUndefined();
    expect(g.headers).toBeUndefined();
    expect(res.body).not.toContain('127.0.0.1');
  });

  it('a master hides a global server for the agency; others get 403 (25, 28)', async () => {
    expect((await (await as('Bruno')).get('/agency-ai-hidden')).statusCode).toBe(403);
    expect((await (await as('Bruno')).get('/agency-ai-hidden/tools')).statusCode).toBe(403);
    const tools = (await (await as('Mara')).get('/agency-ai-hidden/tools')).json();
    expect(tools.find((t: { id: string }) => t.id === 'calculator')).toMatchObject({
      label: 'Calculadora',
      hidden: false,
    });
    const mara = await as('Mara');
    const bad = await mara.put('/agency-ai-hidden', { mcp: ['nope'], skills: [], tools: [] });
    expect(bad.statusCode).toBe(400);
    const res = await mara.put('/agency-ai-hidden', { mcp: [gid], skills: [], tools: [] });
    expect(res.statusCode).toBe(200);
    expect(res.json().mcp).toEqual([gid]);
    const bruno = (await (await as('Bruno')).get(`/mcp-servers?companyId=${id.x}`)).json();
    expect(bruno.globals.find((s: { id: string }) => s.id === gid)).toBeUndefined();
    const master = (await mara.get(`/mcp-servers?companyId=${id.x}`)).json();
    expect(master.globals.find((s: { id: string }) => s.id === gid).hidden).toBe(true);
    expect((await (await as('Olga')).get('/agency-ai-hidden')).json().mcp).toEqual([]);
  });

  it('a tool hidden by either name stays hidden, by its old id at rest (95: 2, 3, 5)', async () => {
    const mara = await as('Mara');
    const hide = (tools: string[]) => mara.put('/agency-ai-hidden', { mcp: [], skills: [], tools });
    const offered = async () =>
      (await (await as('Bruno')).get(`/ai-tools?companyId=${id.x}`))
        .json()
        .some((t: { id: string; available: boolean }) => t.id === 'calculator' && t.available);
    expect(await offered()).toBe(true);
    for (const tools of [['calculadora'], ['calculator'], ['calculadora', 'calculator']]) {
      expect((await hide(tools)).json().tools).toEqual(['calculator']);
      expect(await offered()).toBe(false);
      const rows = await owner.db.execute(
        sql`select ref from agency_ai_hidden where kind = 'tool'`,
      );
      expect(rows.map((r) => r.ref)).toEqual(['calculadora']);
    }
    await hide([]);
    expect(await offered()).toBe(true);
  });

  it('deletes a global server (23)', async () => {
    const sara = await as('Sara');
    expect((await sara.del(`/admin/ai/mcp/${gid}`)).statusCode).toBe(204);
    expect((await (await as('Mara')).get('/agency-ai-hidden')).json().mcp).toEqual([]);
  });
});

describe('35-mcp-servers S2: agents tick MCP tools', () => {
  let sid = '';
  const toolCall = (name: string, args: Record<string, unknown>) => ({
    json: {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'c0', type: 'function', function: { name, arguments: JSON.stringify(args) } },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    },
  });
  const text = (content: string) => ({
    json: {
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
  });
  const nameOf = (tool: string) => `mcp_${sid.replace(/-/g, '').slice(0, 6)}_${tool}`;

  beforeAll(async () => {
    const bruno = await as('Bruno');
    sid = (await bruno.post('/mcp-servers', server('Agente'))).json().id;
  });

  it('saves the ticks, shows them with labels, refuses unknown tools and over 30 (12)', async () => {
    const bruno = await as('Bruno');
    const ok = await bruno.patch(`/ai-agents/${id.agent}`, {
      mcpTools: [
        { serverId: sid, global: false, tool: 'consultar_estoque' },
        { serverId: sid, global: false, tool: 'reservar' },
      ],
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().mcpTools).toMatchObject([
      { tool: 'consultar_estoque', label: 'MCP Agente: Consultar estoque', available: true },
      { tool: 'reservar', available: true },
    ]);
    const bad = await bruno.patch(`/ai-agents/${id.agent}`, {
      mcpTools: [{ serverId: sid, global: false, tool: 'nao_existe' }],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('invalid_mcp_tools');
    const many = Array.from({ length: 31 }, (_, i) => ({
      serverId: sid,
      global: false,
      tool: `t${i}`,
    }));
    expect((await bruno.patch(`/ai-agents/${id.agent}`, { mcpTools: many })).statusCode).toBe(400);
    const dup = await bruno.post(`/ai-agents/${id.agent}/duplicate`);
    expect(dup.statusCode).toBeLessThan(300);
    const copy = await bruno.get(`/ai-agents/${dup.json().id}`);
    expect(copy.json().mcpTools).toHaveLength(2);
  });

  it('"Testar" runs a read-only tool for real and simulates a write (20)', async () => {
    const bruno = await as('Bruno');
    const agent = {
      connectionId: id.conn,
      model: 'm',
      instructions: '',
      temperature: null,
      maxTokens: 500,
      tools: [],
      skillIds: [],
      mcpTools: [
        { serverId: sid, global: false, tool: 'consultar_estoque' },
        { serverId: sid, global: false, tool: 'reservar' },
      ],
    };
    for (const [tool, expected, simulated] of [
      ['consultar_estoque', '14 unidades', false],
      [
        'reservar',
        'teste: nada foi executado (numa conversa real: chamaria reservar no servidor Agente)',
        true,
      ],
    ] as const) {
      called.length = 0;
      let n = 0;
      p.on('/chat/completions', () =>
        ++n === 1 ? toolCall(nameOf(tool), { produto: 'X2' }) : text('Pronto.'),
      );
      const res = await bruno.post('/ai-agents/test', {
        companyId: id.x,
        agent,
        messages: [{ role: 'user', content: 'tem X2?' }],
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().tools[0]).toMatchObject({ simulated, result: expected });
      expect(res.json().tools[0].label).toContain('MCP Agente:');
      expect(called).toHaveLength(simulated ? 0 : 1);
    }
  });
});
