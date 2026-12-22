import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL, seeded } from '../fixtures.js';

// 18-ai-tools in the browser (criterion 35): ticking a tool and seeing its line in "Testar",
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
                function: { name: 'calculadora', arguments: '{"expressao":"3*34,90"}' },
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

test('an admin ticks "Calculadora" and "Testar" shows the tool line (2, 12, 35)', async ({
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
  const tools = page.getByRole('region', { name: 'Ferramentas', exact: true });
  await expect(tools.getByText('Ferramentas padrão')).toBeVisible();
  await expect(tools.getByText('Busca na web', { exact: true })).toBeVisible();
  await expect(tools).toContainText('precisa de um provedor configurado');
  await tools.getByRole('switch', { name: /^Calculadora/ }).check();
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');

  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByLabel('Mensagem do cliente').fill('quanto dá 3 velas de 34,90?');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester.locator('.tline.tool')).toContainText('Calculadora: 104.7');
  await expect(tester.locator('.tline.bot')).toContainText('Dá R$ 104,70.');
  await noSideScroll(page);
});

test('an admin creates a skill in Bots › Skills and deletes it (20-22, 35)', async ({
  page,
}, info) => {
  const tag = info.project.name;
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/bots/skills');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await expect(tabs.getByRole('link', { name: 'Skills' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Nova skill' }).click();
  const form = page.getByRole('form', { name: 'Nova skill' });
  if (!info.project.name.includes('phone')) await expect(form.getByLabel('Nome')).toBeFocused();
  await form.getByLabel('Nome').fill(`Entrega ${tag}`);
  await form.getByLabel('Quando usar').fill('quando perguntarem do prazo');
  await form.getByLabel('Conteúdo').fill('Entregamos em 2 dias úteis.');
  await expect(form).toContainText('27 / 20.000');
  await form.getByRole('button', { name: 'Salvar' }).click();
  const row = page.getByRole('row', { name: new RegExp(`Entrega ${tag}`) });
  await expect(row).toContainText('quando perguntarem do prazo');
  await noSideScroll(page);
  await row.getByRole('button', { name: 'Excluir' }).click();
  const dialog = page.getByRole('dialog', { name: 'Excluir' });
  await expect(dialog).toContainText(`Excluir a skill Entrega ${tag}? Ela sai de 0 agentes.`);
  await dialog.getByRole('button', { name: 'Excluir' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`Entrega ${tag}`) })).toHaveCount(0);
});

test('the super-admin opens Platform › AI (28, 35)', async ({ page }) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/platform?tab=ai');
  const back = page.getByRole('main').getByRole('button', { name: 'IA', exact: true }).last();
  await page.getByRole('button', { name: 'Abrir Ferramentas padrão' }).click();
  const defaults = page.getByRole('region', { name: 'Ferramentas padrão' });
  for (const label of ['Data e hora', 'Calculadora', 'Ler página', 'Busca na web']) {
    await expect(defaults.getByRole('switch', { name: label })).toBeChecked();
  }
  await back.click();
  await page.getByRole('button', { name: 'Abrir Busca na web' }).click();
  const search = page.getByRole('region', { name: 'Busca na web' });
  await expect(search.getByRole('combobox', { name: /^Provedor/ })).toHaveValue('none');
  await expect(search.getByLabel('Buscas por dia por empresa')).toHaveValue('20');
  await expect(search.getByLabel('Buscas por mês na instalação')).toHaveValue('1000');
  await search.getByRole('combobox', { name: /^Provedor/ }).selectOption('tavily');
  await search.getByRole('button', { name: 'Salvar' }).click();
  await expect(search.getByRole('alert')).toContainText('Tavily precisa de uma chave');
  await back.click();
  await page.getByRole('button', { name: 'Abrir Skills globais' }).click();
  await expect(page.getByRole('region', { name: 'Skills globais' })).toContainText(
    'Nenhuma skill global ainda.',
  );
  await noSideScroll(page);
});
