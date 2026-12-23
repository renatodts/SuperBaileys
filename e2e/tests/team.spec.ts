import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, moreOption } from '../fixtures.js';

// 29-accounts-security in the browser. Ana is the only admin of both seeded companies, so her
// own "Leave the company" is refused with the last-admin message and the seed is never changed.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test('an admin sees their own step-down controls; the last admin is refused (criteria 11, 14, 17)', async ({
  page,
}) => {
  await login(page, E2E_EMAIL);
  await page.goto('/settings/people');
  const own = page.getByRole('row').filter({ hasText: E2E_EMAIL });
  await own.getByRole('button', { name: 'Editar Ana' }).click();
  const panel = page.getByRole('dialog', { name: 'Editar Ana' });
  await expect(panel.getByRole('button', { name: 'Passar para atendente' })).toBeVisible();
  await moreOption(panel, 'Sair do workspace');
  const dialog = page.getByRole('dialog', { name: 'Sair do workspace' });
  await expect(
    dialog.getByText(/^Sair de .+\? Você perde o acesso a esse workspace/),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Sair', exact: true }).click();
  const alert = page.locator('.toast-error p');
  await expect(alert).toHaveText(
    'Este workspace precisa de pelo menos um admin. Peça ao master da organização para tornar outra pessoa admin primeiro.',
  );
  // nothing changed, and the error goes away with the tab
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Convites' }).click();
  await expect(alert).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Equipe', exact: true }).click();
  await expect(own).toContainText('Admin do workspace');
});
