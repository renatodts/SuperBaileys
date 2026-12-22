import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 54-number-bot: a number's one bot is chosen on its card; the bot's page only says where it is
// in use. Works in the second company with its own number, so other specs keep their seed.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test('picks, changes and removes the bot of a number on its card (1, 7, 8, 9)', async ({
  page,
}, info) => {
  await login(page);
  const companyId = seeded().otherCompanyId;
  const tag = `${info.project.name} ${info.retry}`;
  const post = async (url: string, data: object) => {
    const res = await page.request.post(`/api${url}`, { headers: CSRF, data });
    expect(res.status()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const label = `Balcão ${tag}`;
  const bot = `Recepção ${tag}`;
  await post('/numbers', { companyId, label });
  const botId = await post('/bot-agents', { companyId, name: bot });

  // unused: the page says so and has no control that links numbers
  await page.goto(`/bots/${botId}`);
  const uses = page.getByRole('region', { name: 'Onde está em uso' });
  await expect(uses).toContainText('Nenhum número, fila ou grupo usa este bot.');
  await expect(uses.getByRole('switch')).toHaveCount(0);
  await expect(uses.getByRole('button')).toHaveCount(0);
  await uses.getByRole('link', { name: 'Ir para Números' }).click();

  const card = page.getByRole('region', { name: label });
  await expect(card).toContainText('Sem bot');
  await card.getByRole('button', { name: `Escolher bot: ${label}` }).click();
  const dialog = page.getByRole('dialog', { name: `Bot do número: ${label}` });
  const select = dialog.getByRole('combobox', { name: 'Bot' });
  await expect(select).toHaveValue('');
  await select.selectOption({ label: `${bot} (inativo)` });

  // a refusal stays in the dialog and the card does not change
  await page.route('**/api/numbers/*/bot', (route) =>
    route.fulfill({ status: 422, json: { error: 'invalid_agent' } }),
  );
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Esse fluxo não existe mais');
  await expect(card).toContainText('Sem bot');
  await page.unroute('**/api/numbers/*/bot');

  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('link', { name: bot })).toBeVisible();
  await expect(card).toContainText('Inativo');
  await page.screenshot({ path: `.results/number-bot-${info.project.name}.png` });

  await card.getByRole('link', { name: bot }).click();
  await expect(uses.getByRole('listitem')).toHaveText([label]);
  // a group that answers with this bot links to its conversation (8)
  const { groupConversationId } = seeded();
  await page.route(`**/api/bot-agents/${botId}`, async (route) => {
    const res = await route.fetch();
    const groups = [{ conversationId: groupConversationId, name: 'Clientes VIP' }];
    await route.fulfill({ response: res, json: { ...(await res.json()), groups } });
  });
  await page.reload();
  await expect(uses.getByRole('listitem')).toHaveText([label, 'Clientes VIP']);
  await expect(uses.getByRole('link', { name: 'Clientes VIP' })).toHaveAttribute(
    'href',
    `/?c=${groupConversationId}`,
  );
  await uses.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `.results/number-bot-uses-${info.project.name}.png` });

  await page.goto('/numbers');
  await card.getByRole('button', { name: `Trocar bot: ${label}` }).click();
  await expect(select).toHaveValue(botId);
  // saving without a new choice writes nothing (a colleague may have changed it meanwhile)
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/bot')) writes += 1;
  });
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toBe(0);
  await card.getByRole('button', { name: `Trocar bot: ${label}` }).click();
  await select.selectOption({ label: 'Sem bot' });
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(card).toContainText('Sem bot');
});

test('a bot list that fails to load offers no choice (7)', async ({ page }) => {
  await login(page);
  await page.route('**/api/bot-agents?*', (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto('/numbers');
  await page.getByRole('button', { name: 'Escolher bot: Loja', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Bot do número: Loja' });
  await expect(dialog.getByRole('alert')).toContainText('Não foi possível carregar os bots.');
  await expect(dialog.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await expect(dialog.getByRole('link')).toHaveCount(0);
});

test('who does not manage the company sees the bot but no choice (7)', async ({ page }) => {
  await login(page);
  await page.route('**/api/numbers', async (route) => {
    const res = await route.fetch();
    const list = (await res.json()) as object[];
    await route.fulfill({ response: res, json: list.map((n) => ({ ...n, canManage: false })) });
  });
  await page.goto('/numbers');
  const card = page.getByRole('region', { name: 'Loja', exact: true });
  await expect(card).toContainText('Bot');
  await expect(page.getByRole('button', { name: /(Escolher|Trocar) bot/ })).toHaveCount(0);
});
