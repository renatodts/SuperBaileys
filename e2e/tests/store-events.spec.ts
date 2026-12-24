import { expect, type Page, test } from '@playwright/test';
import {
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, openStorePart, seeded } from '../fixtures.js';

// 73-store-check: an order the store never told arrives by the check, and everything that went and came is
// on the page of events, where an admin tries again what failed. At 1280x800 and 390x844. The store is
// left off, as in store.spec.ts.

const CSRF = { 'x-sb-csrf': '1' };
let sim: SimStore;

test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

test('the check brings what is missing, and the events say what failed (73-store-check)', async ({
  page,
  baseURL,
  browser,
}) => {
  test.slow();
  const s = seeded();
  const { workspaceId } = s;
  const project = test.info().project.name;
  const shot = (name: string, of = page) =>
    of.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
  const login = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const call = async <T>(method: string, path: string, data?: object) => {
    const r = await page.request.fetch(`/api${path}`, {
      method,
      headers: CSRF,
      ...(data ? { data } : {}),
      failOnStatusCode: true,
    });
    return (await r.json()) as T;
  };
  const contactId = s.buyers[project];
  if (!contactId) throw new Error('no contact seeded');
  // numbers of this run alone: the other size leaves its orders here
  const number = 700_000 + (Date.now() % 100_000);
  // without a phone it is nobody's: store-orders.spec.ts starts from a contact without orders
  const customer = { name: 'Bruna C.', whatsapp: null, email: null };
  sim.order({ number, customer });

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
  const deal = await call<{ id: string }>('POST', '/deals', {
    contactId,
    title: `Evento ${project}`,
  });
  try {
    // turned on: the order from before the connection comes by itself (criteria 1, 2, 8)
    const card = await openStorePart(page, workspaceId, 'Pedidos');
    await expect(card.getByRole('button', { name: 'Conferir agora' })).toHaveCount(0);
    const connection = await openStorePart(page, workspaceId, 'Conexão');
    await connection.getByRole('switch', { name: /Loja ligada/ }).click();
    await expect(connection.getByRole('switch', { name: /Loja ligada/ })).toBeChecked();
    await openStorePart(page, workspaceId, 'Pedidos');
    await expect(card.getByText(/^Última conferência em .* 1 pedido corrigido\.$/)).toBeVisible();
    // no message said so: the order came by the check
    await expect(card.getByText('A loja ainda não enviou nenhum pedido.')).toBeVisible();
    const latest = await openStorePart(page, workspaceId, 'Eventos');
    await expect(latest.getByText(`Pedido ${number}`)).toBeVisible();

    // one more that nobody told, and the button (criterion 8)
    sim.order({ number: number + 1, customer });
    await openStorePart(page, workspaceId, 'Pedidos');
    await card.getByRole('button', { name: 'Conferir agora' }).click();
    await expect(card.getByText(/^Última conferência em .* 1 pedido corrigido\.$/)).toBeVisible();
    await fits(page);
    await shot('store');
    await openStorePart(page, workspaceId, 'Eventos');
    await expect(latest.getByText(`Pedido ${number + 1}`)).toBeVisible();
    await openStorePart(page, workspaceId, 'Pedidos');

    // the store is down: the card and the events say why, and trying again works (6, 15)
    sim.state.fault = 500;
    await card.getByRole('button', { name: 'Conferir agora' }).click();
    await expect(
      card.getByText(/A conferência dos pedidos falhou\. A loja está com/),
    ).toBeVisible();
    // the list says it without opening the part (92-sales-tabs)
    await card.getByRole('button', { name: 'Fechar' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Pedidos' })).toContainText(
      'A conferência dos pedidos falhou',
    );
    await shot('parts');
    await openStorePart(page, workspaceId, 'Eventos');
    await page.getByRole('button', { name: 'Só falhas' }).click();
    const row = (text: string | RegExp) => latest.getByRole('listitem').filter({ hasText: text });
    const failedCheck = row('Aguardando nova tentativa').filter({
      hasText: 'Conferência dos pedidos',
    });
    await expect(failedCheck).toHaveCount(1);
    await fits(page);
    await shot('failed-check');
    sim.state.fault = 'none';
    await failedCheck.getByRole('button', { name: /Tentar de novo/ }).click();
    await expect(failedCheck).toHaveCount(0);

    // somebody who does not have the secret is counted, and shows nothing of what was sent (10, 11)
    const other = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
    const to = `${baseURL}/api/stores/${storeId}/events`;
    const told = sim.order({ number: number + 2, customer });
    expect((await sendOrder(to, told, { secret: other })).status).toBe(401);
    expect((await sendOrder(to, told)).status).toBe(200);
    await page.getByRole('button', { name: 'Todos', exact: true }).click();
    await expect(row(`Pedido ${number + 2}`).filter({ hasText: 'Recebido' })).toBeVisible();
    await expect(row('Mensagem não reconhecida').first()).toContainText(
      'A assinatura estava errada',
    );

    // a won deal the store cannot take now: which one, why, and again (9, 15)
    const mug = sim.state.products[2];
    sim.state.saleFaults[deal.id] = 500;
    await call('POST', `/stores/${storeId}/sending`, { sending: true });
    await call('PUT', `/deals/${deal.id}/items`, {
      base: [],
      items: [{ variantId: mug?.variantId, quantity: 1, seenPriceCents: mug?.priceCents }],
    });
    await call('PATCH', `/deals/${deal.id}`, { status: 'won' });
    const sale = row(`Negócio ${deal.id.slice(0, 8)}`);
    await expect(sale).toContainText('Aguardando nova tentativa');
    await expect(sale).toContainText('A loja está com problemas');
    await fits(page);
    await shot('events');
    sim.state.saleFaults = {};
    await sale.getByRole('button', { name: /Tentar de novo/ }).click();
    await expect(sale).toContainText('Feito');
    await expect(sale.getByRole('button')).toHaveCount(0);
    await expect(latest.getByText(/Bruna|venda\//)).toHaveCount(0);

    // the same page in English (65-i18n-web)
    const english = await browser.newContext({
      baseURL,
      locale: 'en-US',
      viewport: page.viewportSize(),
      storageState: await page.context().storageState(),
    });
    const en = await english.newPage();
    // the address there was before (92-sales-tabs)
    await en.goto(`/sales/store/events?workspaceId=${workspaceId}`);
    await expect(en).toHaveURL(`/settings/sales?tab=store&workspace=${workspaceId}`);
    await openStorePart(en, workspaceId, 'Events');
    await expect(en.getByText('Check of the orders').first()).toBeVisible();
    await fits(en);
    await shot('english', en);
    await english.close();

    await sale.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/sales/${deal.id}`));
  } finally {
    await page.request.post(`/api/stores/${storeId}/active`, {
      headers: CSRF,
      data: { active: false },
    });
    await page.request.delete(`/api/deals/${deal.id}`, { headers: CSRF });
    sim.reset();
  }
});
