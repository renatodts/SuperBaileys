import { randomUUID } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AiError } from '../src/errors.js';
import { normalizeMcpUrl } from '../src/guard.js';
import {
  callResultText,
  callTool,
  discoverTools,
  McpError,
  type McpTarget,
  openSession,
  readTool,
  sseMessages,
} from '../src/mcp.js';

// 35-mcp-servers S1: the hand-written client against the official SDK server (PO proxy
// condition 1: JSON and SSE modes, stateful and stateless) and against fake servers for what the
// SDK server does not do (paging, redirects, errors, size).

type Mode = { json: boolean; stateful: boolean };
const calls: { tool: string; args: unknown; headers: Record<string, unknown> }[] = [];

function sdkServer(): McpServer {
  const s = new McpServer({ name: 'estoque', version: '1.0.0' });
  s.registerTool(
    'consultar_estoque',
    {
      title: 'Consultar estoque',
      description: 'Quantidade em estoque de um produto.',
      inputSchema: z.object({ produto: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ produto }, ctx) => {
      calls.push({ tool: 'consultar_estoque', args: { produto }, headers: {} });
      void ctx;
      return { content: [{ type: 'text', text: `${produto}: 14 unidades` }] };
    },
  );
  s.registerTool(
    'reservar',
    {
      description: 'Reserva um produto.',
      inputSchema: z.object({ produto: z.string(), qtd: z.number() }),
    },
    async (args) => {
      calls.push({ tool: 'reservar', args, headers: {} });
      return { content: [{ type: 'text', text: 'reservado' }], isError: false };
    },
  );
  s.registerTool('quebrado', { description: 'Sempre falha.' }, async () => ({
    content: [{ type: 'text', text: 'sem conexão com o ERP' }],
    isError: true,
  }));
  return s;
}

/** An http server in front of the SDK transport, one mode per path prefix. */
const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
const seenHeaders: Record<string, unknown>[] = [];
let sdk: Server;
let sdkBase = '';

async function handle(req: IncomingMessage, res: ServerResponse, mode: Mode) {
  seenHeaders.push({ ...req.headers });
  if (!mode.stateful) {
    const t = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: mode.json,
    });
    await sdkServer().connect(t);
    await t.handleRequest(req, res);
    return;
  }
  const sid = req.headers['mcp-session-id'];
  let t = typeof sid === 'string' ? sessions.get(sid) : undefined;
  if (!t) {
    if (typeof sid === 'string') {
      res.statusCode = 404;
      res.end();
      return;
    }
    const created = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: mode.json,
      onsessioninitialized: (id: string) => {
        sessions.set(id, created);
      },
    });
    t = created;
    await sdkServer().connect(t);
  }
  await t.handleRequest(req, res);
}

const modes: Record<string, Mode> = {
  '/json-stateful': { json: true, stateful: true },
  '/sse-stateful': { json: false, stateful: true },
  '/json-stateless': { json: true, stateful: false },
  '/sse-stateless': { json: false, stateful: false },
};

// fake servers for what the SDK server does not do
type Fake = (req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>) => void;
const fakes = new Map<string, Fake>();

