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

test('an admin sees their own step-down controls; the last admin is refused (criteria 11, 14, 17)', async ({
  page,
}) => {
  await login(page, E2E_EMAIL);
  await page.goto('/settings/people');
  const own = page.getByRole('row').filter({ hasText: E2E_EMAIL });
  await own.getByRole('button', { name: 'Editar Ana' }).click();
  const panel = page.getByRole('dialog', { name: 'Editar Ana' });
  await expect(panel.getByRole('button', { name: 'Passar para atendente' })).toBeVisible();
  await panel.getByRole('button', { name: 'Sair da empresa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sair da empresa' });
  await expect(dialog.getByText(/^Sair de .+\? Você perde o acesso a essa empresa/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Sair', exact: true }).click();
  const alert = page.locator('p.error[role="alert"]');
  await expect(alert).toHaveText(
    'Esta empresa precisa de pelo menos um admin. Peça ao master da agência para tornar outra pessoa admin primeiro.',
  );
  // nothing changed, and the error goes away with the tab
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Convites' }).click();
  await expect(alert).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Equipe', exact: true }).click();
  await expect(own).toContainText('Admin da empresa');
});

test('the super-admin finds an account and sees where it works, in words (90)', async ({
  page,
}) => {
  await login(page, E2E_SUPER_EMAIL);
  await page.goto('/settings/platform?tab=accounts');
  const table = page.getByRole('table', { name: 'Contas' });
  await expect(table.getByRole('row').filter({ hasText: E2E_SUPER_EMAIL })).toContainText(
    'Super-admin',
  );
  const search = page.getByRole('searchbox', { name: 'Buscar contas' });
  await search.fill('ninguém tem este nome');
  await expect(page.getByText('Nenhuma conta encontrada.')).toBeVisible();
  await search.fill(E2E_EMAIL.toUpperCase());
  await expect(search).toBeFocused();
  // the header and the one account
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(page.getByText('Mostrando 1-1 de 1')).toBeVisible();
  await expect(table).toContainText('Admin da empresa');
  await table.getByRole('button', { name: 'Abrir Ana' }).click();
  const panel = page.getByRole('dialog', { name: 'Ana' });
  await expect(panel.getByRole('listitem').filter({ hasText: 'Romantize' })).toContainText(
    'Admin da empresa',
  );
  await expect(panel.getByText('Mensagens enviadas em 30 dias')).toBeVisible();
  await expect(panel.getByText(/^(admin|agent|master)$/)).toHaveCount(0);
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/account-${page.viewportSize()?.width}.png`,
    });
  // the link shows on the page, so the panel gets out of its way
  await panel.getByRole('button', { name: 'Gerar link de nova senha' }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator('.once code').first()).toContainText('/reset/');
  await expect(page.locator('.once')).toContainText('Ana: ');
});

test('accounts: a failed read tries again, and a late answer is dropped (90)', async ({ page }) => {
  await login(page, E2E_SUPER_EMAIL);
  const list = '**/api/admin/accounts?**';
  const one = /\/api\/admin\/accounts\/[0-9a-f-]+$/;
  await page.route(list, (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto('/settings/platform?tab=accounts');
  await expect(page.getByText('Não foi possível carregar a lista.')).toBeVisible();
  await page.unroute(list);
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  const table = page.getByRole('table', { name: 'Contas' });
  await expect(table.getByRole('row').filter({ hasText: E2E_SUPER_EMAIL })).toBeVisible();

  // the answer of the first search arrives after the second one's
  let release = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  const slow = (url: URL) => url.searchParams.get('q') === E2E_SUPER_EMAIL;
  await page.route(slow, async (route) => {
    await held;
    await route.continue();
  });
  const search = page.getByRole('searchbox', { name: 'Buscar contas' });
  const asked = page.waitForRequest((r) => slow(new URL(r.url())));
  await search.fill(E2E_SUPER_EMAIL);
  await asked;
  await search.fill(E2E_EMAIL);
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText(E2E_EMAIL);
  const late = page.waitForResponse((r) => slow(new URL(r.url())));
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
  await expect(table).toContainText(E2E_EMAIL);

  await page.route(one, (route) => route.fulfill({ status: 500, json: {} }));
  await table.getByRole('button', { name: 'Abrir Ana' }).click();
  const panel = page.getByRole('dialog', { name: 'Ana' });
  await expect(panel.getByRole('alert')).toContainText('Não foi possível carregar a conta.');
  await page.unroute(one);
  await panel.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(panel.getByText('Último login')).toBeVisible();
});
