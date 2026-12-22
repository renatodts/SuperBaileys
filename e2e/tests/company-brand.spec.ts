import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 78-company-brand: the brand of a company in Equipe › Marca, and the invitation that carries it.

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}
async function openBrand(page: Page) {
  await page.goto('/team');
  await page.getByRole('button', { name: 'Marca' }).click();
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const place = (page: Page) => page.getByRole('combobox', { name: 'Marca de' });
const appName = (page: Page) => page.getByRole('textbox', { name: 'Nome do app' });

test('a master sets the brand of a company, and its invitation carries it (criteria 1, 3, 9, 13)', async ({
  page,
  browser,
}, info) => {
  await login(page, E2E_MASTER_EMAIL);
  await openBrand(page);
  await expect(place(page).getByRole('option')).toHaveText([/./, /./, 'Padrão da agência']);
  await place(page).selectOption({ label: 'Outra Empresa' });
  await expect(appName(page)).toHaveAttribute('placeholder', 'SuperBaileys');
  await expect(page.getByText('Sem logo próprio.', { exact: false })).toBeVisible();
  const name = `Loja ${info.project.name}`;
  await appName(page).fill(name);
  await page.getByRole('textbox', { name: 'Cor em hexadecimal' }).fill('#7a1fa2');
  await page.getByRole('button', { name: 'Salvar' }).click();

  // it comes back to the same company; the master's own panel keeps the agency's brand
  await page.waitForURL(/tab=brand&company=/);
  await expect(place(page).locator('option:checked')).toHaveText('Outra Empresa');
  await expect(appName(page)).toHaveValue(name);
  await expect(page.locator('.topbar .brand')).toContainText('SuperBaileys');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await place(page).selectOption({ label: 'Padrão da agência' });
  await expect(appName(page)).toHaveValue('');
  await expect(page.getByText(/Vale para as empresas sem marca própria/)).toBeVisible();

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
  await page.getByRole('button', { name: 'Voltar ao padrão' }).click();
  await expect(appName(page)).toHaveValue('');
});

test('a company admin picks among their companies, never the agency (criteria 2, 13)', async ({
  page,
}) => {
  await login(page, E2E_EMAIL);
  await openBrand(page);
  await expect(place(page).getByRole('option')).toHaveCount(2);
  await expect(place(page).getByRole('option', { name: 'Padrão da agência' })).toHaveCount(0);
  const card = page.getByRole('region', { name: 'Domínio próprio' });
  await expect(card.getByText(/entram só as pessoas desta empresa/)).toBeVisible();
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
