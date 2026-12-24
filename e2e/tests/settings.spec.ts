import { expect, type Page, test } from '@playwright/test';
import { E2E_MANAGER_EMAIL, E2E_PASSWORD, moreOption, seeded, toastSaying } from '../fixtures.js';

// 82-settings-page: one page with a menu of categories, a workspace at the top and tabs.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;
const picker = (page: Page) =>
  page.getByRole('main').getByRole('combobox', { name: 'Workspace' }).first();

/** The menu of categories: beside the content, or the drawer of a phone. */
async function menu(page: Page) {
  if (!isPhone(page)) return page.getByRole('navigation', { name: 'Configurações' });
  await page.getByRole('button', { name: /^Configurações / }).click();
  return page.getByRole('dialog', { name: 'Configurações' });
}
async function check(page: Page, name: string) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    `${name} is wider than the screen`,
  ).toBeLessThanOrEqual(0);
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/settings-${name}-${page.viewportSize()?.width}.png`,
    });
}

test("an admin changes a person's roles in the panel, and links show at the top (8, 9, 10) @phone", async ({
  page,
  playwright,
}, info) => {
  const email = `settings-${info.project.name}-${info.retry}@e2e.test`;
  await login(page, E2E_MANAGER_EMAIL);
  await page.goto('/settings/people');
  await picker(page).selectOption({ label: 'Outra Empresa' });
  await page.getByRole('button', { name: 'Convidar pessoa' }).click();
  const invite = page.getByRole('dialog', { name: 'Convidar para Outra Empresa' });
  await invite.getByLabel('E-mail').fill(email);
  await check(page, 'invite');
  await invite.getByRole('button', { name: 'Gerar link' }).click();
  const link = page.locator('.once code').first();
  await expect(link).toContainText('/invite/');
  await check(page, 'link');
  const token = (await link.textContent())?.split('/invite/')[1];

  await page.getByRole('button', { name: 'Convites' }).click();
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('Pendente');
  // the dialog is drawn inside the row and takes nothing of how it writes: no line runs out of it
  await moreOption(page.getByRole('row').filter({ hasText: email }), 'Cancelar convite');
  const cancel = page.getByRole('dialog', { name: 'Cancelar convite' });
  await check(page, 'cancel-invitation');
  expect(await cancel.evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
  await cancel.getByRole('button', { name: 'Cancelar', exact: true }).click();
  // the link is shown once, so another tab does not lose it
  await expect(link).toBeVisible();
  await check(page, 'invitations');
  // nor does another category
  const nav = await menu(page);
  await nav.getByRole('link', { name: 'Atendimento' }).click();
  await expect(page.getByRole('button', { name: 'Novo setor' })).toBeVisible();
  await expect(link).toBeVisible();
  await expect(picker(page).locator('option:checked')).toHaveText('Outra Empresa');
  // signed out: a new person accepts it
  const guest = await playwright.request.newContext({ baseURL: new URL(page.url()).origin });
  const accepted = await guest.post(`/api/invitations/${token}/accept`, {
    headers: CSRF,
    data: { name: `Bia ${info.project.name}`, password: E2E_PASSWORD },
  });
  expect(accepted.status()).toBeLessThan(300);
  await guest.dispose();

  await page.goto('/settings/people?workspace=all');
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toContainText('Atendente');
  await check(page, 'people');
  // the whole row opens it, not only the chevron
  await row.click({ position: { x: 24, y: 24 } });
  const panel = page.getByRole('dialog', { name: `Editar Bia ${info.project.name}` });
  await panel.getByLabel('Papel em Outra Empresa').selectOption({ label: 'Admin do workspace' });
  await expect(row).toContainText('Admin do workspace');
  await panel.getByLabel('Adicionar a um workspace').selectOption({ label: 'Riviera' });
  await panel.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(panel.getByLabel('Papel em Riviera')).toHaveValue('agent');
  await expect(row).toContainText('2 workspaces');
  await check(page, 'person');
  for (const c of ['Riviera', 'Outra Empresa']) {
    await panel.getByLabel(`Papel em ${c}`).selectOption({ label: 'Sem acesso' });
    await page
      .getByRole('dialog', { name: 'Remover do workspace' })
      .getByRole('button', { name: 'Remover' })
      .click();
    if (c === 'Riviera') await expect(panel.getByLabel(`Papel em ${c}`)).toHaveCount(0);
  }
  await expect(row).toHaveCount(0);
});

test('an attendant has one page, the profile, with no menu (2, 17)', async ({ page, browser }) => {
  await login(page, E2E_MANAGER_EMAIL);
  const sent = await page.request.post('/api/account/invitations', {
    headers: CSRF,
    data: {
      email: `att-${test.info().project.name}-${test.info().retry}@e2e.test`,
      role: 'agent',
      workspaceId: s.otherWorkspaceId,
    },
  });
  const { token } = (await sent.json()) as { token: string };
  await page.goto('/settings');
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    locale: 'pt-BR',
    viewport: page.viewportSize(),
  });
  const own = await context.newPage();
  await own.request.post(`/api/invitations/${token}/accept`, {
    headers: CSRF,
    data: { name: 'Caio', password: E2E_PASSWORD },
  });
  await own.goto('/settings/people');
  await expect(own).toHaveURL('/');
  await own.goto('/settings');
  await expect(own).toHaveURL(/\/settings\/profile(\?|$)/);
  await expect(own.getByRole('heading', { name: 'Meu perfil' })).toBeVisible();
  await expect(own.getByRole('link', { name: 'Configurações' })).toHaveCount(0);
  await expect(own.locator('.settings-menu, .settings-trigger')).toHaveCount(0);
  await check(own, 'attendant');
  // the name is saved with its own button
  await own.getByLabel('Nome de exibição').fill('Caio Lima');
  const save = own.getByRole('button', { name: 'Salvar' });
  const before = await save.boundingBox();
  await save.click();
  // the answer floats: nothing moves (106-toasts criterion 1)
  await expect(toastSaying(own, 'Salvo.')).toBeVisible();
  expect(await save.boundingBox()).toEqual(before);
  await expect(own.locator('.topbar')).toContainText('Caio Lima');
  const me = (await (await own.request.get('/api/me')).json()) as { user: { id: string } };
  await context.close();
  await page.request.delete(`/api/account/workspaces/${s.otherWorkspaceId}/members/${me.user.id}`, {
    headers: CSRF,
  });
});

test('Privacy is in the menu of Settings, with its list (93-privacy criterion 17) @phone', async ({
  page,
}) => {
  await login(page, E2E_MANAGER_EMAIL);
  await page.goto('/settings/people');
  const nav = await menu(page);
  const link = nav.getByRole('link', { name: 'Privacidade' });
  await link.click({ trial: true }); // the drawer stopped moving
  if (isPhone(page)) await check(page, 'privacy-menu');
  await link.click();
  await expect(page.getByRole('heading', { name: 'Privacidade', level: 1 })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Por quanto tempo guardar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar registro' })).toBeVisible();
  await check(page, 'privacy');
});
