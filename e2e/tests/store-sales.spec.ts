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
import { E2E_EMAIL, E2E_PASSWORD, openStorePart, seeded } from '../fixtures.js';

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

test('whoever sells in the store is somebody here, and the alert asks who (122-store-people) @phone', async ({
  page,
  baseURL,
}) => {
  test.slow();
  const { workspaceId } = seeded();
  const shot = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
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
    `/stores?workspaceId=${workspaceId}`,
  );
  sim.reset();
  sim.state.team = [
    { id: 'seller_1', name: 'Bia Reis', email: 'bia@loja.example.com', active: true },
    { id: 'seller_2', name: 'Caio Prado', email: 'caio@loja.example.com', active: true },
    { id: 'seller_3', name: 'Ana', email: E2E_EMAIL.toUpperCase(), active: true },
  ];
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
    : await call<{ id: string }>('POST', '/stores', { workspaceId, ...data });
  const connection = await openStorePart(page, workspaceId, 'Conexão');
  await connection.getByRole('switch', { name: 'Loja ligada' }).click();
  await expect(connection.getByText('2 pessoas para vincular')).toBeVisible();
  await shot('connection');
  await call('POST', `/stores/${storeId}/sending`, { sending: true });
  try {
    const contact = { id: null, name: 'Olga', whatsapp: '5548936181399', email: null };
    const asked = await sendOrder(
      `${baseURL}/api/stores/${storeId}/events`,
      newSale({ contact, requestedBy: 'Bia Reis', requestedById: 'seller_1' }),
      { type: 'sale.requested' },
    );
    expect(asked.status).toBe(200);

    await page.goto(`/sales?workspaceId=${workspaceId}&tab=closed`);
    const alert = page.getByRole('region', { name: 'Vincule Bia Reis e Caio Prado, da loja' });
    await expect(alert).toBeVisible();
    await page.getByRole('main').getByText('Camiseta básica').first().waitFor();
    await shot('alert');
    await alert.getByRole('link', { name: 'Vincular pessoas' }).click();
    const people = page.getByRole('dialog', { name: 'Pessoas da loja', exact: true });
    await expect(people.getByLabel('Quem é Ana aqui')).not.toHaveValue('');
    const who = people.getByLabel('Quem é Bia Reis aqui');
    await expect(who).toHaveValue('');
    await shot('people');
    const me = await people.getByLabel('Quem é Ana aqui').inputValue();
    await who.selectOption(me);
    await expect(page.getByText('1 venda mudou de responsável.')).toBeVisible();
    await shot('linked');
    await people.getByLabel('Quem é Caio Prado aqui').selectOption('nobody');
    await expect(page.getByText('Caio Prado não usa este painel.')).toBeVisible();

    await page.goto(`/sales?workspaceId=${workspaceId}&tab=closed`);
    await page.getByRole('main').getByText('Camiseta básica').first().waitFor();
    await expect(alert).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Vincular pessoas' })).toHaveCount(0);
  } finally {
    await page.request.post(`/api/stores/${storeId}/active`, {
      headers: CSRF,
      data: { active: false },
    });
  }
});

test('a sale asked for in the store opens here with who asked, and ends there (3, 8, 10)', async ({
  page,
  baseURL,
}) => {
  test.slow();
  const { workspaceId } = seeded();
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
    `/stores?workspaceId=${workspaceId}`,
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
    : await call<{ id: string }>('POST', '/stores', { workspaceId, ...data });
  await call('POST', `/stores/${storeId}/active`, { active: true });
  await call('POST', `/stores/${storeId}/sending`, { sending: true });
  try {
    const to = `${baseURL}/api/stores/${storeId}/events`;
    const contact = { id: null, name: null, whatsapp: phone, email: null };
    const asked = await sendOrder(to, newSale({ contact }), { type: 'sale.requested' });
    expect(asked).toMatchObject({ status: 200, body: { sale: { version: 1 } } });
    const saleId = (asked.body as { sale: { id: string } }).sale.id;

    const events = await openStorePart(page, workspaceId, 'Eventos');
    const event = (text: string) => events.getByRole('listitem').filter({ hasText: text }).first();
    await expect(event('Venda pedida pela loja')).toContainText('Feito');
    await page.goto(`/sales/${saleId}`);
    const sale = page.getByRole('region', { name: 'Próximo passo' });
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
