import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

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
// the top bar has an agency picker of its own
const place = (page: Page) =>
  page.getByRole('main').getByRole('combobox', { name: /^(Empresa|Agência)$/ });
const agencies = (page: Page) => place(page).locator('optgroup[label="Agências"] option');
const appName = (page: Page) => page.getByRole('textbox', { name: 'Nome do app' });

test('a master sets the brand of a company, and its invitation carries it (criteria 1, 3, 9, 13)', async ({
  page,
  browser,
}, info) => {
  await login(page, E2E_MASTER_EMAIL);
  await openBrand(page);
  await expect(place(page).locator('optgroup[label="Empresas"] option')).toHaveCount(2);
  const agency = (await agencies(page).first().textContent()) ?? '';
  await place(page).selectOption({ label: 'Outra Empresa' });
  await expect(appName(page)).toHaveAttribute('placeholder', 'SuperBaileys');
  const name = `Loja ${info.project.name}`;
  await appName(page).fill(name);
  await page.getByRole('textbox', { name: 'Cor principal' }).fill('#7a1fa2');
  // saving opens the page again
  const again = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await again;

  // it comes back to the same company; the master's own panel keeps the agency's brand
  await page.waitForURL(/tab=brand&company=/);
  await expect(place(page).locator('option:checked')).toHaveText('Outra Empresa');
  await expect(appName(page)).toHaveValue(name);
  await expect(page.locator('.topbar .brand')).toContainText('SuperBaileys');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await place(page).selectOption('agency');
  await expect(page.getByRole('main').getByRole('combobox', { name: 'Agência' })).toBeVisible();
  await expect(place(page).locator('option:checked')).toHaveText(agency);
  await expect(appName(page)).toHaveValue('');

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

  // back to the agency's
  await place(page).selectOption({ label: 'Outra Empresa' });
  await expect(appName(page)).toHaveValue(name);
  await page.getByRole('button', { name: 'Usar a marca da agência' }).click();
  await page
    .getByRole('dialog', { name: 'Usar a marca da agência' })
    .getByRole('button', { name: 'Usar a marca da agência' })
    .click();
  await expect(appName(page)).toHaveValue('');
});

test('a company admin picks among their companies, never the agency (criteria 2, 13)', async ({
  page,
}) => {
  await login(page, E2E_EMAIL);
  await openBrand(page);
  await expect(place(page).getByRole('option')).toHaveCount(2);
  await expect(agencies(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Domínio', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cadastrar domínio' })).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test('the master of two agencies opens the brand of the other one (criterion 13)', async ({
  page,
}, info) => {
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api${path}`, { headers: { 'x-sb-csrf': '1' }, data });
    expect(res.ok(), path).toBe(true);
    return res.json();
  };
  const slug = `duas-${info.project.name}-${Date.now()}`;
  await login(page, E2E_SUPER_EMAIL);
  const tokens: string[] = [];
  for (const name of ['Duas Norte', 'Duas Sul']) {
    const { invitation } = await post('/admin/agencies', {
      name,
      slug: `${slug}-${tokens.length}`,
      limits: {},
      masterEmail: `${slug}@e2e.test`,
    });
    tokens.push(invitation.token);
  }
  await page.context().clearCookies();
  // the second invitation is accepted by the account the first one made, and is the active agency
  await post(`/invitations/${tokens[0]}/accept`, { name: 'Duda', password: E2E_PASSWORD });
  await post(`/invitations/${tokens[1]}/accept`, {});

  await openBrand(page);
  await expect(agencies(page)).toHaveText(['Duas Sul', 'Duas Norte']);
  await page.getByRole('button', { name: 'Domínio', exact: true }).click();
  await place(page).selectOption({ label: 'Duas Norte' });
  await page.waitForURL(/tab=domain&company=agency/);
  await expect(place(page).locator('option:checked')).toHaveText('Duas Norte');
  await expect(agencies(page)).toHaveText(['Duas Norte', 'Duas Sul']);
  await expect(page.getByRole('button', { name: 'Cadastrar domínio' })).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test('an account that exists joins with its password on a custom domain (break H3)', async ({
  page,
}) => {
  const sent: unknown[] = [];
  await page.route('**/api/invitations/*', (route) =>
    route.fulfill({
      json: {
        agencyName: 'Agência',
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
