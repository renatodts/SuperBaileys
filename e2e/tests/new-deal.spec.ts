import { expect, type Page, test } from '@playwright/test';
import {
  SIM_READ_KEY,
  SIM_SEND_SECRET,
  type SimStore,
  startSimStore,
} from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 84-new-deal-form: the one form of a new deal against the simulated store, at 1280x800 and 390x844.
// Each test leaves the store off: other specs expect none.

const CSRF = { 'x-sb-csrf': '1' };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;
let sim: SimStore;
test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

async function call<T>(page: Page, method: string, path: string, data?: object) {
  const r = await page.request.fetch(`/api${path}`, {
    method,
    headers: CSRF,
    ...(data ? { data } : {}),
    failOnStatusCode: true,
  });
  return (r.status() === 204 ? null : await r.json()) as T;
}
const login = (page: Page) =>
  call(page, 'POST', '/auth/login', { email: E2E_EMAIL, password: E2E_PASSWORD });

async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: process.env.E2E_SHOTS
      ? `${process.env.E2E_SHOTS}/new-deal-${name}-${test.info().project.name}.png`
      : test.info().outputPath(`${name}.png`),
  });

/** The company's store on and taking sales, at this run's address. */
async function storeOn(page: Page, companyId: string) {
  const { store } = await call<{ store: { id: string } | null }>(
    page,
    'GET',
    `/stores?companyId=${companyId}`,
  );
  const data = {
    baseUrl: sim.baseUrl,
    secrets: { readKey: SIM_READ_KEY, sendSecret: SIM_SEND_SECRET },
  };
  const { id } = store
    ? await call<{ id: string }>(page, 'PATCH', `/stores/${store.id}`, data)
    : await call<{ id: string }>(page, 'POST', '/stores', { companyId, ...data });
  await call(page, 'POST', `/stores/${id}/active`, { active: true });
  await call(page, 'POST', `/stores/${id}/sending`, { sending: true });
  return async () => {
    sim.reset();
    await call(page, 'POST', `/stores/${id}/sending`, { sending: false });
    await call(page, 'POST', `/stores/${id}/active`, { active: false });
  };
}
const money = (value: string) => new RegExp(`R\\$\\s?${value.replace('.', '\\.')}`);
const MUG = 'Caneca de cerâmica (300 ml)';

