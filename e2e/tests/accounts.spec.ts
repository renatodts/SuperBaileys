import { expect, type Page, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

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

test('a new agency of the super-admin opens with every tab; blocked, only its details @phone', async ({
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
  // the button stays beside the picker in every tab, in one line at both sizes
  const add = page.getByRole('button', { name: 'Nova agência' });
  const [a, b] = await Promise.all([agencyPicker(page).boundingBox(), add.boundingBox()]);
  if (!a || !b) throw new Error('not on screen');
  expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(3);

  // another agency on the way: from Masters to the two tabs it has, and back
  await agencyPicker(page).selectOption({ label: 'Agência E2E' });
  await expect(tabs).toHaveText(['Dados', 'Domínio']);
  const form = page.getByRole('form', { name: 'Editar Agência E2E' });
  // its domain opens in a tab, which a reload keeps; what was typed is asked about first
  await form.getByLabel('Nome').fill('Outro nome');
  await form.getByRole('button', { name: 'Gerenciar domínio' }).click();
  const ask = page.getByRole('dialog', { name: 'Sair sem salvar' });
  await ask.getByRole('button', { name: 'Cancelar' }).click();
  await expect(form.getByLabel('Nome')).toHaveValue('Outro nome');
  await form.getByRole('button', { name: 'Gerenciar domínio' }).click();
  await ask.getByRole('button', { name: 'Sair sem salvar' }).click();
  await expect(page.getByRole('button', { name: 'Cadastrar domínio' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Cadastrar domínio' })).toBeVisible();
  await agencyPicker(page).selectOption({ label: name });
  await expect(tabs).toHaveCount(4);
  await tabs.filter({ hasText: 'Dados' }).click();
  // of an agency of theirs, it opens in Brand and domain on that agency
  await page.getByRole('button', { name: 'Gerenciar domínio' }).click();
  await page.waitForURL(/\/settings\/brand\?tab=domain&company=agency/);
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(name);
  await expect(page.getByRole('button', { name: 'Cadastrar domínio' })).toBeVisible();
  await page.goBack();
  await expect(tabs).toHaveCount(4);
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/agency-own-${info.project.name}.png` });

  // blocking also gives the super-admin of the other tests their one agency-less session back
  await page.getByRole('button', { name: 'Bloquear' }).click();
  await page
    .getByRole('dialog', { name: 'Bloquear' })
    .getByRole('button', { name: 'Bloquear' })
    .click();
  await expect(page.getByRole('button', { name: 'Desbloquear' })).toBeVisible();
  await expect(tabs).toHaveText(['Dados', 'Domínio']);
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(`${name} · Bloqueada`);
  // back, with its tabs; then blocked again with no agency in the address
  await page.getByRole('button', { name: 'Desbloquear' }).click();
  await expect(tabs).toHaveCount(4);
  await page.goto('/settings/agency');
  await page.getByRole('button', { name: 'Bloquear' }).click();
  await page
    .getByRole('dialog', { name: 'Bloquear' })
    .getByRole('button', { name: 'Bloquear' })
    .click();
  await expect(tabs).toHaveText(['Dados', 'Domínio']);
  await expect(agencyPicker(page).locator('option:checked')).toHaveText(`${name} · Bloqueada`);
});
