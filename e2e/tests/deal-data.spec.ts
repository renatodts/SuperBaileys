import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 86-bot-deal-fields: the owner, the expected close date and the deal fields in the "Negócio" block,
// in "Testar" and among an agent's deal data, at 1280x800 and 390x844.

const CSRF = { 'x-sb-csrf': '1' };
const shot = async (page: Page, name: string) => {
  if (!process.env.E2E_SHOTS) return;
  const path = `${process.env.E2E_SHOTS}/${name}-${test.info().project.name}.png`;
  await page.screenshot({ path });
};

async function post(page: Page, url: string, data: object): Promise<{ id: string }> {
  const r = await page.request.post(`/api${url}`, { headers: CSRF, data });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as { id: string };
}
const del = (page: Page, url: string) =>
  page.request.delete(`/api${url}`, { headers: CSRF, failOnStatusCode: true });

async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

async function login(page: Page, email: string) {
  const data = { email, password: E2E_PASSWORD };
  const res = await page.request.post('/api/auth/login', { headers: CSRF, data });
  expect(res.status()).toBe(200);
}

let made: string[] = [];
test.beforeEach(async ({ page }) => {
  made = [];
  await login(page, E2E_EMAIL);
  const companyId = seeded().companyId;
  const tag = test.info().project.name;
  for (const f of [
    { key: `cep_${tag}`, label: 'CEP da entrega', type: 'text' },
    { key: `origem_${tag}`, label: 'Origem', type: 'select', options: ['Site', 'Loja'] },
  ]) {
    made.push(`/deal-fields/${(await post(page, '/deal-fields', { companyId, ...f })).id}`);
  }
});
test.afterEach(async ({ page }) => {
  for (const url of made.reverse()) await del(page, url);
});

test('the block fills owner, date and fields, and "Testar" says them (1, 7)', async ({ page }) => {
  const { companyId } = seeded();
  const bot = await post(page, '/bot-agents', {
    companyId,
    name: `Dados ${test.info().project.name}`,
  });
  made.push(`/bot-agents/${bot.id}`);
  const steps = {
    oi: { type: 'deal', title: { from: 'text', text: 'Pedido' }, next: 'fim' },
    fim: { type: 'end' },
  };
  await page.request.patch(`/api/bot-agents/${bot.id}`, {
    headers: CSRF,
    data: { flow: { version: 2, start: 'oi', steps } },
    failOnStatusCode: true,
  });
  await page.goto(`/bots/${bot.id}`);
  await page.locator('.react-flow__node[data-id="oi"]').click();
  const panel = page.getByRole('dialog', { name: 'Negócio · oi' });
  // the inputs of a datum show only after a choice
  await expect(panel.getByLabel('Dias a partir de hoje')).toHaveCount(0);
  const owner = panel.getByRole('combobox', { name: 'Responsável', exact: true });
  await expect(owner.locator('option:checked')).toHaveText('Ninguém');
  await owner.selectOption({ index: 1 });
  const name = await owner.locator('option:checked').innerText();
  await panel.getByLabel('Previsão de fechamento').selectOption({ label: 'Daqui a alguns dias' });
  await panel.getByLabel('Dias a partir de hoje').fill('10');
  const add = panel.getByLabel('Adicionar campo do negócio');
  await add.selectOption({ label: 'Origem' });
  await expect(add.locator('option', { hasText: 'Origem' })).toHaveCount(0);
  await panel
    .getByRole('combobox', { name: 'Origem', exact: true })
    .selectOption({ label: 'Loja' });
  await add.selectOption({ label: 'CEP da entrega' });
  await panel.getByLabel('Valor de CEP da entrega').fill('01310-100');
  await fits(page);
  await shot(page, 'deal-data-block');
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();

  // it comes back as it was left, and a field is taken out by its own button
  await page.reload();
  await page.locator('.react-flow__node[data-id="oi"]').click();
  await expect(
    panel.getByRole('combobox', { name: 'Origem', exact: true }).locator('option:checked'),
  ).toHaveText('Loja');
  await expect(owner.locator('option:checked')).toHaveText(name);
  await panel.getByRole('button', { name: 'Remover o campo Origem' }).click();
  await expect(panel.getByRole('combobox', { name: 'Origem', exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Fechar' }).click();

  await page
    .getByRole('toolbar', { name: 'Quadro do fluxo' })
    .getByRole('button', { name: 'Testar' })
    .click();
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByRole('button', { name: 'Começar teste' }).click();
  await expect(tester).toContainText('Criaria o negócio Pedido');
  await expect(tester).toContainText(`responsável ${name}`);
  await expect(tester).toContainText('campos: CEP da entrega 01310-100');
  await fits(page);
  await shot(page, 'deal-data-test');
});

test('an agent gets "Dados do negócio" with a deal tool, nothing picked at first (8)', async ({
  page,
}) => {
  const { companyId } = seeded();
  await login(page, E2E_MASTER_EMAIL);
  const conn = await post(page, '/ai-connections', {
    name: `Dados ${test.info().project.name}`,
    preset: 'custom',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'sk-e2e-deal-data',
  });
  made.push(`/ai-connections/${conn.id}`);
  const agent = await post(page, '/ai-agents', {
    companyId,
    name: `Dados ${test.info().project.name}`,
  });
  made.push(`/ai-agents/${agent.id}`);
  await page.request.patch(`/api/ai-agents/${agent.id}`, {
    headers: CSRF,
    data: { connectionId: conn.id, model: 'modelo-a' },
    failOnStatusCode: true,
  });
  await page.goto(`/bots/ai/${agent.id}`);
  const tools = page.getByRole('region', { name: 'Ferramentas', exact: true });
  await expect(tools.getByText('Dados do negócio')).toHaveCount(0);
  await tools.getByRole('switch', { name: /^Criar negócio/ }).check();
  const picks = tools.getByRole('combobox', { name: 'Dados do negócio' });
  for (const label of ['Responsável', 'CEP da entrega']) {
    await picks.fill(label);
    await page.getByRole('option', { name: label }).click();
  }
  await picks.press('Escape');
  await picks.scrollIntoViewIfNeeded();
  await fits(page);
  await shot(page, 'deal-data-agent');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Salvo.');
  const saved = await (await page.request.get(`/api/ai-agents/${agent.id}`)).json();
  expect((saved as { crm: { dealFields: string[] } }).crm.dealFields).toEqual([
    '$owner',
    `cep_${test.info().project.name}`,
  ]);
});
