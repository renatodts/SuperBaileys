import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

// 45-default-org: one level shown as a card, management in dialogs. These tests
// see one agency (the default) with two companies; nothing here changes the seed.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

// a list still being read when a test ends
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'wait' }));

/** Hides the seed's agency with no company (no-company.spec), so Admin shows a single one. */
async function oneAgency(page: Page) {
  await page.route('**/api/admin/agencies', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const all = (await response.json()) as { name: string }[];
    await route.fulfill({ response, json: all.filter((a) => a.name !== 'Agência Nova') });
  });
}

test('one agency is a card; "Nova agência" keeps the error inside the dialog (criteria 9, 12, 16)', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await oneAgency(page);
  await page.goto('/admin');
  const card = page.getByRole('region', { name: 'Agência Agência E2E' });
  await expect(card).toBeVisible();
  await expect(page.locator('table.agencies')).toHaveCount(0);

  await page.getByRole('button', { name: 'Adicionar agência' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova agência' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Nome', { exact: true }).fill('Agência E2E');
  await expect(dialog.getByLabel('Identificador')).toHaveValue('agencia-e2e');
  await dialog.getByLabel('Identificador').fill('e2e');
  await expect(dialog.getByLabel('E-mail do primeiro master')).toBeVisible();
  await dialog.getByLabel('Eu serei o master desta agência').check();
  await expect(dialog.getByLabel('E-mail do primeiro master')).toHaveCount(0);
  // the seed already uses the identifier: refused, the dialog stays with what was typed
  await dialog.getByRole('button', { name: 'Criar agência' }).click();
  await expect(dialog.locator('p.error[role="alert"]')).toBeVisible();
  await expect(dialog.getByLabel('Identificador')).toHaveValue('e2e');
  await expect(page.locator('p.ok[role="status"]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);

  // "Editar" opens the side panel with the agency's form
  await card.getByRole('button', { name: 'Editar' }).click();
  const panel = page.getByRole('dialog', { name: 'Editar Agência E2E' });
  await expect(panel.getByRole('form', { name: 'Editar agência' })).toBeVisible();
  await panel.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.locator('p.ok[role="status"]')).toHaveText('Agência salva.');
  await expect(panel).toBeHidden();
});

test('companies list with the default badge; rename in a dialog (criteria 10, 15)', async ({
  page,
}) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/team');
  const companies = page.getByRole('region', { name: 'Empresas' });
  await expect(companies.getByRole('row').filter({ hasText: 'Romantize' })).toContainText(
    'Principal',
  );
  await companies.getByRole('button', { name: 'Renomear Outra Empresa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Renomear empresa' });
  await expect(dialog.getByLabel('Nome da empresa')).toHaveValue('Outra Empresa');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.locator('p.ok[role="status"]')).toHaveText('Empresa renomeada.');
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Adicionar empresa' }).click();
  const add = page.getByRole('dialog', { name: 'Nova empresa' });
  await expect(add.getByLabel('Nome da empresa')).toHaveValue('');
  await add.getByRole('button', { name: 'Cancelar' }).click();
  await expect(add).toHaveCount(0);
});

test('"Convidar pessoa" opens a dialog (criterion 17)', async ({ page }) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/team');
  await page.getByRole('button', { name: 'Pessoas' }).click();
  await page.getByRole('button', { name: 'Convidar pessoa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Convidar pessoa' });
  await expect(dialog.getByLabel('E-mail')).toBeVisible();
  // two companies: the company is chosen
  await expect(dialog.locator('select[name="companyId"]')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
});

test('a refused block shows its error inside the agency panel (review F3, criterion 16)', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await oneAgency(page);
  await page.route('**/api/admin/agencies/*/block', (route) =>
    route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' }),
  );
  await page.goto('/admin');
  await page
    .getByRole('region', { name: 'Agência Agência E2E' })
    .getByRole('button', {
      name: 'Editar',
    })
    .click();
  const panel = page.getByRole('dialog', { name: 'Editar Agência E2E' });
  await panel.getByRole('button', { name: 'Bloquear' }).click();
  await page
    .getByRole('dialog', { name: 'Bloquear' })
    .getByRole('button', { name: 'Bloquear' })
    .click();
  await expect(panel.locator('p.error[role="alert"]')).toHaveText(
    'Você não tem permissão para isso.',
  );
  await expect(panel.getByText('Ativa', { exact: true })).toBeVisible();
});
