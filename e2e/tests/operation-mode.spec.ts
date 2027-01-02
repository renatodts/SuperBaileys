import { expect, type Page, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_SUPER_EMAIL, moreOption, toastSaying } from '../fixtures.js';

// 91-operation-mode: the setup's cards, and the panel in each mode. Personal takes one active
// workspace, so the test archives the others while it runs and puts everything back.

const headers = { 'x-sb-csrf': '1' };
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/mode-${name}-${test.info().project.name}.png`,
      fullPage: true,
    });
};

test('the setup asks how it will be used (criterion 7)', async ({ page }) => {
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/setup', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { needed: true } });
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 403, json: { error: 'invalid_code' } });
  });
  await page.goto('/setup');
  const modes = page.getByRole('group', { name: 'Como você vai usar?' });
  await expect(modes.getByRole('radio')).toHaveCount(2);
  await expect(modes.getByRole('radio', { checked: true })).toHaveCount(0);
  await shot(page, 'setup-empty');
  // side by side, or a list on a phone; never wider than the screen
  const tops = await page
    .locator('.mode-card')
    .evaluateAll((l) => new Set(l.map((e) => Math.round(e.getBoundingClientRect().top))).size);
  expect(tops).toBe(test.info().project.name === 'phone' ? 2 : 1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

  await modes.getByRole('radio', { name: 'Workspaces' }).check();
  await page.keyboard.press('ArrowRight');
  await expect(modes.getByRole('radio', { name: 'Pessoal' })).toBeChecked();
  await page.getByLabel('Nome do seu workspace').fill('Ana');
  await page.getByLabel('Código de instalação').fill('abc');
  await page.getByLabel('Seu nome', { exact: true }).fill('Ana');
  await page.getByLabel('E-mail').fill('ana@x.com');
  await page.getByLabel('Senha').fill('uma senha bem longa');
  await page.getByLabel('Moeda').selectOption({ label: 'Dólar americano (US$)' });
  await shot(page, 'setup');
  await page.getByRole('button', { name: 'Criar super-admin' }).click();
  await expect(page.locator('p.error[role="alert"]')).toBeVisible();
  expect(sent).toMatchObject({
    mode: 'personal',
    workspaceName: 'Ana',
    code: 'abc',
    currency: 'USD',
  });
});

// its own time, also when the test ran out of it: every later spec needs the other workspaces
let restore: (() => Promise<void>) | null = null;
test.afterEach(async () => {
  const back = restore;
  restore = null;
  await back?.();
});

test('each mode shows only what it has (criteria 8 to 12)', async ({ page }) => {
  test.setTimeout(90_000);
  const send = async (method: 'post' | 'put', path: string, data: object = {}) => {
    const r = await page.request[method](`/api${path}`, { headers, data });
    expect(r.ok(), path).toBe(true);
    return r.json();
  };
  await send('post', '/auth/login', { email: E2E_SUPER_EMAIL, password: E2E_PASSWORD });
  const list: { id: string; status: string }[] = await (
    await page.request.get('/api/admin/workspaces')
  ).json();
  const others = list.filter((a) => a.status === 'active');
  const name = `Modo ${test.info().project.name} ${test.info().retry}`;
  const mine: { id: string } = await send('post', '/admin/workspaces', { name, join: true });
  const tabs = page.locator('.settings-body .tabs button');
  const main = page.getByRole('main');
  const save = page.getByRole('button', { name: 'Salvar' });
  let dropAi = async () => {};
  restore = async () => {
    await dropAi();
    await send('put', '/admin/mode', { mode: 'workspaces' });
    for (const w of others) await send('post', `/admin/workspaces/${w.id}/unarchive`);
    await send('post', `/admin/workspaces/${mine.id}/archive`);
  };

  // the tab it had: the link still opens where it is now (136-installation-tab criterion 2)
  await page.goto('/settings/platform?tab=mode');
  await expect(page).toHaveURL(/tab=installation/);
  await expect(main.getByRole('combobox', { name: 'Moeda' })).toBeVisible();
  await expect(main.getByRole('switch', { name: 'Marca SuperBaileys' })).toBeVisible();
  await shot(page, 'installation');
  const change = page.getByRole('button', { name: 'Mudar modo' });
  await change.click();
  const personal = page.getByRole('radio', { name: 'Pessoal' });
  await expect(page.getByRole('radio', { name: 'Workspaces' })).toBeChecked();
  await expect(main.getByText(/Precisa de um só workspace ativo\. Hoje são \d+\./)).toBeVisible();
  await shot(page, 'blocked');
  // a blocked mode says why, by the mouse and by the keyboard, and stays unpicked (criterion 14)
  const help = main.getByRole('status').filter({ hasText: 'Ainda não dá para mudar' });
  // `force`: it is `aria-disabled`, which Playwright would wait on
  await personal.click({ force: true });
  await expect(help).toContainText('Ainda não dá para mudar para Pessoal');
  await expect(help).toBeInViewport();
  await shot(page, 'blocked-help');
  await expect(page.getByRole('radio', { name: 'Workspaces' })).toBeChecked();
  await expect(save).toBeDisabled();
  await help.getByRole('link', { name: 'Ver workspaces' }).click();
  await expect(page.getByRole('button', { name: 'Novo workspace' })).toBeVisible();

  for (const w of others) await send('post', `/admin/workspaces/${w.id}/archive`);
  await page.goto('/settings/platform?tab=installation');
  await change.click();
  await personal.check();
  await shot(page, 'picked');
  // left without saving, it opens again with the one in use (136-installation-tab criterion 4)
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await change.click();
  await expect(page.getByRole('radio', { name: 'Workspaces' })).toBeChecked();
  await personal.check();
  // refused, it stays open and says why
  await page.route('**/api/admin/mode', (r) =>
    r.request().method() === 'PUT' ? r.fulfill({ status: 500, json: {} }) : r.fallback(),
  );
  await save.click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await page.unroute('**/api/admin/mode');
  await save.click();
  await expect(toastSaying(page, 'Modo de operação salvo.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(main.getByRole('region', { name: 'Modo de operação' })).toContainText('Pessoal');
  await expect(tabs.filter({ hasText: /^Workspaces$/ })).toHaveCount(0);
  await shot(page, 'personal');
  await page.goto('/settings/workspace');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Workspace');
  await expect(tabs).toHaveText(['Dados', 'Auditoria']);
  await expect(main.getByRole('combobox')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Nome do workspace' }).fill(`${name} nova`);
  await save.click();
  await expect(toastSaying(page, 'Workspace salvo.')).toBeVisible();
  await shot(page, 'personal-details');

  // one brand, with no picker, until the workspace has its own
  await page.goto('/settings/brand');
  await expect(page.getByLabel('Nome do app')).toBeVisible();
  await expect(main.getByRole('combobox')).toHaveCount(0);
  await page.goto('/settings/people');
  await expect(page.getByRole('table', { name: 'Equipe' })).toBeVisible();
  await expect(main.getByRole('combobox')).toHaveCount(0);

  // a connection is on or off here, with no list of workspaces (121-ai-connections-layout)
  const ai: { id: string } = await send('post', '/admin/ai/connections', {
    name,
    preset: 'openai',
  });
  dropAi = async () => {
    await page.request.delete(`/api/admin/ai/connections/${ai.id}`, { headers });
  };
  await page.goto('/settings/ai');
  const card = page.getByRole('region', { name, exact: true });
  await expect(card.getByRole('button', { name: 'Testar' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Escolher workspaces' })).toHaveCount(0);
  await moreOption(card, 'Desativar neste workspace');
  await expect(toastSaying(page, `${name} foi desativada.`)).toBeVisible();
  const activate = card.getByRole('button', { name: 'Ativar neste workspace' });
  await expect(activate).toBeFocused();
  await expect(card.getByRole('button')).toHaveCount(1);
  await shot(page, 'personal-connections');
  await activate.click();
  await expect(toastSaying(page, `${name} está ativa.`)).toBeVisible();
  await expect(card.getByRole('button', { name: 'Testar' })).toBeVisible();

  await page.goto('/numbers');
  await page.getByRole('button', { name: 'Novo número' }).first().click();
  await expect(page.getByRole('dialog').getByRole('combobox')).toHaveCount(0);
});

test('on a phone every press on a blocked mode brings its reason into view @phone (criterion 14)', async ({
  page,
}) => {
  await page.request.post('/api/auth/login', {
    headers,
    data: { email: E2E_SUPER_EMAIL, password: E2E_PASSWORD },
  });
  await page.goto('/settings/platform?tab=installation');
  await page.getByRole('button', { name: 'Mudar modo' }).click();
  const personal = page.getByRole('radio', { name: 'Pessoal' });
  const help = page.locator('.mode-help');
  for (let press = 0; press < 2; press++) {
    await page.locator('.modal-head').scrollIntoViewIfNeeded();
    await personal.click({ force: true });
    await expect(help).toBeInViewport({ ratio: 1 });
  }
});
