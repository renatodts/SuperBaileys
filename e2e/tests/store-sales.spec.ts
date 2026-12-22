import { expect, test } from '@playwright/test';
import {
  newSale,
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 79-store-sales: a sale somebody registers in the store's panel is a won deal here, and its page says who asked
// for it and who gave it up. At 1280x800 and 390x844.

const CSRF = { 'x-sb-csrf': '1' };
let sim: SimStore;
test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

test('a sale asked for in the store opens here with who asked, and ends there (3, 8, 10)', async ({
  page,
  baseURL,
}) => {
  test.slow();
  const { companyId } = seeded();
  const project = test.info().project.name;
  const phone = `554893618130${project === 'desktop' ? 0 : 1}`;
  const shot = (name: string) =>
    page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
  await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
    failOnStatusCode: true,
  });
  const call = async <T>(method: string, path: string, data?: object) => {
    const r = await page.request.fetch(`/api${path}`, {
      method,
      headers: CSRF,
      ...(data ? { data } : {}),
      failOnStatusCode: true,
    });
    return (await r.json()) as T;
  };
  const { store } = await call<{ store: { id: string } | null }>(
    'GET',
    `/stores?companyId=${companyId}`,
  );
  const data = {
    baseUrl: sim.baseUrl,
    secrets: {
      readKey: SIM_READ_KEY,
      sendSecret: SIM_SEND_SECRET,
      receiveSecret: SIM_RECEIVE_SECRET,
    },
  };
  const { id: storeId } = store
    ? await call<{ id: string }>('PATCH', `/stores/${store.id}`, data)
    : await call<{ id: string }>('POST', '/stores', { companyId, ...data });
  await call('POST', `/stores/${storeId}/active`, { active: true });
  await call('POST', `/stores/${storeId}/sending`, { sending: true });
  try {
    const to = `${baseURL}/api/stores/${storeId}/events`;
    const contact = { id: null, name: null, whatsapp: phone, email: null };
    const asked = await sendOrder(to, newSale({ contact }), { type: 'sale.requested' });
    expect(asked).toMatchObject({ status: 200, body: { sale: { version: 1 } } });
    const saleId = (asked.body as { sale: { id: string } }).sale.id;

    await page.goto(`/sales/store?companyId=${companyId}`);
    const events = page.getByRole('region', { name: 'Últimos eventos' });
    const event = (text: string) => events.getByRole('listitem').filter({ hasText: text }).first();
    await expect(event('Venda pedida pela loja')).toContainText('Feito');
    await page.goto(`/sales/${saleId}`);
    const sale = page.getByRole('region', { name: 'Loja', exact: true });
    await expect(sale.getByText('Pedida pela loja, por Bia')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Camiseta básica (M)');
    await expect(page.getByText('Bia (Loja Simulada) criou o negócio')).toBeVisible();
    // the queue tells the store too, and its link comes
    await expect(sale.getByLabel('Link de compra')).toBeVisible({ timeout: 30_000 });
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
    await shot('sale');

    const loss = { requestId: crypto.randomUUID(), saleId, requestedBy: 'Bia' };
    expect(await sendOrder(to, loss, { type: 'sale.loss_requested' })).toMatchObject({
      status: 200,
      body: { applied: true },
    });
    await expect(sale.getByText('A loja desistiu da venda, por Bia')).toBeVisible();
    await shot('lost');
  } finally {
    await page.request.post(`/api/stores/${storeId}/active`, {
      headers: CSRF,
      data: { active: false },
    });
  }
});
