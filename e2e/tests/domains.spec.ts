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

test('follows a replacement until it is live (criteria 7, 16, 17)', async ({ page }) => {
  const live = {
    domain: 'painel.antigo.com.br',
    status: 'active',
    problems: [],
    checkedAt: null,
  };
  const claim = {
    domain: 'painel.novo.com.br',
    status: 'pending',
    problems: ['txt_missing', 'address_elsewhere'],
    found: ['198.51.100.1'],
    root: false,
    checkedAt: null,
    records: [
      [
        'TXT',
        '_superbaileys.painel',
        'superbaileys-verify=0123456789abcdef0123456789abcdef',
        false,
      ],
      ['CNAME', 'painel', 'clientes.example.com', false],
      ['A', 'painel', '203.0.113.7', true],
    ].map(([type, shortName, value, alternative]) => ({
      type,
      name: `${shortName}.novo.com.br`,
      shortName,
      value,
      found: false,
      alternative,
    })),
  };
  let answer: object = { enabled: true, live, claim: null };
  await page.route('**/api/account/companies/*/domain**', async (route) => {
    if (route.request().method() === 'PUT') answer = { enabled: true, live, claim };
    await route.fulfill({ json: answer });
  });
  const card = await openCard(page);
  await expect(card.getByText('Certificado ativo')).toBeVisible();
  await card.getByRole('button', { name: 'Trocar domínio' }).click();
  const dialog = page.getByRole('dialog', { name: 'Trocar domínio' });
  await expect(dialog.getByText(/deixa de abrir o seu painel/)).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Domínio' }).fill('painel.novo.com.br');
  await dialog.getByRole('button', { name: 'Continuar' }).click();
  await expect(card.getByText('Ainda não encontramos o registro TXT.')).toBeVisible();
  await expect(card.getByText(/aponta para outro endereço \(198\.51\.100\.1\)/)).toBeVisible();
  await expect(card.getByText('painel.antigo.com.br')).toBeVisible();
  await expect(card.getByText('203.0.113.7')).toBeHidden();
  await card.getByText(/Seu provedor não aceita CNAME/).click();
  await expect(card.getByText('203.0.113.7')).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);

  answer = { enabled: true, live: { ...live, domain: 'painel.novo.com.br' }, claim: null };
  await card.getByRole('button', { name: 'Verificar agora' }).click();
  await expect(card.getByRole('link', { name: 'painel.novo.com.br' })).toHaveAttribute(
    'href',
    'https://painel.novo.com.br',
  );
  await expect(card.getByText('painel.antigo.com.br')).toHaveCount(0);
});

test('off: the super-admin sets and removes it by hand', async ({ page }) => {
  const off = { enabled: false, byHand: true, claim: null };
  const live = { domain: 'painel.x.com.br', status: 'active', problems: [], checkedAt: null };
  let answer: object = { ...off, live: null };
  await page.route('**/api/account/companies/*/domain**', async (route) => {
    const method = route.request().method();
    if (method === 'PUT') answer = { ...off, live };
    if (method === 'DELETE') answer = { ...off, live: null };
    await route.fulfill({ json: answer });
  });
  const card = await openCard(page);
  await card.getByRole('button', { name: 'Cadastrar domínio' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cadastrar domínio' });
  await expect(dialog.getByText(/Vale assim que você salvar/)).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Domínio' }).fill('painel.x.com.br');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(card.getByRole('link', { name: 'painel.x.com.br' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Trocar domínio' })).toBeVisible();
  await card.getByRole('button', { name: 'Remover domínio' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Remover/ })
    .click();
  await expect(card.getByText('Nenhum domínio cadastrado.')).toBeVisible();
});

test('off: the domain is read-only (criterion 2)', async ({ page }) => {
  await page.route('**/api/account/companies/*/domain**', (route) =>
    route.fulfill({ json: { enabled: false, live: null, claim: null } }),
  );
  const card = await openCard(page);
  await expect(card.getByText(/ainda não está disponível nesta instalação/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: /^(Cadastrar|Trocar|Remover) domínio$/ }),
  ).toHaveCount(0);
});
