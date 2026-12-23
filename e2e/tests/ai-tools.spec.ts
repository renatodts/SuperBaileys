import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, seeded, toastSaying } from '../fixtures.js';

// 18-ai-tools in the browser (criterion 35): ticking a tool and seeing its line in "Test",
// Bots › Skills, and the super-admin's Platform › AI, at 1280x800 and 390x844. The fake provider
// answers a calculator call first, then text once it has the tool's result.

const CSRF = { 'x-sb-csrf': '1' };
let server: http.Server;
let base = '';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const sent = body ? (JSON.parse(body) as { messages?: { role: string }[] }) : {};
      const hasResult = (sent.messages ?? []).some((m) => m.role === 'tool');
      const message = hasResult
        ? { role: 'assistant', content: 'Dá R$ 104,70.' }
        : {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'c1',
                type: 'function',
                function: { name: 'calculator', arguments: '{"expression":"3*34,90"}' },
              },
            ],
          };
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message, finish_reason: hasResult ? 'stop' : 'tool_calls' }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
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

test('a tool follows the global default until it is forced, and "Test" uses it (2, 12, 35; 96: 7)', async ({
  page,
}, info) => {
  const tag = info.project.name;
  const { companyId } = seeded();
  await login(page, E2E_MASTER_EMAIL);
  const conn = await page.request.post('/api/ai-connections', {
    headers: CSRF,
    data: { name: `Ferramentas ${tag}`, preset: 'custom', baseUrl: base, apiKey: 'sk-e2e-tools' },
  });
  expect(conn.status()).toBe(201);
  const agent = await page.request.post('/api/ai-agents', {
    headers: CSRF,
    data: { companyId, name: `Calculista ${tag}` },
  });
  expect(agent.status()).toBe(201);
  const { id } = (await agent.json()) as { id: string };
  const patched = await page.request.patch(`/api/ai-agents/${id}`, {
    headers: CSRF,
    data: { connectionId: ((await conn.json()) as { id: string }).id, model: 'modelo-a' },
  });
  expect(patched.status()).toBe(200);

  await page.goto(`/bots/ai/${id}`);
  await page.getByRole('button', { name: 'Ferramentas', exact: true }).click();
  const tools = page.getByRole('region', { name: 'Ferramentas', exact: true });
  await expect(tools.getByText('Ferramentas padrão')).toBeVisible();
  await expect(tools.getByText('Busca na web', { exact: true })).toBeVisible();
  await expect(tools).toContainText('precisa configurar o provedor de busca');
  // it follows the global default: only a state to read, and a way to change it
  const calculator = tools.getByRole('switch', { name: /^Calculadora/ });
  const line = tools.locator('.tool-line').filter({ hasText: 'Calculadora' });
  await expect(line).toContainText('Habilitado');
  await expect(line).toContainText('Usando o padrão global');
  await expect(calculator).toHaveCount(0);
  await tools.getByRole('button', { name: 'Editar Calculadora' }).click();
  await expect(calculator).toBeChecked();
  await expect(calculator).toBeFocused();
  await tools.getByRole('button', { name: 'Editar Nota interna' }).click();
  await tools.getByRole('switch', { name: /^Nota interna/ }).check();
  await tools.getByRole('button', { name: 'Usar padrão: Calculadora' }).click();
  await expect(calculator).toHaveCount(0);
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  const saved = await page.request.get(`/api/ai-agents/${id}`);
  expect(await saved.json()).toMatchObject({ tools: ['internal_note'], toolsOff: [] });

  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByLabel('Mensagem do cliente').fill('quanto dá 3 velas de 34,90?');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester.locator('.tline.tool')).toContainText('Calculadora: 104.7');
  await expect(tester.locator('.tline.bot')).toContainText('Dá R$ 104,70.');
  await noSideScroll(page);
});
