import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import {
  E2E_MANAGER_EMAIL,
  E2E_PASSWORD,
  E2E_SUPER_EMAIL,
  moreOption,
  seeded,
  toastSaying,
} from '../fixtures.js';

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

test('the super-admin adds a connection, lets a workspace use it, and an AI agent answers in "Test"', async ({
  page,
}, info) => {
  const tag = info.project.name;
  await login(page, E2E_SUPER_EMAIL);
  // where the connections were before (118-workspaces-only)
  await page.goto('/bots/connections');
  await expect(page).toHaveURL(/\/settings\/ai\?tab=connections&workspace=default$/);

  await page.getByRole('button', { name: 'Nova conexão' }).click();
  const form = page.getByRole('form', { name: /^(Nova|Editar) conexão$/ });
  await expect(form).toContainText('O provedor escolhido processa as conversas');
  await form.getByRole('combobox', { name: 'Provedor' }).selectOption('custom');
  await form.getByLabel('Nome').fill(`Fake ${tag}`);
  await form.getByLabel('Endereço base').fill(base);
  await form.getByLabel('Chave da API').fill(KEY);
  await form.getByRole('button', { name: 'Salvar', exact: true }).click();
  // the key is tried right away (131 criterion 17)
  await expect(toastSaying(page, `Fake ${tag}: conectada, 2 modelos disponíveis.`)).toBeVisible();

  // who may use it comes right after (criteria 6, 7)
  const share = page.getByRole('dialog', { name: `Workspaces que podem usar Fake ${tag}` });
  const riviera = share.getByRole('switch', { name: /^Riviera/ });
  await expect(riviera).not.toBeChecked();
  await riviera.click();
  await expect(riviera).toBeChecked();
  await expect(toastSaying(page, `Riviera já pode usar Fake ${tag}.`)).toBeVisible();
  await noSideScroll(page);
  await share.getByRole('button', { name: 'Fechar', exact: true }).click();

  const row = page.locator('.ai-list > li', { hasText: `Fake ${tag}` });
  await expect(row).toContainText('Nenhum agente usa ainda');
  await expect(row).toContainText('Disponível para 1 de');
  await expect(page.getByText(KEY)).toHaveCount(0);
  await row.getByRole('button', { name: 'Testar' }).click();
  await expect(toastSaying(page, `Fake ${tag}: conectada, 2 modelos disponíveis.`)).toBeVisible();
  await noSideScroll(page);

  // the agent, in the workspace that may use it
  await login(page, E2E_MANAGER_EMAIL);
  await page.goto('/bots');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await expect(tabs.getByRole('link', { name: 'Fluxos' })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('link', { name: 'Agentes de IA' }).click();
  await expect(page).toHaveURL(/\/bots\/ai$/);
  await page.getByLabel('Workspace').selectOption(seeded().workspaceId);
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
  // found by a part of its name and picked from the list of the connection (133-model-picker)
  await model.fill('LO-b');
  await page.getByRole('option', { name: 'modelo-b' }).click();
  await expect(model).toHaveValue('modelo-b');
  await openTab('Ferramentas');
  await expect(warning).toBeEmpty();
  await openTab('Instruções');
  await model.fill('modelo-a');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  const agentUrl = page.url();
  await openTab('Ferramentas');
  await expect(warning).toContainText('Peça a quem administra a plataforma para marcar.');
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/ai?tab=connections&workspace=default');
  await expect(row).toContainText('Usada por 1 agente');
  await row.getByRole('button', { name: 'Editar' }).click();
  await expect(form).toContainText('que termina em 1234');
  await form.getByText('Mais opções').click();
  await form.getByLabel('Modelos que aceitam imagens').fill('modelo-a,');
  await expect(form.getByRole('button', { name: 'Remover modelo-a' })).toBeVisible();
  await noSideScroll(page);
  // the "Saved." of the agent may still be there: this one is the connection's
  const stored = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.url().includes('/api/admin/ai/connections/'),
  );
  await form.getByRole('button', { name: 'Salvar', exact: true }).click();
  expect((await stored).ok()).toBe(true);
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  // in use there, it is not taken away
  await row.getByRole('button', { name: 'Escolher workspaces' }).click();
  await riviera.click();
  await expect(
    page.getByText(`Em uso pelo agente Vendas ${tag} (Riviera)`, { exact: false }),
  ).toBeVisible();
  await expect(riviera).toBeChecked();
  await login(page, E2E_MANAGER_EMAIL);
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
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/ai?tab=connections&workspace=default');
  const usage = page.getByRole('region', { name: 'Uso' });
  await expect(usage.locator('tr', { hasText: `Fake ${tag}` })).toContainText('de 2.000.000');
  await noSideScroll(page);
});

test('an admin adds a connection of their workspace, tried at once and used by its agents (131)', async ({
  page,
}, info) => {
  const name = `Própria ${info.project.name}`;
  await login(page, E2E_MANAGER_EMAIL);
  // no real provider is called from here: its answer comes from the test
  const calls: string[] = [];
  await page.route('**/api/workspaces/*/ai-connections/*/test', (route) => {
    calls.push(route.request().url());
    return route.fulfill({
      json:
        calls.length === 1 ? { ok: false, code: 'ai_auth' } : { ok: true, via: 'models', count: 3 },
    });
  });
  await page.goto('/settings/ai');
  await page.getByLabel('Workspace').selectOption({ label: 'Riviera' });
  await page.getByRole('button', { name: 'Nova conexão' }).click();
  const form = page.getByRole('form', { name: /^(Nova|Editar) conexão$/ });
  const provider = form.getByRole('combobox', { name: 'Provedor' });

  // a server of one's own needs a public address (criteria 4, 16)
  await provider.selectOption('litellm');
  const address = form.getByLabel('Endereço base');
  await expect(address).toHaveValue('');
  await address.fill('http://litellm:4000/v1');
  await form.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('Use um endereço público');

  // a known provider asks only for its key, and a wrong one is said at once (criterion 17)
  await provider.selectOption('openai');
  await expect(address).toBeHidden();
  await form.getByLabel('Nome').fill(name);
  await form.getByLabel('Chave da API').fill(KEY);
  await noSideScroll(page);
  await form.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(toastSaying(page, `${name}: A chave foi recusada pelo provedor.`)).toBeVisible();
  const card = page.getByRole('region', { name, exact: true });
  await expect(card).toContainText('OpenAI · Nenhum agente usa ainda');
  await expect(card).toContainText('Chave recusada');
  await card.getByRole('button', { name: 'Testar' }).click();
  await expect(toastSaying(page, `${name}: conectada, 3 modelos disponíveis.`)).toBeVisible();
  await noSideScroll(page);

  // it is offered at once, apart from the platform's (criteria 1, 13)
  await page.getByRole('button', { name: 'Transcrição de áudio', exact: true }).click();
  const choice = page.getByRole('combobox', { name: /^Conexão/ });
  const group = choice.locator('optgroup[label="Deste workspace"]');
  await expect(group.locator('option', { hasText: name })).toHaveCount(1);
  await expect(choice.locator('optgroup[label="Compartilhadas pela plataforma"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Conexões', exact: true }).click();
  await moreOption(card, 'Excluir');
  await page.getByRole('dialog', { name: 'Excluir', exact: true }).locator('button.danger').click();
  await expect(toastSaying(page, 'Conexão excluída.')).toBeVisible();
  await expect(card).toHaveCount(0);
});
