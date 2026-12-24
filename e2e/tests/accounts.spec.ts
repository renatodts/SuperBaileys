import { expect, type Page, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

// The workspaces of the installation, managed in Settings › Platform › Workspaces.
// Nothing here changes the seed; a new workspace ends archived.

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

const row = (page: Page, name: string) =>
  page.getByRole('table', { name: 'Workspaces' }).getByRole('row').filter({ hasText: name });
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/workspaces-${name}-${test.info().project.name}.png`,
    });
};

test('the super-admin makes a workspace, invites who manages it, joins and archives it (118 criteria 24, 27, 28) @phone', async ({
  page,
}, info) => {
  const name = `Nova ${info.project.name} ${info.retry}`;
  await login(page, E2E_SUPER_EMAIL);
  // the old address of the organizations
  await page.goto('/settings/agency');
  await expect(page).toHaveURL(/\/settings\/platform\?tab=workspaces/);
  await page.getByRole('button', { name: 'Novo workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'Novo workspace' });
  await dialog.getByLabel('Nome', { exact: true }).fill(name);
  await dialog.getByRole('switch', { name: 'Vou administrar este workspace' }).click();
  await shot(page, 'new');
  await dialog.getByRole('button', { name: 'Criar workspace' }).click();

  // nobody manages it yet: its panel opens, where somebody is invited
  const panel = page.getByRole('dialog', { name: `Editar ${name}` });
  await expect(panel.getByText('Ninguém administra este workspace ainda.')).toBeVisible();
  await shot(page, 'nobody');
  await panel.getByRole('button', { name: 'Convidar admin' }).click();
  const invite = page.getByRole('dialog', { name: `Convidar admin para ${name}` });
  const email = `dona-${info.project.name}-${info.retry}@e2e.test`;
  await invite.getByLabel('E-mail').fill(email);
  await invite.getByRole('button', { name: 'Gerar link' }).click();
  await expect(page.locator('.once code').first()).toContainText('/invite/');
  // the panel is out of the way of the link
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.once')).toBeInViewport();
  await shot(page, 'link');
  await row(page, name)
    .getByRole('button', { name: `Editar ${name}` })
    .click();
  await expect(panel.getByText(email)).toBeVisible();
  await panel.getByRole('button', { name: 'Entrar como admin' }).click();
  await expect(panel.getByText('Sara (você)')).toBeVisible();
  await shot(page, 'panel');
  await panel.getByRole('button', { name: `Mais opções de ${email}` }).click();
  await page.getByRole('menuitem', { name: 'Cancelar convite' }).click();
  await page
    .getByRole('dialog', { name: 'Cancelar convite' })
    .getByRole('button', { name: 'Cancelar convite' })
    .click();
  await expect(panel.getByText(email)).toHaveCount(0);

  // archived, it leaves the super-admin of the other tests with no workspace again
  await panel.getByRole('button', { name: `Mais opções de ${name}` }).click();
  await page.getByRole('menuitem', { name: 'Arquivar' }).click();
  await page
    .getByRole('dialog', { name: 'Arquivar' })
    .getByRole('button', { name: 'Arquivar' })
    .click();
  await expect(panel.getByRole('button', { name: 'Desarquivar' })).toBeVisible();
  await expect(row(page, name)).toContainText('Arquivado');
  await shot(page, 'archived');
});

test('the super-admin limits a workspace in Platform (118 criterion 12) @phone', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/platform?tab=workspaces');
  const riviera = row(page, 'Riviera');
  await riviera.getByRole('button', { name: 'Editar Riviera' }).click();
  const panel = page.getByRole('dialog', { name: 'Editar Riviera' });
  const people = async (value: string) => {
    await panel.getByLabel('Pessoas').fill(value);
    await panel.getByRole('button', { name: 'Salvar' }).click();
  };
  await people('90');
  await expect(riviera).toContainText('de 90 pessoas');
  await people('');
  await expect(riviera).not.toContainText('de 90');
});
