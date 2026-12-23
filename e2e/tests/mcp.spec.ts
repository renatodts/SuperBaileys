import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import {
  E2E_MASTER_EMAIL,
  E2E_PASSWORD,
  E2E_SUPER_EMAIL,
  seeded,
  toastSaying,
} from '../fixtures.js';

// 35-mcp-servers in the browser (criterion 31): a global MCP server added and discovered in
// Platform › AI, a company server with a blocked address refused on Bots › MCPs, a global tool ticked
// on an agent and simulated in "Test", at 1280x800 and 390x844. A fake MCP server answers on
// 127.0.0.1 (allowed for global servers through AI_PRIVATE_HOSTS) and a fake provider calls it.

const CSRF = { 'x-sb-csrf': '1' };
let mcp: http.Server;
let mcpUrl = '';
let provider: http.Server;
let providerUrl = '';
let toolName = '';

const TOOLS = [
  {
    name: 'consultar_estoque',
    title: 'Consultar estoque',
    description: 'Quantidade em estoque de um produto.',
    inputSchema: { type: 'object', properties: { produto: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
];

function json(res: http.ServerResponse, body: unknown) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

test.beforeAll(async () => {
  mcp = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      if (req.method === 'DELETE' || !raw) {
        res.writeHead(204);
        res.end();
        return;
      }
      const body = JSON.parse(raw) as { id?: number; method?: string };
      if (body.id === undefined) {
        res.writeHead(202);
        res.end();
        return;
      }
      const result =
        body.method === 'initialize'
          ? {
              protocolVersion: '2025-11-25',
              capabilities: { tools: {} },
              serverInfo: { name: 'e2e' },
            }
          : body.method === 'tools/list'
            ? { tools: TOOLS }
            : { content: [{ type: 'text', text: '14 unidades' }] };
      json(res, { jsonrpc: '2.0', id: body.id, result });
    });
  });
  await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', r));
  mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;

  provider = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      const sent = raw ? (JSON.parse(raw) as { messages?: { role: string }[] }) : {};
      const hasResult = (sent.messages ?? []).some((m) => m.role === 'tool');
      const message = hasResult
        ? { role: 'assistant', content: 'Temos 14 unidades.' }
        : {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'c1',
                type: 'function',
                function: { name: toolName, arguments: '{"produto":"X2"}' },
              },
            ],
          };
      json(res, {
        choices: [{ index: 0, message, finish_reason: hasResult ? 'stop' : 'tool_calls' }],
        usage: { prompt_tokens: 10, completion_tokens: 3 },
      });
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
});

test.afterAll(async () => {
  for (const s of [mcp, provider]) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

test('an agent ticks a global MCP tool and "Test" simulates it (12, 20, 31)', async ({
  page,
}, info) => {
  const tag = info.project.name;
  const { companyId } = seeded();
  await login(page, E2E_SUPER_EMAIL);
  const created = await page.request.post('/api/admin/ai/mcp', {
    headers: CSRF,
    data: { name: `Estoque global ${tag}`, url: mcpUrl, headers: [] },
  });
  expect(created.status()).toBe(201);
  const g = (await created.json()) as { id: string; status: string };
  expect(g.status).toBe('ok');
  toolName = `mcp_g${g.id.replace(/-/g, '').slice(0, 6)}_consultar_estoque`;
  try {
    await page.context().clearCookies();
    await login(page, E2E_MASTER_EMAIL);
    const conn = await page.request.post('/api/ai-connections', {
      headers: CSRF,
      data: { name: `MCP ${tag}`, preset: 'custom', baseUrl: providerUrl, apiKey: 'sk-e2e-mcp' },
    });
    expect(conn.status()).toBe(201);
    const agent = await page.request.post('/api/ai-agents', {
      headers: CSRF,
      data: { companyId, name: `Estoquista ${tag}` },
    });
    const { id } = (await agent.json()) as { id: string };
    await page.request.patch(`/api/ai-agents/${id}`, {
      headers: CSRF,
      data: { connectionId: ((await conn.json()) as { id: string }).id, model: 'modelo-a' },
    });

    await page.goto(`/bots/ai/${id}`);
    await page.getByRole('button', { name: 'Ferramentas', exact: true }).click();
    const section = page.getByRole('region', { name: 'Ferramentas externas' });
    await expect(section).toContainText('O servidor MCP recebe o que o agente enviar');
    // the global ones are a list to read, until "Edit" (96-global-tool-defaults criterion 9)
    await expect(section.locator('.global-list')).toContainText('Disponível');
    await section.getByRole('button', { name: 'Editar Servidores MCP globais' }).click();
    await section.getByRole('switch', { name: /^Consultar estoque/ }).check();
    await section.getByRole('button', { name: 'Concluir Servidores MCP globais' }).click();
    await expect(section.locator('.global-list')).toContainText('1 ferramenta em uso');
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(toastSaying(page, 'Salvo.')).toBeVisible();

    const tester = page.getByRole('complementary', { name: 'Testar' });
    await tester.getByLabel('Mensagem do cliente').fill('tem X2?');
    await tester.getByRole('button', { name: 'Enviar' }).click();
    await expect(tester.locator('.tline.tool')).toContainText(`MCP Estoque global ${tag}`);
    await expect(tester.locator('.tline.tool')).toContainText('nada foi executado');
    await expect(tester.locator('.tline.bot')).toContainText('Temos 14 unidades.');
    await noSideScroll(page);
  } finally {
    await page.context().clearCookies();
    await login(page, E2E_SUPER_EMAIL);
    await page.request.delete(`/api/admin/ai/mcp/${g.id}`, { headers: CSRF });
  }
});
