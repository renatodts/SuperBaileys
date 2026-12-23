import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 52-agency-domains S3: the Domain tab of Settings › Brand and domain. The target host of the e2e
// api never resolves, so a real check stays pending; the later states come from stubbed answers.
// The tab opens on a company (80-company-brand); company-brand.spec.ts covers the picker.

test.beforeEach(async ({ page }) => {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_MASTER_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
});

async function openCard(page: Page) {
  await page.goto('/settings/brand?tab=domain');
  return page.getByRole('main');
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('registers a domain, shows the records and cancels (criteria 1, 14, 15, 18)', async ({
  page,
}, info) => {
  const domain = `painel-${info.project.name}.agencia.invalid`;
  const card = await openCard(page);
  await card.getByRole('button', { name: 'Cadastrar domínio' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cadastrar domínio' });
  const box = dialog.getByRole('textbox', { name: 'Domínio' });
  await box.fill('agencia.com.br');
  await expect(dialog.getByText('Este parece ser o endereço do seu site.')).toBeVisible();
  await box.fill('sem ponto');
  await dialog.getByRole('button', { name: 'Continuar' }).click();
  await expect(dialog.getByText('Domínio inválido.')).toBeVisible();
  await box.fill(domain);
  await dialog.getByRole('button', { name: 'Continuar' }).click();
  await expect(dialog).toBeHidden();

  await expect(card.getByText(domain, { exact: true }).first()).toBeVisible();
  await expect(card.getByText('Pendente')).toBeVisible();
  await expect(card.getByText(`_superbaileys.${domain}`)).toBeVisible();
  await expect(card.getByText(/^superbaileys-verify=[0-9a-f]{32}$/)).toBeVisible();
  await expect(card.getByText('clientes.e2e.invalid')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Copiar valor do registro TXT' })).toBeVisible();
  await expect(card.getByText(/volte aqui depois para concluir/)).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  // it survives a reload, then goes away
  await page.reload();
  await card.getByRole('button', { name: 'Cancelar cadastro' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sim, cancelar' }).click();
  await expect(card.getByText('Nenhum domínio cadastrado.')).toBeVisible();
});
