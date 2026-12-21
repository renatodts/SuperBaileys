import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

// 29-accounts-security in the browser. Ana is the only admin of both seeded companies, so her
// own "Sair da empresa" is refused with the last-admin message and the seed is never changed.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test('an admin sees their own step-down controls; the last admin is refused; the error clears on tab change (criteria 11, 14, 17)', async ({
  page,
}) => {
  await login(page, E2E_EMAIL);
  await page.goto('/team');
  await expect(page.getByRole('heading', { name: 'Equipe' })).toBeVisible();
  const own = page.getByRole('row').filter({ hasText: E2E_EMAIL });
  await expect(own.getByRole('button', { name: 'Passar para atendente' })).toHaveCount(2);
  await expect(own.getByRole('button', { name: 'Sair da empresa' })).toHaveCount(2);
  await own.getByRole('button', { name: 'Sair da empresa' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/^Sair de .+\? Você perde o acesso a essa empresa/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Sair', exact: true }).click();
  const alert = page.locator('p.error[role="alert"]');
  await expect(alert).toHaveText(
    'Esta empresa precisa de pelo menos um admin. Peça ao master da agência para tornar outra pessoa admin primeiro.',
  );
  // nothing changed: the controls are still there after a reload
  await page.getByRole('button', { name: 'Convites' }).click();
  await expect(alert).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('row').filter({ hasText: E2E_EMAIL }).getByRole('button', {
      name: 'Sair da empresa',
    }),
  ).toHaveCount(2);
});

test('the super-admin lookup shows role labels, not codes (criterion 16)', async ({ page }) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Pessoas' }).click();
  const form = page.getByRole('form', { name: 'Buscar pessoa' });
  await form.getByLabel('E-mail').fill(E2E_EMAIL);
  await form.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText(/\(Admin da empresa\)/)).toBeVisible();
  await expect(page.getByText(/\((admin|agent|master)\b/)).toHaveCount(0);
});
