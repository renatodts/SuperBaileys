import { expect, test } from '@playwright/test';
import { E2E_PASSWORD, E2E_SUPER_EMAIL } from '../fixtures.js';

// 86-agency-first-company criterion 5: Bots works in an agency just created in the panel.
test('the master of a new agency finds Bots on its default company', async ({ page }) => {
  const headers = { 'x-sb-csrf': '1' };
  const slug = `ct-${test.info().project.name}-${Date.now()}`;
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api${path}`, { headers, data });
    expect(res.ok(), path).toBe(true);
    return res.json();
  };
  await post('/auth/login', { email: E2E_SUPER_EMAIL, password: E2E_PASSWORD });
  const { invitation } = await post('/admin/agencies', {
    name: 'CT Labs',
    slug,
    limits: {},
    masterEmail: `${slug}@e2e.test`,
  });
  await page.context().clearCookies();
  await post(`/invitations/${invitation.token}/accept`, { name: 'Caio', password: E2E_PASSWORD });

  await page.goto('/bots');
  await expect(page.getByText('Nenhum agente ainda')).toBeVisible();
  await expect(page.getByText('Nenhuma empresa ativa')).toHaveCount(0);
  await page.getByLabel('Nome do agente').fill('Primeiro contato');
  await page.getByRole('button', { name: 'Novo agente' }).click();
  await expect(page).toHaveURL(/\/bots\/[0-9a-f-]{36}$/);
});
