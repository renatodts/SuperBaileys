import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 51-http-integrations in the browser (criterion 35), at 1280x800 and 390x844: a credential saved
// and never shown again, a "Requisição HTTP" block that uses it, and "Testar" asking before a
// call that may change data. The guard refuses every local address, so the one real call of this
// test is the refused one; answers from a server are covered in the api and worker tests.

const CSRF = { 'x-sb-csrf': '1' };
const SECRET = 'chave-secreta-e2e';

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

test('a credential, an HTTP block and its test', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  const name = `Loja ${info.project.name}`;
  const { companyId } = seeded();
  await login(page);

  // the vault (criteria 1-3)
  await page.goto('/bots/credentials');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await expect(tabs.getByRole('link', { name: 'Credenciais' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.getByRole('button', { name: 'Nova credencial' }).click();
  const form = page.getByRole('form', { name: 'Nova credencial' });
  await form.getByLabel('Nome', { exact: true }).fill(name);
  await form.getByLabel('Endereço do sistema').fill('api.loja.example');
  await form.getByLabel('Nome do cabeçalho').fill('X-Api-Key');
  await form.getByLabel('Chave', { exact: true }).fill(SECRET);
  await noSideScroll(page);
  await form.getByRole('button', { name: 'Salvar' }).click();
  const item = page
    .getByRole('list', { name: 'Credenciais' })
    .getByRole('listitem')
    .filter({ hasText: name });
  await expect(item).toContainText('Chave de API · api.loja.example');
  await expect(item).toContainText('Nenhum fluxo usa');
  await item.getByRole('button', { name: 'Editar' }).click();
  const edit = page.getByRole('form', { name: 'Editar credencial' });
  await expect(edit.getByLabel('Chave', { exact: true })).toHaveValue('');
  await expect(edit).toContainText('Deixe em branco para manter o atual.');
  await edit.getByRole('button', { name: 'Salvar' }).click();
  await expect(edit).toHaveCount(0);
  expect(await page.content()).not.toContain(SECRET);

  // the block (criteria 6, 7): added from the palette, its fields in the panel
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId, name: `Pedidos ${info.project.name}` },
  });
  const { id } = (await created.json()) as { id: string };
  const stored = await page.request.patch(`/api/bot-agents/${id}`, {
    headers: CSRF,
    data: {
      flow: {
        version: 2,
        start: 'oi',
        steps: {
          oi: { type: 'message', text: 'Vou registrar.' },
          consulta: {
            type: 'http',
            method: 'GET',
            url: 'https://10.0.0.5/pedidos',
            next: 'oi',
            error: 'falha',
          },
          falha: { type: 'end', text: 'Sistema fora do ar.' },
        },
      },
    },
  });
  expect(stored.status()).toBe(200);
  await page.goto(`/bots/${id}`);
  let tiles = page.getByRole('navigation', { name: 'Blocos' });
  if (phone) {
    await page.getByRole('button', { name: 'Adicionar bloco' }).click();
    tiles = page.getByRole('dialog', { name: 'Adicionar bloco' });
  }
  await tiles.getByRole('button', { name: 'Requisição HTTP' }).click();
  const panel = page.getByRole('dialog', { name: 'Requisição HTTP · passo-1' });
  await panel.getByLabel('Método').selectOption('POST');
  await panel.getByRole('combobox', { name: 'Credencial' }).selectOption({
    label: `${name} · api.loja.example`,
  });
  await expect(panel.getByLabel('Endereço')).toHaveValue('https://api.loja.example/');
  await panel.getByLabel('Endereço').fill('https://api.loja.example/pedidos');
  await panel.getByLabel('Corpo (JSON)').fill('{"cliente": "{{nome}}"}');
  await panel.getByRole('button', { name: 'Adicionar variável' }).click();
  await panel.getByLabel('Campo da resposta 1').fill('pedido.numero');
  await panel.getByLabel('Variável 1', { exact: true }).fill('numero');
  await panel.getByRole('combobox', { name: 'Deu certo, vai para' }).selectOption('consulta');
  await noSideScroll(page);
  await panel.getByRole('button', { name: 'Começar aqui' }).click();
  await panel.getByRole('button', { name: 'Fechar' }).click();
  const node = page.locator('.react-flow__node[data-id="passo-1"]');
  await expect(node).toContainText('POST api.loja.example');
  await expect(node).toContainText('Deu certo');
  await expect(node).toContainText('Atendente assume');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Salvo.' })).toBeVisible();

  // "Testar" (criterion 20): asks before a POST, makes the GET at once
  await page.getByRole('button', { name: 'Testar', exact: true }).click();
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByRole('button', { name: 'Começar teste' }).click();
  await expect(tester).toContainText('Esta requisição pode alterar dados no outro sistema.');
  await noSideScroll(page);
  await tester.getByRole('button', { name: 'Simular resposta' }).click();
  await expect(tester).toContainText('POST api.loja.example: resposta simulada');
  await expect(tester).toContainText('GET 10.0.0.5: O endereço não é permitido.');
  await expect(tester.locator('.tline.bot')).toContainText('Sistema fora do ar.');
  await noSideScroll(page);

  // in use: the vault refuses to delete it (criterion 4)
  await page.goto('/bots/credentials');
  await expect(item).toContainText('Usada em 1 fluxo');
  await item.getByRole('button', { name: 'Excluir' }).click();
  const ask = page.getByRole('dialog', { name: 'Excluir' });
  await ask.getByRole('button', { name: 'Excluir' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'em uso' })).toContainText(
    `Pedidos ${info.project.name}`,
  );
});
