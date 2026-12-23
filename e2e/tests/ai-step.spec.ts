import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, moreOption, seeded } from '../fixtures.js';

// 16-ai-step in the browser: an "AI chat" step in the flow editor (criteria 1, 2, 36, 40) and
// "Test" with the AI answering, then calling a route (criteria 33, 34), against a fake
// OpenAI-compatible provider on 127.0.0.1. Runs at 1280x800 and 390x844.

const CSRF = { 'x-sb-csrf': '1' };
const KEY = 'sk-e2e-0000000000005678';

let server: http.Server;
let base = '';
const seenTools: string[][] = [];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      res.writeHead(200, { 'content-type': 'application/json' });
      if ((req.url ?? '').endsWith('/models')) {
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'modelo-a' }] }));
        return;
      }
      const body = JSON.parse(raw || '{}') as { tools?: { function: { name: string } }[] };
      seenTools.push((body.tools ?? []).map((t) => t.function.name));
      const decided = raw.includes('vermelho');
      const message = decided
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'route_pedido', arguments: '{"produto":"vermelho"}' },
              },
            ],
          }
        : { role: 'assistant', content: 'Olá! Qual cor você prefere?' };
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message, finish_reason: decided ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 6 },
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

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_MASTER_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function post<T>(page: Page, path: string, data: unknown, method = 'POST'): Promise<T> {
  const res = await page.request.fetch(`/api${path}`, { method, headers: CSRF, data });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

test('an "AI chat" step answers in "Test" and calls a route', async ({ page }, info) => {
  const tag = info.project.name;
  const { companyId } = seeded();
  await login(page);

  // set-up through the api: the connection and the AI agent are 13-ai-agents' screens
  const conn = await post<{ id: string }>(page, '/ai-connections', {
    name: `Fake rotas ${tag}`,
    preset: 'custom',
    baseUrl: base,
    apiKey: KEY,
  });
  const ai = await post<{ id: string }>(page, '/ai-agents', {
    companyId,
    name: `Vendedor ${tag}`,
  });
  await post(
    page,
    `/ai-agents/${ai.id}`,
    { connectionId: conn.id, model: 'modelo-a', instructions: 'Você vende camisetas.' },
    'PATCH',
  );
  const bot = await post<{ id: string }>(page, '/bot-agents', {
    companyId,
    name: `Loja IA ${tag}`,
  });
  await post(
    page,
    `/bot-agents/${bot.id}`,
    {
      flow: {
        version: 2,
        start: 'ia',
        steps: {
          ia: { type: 'ai', agentId: ai.id, goal: 'Descobrir a cor da camiseta', routes: [] },
          fim: { type: 'end', text: 'Pedido anotado.' },
        },
      },
    },
    'PATCH',
  );

  // the canvas shows the AI step as a block; its fields open in the side panel (49-flow-canvas)
  await page.goto(`/bots/${bot.id}`);
  await page.getByRole('button', { name: /^Chat com IA · ia/ }).click();
  const step = page.getByRole('dialog', { name: 'Chat com IA · ia' });
  await expect(step.getByRole('combobox', { name: 'Tipo do passo' })).toHaveValue('ai');
  await expect(step.getByRole('combobox', { name: 'Agente de IA' })).toHaveValue(ai.id);
  await expect(step.getByLabel('Objetivo desta etapa')).toHaveValue('Descobrir a cor da camiseta');
  await expect(step).toContainText('Atendente: sempre disponível');
  // two routes, then the first removed: the one that moves up keeps its own fields (review 5)
  await step.getByRole('button', { name: 'Adicionar rota' }).click();
  const old = step.getByRole('group', { name: 'Rota 1' });
  await old.getByLabel('Nome').fill('velha');
  await old.getByLabel('Campos que a rota pede').fill('campo_a');
  await old.getByLabel('Campos que a rota pede').blur();
  await step.getByRole('button', { name: 'Adicionar rota' }).click();
  const second = step.getByRole('group', { name: 'Rota 2' });
  await second.getByLabel('Nome').fill('pedido');
  await second.getByLabel('Quando usar').fill('quando o cliente escolher a cor');
  await second.getByLabel('Campos que a rota pede').fill('produto');
  await second.getByLabel('Campos que a rota pede').blur();
  await moreOption(old, 'Remover rota');
  const route = step.getByRole('group', { name: 'Rota 1' });
  await expect(route.getByLabel('Nome')).toHaveValue('pedido');
  await expect(route.getByRole('button', { name: 'Remover produto' })).toBeVisible();
  await expect(route.getByRole('button', { name: 'Remover campo_a' })).toHaveCount(0);
  await expect(step.getByRole('group', { name: 'Rota 2' })).toHaveCount(0);
  await route.getByRole('combobox', { name: 'Vai para' }).selectOption('fim');
  await step.getByRole('button', { name: 'Fechar' }).click();
  // only now something fills the variable (96-flow-variables)
  await page.getByRole('button', { name: /^Encerrar · fim/ }).click();
  const end = page.getByRole('dialog', { name: 'Encerrar · fim' });
  await end.getByRole('textbox').fill('Pedido anotado: {{produto}}.');
  await expect(end.locator('mark:not(.bad)')).toHaveText('{{produto}}');
  await end.getByRole('button', { name: 'Fechar' }).click();
  // the route is now an arrow from the router block
  await expect(page.locator('.react-flow__edge[data-id="ia:route:0"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');
  await noSideScroll(page);

  // "Test": the agent speaks first, then picks the route when the customer decides
  await page.getByRole('button', { name: 'Testar', exact: true }).click();
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByRole('button', { name: 'Começar teste' }).click();
  await expect(tester.locator('.tline.bot')).toContainText('Olá! Qual cor você prefere?');
  await tester.getByLabel('Resposta do cliente').fill('quero a vermelho');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester).toContainText('IA escolheu a rota pedido');
  await expect(tester.locator('.tline.bot').last()).toHaveText('Pedido anotado: vermelho.');
  await noSideScroll(page);

  // the route was offered as a tool, beside the built-in handover
  expect(seenTools.at(-1)).toEqual(expect.arrayContaining(['route_pedido', 'hand_off']));

  // the AI agent in use cannot be deleted (409 agent_in_use)
  const del = await page.request.delete(`/api/ai-agents/${ai.id}`, { headers: CSRF });
  expect(del.status()).toBe(409);
});

test('a new flow asks for its AI agent, and turns on once that is saved (112-ai-starter-flow)', async ({
  page,
}) => {
  const companyId = seeded().otherCompanyId;
  await login(page);
  const conn = await post<{ id: string }>(page, '/ai-connections', {
    name: 'Fake novo fluxo',
    preset: 'custom',
    baseUrl: base,
    apiKey: KEY,
  });
  const bot = await post<{ id: string }>(page, '/bot-agents', { companyId, name: 'Primeiro' });
  const ai = await post<{ id: string }>(page, '/ai-agents', { companyId, name: 'Sofia' });
  await post(page, `/ai-agents/${ai.id}`, { connectionId: conn.id, model: 'modelo-a' }, 'PATCH');

  await page.goto(`/bots/${bot.id}`);
  const missing = page.getByText('Escolha um agente de IA deste workspace.');
  await expect(missing).toHaveCount(1);
  const active = page.getByRole('switch', { name: 'Ativo' });
  await active.click();
  // refused: the block opens, where the agent is chosen
  const step = page.getByRole('dialog', { name: 'Chat com IA · ia' });
  await step.getByRole('combobox', { name: 'Agente de IA' }).selectOption(ai.id);
  await active.click();
  await expect(page.getByText('Salve as alterações e depois ative o fluxo.')).toBeVisible();
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Salvo.' })).toBeVisible();
  await active.click();
  await expect(active).toBeChecked();
  await expect(page.locator('.cv-problem')).toHaveCount(0);

  for (const path of [`/bot-agents/${bot.id}`, `/ai-agents/${ai.id}`]) {
    const gone = await page.request.delete(`/api${path}`, { headers: CSRF });
    expect(gone.ok(), path).toBe(true);
  }
});