beforeAll(async () => {
  sdk = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    const mode = modes[path];
    if (mode) {
      void handle(req, res, mode);
      return;
    }
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      seenHeaders.push({ ...req.headers });
      const fake = fakes.get(path);
      if (!fake) {
        res.statusCode = 404;
        res.end();
        return;
      }
      let body: Record<string, unknown> = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        // DELETE has no body
      }
      fake(req, res, body);
    });
  });
  await new Promise<void>((r) => sdk.listen(0, '127.0.0.1', r));
  sdkBase = `http://127.0.0.1:${(sdk.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const t of sessions.values()) await t.close().catch(() => undefined);
  await new Promise<void>((r) => sdk.close(() => r()));
});

beforeEach(() => {
  calls.length = 0;
  seenHeaders.length = 0;
});

const target = (path: string, headers: McpTarget['headers'] = []): McpTarget => ({
  url: `${sdkBase}${path}`,
  headers,
  privateHosts: ['127.0.0.1'],
});

describe('official SDK server (criterion 5, PO condition 1)', () => {
  for (const path of Object.keys(modes)) {
    it(`discovers and calls tools in ${path}`, async () => {
      const tools = await discoverTools(target(path, [{ name: 'X-Api-Key', value: 'k-123456' }]));
      expect(tools.map((t) => t.name).sort()).toEqual([
        'consultar_estoque',
        'quebrado',
        'reservar',
      ]);
      const stock = tools.find((t) => t.name === 'consultar_estoque');
      expect(stock).toMatchObject({ title: 'Consultar estoque', readOnly: true });
      expect(stock?.inputSchema).toMatchObject({ type: 'object', properties: { produto: {} } });
      expect(tools.find((t) => t.name === 'reservar')?.readOnly).toBe(false);
      // the custom header reached every request
      expect(seenHeaders.every((h) => h['x-api-key'] === 'k-123456')).toBe(true);

      const session = await openSession(target(path));
      const r = await callTool(session, 'consultar_estoque', { produto: 'X2' });
      expect(r).toEqual({ text: 'X2: 14 unidades', isError: false });
      const bad = await callTool(session, 'quebrado', {});
      expect(bad).toEqual({ text: 'sem conexão com o ERP', isError: true });
      await session.close();
      expect(calls.map((c) => c.tool)).toEqual(['consultar_estoque']);
    });
  }

  it('sends the session id and the protocol version after initialize (stateful)', async () => {
    const session = await openSession(target('/json-stateful'));
    await session.request('tools/list');
    const [init, ...rest] = seenHeaders;
    expect(init?.['mcp-session-id']).toBeUndefined();
    expect(rest.length).toBeGreaterThanOrEqual(2);
    for (const h of rest) {
      expect(typeof h['mcp-session-id']).toBe('string');
      expect(h['mcp-protocol-version']).toBe('2025-11-25');
      expect(String(h.accept)).toContain('text/event-stream');
    }
    await session.close();
  });

  it('opens a new session once when the server answers 404 to the session id', async () => {
    const session = await openSession(target('/json-stateful'));
    sessions.clear(); // the server forgot every session
    const r = await callTool(session, 'consultar_estoque', { produto: 'Y' });
    expect(r.text).toBe('Y: 14 unidades');
    await session.close();
  });

  it('answers a JSON-RPC error for an unknown tool as mcp_rpc or isError', async () => {
    const session = await openSession(target('/json-stateless'));
    const out = await callTool(session, 'nao_existe', {}).catch((e: unknown) => e);
    if (out instanceof McpError) expect(out.code).toBe('mcp_rpc');
    else expect((out as { isError: boolean }).isError).toBe(true);
  });
});

describe('fake servers (criteria 4, 5, 6, 8)', () => {
  const rpc = (
    res: ServerResponse,
    id: unknown,
    result: unknown,
    headers: Record<string, string> = {},
  ) => {
    res.writeHead(200, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  };
  const initOk = (res: ServerResponse, body: Record<string, unknown>, version = '2025-06-18') =>
    rpc(res, body.id, {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: 'f' },
    });

  it('pages tools/list by nextCursor and keeps at most 100 tools', async () => {
    fakes.set('/paged', (_req, res, body) => {
      if (body.method === 'initialize') return initOk(res, body);
      if (body.method === 'notifications/initialized') {
        res.statusCode = 202;
        return res.end();
      }
      const page = Number((body.params as { cursor?: string } | undefined)?.cursor ?? 0);
      const tools = Array.from({ length: 40 }, (_, i) => ({
        name: `t${page * 40 + i}`,
        inputSchema: { type: 'object' },
      }));
      rpc(res, body.id, { tools, nextCursor: page < 9 ? String(page + 1) : undefined });
    });
    const tools = await discoverTools(target('/paged'));
    expect(tools).toHaveLength(100);
    expect(tools[99]?.name).toBe('t99');
  });

  it('reads an SSE answer with a notification before the response', async () => {
    fakes.set('/sse', (_req, res, body) => {
      if (body.method === 'notifications/initialized') {
        res.statusCode = 202;
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const result =
        body.method === 'initialize'
          ? { protocolVersion: '2025-03-26', capabilities: {} }
          : { tools: [{ name: 'a', inputSchema: { type: 'object' } }] };
      res.write(': keep-alive\n\nid: 1\ndata:\n\n');
      res.write(
        `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`,
      );
      res.end(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result })}\n\n`,
      );
    });
    expect((await discoverTools(target('/sse'))).map((t) => t.name)).toEqual(['a']);
  });

  it('refuses a protocol version it does not speak (mcp_version)', async () => {
    fakes.set('/v2026', (_req, res, body) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          error: { code: -32022, message: 'unsupported' },
        }),
      );
    });
    fakes.set('/vold', (_req, res, body) => initOk(res, body, '2024-11-05'));
    await expect(discoverTools(target('/v2026'))).rejects.toMatchObject({
      code: 'mcp_http',
      status: 400,
    });
    await expect(discoverTools(target('/vold'))).rejects.toMatchObject({ code: 'mcp_version' });
  });

  it('maps statuses and never follows a redirect (criteria 4, 8)', async () => {
    fakes.set('/401', (_req, res) => {
      res.writeHead(401);
      res.end('invalid token Bearer s3cr3t-value-xyz');
    });
    fakes.set('/500', (_req, res) => {
      res.writeHead(500);
      res.end('boom');
    });
    let redirected = false;
    fakes.set('/302', (_req, res) => {
      res.writeHead(302, { location: `${sdkBase}/elsewhere` });
      res.end();
    });
    fakes.set('/elsewhere', (_req, res) => {
      redirected = true;
      res.end();
    });
    const e401 = await discoverTools(
      target('/401', [{ name: 'Authorization', value: 'Bearer s3cr3t-value-xyz' }]),
    ).catch((e: McpError) => e);
    expect(e401).toBeInstanceOf(McpError);
    expect((e401 as McpError).code).toBe('mcp_unauthorized');
    // the header value never survives in the server's message (criterion 6, PO condition 4)
    expect((e401 as McpError).serverMessage ?? '').not.toContain('s3cr3t-value-xyz');
    const e500 = await discoverTools(target('/500')).catch((e: McpError) => e);
    expect((e500 as McpError).statusCode).toBe('mcp_http_500');
    await expect(discoverTools(target('/302'))).rejects.toMatchObject({ code: 'mcp_redirect' });
    expect(redirected).toBe(false);
  });

  it('refuses a body over 1 MB and a body that is not JSON-RPC', async () => {
    fakes.set('/big', (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('x'.repeat(1024 * 1024 + 10));
    });
    fakes.set('/html', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html></html>');
    });
    await expect(discoverTools(target('/big'))).rejects.toMatchObject({ code: 'mcp_too_large' });
    await expect(discoverTools(target('/html'))).rejects.toMatchObject({
      code: 'mcp_bad_response',
    });
  });

  it('times out a server that never answers', async () => {
    fakes.set('/slow', () => undefined);
    await expect(discoverTools(target('/slow'), { timeoutMs: 200 })).rejects.toMatchObject({
      code: 'mcp_timeout',
    });
  });

  it('redacts header values from a JSON-RPC error message', async () => {
    fakes.set('/rpcerr', (_req, res, body) => {
      if (body.method === 'initialize') return initOk(res, body);
      if (body.method === 'notifications/initialized') {
        res.statusCode = 202;
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          error: { code: -1, message: 'bad key abcd-9999' },
        }),
      );
    });
    const s = await openSession(target('/rpcerr', [{ name: 'X-Key', value: 'abcd-9999' }]));
    const e = await callTool(s, 'x', {}).catch((x: McpError) => x);
    expect((e as McpError).code).toBe('mcp_rpc');
    expect((e as McpError).serverMessage).not.toContain('abcd-9999');
  });
});

