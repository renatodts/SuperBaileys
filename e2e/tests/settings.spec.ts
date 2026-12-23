import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL, seeded } from '../fixtures.js';

// 82-settings-page: one page with a menu of categories, a company at the top and tabs.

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
  page.getByRole('main').getByRole('combobox', { name: 'Empresa' }).first();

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

test('the menu opens each category, and says where the person is (1, 2, 3, 5)', async ({
  page,
}) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/settings\/people(\?|$)/);
  const nav = await menu(page);
  await expect(nav.getByRole('link')).toHaveText([
    'Meu perfil',
    'Pessoas',
    'Atendimento',
    'Vendas',
    'Marca e domínio',
    'Agência',
  ]);
  await expect(nav.getByRole('link', { name: 'Pessoas' })).toHaveAttribute('aria-current', 'page');
  await nav.evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished)));
  await check(page, 'menu');
  if (isPhone(page)) {
    const open = page.getByRole('button', { name: /^Configurações / });
    // the open category only closes the drawer, and so does Esc
    await nav.getByRole('link', { name: 'Pessoas' }).click();
    await expect(nav).toBeHidden();
    await expect(open).toBeFocused();
    await open.click();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await open.click();
  }
  await nav.getByRole('link', { name: 'Agência' }).click();
  await expect(page).toHaveURL(/\/settings\/agency(\?|$)/);
  await expect(page.getByRole('table', { name: 'Empresas' })).toBeVisible();
});

test('a category of somebody else leads out of it (2)', async ({ page }) => {
  await login(page, E2E_EMAIL);
  for (const section of ['agency', 'platform']) {
    await page.goto(`/settings/${section}`);
    await expect(page, section).toHaveURL('/');
  }
  await page.goto('/settings/nope');
  await expect(page).toHaveURL(/\/settings\/people(\?|$)/);
});

test('the old addresses lead to the new places (4)', async ({ page }) => {
  await login(page, E2E_MASTER_EMAIL);
  for (const [from, to] of [
    ['/team?tab=audit', '/settings/agency?tab=audit'],
    [`/team?tab=queues&company=${s.otherCompanyId}`, `tab=queues&company=${s.otherCompanyId}`],
    ['/team?tab=brand&company=agency', '/settings/brand?tab=brand&company=agency'],
    ['/team?tab=companies', '/settings/agency?tab=companies'],
    ['/profile', '/settings/profile?tab=details'],
  ] as const) {
    await page.goto(from);
    await expect(page, from).toHaveURL((u) => u.href.endsWith(to));
  }
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/settings\/agency(\?|$)/);
});

