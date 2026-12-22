import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

// 45-default-org: the default agency and its two companies, managed in Settings › Agency.
// Nothing here changes the seed; a new agency ends blocked.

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

const agencyPicker = (page: Page) =>
  page.getByRole('main').getByRole('combobox', { name: 'Agência' });

test('an agency is picked and edited; "Nova agência" keeps the error inside the dialog (criteria 9, 12, 16)', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/settings\/agency\?tab=details/);
  await agencyPicker(page).selectOption({ label: 'Agência E2E' });
  const form = page.getByRole('form', { name: 'Editar Agência E2E' });
  await expect(form).toContainText('Principal');

  await page.getByRole('button', { name: 'Nova agência' }).click();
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

  await form.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.locator('p.ok[role="status"]')).toHaveText('Agência salva.');
  await page.reload();
  await expect(agencyPicker(page).locator('option:checked')).toHaveText('Agência E2E');
  // the super-admin does not work in it: its companies and people stay closed
  await expect(page.locator('.settings-body .tabs button')).toHaveText(['Dados']);
});

test('a new agency of the super-admin opens with every tab; blocked, only its details', async ({
  page,
}, info) => {
  const name = `Nova ${info.project.name} ${info.retry}`;
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/agency');
  await page.getByRole('button', { name: 'Nova agência' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova agência' });
  await dialog.getByLabel('Nome', { exact: true }).fill(name);
  await dialog.getByLabel('Eu serei o master desta agência').check();
  await dialog.getByRole('button', { name: 'Criar agência' }).click();
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(name);
  const tabs = page.locator('.settings-body .tabs button');
  await expect(tabs).toHaveText(['Dados', 'Empresas', 'Masters', 'Auditoria']);
  await tabs.filter({ hasText: 'Masters' }).click();
  await expect(page.getByRole('table', { name: 'Masters' }).getByRole('row')).toHaveCount(2);

  // another agency on the way: from Masters to the one tab it has, and back
  await agencyPicker(page).selectOption({ label: 'Agência E2E' });
  await expect(tabs).toHaveText(['Dados']);
  await expect(page.getByRole('form', { name: 'Editar Agência E2E' })).toBeVisible();
  await agencyPicker(page).selectOption({ label: name });
  await expect(tabs).toHaveCount(4);
  await tabs.filter({ hasText: 'Dados' }).click();
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/agency-own-${info.project.name}.png` });

  // blocking also gives the super-admin of the other tests their one agency-less session back
  await page.getByRole('button', { name: 'Bloquear' }).click();
  await page
    .getByRole('dialog', { name: 'Bloquear' })
    .getByRole('button', { name: 'Bloquear' })
    .click();
  await expect(page.getByRole('button', { name: 'Desbloquear' })).toBeVisible();
  await expect(tabs).toHaveText(['Dados']);
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(`${name} · Bloqueada`);
});

test('companies list with the default badge; rename in a dialog (criteria 10, 15)', async ({
  page,
}) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/settings/agency');
  const companies = page.getByRole('table', { name: 'Empresas' });
  await expect(companies.getByRole('row').filter({ hasText: 'Romantize' })).toContainText(
    'Principal',
  );
  await companies.getByRole('button', { name: 'Editar Outra Empresa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Editar Outra Empresa' });
  await expect(dialog.getByLabel('Nome da empresa')).toHaveValue('Outra Empresa');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.locator('p.ok[role="status"]')).toHaveText('Empresa salva.');
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Nova empresa' }).click();
  const add = page.getByRole('dialog', { name: 'Nova empresa' });
  await expect(add.getByLabel('Nome da empresa')).toHaveValue('');
  await add.getByRole('button', { name: 'Cancelar' }).click();
  await expect(add).toHaveCount(0);
});

test('"Convidar pessoa" opens a dialog (criterion 17)', async ({ page }) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/settings/people');
  const picker = page.getByRole('main').getByRole('combobox', { name: 'Empresa' });
  await picker.selectOption({ label: 'Outra Empresa' });
  await page.getByRole('button', { name: 'Convidar pessoa' }).click();
  // the picked company is the one of the invitation
  await expect(page.getByRole('dialog', { name: 'Convidar para Outra Empresa' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).click();
  // with every company on screen, it asks
  await picker.selectOption({ label: 'Todas as empresas' });
  await page.getByRole('button', { name: 'Convidar pessoa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Convidar pessoa' });
  await expect(dialog.getByLabel('E-mail')).toBeVisible();
  await expect(dialog.locator('select[name="companyId"]')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
});

test('a refused block shows its error on the agency (review F3, criterion 16)', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.route('**/api/admin/agencies/*/block', (route) =>
    route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' }),
  );
  await page.goto('/settings/agency');
  await agencyPicker(page).selectOption({ label: 'Agência E2E' });
  const panel = page.locator('.settings-tab');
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
