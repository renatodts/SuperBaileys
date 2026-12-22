import { expect, type Page, test } from '@playwright/test';
import { SIM_READ_KEY, type SimStore, startSimStore } from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 69-store-products: the store page and the store's products on a deal, against the simulated
// store, at 1280x800 and 390x844. A connection is never deleted, so the second size finds the
// first one's, at another address; each test leaves the store off: other specs expect none.

const CSRF = { 'x-sb-csrf': '1' };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;
let sim: SimStore;

test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

async function turnOff(page: Page, companyId: string) {
  const r = await page.request.get(`/api/stores?companyId=${companyId}`);
  const { store } = (await r.json()) as { store: { id: string } | null };
  if (!store) return;
  await page.request.post(`/api/stores/${store.id}/active`, {
    headers: CSRF,
    data: { active: false },
    failOnStatusCode: true,
  });
}

/** `R$ 1,00`, whatever space the browser writes after the symbol. */
const money = (value: string) => new RegExp(`R\\$\\s?${value.replace('.', '\\.')}`);

test('connect the store, pick its products on a deal, and follow its prices (2-20)', async ({
  page,
}) => {
  await login(page);
  const { otherCompanyId } = seeded();
  const tag = `Loja ${test.info().project.name}`;
  const made = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: {
      companyId: otherCompanyId,
      name: `${tag} cliente`,
      phone: `55119${String(Date.now()).slice(-8)}`,
    },
  });
  expect(made.status()).toBe(201);
  const contact = (await made.json()) as { id: string };
  const created = await page.request.post('/api/deals', {
    headers: CSRF,
    data: { contactId: contact.id, title: `${tag} venda`, valueCents: 5000 },
  });
  const deal = (await created.json()) as { id: string };
  try {
    // no store on: the deal has no products section (criterion 12)
    await page.goto(`/sales/${deal.id}`);
    await expect(page.getByRole('heading', { name: 'Dados', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Produtos' })).toHaveCount(0);

    await page.goto(`/sales?companyId=${otherCompanyId}`);
    if (isPhone(page)) {
      await page.getByRole('button', { name: 'Mais opções' }).click();
      await page.getByRole('menuitem', { name: 'Loja' }).click();
    } else await page.getByRole('button', { name: 'Loja', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Loja', exact: true })).toBeVisible();

    // the connection: refused, then saved; its secrets never come back (criteria 2-4)
    const form = page.getByRole('form', { name: 'Dados da conexão' });
    const address = form.getByLabel('Endereço da loja');
    const key = form.getByLabel('Chave de leitura da loja');
    const save = form.getByRole('button', { name: 'Salvar' });
    await address.fill('http://loja.exemplo');
    await key.fill(SIM_READ_KEY);
    await save.click();
    await expect(form.getByRole('alert')).toContainText('https://');
    await address.fill(sim.baseUrl);
    await form.getByLabel('Segredo do que enviamos').fill('curto');
    await save.click();
    await expect(form.getByRole('alert')).toContainText('Segredo do que enviamos: ');
    await form
      .getByLabel('Segredo do que enviamos')
      .fill(`whsec_${Buffer.alloc(32, 3).toString('base64')}`);
    await save.click();
    await expect(form.getByRole('status')).toHaveText('Salvo.');
    await expect(key).toHaveValue('');
    await expect(form.getByText('Preenchido. Deixe em branco para manter.')).toHaveCount(2);
    await expect(form.getByText('Ainda não preenchido.')).toHaveCount(2);

    // the test, and on only after a good answer (criteria 8-10)
    const connection = page.getByRole('region', { name: 'Conexão', exact: true });
    const toggle = connection.getByRole('switch', { name: 'Loja ligada' });
    sim.state.info.test = false;
    await toggle.click();
    await expect(connection.getByRole('alert')).toContainText('não é do mesmo ambiente');
    await expect(connection.getByRole('status')).toContainText('não é do mesmo ambiente');
    await expect(toggle).not.toBeChecked();
    sim.reset();
    await connection.getByRole('button', { name: 'Testar conexão' }).click();
    await expect(connection.getByRole('status')).toContainText(
      'Loja Simulada respondeu com 5 produtos. É uma loja de teste.',
    );
    await toggle.click();
    await expect(toggle).toBeChecked();
    await fits(page);

    // the products, with the price and stock of now (criteria 13-15)
    await page.goto(`/sales/${deal.id}`);
    const section = page.getByRole('region', { name: 'Produtos' });
    await section.getByRole('button', { name: 'Escolher produtos' }).click();
    const dialog = page.getByRole('dialog', { name: 'Escolher produtos' });
    await expect(dialog.getByRole('listitem')).toHaveCount(4);
    await expect(dialog.getByText('Boné')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Adicionar Agenda (Azul)' })).toBeDisabled();
    await dialog.getByRole('searchbox', { name: 'Buscar produtos' }).fill('basica g');
    await expect(dialog.getByRole('listitem')).toHaveCount(1);
    await expect(dialog.getByText('Restam 2')).toBeVisible();
    await dialog.getByRole('button', { name: 'Adicionar Camiseta básica (G)' }).click();
    const more = dialog.getByRole('button', { name: 'Um a mais de Camiseta básica (G)' });
    await more.click();
    await expect(more).toBeDisabled();
    // the focus stays in the row when its button can no longer be pressed
    await expect(
      dialog.getByRole('button', { name: 'Um a menos de Camiseta básica (G)' }),
    ).toBeFocused();
    await expect(dialog.getByText(/2 × R\$\s?69,00 = R\$\s?138,00/)).toBeVisible();
    await dialog.getByRole('searchbox').fill('');
    await dialog.getByRole('button', { name: 'Adicionar Caneca de cerâmica (300 ml)' }).click();
    await dialog.getByLabel('Quantidade de Caneca de cerâmica (300 ml)').fill('3');
    await expect(dialog.getByText('Total', { exact: false }).last()).toBeVisible();
    await expect(dialog.locator('.pick-total')).toHaveText(money('265,50'));
    await expect(dialog.getByText(/O total substitui o valor do negócio/)).toBeVisible();

    // the price changes between the list and the save: the new one is shown first (criterion 14)
    const mug = sim.state.products.find((p) => p.name.startsWith('Caneca'));
    if (!mug) throw new Error('no mug');
    mug.priceCents = 5000;
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog.getByRole('alert')).toContainText('acabou de mudar');
    await expect(dialog.locator('.pick-total')).toHaveText(money('288,00'));
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(section.getByRole('listitem')).toHaveCount(3);
    await expect(page.locator('.deal-facts')).toContainText(money('288,00'));
    await expect(page.getByRole('textbox', { name: 'Valor' })).not.toBeEditable();
    await expect(page.locator('.activity')).toContainText('mudou os produtos: ');

    // another day: what changed in the store is marked, and updated on request (criterion 20)
    mug.priceCents = 5500;
    const shirt = sim.state.products.find((p) => p.variant === 'G');
    if (shirt) shirt.available = 1;
    await page.reload();
    await expect(section.getByText(/Agora R\$\s?55,00 na loja/)).toBeVisible();
    await expect(section.getByText('Só resta 1')).toBeVisible();
    await fits(page);
    await section.getByRole('button', { name: 'Atualizar preços' }).click();
    await expect(page.locator('.deal-facts')).toContainText(money('303,00'));
    await expect(section.getByText(/Agora R\$/)).toHaveCount(0);

    // the store is read once for the page, not again when the deal changes elsewhere (criterion 20)
    await page.reload();
    await expect(section.getByText('Só resta 1')).toBeVisible();
    const reads = sim.requests.length;
    const api = (path: string, method: 'PATCH' | 'PUT', data: object) =>
      page.request.fetch(`/api/deals/${deal.id}${path}`, { method, headers: CSRF, data });
    await api('', 'PATCH', { title: `${tag} renomeada` });
    await expect(page.getByRole('heading', { name: `${tag} renomeada` })).toBeVisible();
    expect(sim.requests.length).toBe(reads);

    // somebody takes a product out while the dialog is open: what was picked stays (criterion 16)
    await section.getByRole('button', { name: 'Escolher produtos' }).click();
    await dialog.getByRole('button', { name: 'Adicionar Camiseta básica (M)' }).click();
    const { products } = (await (await page.request.get(`/api/deals/${deal.id}`)).json()) as {
      products: { items: { variantId: string; quantity: number; priceCents: number }[] };
    };
    const base = products.items.map(({ variantId, quantity, priceCents }) => ({
      variantId,
      quantity,
      priceCents,
    }));
    const fewer = base.map(({ variantId, quantity }) => ({
      variantId,
      quantity: variantId === mug.variantId ? 2 : quantity,
    }));
    expect((await api('/items', 'PUT', { base, items: fewer })).status()).toBe(200);
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Alguém mudou os produtos');
    await expect(dialog.getByLabel('Quantidade de Camiseta básica (M)')).toHaveValue('1');
    await expect(dialog.getByLabel('Quantidade de Caneca de cerâmica (300 ml)')).toHaveValue('2');
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.deal-facts')).toContainText(money('313,00'));

    // the store is down: the deal stays, says why, and products can still go (criteria 17, 20)
    sim.state.fault = 503;
    await page.reload();
    await expect(section.getByText(/A loja está com problemas/)).toBeVisible();
    await expect(section.getByRole('listitem')).toHaveCount(4);
    await section.getByRole('button', { name: 'Escolher produtos' }).click();
    await expect(dialog.getByText(/Ainda dá para tirar produtos/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Um a menos de Camiseta básica (G)' }).click();
    await dialog.getByRole('button', { name: 'Remover Camiseta básica (G)' }).click();
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(section.getByRole('listitem')).toHaveCount(3);
    await expect(page.locator('.deal-facts')).toContainText(money('175,00'));

    // a won deal keeps them and does not change them (criterion 19)
    await page.getByRole('button', { name: 'Ganho', exact: true }).click();
    await expect(section.getByText('Reabra o negócio para mudar os produtos.')).toBeVisible();
    await expect(section.getByRole('button')).toHaveCount(0);
  } finally {
    await turnOff(page, otherCompanyId);
    await page.request.delete(`/api/deals/${deal.id}`, { headers: CSRF });
    sim.reset();
  }
});
