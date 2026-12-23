import { expect, test } from '@playwright/test';
import { E2E_NEW_MASTER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// Every page of a company; Sales and Bots loaded for ever without one.
const PAGES = [
  '/',
  '/contacts',
  '/numbers',
  '/sales',
  '/sales?tab=closed',
  '/bots',
  '/bots/ai',
  '/bots/skills',
  '/bots/knowledge',
  '/bots/mcp',
  '/bots/credentials',
  '/bots/reports',
  '/bots/transcription',
  '/settings/service?tab=queues',
  '/settings/service?tab=quick-replies',
  '/settings/sales',
  '/settings/sales?tab=fields',
  '/settings/sales?tab=store',
];

test('a master of an agency with no company is told to create one', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(E2E_NEW_MASTER_EMAIL);
  await page.getByLabel('Senha').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL('/');

  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.getByText('Nenhuma empresa ativa'), path).toBeVisible();
    await expect(page.getByText('Carregando'), path).toHaveCount(0);
  }

  await page.goto('/sales');
  await page.getByRole('link', { name: 'Ir para Empresas' }).click();
  await page.getByRole('button', { name: 'Nova empresa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova empresa' });
  await dialog.getByLabel('Nome da empresa').fill(`Primeira ${test.info().project.name}`);
  await dialog.getByRole('button', { name: 'Criar empresa' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole('row', { name: `Primeira ${test.info().project.name}` }),
  ).toBeVisible();
  await page.goto('/settings/service');
  await expect(page.getByText('Nenhuma fila ainda')).toBeVisible();
  await page.goto('/sales');
  await expect(page.getByText('Negociação')).toBeVisible();

  // back to none for the other project: an archived company does not count
  const headers = { 'x-sb-csrf': '1' };
  const companies = (await (await page.request.get('/api/account/companies')).json()) as {
    id: string;
    status: string;
  }[];
  for (const c of companies.filter((x) => x.status === 'active')) {
    const res = await page.request.post(`/api/account/companies/${c.id}/archive`, { headers });
    expect(res.ok()).toBe(true);
  }
  await page.reload();
  await expect(page.getByText('Nenhuma empresa ativa')).toBeVisible();
});
