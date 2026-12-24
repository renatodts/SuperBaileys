import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  SIM_FEED_KEY,
  SIM_READ_KEY,
  SIM_SEND_SECRET,
  type SimStore,
  startSimStore,
} from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, openStorePart, seeded, toastSaying } from '../fixtures.js';

// 72-store-contacts: who bought reaches the simulated store and stays current, and the store reads again
// what it missed at the panel's own address, at 1280x800 and 390x844, in both languages. The store is left
// off, as in store.spec.ts.

const CSRF = { 'x-sb-csrf': '1' };
/** A contact goes with the next sweep, every 10 s; only a deal asks for one at once. */
const SWEEP = { timeout: 20_000 };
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

test('who bought is in the store, and the store catches up (72-store-contacts)', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow();
  const s = seeded();
  const { workspaceId } = s;
  const project = test.info().project.name;
  const contactId = s.buyers[project];
  if (!contactId) throw new Error('no contact seeded');
  const shot = (region: Locator, name: string) =>
    region.screenshot({ path: test.info().outputPath(`${name}.png`) });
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
  const { store } = await call<{ store: { id: string } | null }>(
    'GET',
    `/stores?workspaceId=${workspaceId}`,
  );
  const data = {
    baseUrl: sim.baseUrl,
    secrets: { readKey: SIM_READ_KEY, sendSecret: SIM_SEND_SECRET, feedKey: '' },
  };
  const { id: storeId } = store
    ? await call<{ id: string }>('PATCH', `/stores/${store.id}`, data)
    : await call<{ id: string }>('POST', '/stores', { workspaceId, ...data });
  await call('POST', `/stores/${storeId}/active`, { active: true });
  await call('POST', `/stores/${storeId}/sending`, { sending: false });
  const changes = `${baseURL}/api/stores/${storeId}/changes`;
  const { name } = await call<{ name: string }>('GET', `/contacts/${contactId}`);
  const deal = await call<{ id: string }>('POST', '/deals', {
    contactId,
    title: `Contato ${project}`,
  });
  const mug = sim.state.products.find((p) => p.name.startsWith('Caneca'));
  if (!mug) throw new Error('no mug');
  const items = [{ variantId: mug.variantId, quantity: 1, seenPriceCents: mug.priceCents }];
  await call('PUT', `/deals/${deal.id}/items`, { base: [], items });
  const card = page.getByRole('dialog', { name: 'Contatos', exact: true });
  const sales = page.getByRole('dialog', { name: 'Vendas', exact: true });
  try {
    // bought while the sending is off: the page says that the contact goes when it is turned on (3, 12)
    await call('PATCH', `/deals/${deal.id}`, { status: 'won' });
    await openStorePart(page, workspaceId, 'Vendas');
    const sending = sales.getByRole('switch', { name: 'Enviar vendas e contatos para a loja' });
    await expect(sending).not.toBeChecked();
    await openStorePart(page, workspaceId, 'Contatos');
    await expect(card.getByText(/ser(á|ão) enviados? quando o envio à loja começar/)).toBeVisible();
    await expect(card.getByLabel('URL da API desta plataforma')).toHaveValue(changes);
    expect(sim.contacts.size).toBe(0);

    // turned on: the contact arrives by itself and the page shows it, the old sale does not (3, 11)
    await openStorePart(page, workspaceId, 'Vendas');
    await sending.click();
    await sales.getByRole('button', { name: 'Salvar' }).click();
    await expect(toastSaying(page, 'Salvo.')).toBeVisible();
    await expect(sending).toBeChecked();
    await openStorePart(page, workspaceId, 'Contatos');
    await expect(card.getByText(/^A loja tem \d+ contatos?\.$/)).toBeVisible(SWEEP);
    await expect.poll(() => sim.contacts.get(contactId)?.name, SWEEP).toBe(name);
    expect(sim.sales.size).toBe(0);

    // a new name goes by itself (5); one the store refuses is named, with the way to correct it (12)
    await call('PATCH', `/contacts/${contactId}`, { name: `${name} Lima` });
    await expect.poll(() => sim.contacts.get(contactId)?.name, SWEEP).toBe(`${name} Lima`);
    sim.state.saleFaults[contactId] = 400;
    await call('PATCH', `/contacts/${contactId}`, { name: `${name} Recusada` });
    await expect(card.getByText(/A loja não aceitou 1 contato/)).toBeVisible(SWEEP);
    const link = card.getByRole('link', { name: `${name} Recusada` });
    await expect(link).toHaveAttribute('href', `/contacts/${contactId}`);
    await fits(page);
    await shot(card, 'refused');
    sim.state.saleFaults = {};

    // the store reads what it missed with the key saved here (16, 19, 20)
    const other = await browser.newContext({
      baseURL: baseURL as string,
      locale: 'en-US',
      viewport: page.viewportSize(),
      storageState: await page.context().storageState(),
    });
    const english = await other.newPage();
    const contacts = await openStorePart(english, workspaceId, 'Contacts');
    await expect(contacts.getByText(/The store did not accept 1 contact/)).toBeVisible();
    await call('PATCH', `/stores/${storeId}`, { secrets: { feedKey: SIM_FEED_KEY } });
    await expect(sim.readChanges(changes, 'another-key-of-16')).rejects.toThrow('401');
    expect(await sim.readChanges(changes, SIM_FEED_KEY)).toBeGreaterThan(0);
    expect(sim.contacts.get(contactId)?.name).toBe(`${name} Recusada`);
    await openStorePart(english, workspaceId, 'Contacts');
    await expect(contacts.getByText(/^Last read by the store: /)).toBeVisible();
    await fits(english);
    await shot(contacts, 'english');
    const sold = await openStorePart(english, workspaceId, 'Sales');
    await expect(
      sold.getByRole('switch', { name: 'Send sales and contacts to the store' }),
    ).toBeChecked();
    await other.close();
  } finally {
    await call('POST', `/stores/${storeId}/active`, { active: false });
    await page.request.delete(`/api/deals/${deal.id}`, { headers: CSRF });
    await call('PATCH', `/contacts/${contactId}`, { name });
    sim.reset();
  }
});