describe('the guard (criteria 3, 4, PO condition 3)', () => {
  const stub =
    (address: string) =>
    (_h: string, _o: unknown, cb: (e: Error | null, a: LookupAddress[]) => void) =>
      cb(null, [{ address, family: 4 }]);

  it('refuses at connect time a public name that resolves inside, with no request sent', async () => {
    for (const address of ['127.0.0.1', '10.1.2.3']) {
      seenHeaders.length = 0;
      const e = await discoverTools(
        { url: 'https://mcp.loja.example/mcp', headers: [], privateHosts: [] },
        { resolve: stub(address) as never },
      ).catch((x: McpError) => x);
      expect((e as McpError).code).toBe('blocked_url');
      expect(seenHeaders).toHaveLength(0);
    }
  });

  it('refuses http and IP literals for a workspace server', async () => {
    await expect(
      discoverTools({ url: `${sdkBase}/json-stateless`, headers: [], privateHosts: [] }),
    ).rejects.toMatchObject({ code: 'blocked_url' });
  });

  it('normalizeMcpUrl: workspace and global rules', () => {
    const workspace = { privateHosts: [], refuseHosts: ['litellm'] };
    const global = { privateHosts: ['litellm'] };
    const code = (raw: string, o: Parameters<typeof normalizeMcpUrl>[1]) => {
      try {
        normalizeMcpUrl(raw, o);
        return 'ok';
      } catch (e) {
        return (e as AiError).code;
      }
    };
    expect(code('http://mcp.loja.com/mcp', workspace)).toBe('invalid_url');
    expect(code('https://10.0.0.5/mcp', workspace)).toBe('blocked_url');
    expect(code('https://litellm/mcp', workspace)).toBe('blocked_url');
    expect(code('https://localhost/mcp', workspace)).toBe('blocked_url');
    expect(code('https://u:p@mcp.loja.com/mcp', workspace)).toBe('invalid_url');
    expect(code('https://mcp.loja.com/mcp#x', workspace)).toBe('invalid_url');
    expect(code(`https://mcp.loja.com/${'a'.repeat(500)}`, workspace)).toBe('invalid_url');
    expect(code('https://mcp.loja.com:8443/mcp?x=1', workspace)).toBe('ok');
    expect(code('https://litellm/mcp', global)).toBe('ok');
    expect(code('http://litellm:4000/mcp', global)).toBe('ok');
    expect(code('http://mcp.loja.com/mcp', global)).toBe('invalid_url');
  });
});

