import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

// 80-company-brand: the brand of a company in Settings › Brand and domain, and the invitation that carries it.

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}
async function openBrand(page: Page) {
  await page.goto('/settings/brand');
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const place = (page: Page) => page.getByRole('main').getByRole('combobox', { name: 'Workspace' });
const appName = (page: Page) => page.getByRole('textbox', { name: 'Nome do app' });

test('a master sets the brand of a company, and its invitation carries it (criteria 1, 3, 9, 13)', async ({
  page,
  browser,
}, info) => {
  await login(page, E2E_MASTER_EMAIL);
  await openBrand(page);
  await expect(place(page).locator('option')).toHaveCount(2);
  await place(page).selectOption({ label: 'Outra Empresa' });
  await expect(appName(page)).toHaveAttribute('placeholder', 'SuperBaileys');
  const name = `Loja ${info.project.name}`;
  await appName(page).fill(name);
  await page.getByRole('textbox', { name: 'Cor principal' }).fill('#7a1fa2');
  // saving opens the page again
  const again = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await again;

  // it comes back to the same company; the master's own panel keeps the default brand
  await page.waitForURL(/tab=brand&company=/);
  await expect(place(page).locator('option:checked')).toHaveText('Outra Empresa');
  await expect(appName(page)).toHaveValue(name);
  await expect(page.locator('.topbar .brand')).toContainText('SuperBaileys');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  const companies = (await (await page.request.get('/api/account/companies')).json()) as {
    id: string;
    name: string;
  }[];
  const companyId = companies.find((c) => c.name === 'Outra Empresa')?.id;
  const invite = await page.request.post('/api/account/invitations', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: `marca-${info.project.name}@e2e.test`, role: 'agent', companyId },
  });
  const { token } = (await invite.json()) as { token: string };
  const guest = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const invited = await guest.newPage();
  await invited.goto(`/invite/${token}`);
  await expect(invited.locator('.brand-login')).toContainText(name);

  // who works only there sees the company's brand once inside (criterion 4)
  await invited.locator('input[name="name"]').fill('Bia');
  await invited.locator('input[name="password"]').fill(E2E_PASSWORD);
  await invited.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(invited.locator('.topbar .brand')).toContainText(name);
  await guest.close();

  // back to the default
  await place(page).selectOption({ label: 'Outra Empresa' });
  await expect(appName(page)).toHaveValue(name);
  await page.getByRole('button', { name: 'Mais opções de Marca' }).click();
  await page.getByRole('menuitem', { name: 'Usar a marca padrão' }).click();
  await page
    .getByRole('dialog', { name: 'Usar a marca padrão' })
    .getByRole('button', { name: 'Usar a marca padrão' })
    .click();
  await expect(appName(page)).toHaveValue('');
});

test('the super-admin sets the default brand, which shows before signing in (118 criterion 11)', async ({
  page,
  browser,
}, info) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/platform?tab=brand');
  const name = `Casa ${info.project.name}`;
  await appName(page).fill(name);
  const again = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await again;
  await expect(appName(page)).toHaveValue(name);
  const guest = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const visitor = await guest.newPage();
  await visitor.goto('/login');
  await expect(visitor.locator('.brand-login')).toContainText(name);
  await guest.close();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  // every other test reads the product's name
  const back = await page.request.patch('/api/admin/branding', {
    headers: { 'x-sb-csrf': '1' },
    data: { appName: null },
  });
  expect(back.status()).toBe(200);
});

test('an account that exists joins with its password on a custom domain (break H3)', async ({
  page,
}) => {
  const sent: unknown[] = [];
  await page.route('**/api/invitations/*', (route) =>
    route.fulfill({
      json: {
        agencyName: 'Organização',
        companyName: 'Loja',
        role: 'agent',
        email: 'bia@e2e.test',
        accountExists: true,
        passwordHere: true,
      },
    }),
  );
  await page.route('**/api/invitations/*/accept', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 403, json: { error: 'invalid_credentials' } });
  });
  await page.goto('/invite/abc');
  await page.getByLabel('Senha').fill('uma senha qualquer');
  await page.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(page.locator('p.error[role="alert"]')).toHaveText('E-mail ou senha incorretos.');
  expect(sent).toEqual([{ password: 'uma senha qualquer' }]);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});