test('the address keeps the tab and the company (6)', async ({ page }) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/settings/service');
  await picker(page).selectOption({ label: 'Outra Empresa' });
  await page.getByRole('button', { name: 'Respostas rápidas' }).click();
  await expect(page).toHaveURL((u) =>
    u.href.endsWith(`?tab=quick-replies&company=${s.otherCompanyId}`),
  );
  await page.reload();
  await expect(picker(page).locator('option:checked')).toHaveText('Outra Empresa');
  await expect(page.getByRole('button', { name: 'Respostas rápidas' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test("a master changes a person's roles in the panel, and links show at the top (8, 9, 10)", async ({
  page,
  playwright,
}, info) => {
  const email = `settings-${info.project.name}-${info.retry}@e2e.test`;
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/settings/people');
  await picker(page).selectOption({ label: 'Outra Empresa' });
  await page.getByRole('button', { name: 'Convidar pessoa' }).click();
  const invite = page.getByRole('dialog', { name: 'Convidar para Outra Empresa' });
  await invite.getByLabel('E-mail').fill(email);
  await check(page, 'invite');
  await invite.getByRole('button', { name: 'Convidar' }).click();
  const link = page.locator('.once code').first();
  await expect(link).toContainText('/invite/');
  await check(page, 'link');
  const token = (await link.textContent())?.split('/invite/')[1];

  await page.getByRole('button', { name: 'Convites' }).click();
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('Até ');
  // the link is shown once, so another tab does not lose it
  await expect(link).toBeVisible();
  await check(page, 'invitations');
  // nor does another category
  const nav = await menu(page);
  await nav.getByRole('link', { name: 'Atendimento' }).click();
  await expect(page.getByRole('button', { name: 'Nova fila' })).toBeVisible();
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

  await page.goto('/settings/people?company=all');
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toContainText('Atendente');
  await check(page, 'people');
  // the whole row opens it, not only the chevron
  await row.click({ position: { x: 24, y: 24 } });
  const panel = page.getByRole('dialog', { name: `Editar Bia ${info.project.name}` });
  await panel.getByLabel('Papel em Outra Empresa').selectOption({ label: 'Admin da empresa' });
  await expect(row).toContainText('Admin da empresa');
  await panel.getByLabel('Adicionar a empresa').selectOption({ label: 'Romantize' });
  await panel.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(panel.getByLabel('Papel em Romantize')).toHaveValue('agent');
  await expect(row).toContainText('2 empresas');
  await check(page, 'person');
  for (const c of ['Romantize', 'Outra Empresa']) {
    await panel.getByLabel(`Papel em ${c}`).selectOption({ label: 'Sem acesso' });
    await page
      .getByRole('dialog', { name: 'Remover da empresa' })
      .getByRole('button', { name: 'Remover' })
      .click();
    if (c === 'Romantize') await expect(panel.getByLabel(`Papel em ${c}`)).toHaveCount(0);
  }
  await expect(row).toHaveCount(0);
});

test('masters: invited, cancelled, made and unmade in Agency (12)', async ({ page }, info) => {
  const email = `master-${info.project.name}-${info.retry}@e2e.test`;
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/settings/agency?tab=masters');
  await page.getByRole('button', { name: 'Adicionar master' }).click();
  const dialog = page.getByRole('dialog', { name: 'Adicionar master' });
  await dialog.getByLabel('E-mail').fill(email);
  await dialog.getByRole('button', { name: 'Convidar' }).click();
  await expect(page.locator('.once code').first()).toContainText('/invite/');
  const row = page.getByRole('row').filter({ hasText: email });
  await row.getByRole('button', { name: `Cancelar convite de ${email}` }).click();
  await page.getByRole('dialog', { name: 'Cancelar convite' }).locator('button.danger').click();
  await expect(row).toHaveCount(0);

  // no company is on screen here, so the panel offers to leave none
  await page.getByRole('button', { name: 'Editar Mara' }).click();
  const own = page.getByRole('dialog', { name: 'Editar Mara' });
  await expect(own.getByRole('switch', { name: 'Master da agência' })).toBeChecked();
  await expect(own.getByRole('button', { name: 'Remover da empresa' })).toHaveCount(0);

  await page.goto('/settings/people?company=all');
  await page.getByRole('button', { name: 'Editar Ana' }).click();
  const panel = page.getByRole('dialog', { name: 'Editar Ana' });
  const master = panel.getByRole('switch', { name: 'Master da agência' });
  await master.click();
  await expect(master).toBeChecked();
  await master.click();
  await page
    .getByRole('dialog', { name: 'Remover de master' })
    .getByRole('button', { name: 'Remover' })
    .click();
  await expect(master).not.toBeChecked();
  await expect(panel.getByLabel('Papel em Romantize')).toHaveValue('admin');
});

test('a list that fails says so and tries again (7)', async ({ page }) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.route('**/api/account/companies', (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto('/settings/agency');
  await expect(page.getByText('Não foi possível carregar a lista.')).toBeVisible();
  await page.unroute('**/api/account/companies');
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(page.getByRole('table', { name: 'Empresas' })).toBeVisible();
});

test('an attendant has one page, the profile, with no menu (2, 17)', async ({ page, browser }) => {
  await login(page, E2E_MASTER_EMAIL);
  const sent = await page.request.post('/api/account/invitations', {
    headers: CSRF,
    data: {
      email: `att-${test.info().project.name}-${test.info().retry}@e2e.test`,
      role: 'agent',
      companyId: s.otherCompanyId,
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
  await own.getByRole('button', { name: 'Salvar' }).click();
  await expect(own.getByRole('status')).toHaveText('Salvo.');
  await expect(own.locator('.topbar')).toContainText('Caio Lima');
  const me = (await (await own.request.get('/api/me')).json()) as { user: { id: string } };
  await context.close();
  await page.request.delete(`/api/account/companies/${s.otherCompanyId}/members/${me.user.id}`, {
    headers: CSRF,
  });
});

const TABS: [who: string, section: string, tabs: string[]][] = [
  [E2E_MASTER_EMAIL, 'profile', ['details', 'signature', 'password']],
  [E2E_MASTER_EMAIL, 'service', ['queues', 'quick-replies', 'privacy']],
  [E2E_MASTER_EMAIL, 'brand', ['brand', 'domain']],
  [E2E_MASTER_EMAIL, 'agency', ['companies', 'masters', 'audit']],
  [E2E_SUPER_EMAIL, 'agency', ['details']],
  [E2E_SUPER_EMAIL, 'platform', ['accounts', 'ai', 'audit']],
];

test('every tab fits the screen (7)', async ({ page }) => {
  let who = '';
  for (const [email, section, tabs] of TABS) {
    if (email !== who) await login(page, email);
    who = email;
    for (const tab of tabs) {
      await page.goto(`/settings/${section}?tab=${tab}`);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.settings-tab')).not.toBeEmpty();
      await check(page, `${email === E2E_SUPER_EMAIL ? 'super-' : ''}${section}-${tab}`);
    }
  }
});
