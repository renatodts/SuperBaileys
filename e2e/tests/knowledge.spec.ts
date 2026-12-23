import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 36-knowledge-base in the browser (criterion 22): the warning, adding a text in Bots › Knowledge
// base, ticking "Search the knowledge base" on an agent, the "Test" line from a real search, and
// deleting the document, at 1280x800 and 390x844. The fake provider calls the tool first, then
// answers text once it has the tool's result.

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
        ? { role: 'assistant', content: 'A troca é em até 7 dias.' }
        : {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'k1',
                type: 'function',
                function: { name: 'search_knowledge', arguments: '{"query":"prazo de trocas"}' },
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

test('an admin adds a text, an agent searches it in "Test", then it is deleted (1, 2, 7, 8, 11, 22)', async ({
  page,
}, info) => {
  const tag = info.project.name;
  const { companyId } = seeded();
  const title = `Trocas ${tag}`;
  await login(page, E2E_MASTER_EMAIL);

  await page.goto('/bots/knowledge');
  const tabs = page.getByRole('navigation', { name: 'Agentes de IA' });
  await expect(tabs.getByRole('link', { name: 'Base de conhecimento' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('note').first()).toContainText('podem citar qualquer trecho');
  const pick = page.getByLabel('Empresa');
  if (await pick.count()) await pick.selectOption(companyId);
  await page.getByRole('button', { name: 'Adicionar texto' }).click();
  const form = page.getByRole('form', { name: 'Novo texto' });
  await expect(form.getByRole('note')).toContainText('podem citar qualquer trecho');
  await form.getByLabel('Título').fill(title);
  await form.getByLabel('Conteúdo').fill('O prazo para troca é de 7 dias com a nota fiscal.');
  await form.getByRole('button', { name: 'Salvar' }).click();
  // the empty list is a status too, until the list is read again
  await expect(page.getByRole('status').filter({ hasText: 'Salvo.' })).toBeVisible();
  const row = page.getByRole('row', { name: new RegExp(title) });
  await expect(row).toContainText('Texto');
  await noSideScroll(page);

  const conn = await page.request.post('/api/ai-connections', {
    headers: CSRF,
    data: { name: `Base ${tag}`, preset: 'custom', baseUrl: base, apiKey: 'sk-e2e-kb' },
  });
  expect(conn.status()).toBe(201);
  const agent = await page.request.post('/api/ai-agents', {
    headers: CSRF,
    data: { companyId, name: `Base ${tag}` },
  });
  const { id } = (await agent.json()) as { id: string };
  const patched = await page.request.patch(`/api/ai-agents/${id}`, {
    headers: CSRF,
    data: { connectionId: ((await conn.json()) as { id: string }).id, model: 'modelo-a' },
  });
  expect(patched.status()).toBe(200);

  await page.goto(`/bots/ai/${id}`);
  await page.getByRole('button', { name: 'Ferramentas', exact: true }).click();
  const tools = page.getByRole('region', { name: 'Ferramentas', exact: true });
  await tools.getByRole('switch', { name: /^Buscar na base/ }).check();
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByLabel('Mensagem do cliente').fill('qual o prazo de troca?');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester.locator('.tline.tool')).toContainText('Buscar na base: Trecho 1');
  await expect(tester.locator('.tline.bot')).toContainText('A troca é em até 7 dias.');
  await noSideScroll(page);

  await page.goto('/bots/knowledge');
  if (await pick.count()) await pick.selectOption(companyId);
  const again = page.getByRole('row', { name: new RegExp(title) });
  await again.getByRole('button', { name: 'Excluir' }).click();
  const dialog = page.getByRole('dialog', { name: 'Excluir' });
  await expect(dialog).toContainText(`Excluir o documento ${title}?`);
  await dialog.getByRole('button', { name: 'Excluir' }).click();
  await expect(page.getByRole('row', { name: new RegExp(title) })).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Documento excluído.' })).toBeVisible();
});
