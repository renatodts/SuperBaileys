import { expect, type Page, test } from '@playwright/test';
import {
  E2E_MANAGER_EMAIL,
  E2E_PASSWORD,
  E2E_SUPER_EMAIL,
  moreOption,
  toastSaying,
} from '../fixtures.js';

// 52-agency-domains S3: the Domain tab of Settings › Brand and domain. The target host of the e2e
// api never resolves, so a real check stays pending; the later states come from stubbed answers.

test.beforeEach(async ({ page }) => {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_MANAGER_EMAIL, password: E2E_PASSWORD },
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
  await moreOption(card, 'Cancelar cadastro');
  await page.getByRole('dialog').getByRole('button', { name: 'Sim, cancelar' }).click();
  await expect(card.getByText('Nenhum domínio cadastrado.')).toBeVisible();
});

test('a domain left by an organization is given to a workspace, or let go (118 criterion 10)', async ({
  page,
}) => {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_SUPER_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
  const waiting = [
    {
      domain: 'painel.sol.com.br',
      name: 'Agência Sol',
      workspaces: [
        { id: 'w1', name: 'Loja', domain: null },
        { id: 'w2', name: 'Oficina', domain: 'oficina.com.br' },
      ],
    },
    { domain: 'velho.com.br', name: 'Agência Lua', workspaces: [] },
  ];
  const sent: unknown[] = [];
  await page.route('**/api/admin/domains/waiting', (route) => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON());
      waiting.shift();
    }
    return route.fulfill({ json: waiting });
  });
  await page.goto('/settings/platform');
  const card = page.getByRole('form', { name: 'painel.sol.com.br' });
  const give = card.getByRole('button', { name: 'Usar neste workspace' });
  await expect(give).toBeDisabled();
  await expect(card.getByRole('option', { name: /^Oficina/ })).toHaveAttribute('disabled', '');
  await card.getByRole('combobox', { name: 'Workspace' }).selectOption({ label: 'Loja' });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await give.click();
  await expect(toastSaying(page, 'painel.sol.com.br agora abre Loja.')).toBeVisible();
  await expect(card).toHaveCount(0);

  const old = page.getByRole('form', { name: 'velho.com.br' });
  await expect(old.getByRole('combobox')).toHaveCount(0);
  await old.getByRole('button', { name: 'Deixar de usar este domínio' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Deixar de usar' }).click();
  await expect(old).toHaveCount(0);
  expect(sent).toEqual([
    { domain: 'painel.sol.com.br', workspaceId: 'w1' },
    { domain: 'velho.com.br', workspaceId: null },
  ]);
});
