import { expect, type Page, test } from '@playwright/test';
import { E2E_ONLY_ADMIN_EMAIL, E2E_PASSWORD, moreOption } from '../fixtures.js';

// 29-accounts-security in the browser. Nina is the only admin of their workspace, so
// their own "Leave the workspace" is refused with the last-admin message and the seed is never changed.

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
  await login(page, E2E_ONLY_ADMIN_EMAIL);
  await page.goto('/settings/people');
  const own = page.getByRole('row').filter({ hasText: E2E_ONLY_ADMIN_EMAIL });
  await own.getByRole('button', { name: 'Editar Nina' }).click();
  const panel = page.getByRole('dialog', { name: 'Editar Nina' });
  // stepping down asks first, and Cancel keeps the role
  const role = panel.getByLabel('Papel em Filial');
  await role.selectOption({ label: 'Atendente' });
  const down = page.getByRole('dialog', { name: 'Passar para atendente' });
  await down.getByRole('button', { name: 'Cancelar' }).click();
  await expect(role).toHaveValue('admin');
  await moreOption(panel, 'Sair do workspace');
  const dialog = page.getByRole('dialog', { name: 'Sair do workspace' });
  await expect(
    dialog.getByText(/^Sair de .+\? Você perde o acesso a esse workspace/),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Sair', exact: true }).click();
  const alert = page.locator('.toast-error p');
  await expect(alert).toHaveText(
    'Este workspace precisa de pelo menos um admin. Torne outra pessoa admin primeiro.',
  );
  // nothing changed, and the error goes away with the tab
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Convites' }).click();
  await expect(alert).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Equipe', exact: true }).click();
  await expect(own).toContainText('Admin do workspace');
});
