import { expect, type Page, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_SUPER_EMAIL, toastSaying } from '../fixtures.js';

// 91-operation-mode: the setup's cards, and the panel in each mode. A smaller mode takes one active
// agency, so the test blocks the others while it runs and puts everything back.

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
    mode: 'individual',
    companyName: 'Ana',
    code: 'abc',
    currency: 'USD',
  });
});

// its own time, also when the test ran out of it: every later spec needs the other agencies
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
    await page.request.get('/api/admin/agencies')
  ).json();
  const others = list.filter((a) => a.status === 'active');
  const name = `Modo ${test.info().project.name} ${test.info().retry}`;
  const { agency } = await send('post', '/admin/agencies', {
    name,
    slug: `modo-${test.info().project.name}-${Date.now()}`,
    masterSelf: true,
  });
  await send('post', '/me/agency', { agencyId: agency.id });
  const tabs = page.locator('.settings-body .tabs button');
  const main = page.getByRole('main');
  const save = page.getByRole('button', { name: 'Salvar' });
  restore = async () => {
    await send('put', '/admin/mode', { mode: 'agencies' });
    for (const a of others) await send('post', `/admin/agencies/${a.id}/unblock`);
    await send('post', `/admin/agencies/${agency.id}/block`);
  };

  await page.goto('/settings/platform?tab=mode');
  await expect(page.getByRole('radio', { name: 'Várias organizações' })).toBeChecked();
  await expect(main.getByText(/Precisa de uma só organização ativa\. Hoje são \d+\./)).toHaveCount(
    2,
  );
  await shot(page, 'blocked');
  // a blocked mode says why, by the mouse and by the keyboard, and stays unpicked (criterion 14)
  const help = main.getByRole('status').filter({ hasText: 'Ainda não dá para mudar' });
  // `force`: it is `aria-disabled`, which Playwright would wait on
  await page.getByRole('radio', { name: 'Workspaces' }).click({ force: true });
  await expect(help).toContainText('Ainda não dá para mudar para Workspaces');
  await expect(help).toBeInViewport();
  await shot(page, 'blocked-help');
  await page.keyboard.press('ArrowLeft');
  await expect(help).toContainText('Ainda não dá para mudar para Pessoal');
  await expect(page.getByRole('radio', { name: 'Várias organizações' })).toBeChecked();
  await expect(save).toBeDisabled();
  await help.getByRole('link', { name: 'Ver organizações' }).click();
  await expect(page.getByRole('button', { name: /^Mais opções de/ })).toBeVisible();
  await page.goto('/settings/platform?tab=mode');

  for (const a of others) await send('post', `/admin/agencies/${a.id}/block`);
  await page.reload();
  await page.getByRole('radio', { name: 'Workspaces' }).check();
  await expect(main.getByText(/deixa de aparecer aqui/)).toBeVisible();
  await shot(page, 'leaving-agencies');
  await save.click();
  await expect(toastSaying(page, 'Modo de operação salvo.')).toBeVisible();
  // a mode for one organization no longer offers the one for several
  await expect(main.getByRole('radio')).toHaveCount(2);
  await shot(page, 'business');
  await page.goto('/settings/agency');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Workspaces');
  await expect(tabs).toHaveText(['Workspaces', 'Masters', 'Auditoria', 'Dados']);
  await expect(page.getByRole('button', { name: 'Novo workspace' })).toBeVisible();
  await shot(page, 'business-companies');
  await tabs.filter({ hasText: 'Dados' }).click();
  await expect(page.getByRole('form', { name: `Editar ${name}` })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nova organização' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Mais opções de/ })).toHaveCount(0);
  await expect(main.getByRole('combobox')).toHaveCount(0);
  await shot(page, 'business-details');
  await save.click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();

  await page.goto('/settings/platform?tab=mode');
  await page.getByRole('radio', { name: 'Pessoal' }).check();
  await save.click();
  await expect(toastSaying(page, 'Modo de operação salvo.')).toBeVisible();
  await shot(page, 'individual');
  await page.goto('/settings/agency');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Workspace');
  await expect(tabs).toHaveText(['Dados', 'Masters', 'Auditoria']);
  await page.getByRole('textbox', { name: 'Nome do workspace' }).fill(`${name} nova`);
  await save.click();
  await expect(toastSaying(page, 'Workspace salvo.')).toBeVisible();
  await shot(page, 'individual-details');
  // the agency had the same name and follows
  const me = await (await page.request.get('/api/me')).json();
  expect(me.agencies[0].name).toBe(`${name} nova`);

  // one brand, with no picker, until the company has its own
  await page.goto('/settings/brand');
  await expect(page.getByLabel('Nome do app')).toBeVisible();
  await expect(main.getByRole('combobox')).toHaveCount(0);
  await shot(page, 'individual-brand');
  await page.goto('/settings/people');
  await expect(page.getByRole('table', { name: 'Equipe' })).toBeVisible();
  await expect(main.getByRole('combobox')).toHaveCount(0);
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
  await page.goto('/settings/platform?tab=mode');
  const individual = page.getByRole('radio', { name: 'Pessoal' });
  const help = page.locator('.mode-help');
  for (let press = 0; press < 2; press++) {
    await page.locator('.settings-tabs').scrollIntoViewIfNeeded();
    await individual.click({ force: true });
    await expect(help).toBeInViewport({ ratio: 1 });
  }
});
