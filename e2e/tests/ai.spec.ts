import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 13-ai-agents in the browser: the Bots tabs (criterion 30), "Conexões de IA" (1-7, 28, 33) and
// an AI agent's editor with "Testar" (17-19, 22, 26), against a fake OpenAI-compatible provider
// on 127.0.0.1 (listed in AI_PRIVATE_HOSTS by run.mjs). Runs at 1280x800 and 390x844 (32).

const CSRF = { 'x-sb-csrf': '1' };
const KEY = 'sk-e2e-0000000000001234';

let server: http.Server;
let base = '';
const seenKeys: string[] = [];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    seenKeys.push(String(req.headers.authorization ?? ''));
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if ((req.url ?? '').endsWith('/models')) {
        // "modelo-b" says that it accepts images, as Mistral does (76-ai-vision criterion 11)
        const data = [{ id: 'modelo-a' }, { id: 'modelo-b', capabilities: { vision: true } }];
        res.end(JSON.stringify({ object: 'list', data }));
        return;
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Olá! Posso ajudar?' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 21, completion_tokens: 5 },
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

test('a master adds a connection, tests it and an AI agent answers in "Testar"', async ({
  page,
}, info) => {
  const tag = info.project.name;
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/bots');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await expect(tabs.getByRole('link', { name: 'Fluxos' })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('link', { name: 'Conexões de IA' }).click();
  await expect(page).toHaveURL(/\/bots\/connections$/);

  await page.getByRole('button', { name: 'Nova conexão' }).click();
  const form = page.getByRole('form', { name: 'Conexão de IA' });
  await expect(form).toContainText('processadas pelo provedor escolhido');
  await form.getByRole('combobox', { name: 'Provedor' }).selectOption('custom');
  await form.getByLabel('Nome').fill(`Fake ${tag}`);
  await form.getByLabel('Endereço base').fill(base);
  await form.getByLabel('Chave da API').fill(KEY);
  await form.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Conexão adicionada.');

  const row = page.locator('.ai-list > li', { hasText: `Fake ${tag}` });
  await expect(row).toContainText('Chave ••••1234');
  await expect(page.getByText(KEY)).toHaveCount(0);
  await row.getByRole('button', { name: 'Testar' }).click();
  await expect(row.getByRole('status')).toContainText('Conectado. 2 modelos disponíveis.');
  await noSideScroll(page);

  // the agent, in the first company of the selector
  await page
    .getByRole('navigation', { name: 'Bots' })
    .getByRole('link', { name: 'Agentes de IA' })
    .click();
  await expect(page).toHaveURL(/\/bots\/ai$/);
  await page.getByLabel('Nome do agente').fill(`Vendas ${tag}`);
  await page.getByRole('button', { name: 'Novo agente' }).click();
  await expect(page).toHaveURL(/\/bots\/ai\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: `Vendas ${tag}` })).toBeVisible();

  const config = page.getByRole('region', { name: 'Configuração' });
  await config.getByRole('combobox', { name: /^Conexão/ }).selectOption({ label: `Fake ${tag}` });
  await config.getByPlaceholder('Ex.: gpt-4o-mini').fill('modelo-a');
  await config.getByLabel('Instruções').fill('Você é o vendedor da loja.');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');

  // 76-ai-vision criteria 1, 2, 12: off, always says where the photos go, warns about the model
  const images = config.getByRole('switch', { name: 'Ler imagens' });
  const model = config.getByPlaceholder('Ex.: gpt-4o-mini');
  const warning = config.getByRole('status');
  await expect(images).not.toBeChecked();
  await expect(config).toContainText('vão para o provedor de IA desta conexão');
  await expect(warning).toBeEmpty();
  await images.check();
  await expect(warning).toContainText('responde sem ver as fotos');
  await noSideScroll(page);
  // the provider says that this one accepts images
  await model.fill('modelo-b');
  await expect(warning).toBeEmpty();
  await model.fill('modelo-a');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');
  const agentUrl = page.url();
  await warning.getByRole('link', { name: 'Marcar em Conexões de IA' }).click();
  await row.getByRole('button', { name: 'Editar' }).click();
  await form.getByLabel('Modelos que aceitam imagens').fill('modelo-a,');
  await expect(form.getByRole('button', { name: 'Remover modelo-a' })).toBeVisible();
  await noSideScroll(page);
  await form.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');
  await page.goto(agentUrl);
  await expect(images).toBeChecked();
  await expect(warning).toBeEmpty();

  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByLabel('Mensagem do cliente').fill('Oi, quero um orçamento');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester.locator('.tline.bot')).toContainText('Olá! Posso ajudar?');
  await expect(tester.locator('.tline-meta')).toContainText('21 + 5 tokens');
  await noSideScroll(page);
  expect(seenKeys.every((k) => k === '' || k === `Bearer ${KEY}`)).toBe(true);

  await tester.getByRole('button', { name: 'Recomeçar' }).click();
  await expect(tester.locator('.tline')).toHaveCount(0);

  // the usage table counts the test call (criterion 28)
  await page.goto('/bots/connections');
  const usage = page.getByRole('region', { name: 'Uso' });
  await expect(usage.locator('tr', { hasText: `Fake ${tag}` })).toContainText('de 2.000.000');
  await noSideScroll(page);
});

test('a company admin sees no "Conexões de IA" (9, 30)', async ({ page }) => {
  await login(page, E2E_EMAIL);
  await page.goto('/bots/ai');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await expect(tabs.getByRole('link', { name: 'Agentes de IA' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(tabs.getByRole('link', { name: 'Conexões de IA' })).toHaveCount(0);
  await page.goto('/bots/connections');
  await expect(page).toHaveURL(/\/bots$/);
});

test('a company admin reads that the agency marks the models (76-ai-vision 12)', async ({
  page,
}, info) => {
  await login(page, E2E_EMAIL);
  const me = await (await page.request.get('/api/me')).json();
  const made = await page.request.post('/api/ai-agents', {
    headers: CSRF,
    data: { companyId: me.companies[0].id, name: `Olhos ${info.project.name}` },
  });
  expect(made.status()).toBe(201);
  const { id } = await made.json();
  try {
    await page.goto(`/bots/ai/${id}`);
    const config = page.getByRole('region', { name: 'Configuração' });
    await config.getByPlaceholder('Ex.: gpt-4o-mini').fill('sem-olhos');
    await config.getByRole('switch', { name: 'Ler imagens' }).check();
    const warning = config.getByRole('status');
    await expect(warning).toContainText('Quem marca os modelos é a agência');
    await expect(warning.getByRole('link')).toHaveCount(0);
  } finally {
    await page.request.delete(`/api/ai-agents/${id}`, { headers: CSRF });
  }
});
