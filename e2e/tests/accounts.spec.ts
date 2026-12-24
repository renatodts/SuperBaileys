import { expect, type Page, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_SUPER_EMAIL, moreOption } from '../fixtures.js';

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
  page.getByRole('main').getByRole('combobox', { name: 'Organização' });

test('a new agency of the super-admin opens with every tab; blocked, only its details @phone', async ({
  page,
}, info) => {
  const name = `Nova ${info.project.name} ${info.retry}`;
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/agency');
  await page.getByRole('button', { name: 'Nova organização' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova organização' });
  await dialog.getByLabel('Nome', { exact: true }).fill(name);
  await dialog.getByLabel('Eu serei o master desta organização').check();
  await dialog.getByRole('button', { name: 'Criar organização' }).click();
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(name);
  const tabs = page.locator('.settings-body .tabs button');
  await expect(tabs).toHaveText(['Dados', 'Workspaces', 'Masters', 'Auditoria']);
  await tabs.filter({ hasText: 'Masters' }).click();
  await expect(page.getByRole('table', { name: 'Masters' }).getByRole('row')).toHaveCount(2);
  // the button stays beside the picker in every tab, in one line at both sizes
  const add = page.getByRole('button', { name: 'Nova organização' });
  const [a, b] = await Promise.all([agencyPicker(page).boundingBox(), add.boundingBox()]);
  if (!a || !b) throw new Error('not on screen');
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(3);

  // another agency on the way: from Masters to its details alone, and back
  await agencyPicker(page).selectOption({ label: 'Agência E2E' });
  await expect(tabs).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Editar Agência E2E' })).toBeVisible();
  await agencyPicker(page).selectOption({ label: name });
  await expect(tabs).toHaveCount(4);
  await tabs.filter({ hasText: 'Dados' }).click();
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/agency-own-${info.project.name}.png` });

  // blocking also gives the super-admin of the other tests their one agency-less session back
  await moreOption(page, 'Bloquear');
  await page
    .getByRole('dialog', { name: 'Bloquear' })
    .getByRole('button', { name: 'Bloquear' })
    .click();
  await expect(page.getByRole('button', { name: 'Desbloquear' })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(`${name} · Bloqueada`);
  // back, with its tabs; then blocked again with no agency in the address
  await page.getByRole('button', { name: 'Desbloquear' }).click();
  await expect(tabs).toHaveCount(4);
  await page.goto('/settings/agency');
  await moreOption(page, 'Bloquear');
  await page
    .getByRole('dialog', { name: 'Bloquear' })
    .getByRole('button', { name: 'Bloquear' })
    .click();
  await expect(tabs).toHaveCount(0);
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(`${name} · Bloqueada`);
});

test('the super-admin limits a workspace in Platform (118 criterion 12) @phone', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/platform?tab=workspaces');
  const row = page.getByRole('table', { name: 'Workspaces' }).getByRole('row').nth(1);
  const people = async (value: string) => {
    await row.getByRole('button', { name: /^Limites de/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Pessoas').fill(value);
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog).toHaveCount(0);
  };
  await people('90');
  await expect(row).toContainText('de 90 pessoas');
  await people('');
  await expect(row).not.toContainText('de 90');
});
