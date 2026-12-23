import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, toastSaying } from '../fixtures.js';

// 13-ai-agents in the browser: the Bots tabs (criterion 30), "AI connections" (1-7, 28, 33) and
// an AI agent's editor with "Test" (17-19, 22, 26), against a fake OpenAI-compatible provider
// on 127.0.0.1 (listed in AI_PRIVATE_HOSTS by run.mjs). Runs at 1280x800 and 390x844 (32).

const CSRF = { 'x-sb-csrf': '1' };
const KEY = 'sk-e2e-0000000000001234';

let server: http.Server;
let base = '';
const seenKeys: string[] = [];

/** A price with no source, the reader that says so, and the agent's correction (114). */
function answerTo(body: string) {
  const { messages = [], tools = [] } = JSON.parse(body || '{}');
  const last = String(messages.at(-1)?.content ?? '');
  const verdict = { problems: [{ what: 'O preço não está nas instruções.', fix: 'Tire.' }] };
  if (tools.some((t: { function: { name: string } }) => t.function.name === 'verdict')) {
    return {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'v1',
          type: 'function',
          function: { name: 'verdict', arguments: JSON.stringify(verdict) },
        },
      ],
    };
  }
  if (last.includes('ainda não foi enviada')) {
    return { role: 'assistant', content: 'Vou confirmar o valor com a equipe.' };
  }
  return {
    role: 'assistant',
    content: last.includes('quanto custa') ? 'Custa R$ 99,00.' : 'Olá! Posso ajudar?',
  };
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    seenKeys.push(String(req.headers.authorization ?? ''));
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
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
          choices: [{ index: 0, message: answerTo(body), finish_reason: 'stop' }],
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

test('a master adds a connection, tests it and an AI agent answers in "Test"', async ({
  page,
}, info) => {
  const tag = info.project.name;
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/bots');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await expect(tabs.getByRole('link', { name: 'Fluxos' })).toHaveAttribute('aria-current', 'page');
  // a category leads to its first tab: for a master, the AI connections
  await tabs.getByRole('link', { name: 'Integrações' }).click();
  await expect(page).toHaveURL(/\/bots\/connections$/);

  await page.getByRole('button', { name: 'Nova conexão' }).click();
  const form = page.getByRole('form', { name: /^(Nova|Editar) conexão$/ });
  await expect(form).toContainText('O provedor escolhido processa as conversas');
  await form.getByRole('combobox', { name: 'Provedor' }).selectOption('custom');
  await form.getByLabel('Nome').fill(`Fake ${tag}`);
  await form.getByLabel('Endereço base').fill(base);
  await form.getByLabel('Chave da API').fill(KEY);
  await form.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(toastSaying(page, 'Conexão adicionada.')).toBeVisible();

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
  await page.getByRole('button', { name: 'Novo agente de IA' }).click();
  const create = page.getByRole('dialog', { name: 'Novo agente de IA' });
  await create.getByLabel('Nome').fill(`Vendas ${tag}`);
  await create.getByRole('button', { name: 'Criar' }).click();
  await expect(page).toHaveURL(/\/bots\/ai\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: `Vendas ${tag}` })).toBeVisible();

  const config = page.getByRole('region', { name: 'Instruções' });
  await config.getByRole('combobox', { name: /^Conexão/ }).selectOption({ label: `Fake ${tag}` });
  await config.getByPlaceholder('Ex.: gpt-4o-mini').fill('modelo-a');
  await config.getByLabel('Instruções').fill('Você é o vendedor da loja.');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();

  // 76-ai-vision criteria 1, 2, 12: off, always says where the photos go, warns about the model
  const openTab = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await openTab('Ferramentas');
  const photos = page.getByRole('region', { name: 'Ler imagens' });
  const images = photos.getByRole('switch', { name: 'Ler imagens' });
  const model = config.getByPlaceholder('Ex.: gpt-4o-mini');
  const warning = photos.getByRole('status');
  await expect(images).not.toBeChecked();
  await expect(photos).toContainText('vão para o provedor de IA desta conexão');
  await expect(warning).toBeEmpty();
  await images.check();
  await expect(warning).toContainText('responde sem ver as fotos');
  await noSideScroll(page);
  // the provider says that this one accepts images
  await openTab('Instruções');
  await model.fill('modelo-b');
  await openTab('Ferramentas');
  await expect(warning).toBeEmpty();
  await openTab('Instruções');
  await model.fill('modelo-a');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  const agentUrl = page.url();
  await openTab('Ferramentas');
  await warning.getByRole('link', { name: 'Marcar em Conexões de IA' }).click();
  await row.getByRole('button', { name: 'Editar' }).click();
  await form.getByLabel('Modelos que aceitam imagens').fill('modelo-a,');
  await expect(form.getByRole('button', { name: 'Remover modelo-a' })).toBeVisible();
  await noSideScroll(page);
  // the "Saved." of the agent may still be there: this one is the connection's
  const stored = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().includes('/api/ai-connections/'),
  );
  await form.getByRole('button', { name: 'Salvar', exact: true }).click();
  expect((await stored).ok()).toBe(true);
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  await page.goto(agentUrl);
  await openTab('Ferramentas');
  await expect(images).toBeChecked();
  await expect(warning).toBeEmpty();

  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByLabel('Mensagem do cliente').fill('Oi, quero um orçamento');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester.locator('.tline.bot')).toContainText('Olá! Posso ajudar?');
  await expect(tester.locator('.tline-meta')).toContainText('21 + 5 tokens');
  await noSideScroll(page);
  expect(seenKeys.every((k) => k === '' || k === `Bearer ${KEY}`)).toBe(true);

  // a price nobody gave is corrected before the answer, and the chat says so (114 criterion 10)
  await tester.getByLabel('Mensagem do cliente').fill('E quanto custa?');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester.locator('.tline.bot').last()).toContainText('Vou confirmar o valor');
  const check = tester.locator('.tline.checked');
  await expect(check).toContainText('O preço não está nas instruções.');
  await check.getByText('Ver a primeira resposta').click();
  await expect(check).toContainText('Custa R$ 99,00.');
  await noSideScroll(page);
  await openTab('Avançado');
  await expect(page.getByRole('switch', { name: 'Conferir antes de responder' })).toBeChecked();

  await tester.getByRole('button', { name: 'Recomeçar' }).click();
  await expect(tester.locator('.tline')).toHaveCount(0);

  // the usage table counts the test call (criterion 28)
  await page.goto('/bots/connections');
  const usage = page.getByRole('region', { name: 'Uso' });
  await expect(usage.locator('tr', { hasText: `Fake ${tag}` })).toContainText('de 2.000.000');
  await noSideScroll(page);
});