test('sell to a contact in one form: products, terms, fields and the link (3, 7, 9-11, 13, 14)', async ({
  page,
}) => {
  await login(page);
  const s = seeded();
  const { companyId } = s;
  const project = test.info().project.name;
  const contactId = s.buyers[project] as string;
  const off = await storeOn(page, companyId);
  const label = `Ocasião ${project}`;
  const fieldIds: string[] = [];
  try {
    // a field shows in the form unless it is told not to (14)
    await page.goto(`/settings/sales?tab=fields&company=${companyId}`);
    for (const [name, show] of [
      [label, true],
      [`Interno ${project}`, false],
    ] as const) {
      await page.getByRole('button', { name: 'Novo campo' }).click();
      const dialog = page.getByRole('dialog', { name: 'Novo campo' });
      await dialog.getByLabel('Nome do campo').fill(name);
      const toggle = dialog.getByRole('switch', { name: 'Mostrar ao criar' });
      await expect(toggle).toBeChecked();
      if (!show) await toggle.click();
      await dialog.getByRole('button', { name: 'Criar campo' }).click();
      await expect(dialog).toHaveCount(0);
    }
    const all = await call<{ id: string; label: string }[]>(
      page,
      'GET',
      `/deal-fields?companyId=${companyId}`,
    );
    fieldIds.push(...all.filter((f) => f.label.endsWith(` ${project}`)).map((f) => f.id));
    expect(fieldIds).toHaveLength(2);

    await page.goto(`/contacts/${contactId}`);
    await page.getByRole('button', { name: 'Novo negócio' }).click();
    const form = page.getByRole('dialog', { name: 'Novo negócio' });
    await expect(form.getByLabel(label)).toBeVisible();
    await expect(form.getByLabel(`Interno ${project}`)).toHaveCount(0);
    await expect(form.getByLabel('Valor')).toHaveCount(0);
    await expect(form.locator('.new-deal-total')).toContainText('Sem valor');
    await expect(form.getByRole('button', { name: 'Fechar venda', exact: true })).toBeEnabled();
    await shot(page, 'empty');

    // Enter in the search or in a quantity does nothing (9)
    const search = form.getByRole('searchbox', { name: 'Buscar produtos' });
    await search.fill('caneca');
    await search.press('Enter');
    await expect(form).toBeVisible();
    await form.getByRole('button', { name: `Adicionar ${MUG}` }).click();
    const quantity = form.getByLabel(`Quantidade de ${MUG}`);
    await quantity.fill('2');
    await quantity.press('Enter');
    await expect(form).toBeVisible();
    await expect(form.locator('.new-deal-total')).toContainText(money('85,00'));
    await form.getByRole('button', { name: 'Desconto, frete ou dinheiro recebido' }).click();
    await form.getByLabel('Desconto').fill('5');
    await form.getByLabel('Frete combinado').fill('10');
    await expect(form.locator('.new-deal-total')).toContainText(money('90,00'));
    await form.getByLabel(label).fill('Casamento');
    await fits(page);
    await shot(page, 'filled');

    // leaving asks first (13)
    await page.keyboard.press('Escape');
    const ask = page.getByRole('dialog', { name: 'Descartar' });
    await ask.getByRole('button', { name: 'Continuar editando' }).click();

    // the price changed meanwhile: the new total is shown before the sale closes (4)
    const mug = sim.state.products.find((p) => p.name.startsWith('Caneca'));
    if (!mug) throw new Error('no mug');
    mug.priceCents = 4500;
    const close = form.getByRole('button', { name: 'Fechar venda e gerar link' });
    await close.click();
    await expect(form.getByRole('alert')).toContainText('acabou de mudar');
    await expect(form.locator('.new-deal-total')).toContainText(money('95,00'));
    await close.dblclick();

    // the same dialog has the link, and nothing was sent by itself (11)
    const sold = page.getByRole('dialog', { name: 'Venda fechada' });
    await expect(sold.getByLabel('Link de compra')).toHaveValue(/\/venda\//);
    await expect(sold.getByText(/Enviado por/)).toHaveCount(0);
    await fits(page);
    await shot(page, 'sold');
    await sold.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await expect(sold).toHaveCount(0);

    const { items } = await call<{ items: { id: string; valueCents: number; status: string }[] }>(
      page,
      'GET',
      `/deals?contactId=${contactId}`,
    );
    const mine = items.filter((d) => d.valueCents === 9500);
    expect(mine).toMatchObject([{ status: 'won' }]);
    await page.goto(`/sales/${mine[0]?.id}`);
    await expect(page.locator('.activity')).toContainText(`campos preenchidos: ${label}`);
    await call(page, 'DELETE', `/deals/${mine[0]?.id}`);
  } finally {
    for (const id of fieldIds) await call(page, 'DELETE', `/deal-fields/${id}`);
    await off();
  }
});

test('a store that is down, and an answer that is lost (6, 8, 12)', async ({ page }) => {
  await login(page);
  const s = seeded();
  const { companyId } = s;
  const project = test.info().project.name;
  const contactId = s.buyers[project] as string;
  const off = await storeOn(page, companyId);
  const made: string[] = [];
  try {
    sim.state.fault = 503;
    await page.goto(`/sales?companyId=${companyId}`);
    await page.getByRole('button', { name: 'Novo negócio' }).click();
    const form = page.getByRole('dialog', { name: 'Novo negócio' });
    // the value takes the products' place, with the reason (8)
    await expect(form.getByText(/Sem produtos enquanto a loja não responde/)).toBeVisible();
    await expect(form.getByLabel('Valor')).toBeVisible();
    await fits(page);
    await shot(page, 'down');
    sim.reset();
    await form.getByRole('button', { name: 'Tentar de novo' }).click();
    await expect(form.getByRole('button', { name: `Adicionar ${MUG}` })).toBeVisible();
    await expect(form.getByLabel('Valor')).toHaveCount(0);
    await form.getByRole('button', { name: 'Digitar só o valor' }).click();
    await form.getByLabel('Valor').fill('70');

    // down again with something picked: said, held while it is read, and back with it (8)
    await form.getByRole('button', { name: `Adicionar ${MUG}` }).click();
    await form.getByRole('searchbox', { name: 'Buscar contato' }).fill(`Bruna Compra ${project}`);
    await form.getByRole('button', { name: `Bruna Compra ${project}` }).click();
    sim.state.fault = 503;
    await form.getByRole('button', { name: 'Fechar venda e gerar link' }).click();
    await expect(
      form.getByText(/Os produtos que você escolheu não são salvos agora/),
    ).toBeVisible();
    sim.reset();
    let answer = () => {};
    const slow = new Promise<void>((done) => {
      answer = done;
    });
    await page.route('**/store-products', async (route) => {
      await slow;
      await route.continue();
    });
    await form.getByRole('button', { name: 'Tentar de novo' }).click();
    await expect(form.getByRole('button', { name: 'Salvar no funil' })).toBeDisabled();
    answer();
    await page.unrouteAll({ behavior: 'wait' });
    await expect(form.locator('.new-deal-total')).toContainText(money('42,50'));
    await form.getByRole('button', { name: `Remover ${MUG}` }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Novo negócio' }).click();
    await form.getByRole('button', { name: 'Digitar só o valor' }).click();
    await form.getByLabel('Valor').fill('70');

    // without a contact it says so; the search does not submit
    await form.getByRole('button', { name: 'Fechar venda', exact: true }).click();
    await expect(form.getByRole('alert')).toBeVisible();
    await form.getByRole('searchbox', { name: 'Buscar contato' }).fill(`Bruna Compra ${project}`);
    await form.getByRole('button', { name: `Bruna Compra ${project}` }).click();

    // the deal is made and its answer lost: a second press shows it, and makes no other (12)
    await page.route('**/api/deals', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const r = await route.fetch();
      made.push(((await r.json()) as { id: string }).id);
      await route.abort();
    });
    await form.getByRole('button', { name: 'Salvar no funil' }).click();
    await expect(form.getByRole('alert')).toBeVisible();
    await page.unroute('**/api/deals');
    await form.getByRole('button', { name: 'Fechar venda', exact: true }).click();
    const found = page.getByRole('dialog', { name: 'Negócio', exact: true });
    await expect(found.getByText('Este negócio já tinha sido criado.')).toBeVisible();
    await expect(found.getByText('Salvo no funil, ainda não fechado.')).toBeVisible();
    await expect(found).toContainText(money('70,00'));
    await shot(page, 'existed');
    await found.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    const { items } = await call<{ items: { id: string; valueCents: number }[] }>(
      page,
      'GET',
      `/deals?contactId=${contactId}`,
    );
    expect(items.filter((d) => d.valueCents === 7000).map((d) => d.id)).toEqual(made);

    // a sale closed on the board is on screen, among the won ones (11)
    await page.getByRole('button', { name: 'Novo negócio' }).click();
    await form.getByRole('searchbox', { name: 'Buscar contato' }).fill(`Bruna Compra ${project}`);
    await form.getByRole('button', { name: `Bruna Compra ${project}` }).click();
    await form.getByText(/ · sem previsão$/).click();
    await form.getByLabel('Título').fill(`Fechado ${project}`);
    await fits(page);
    await shot(page, 'place');
    await form.getByRole('button', { name: 'Fechar venda', exact: true }).click();
    await expect(form).toHaveCount(0);
    // it is on screen, with the closed sales (92-sales-tabs)
    await expect(page).toHaveURL(/tab=closed/);
    const sale = page.getByRole('listitem').filter({ hasText: `Fechado ${project}` });
    await expect(sale).toBeVisible();
    const of = await call<{ items: { id: string; title: string }[] }>(
      page,
      'GET',
      `/deals?contactId=${contactId}`,
    );
    made.push(...of.items.filter((d) => d.title === `Fechado ${project}`).map((d) => d.id));
    expect(made).toHaveLength(2);
    if (isPhone(page)) await fits(page);
  } finally {
    for (const id of made) await call(page, 'DELETE', `/deals/${id}`);
    await off();
  }
});

test('on a contact: leaving asks, a save is not left, and the sale opens apart (11, 13)', async ({
  page,
}) => {
  await login(page);
  const s = seeded();
  const off = await storeOn(page, s.companyId);
  let id = '';
  try {
    await page.goto(`/contacts/${s.contactId}`);
    await page.getByRole('button', { name: 'Novo negócio' }).click();
    const form = page.getByRole('dialog', { name: 'Novo negócio' });
    await form.getByRole('button', { name: `Adicionar ${MUG}` }).click();
    // Esc asks, Esc again goes back to the form, however many times
    const ask = page.getByRole('dialog', { name: 'Descartar' });
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Escape');
      await expect(ask).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(ask).toHaveCount(0);
      await expect(form).toBeVisible();
    }

    let answer = () => {};
    const slow = new Promise<void>((done) => {
      answer = done;
    });
    await page.route('**/api/deals', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await slow;
      const response = await route.fetch();
      id = ((await response.json()) as { id: string }).id;
      await route.fulfill({ response });
    });
    await form.getByRole('button', { name: 'Fechar venda e gerar link' }).click();
    for (let i = 0; i < 5; i++) await page.keyboard.press('Escape');
    await expect(form).toBeVisible();
    await expect(ask).toHaveCount(0);
    answer();
    const sold = page.getByRole('dialog', { name: 'Venda fechada' });
    await expect(sold.getByLabel('Link de compra')).toHaveValue(/\/venda\//);
    await expect(sold.getByRole('button', { name: 'Enviar no WhatsApp' })).toBeVisible();
    // the page under it stays
    await expect(sold.getByRole('link', { name: 'Abrir o negócio' })).toHaveAttribute(
      'target',
      '_blank',
    );
    await shot(page, 'chat');
  } finally {
    if (id) await call(page, 'DELETE', `/deals/${id}`);
    await off();
  }
});