describe('pure helpers', () => {
  it('sseMessages reads data fields and skips comments', () => {
    expect(sseMessages(': ping\n\ndata: {"a":1}\n\ndata: {"b":\ndata: 2}\n\n')).toEqual([
      { a: 1 },
      { b: 2 },
    ]);
  });

  it('readTool keeps a usable object schema and marks others', () => {
    expect(readTool({ name: 'a', inputSchema: { type: 'string' } })?.unusable).toBe('schema');
    expect(readTool({ name: 'a' })?.unusable).toBe('schema');
    const big = { type: 'object', properties: { x: { description: 'y'.repeat(17000) } } };
    expect(readTool({ name: 'a', inputSchema: big })?.unusable).toBe('schema');
    expect(readTool({ name: '' })).toBeNull();
    expect(
      readTool({ name: 'a', description: 'd'.repeat(2000), inputSchema: { type: 'object' } })
        ?.description.length,
    ).toBeLessThanOrEqual(1000);
  });

  it('callResultText joins text and marks other content (criterion 15)', () => {
    expect(
      callResultText({
        content: [
          { type: 'text', text: 'um' },
          { type: 'image', data: 'x', mimeType: 'image/png' },
          { type: 'resource', resource: { uri: 'a', text: 'doc' } },
          { type: 'resource', resource: { uri: 'b', blob: 'x' } },
        ],
      }).text,
    ).toBe('um\n\n[imagem]\n\ndoc\n\n[arquivo]');
    expect(callResultText({ content: [], structuredContent: { n: 1 } }).text).toBe('{"n":1}');
    expect(callResultText({ content: [{ type: 'text', text: 'x' }], isError: true }).isError).toBe(
      true,
    );
  });
});

describe('review fix 1: tool results never carry a header value', () => {
  it('redacts the whole value and the token of a "Bearer" value', async () => {
    const { redactValues } = await import('../src/mcp.js');
    expect(
      redactValues('invalid token Bearer abc123secret\nretry with abc123secret', [
        'Bearer abc123secret',
      ]),
    ).toBe('invalid token ***\nretry with ***');
    expect(redactValues('ok', ['abc'])).toBe('ok');
  });

  it('callTool redacts an error result echoing the header', async () => {
    fakes.set('/echo', (req, res, body) => {
      const id = body.id as number | undefined;
      if (id === undefined) {
        res.statusCode = 202;
        res.end();
        return;
      }
      const result =
        body.method === 'initialize'
          ? { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'e' } }
          : {
              isError: true,
              content: [{ type: 'text', text: `invalid token ${req.headers.authorization}` }],
            };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
    const session = await openSession({
      url: `${sdkBase}/echo`,
      headers: [{ name: 'Authorization', value: 'Bearer echo-secret-123' }],
      privateHosts: ['127.0.0.1'],
    });
    const r = await callTool(session, 'x', {});
    expect(r).toEqual({ text: 'invalid token ***', isError: true });
    await session.close();
  });
});
