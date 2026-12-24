import { expect, test } from '@playwright/test';
import {
  newMessage,
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, openStorePart, seeded, toastSaying } from '../fixtures.js';

// 78-store-messages: an admin chooses the number and the test list, and what the store asks shows in the
// conversation with who asked. At 1280x800 and 390x844. There is no gateway here, so it stays queued.

const CSRF = { 'x-sb-csrf': '1' };
let sim: SimStore;
test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

test('a message of the store goes to a listed number and says who sent it (6, 7, 9)', async ({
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
  await call('PATCH', `/stores/${storeId}/messages`, { testNumbers: [], defaultNumberId: null });
  await call('POST', `/stores/${storeId}/active`, { active: true });
  try {
    const to = `${baseURL}/api/stores/${storeId}/events`;
    const text = `Pedido pronto ${Date.now()}`;
    const message = newMessage({ text, contact: { id: null, name: null, whatsapp: phone } });
    const ask = () => sendOrder(to, message, { type: 'message.requested' });
    expect(await ask()).toMatchObject({ status: 422, body: { error: 'test_number_only' } });

    // the address in what was told to people before leads to the list (92-sales-tabs)
    await page.goto(`/sales/store?workspaceId=${workspaceId}`);
    await expect(page).toHaveURL(`/settings/sales?tab=store&workspace=${workspaceId}`);
    const card = await openStorePart(page, workspaceId, 'Mensagens da loja');
    const number = card.getByLabel('Número do WhatsApp para conversas novas');
    await expect(number.getByRole('option')).not.toHaveCount(1);
    const connected = (
      await call<{ id: string; status: string; workspace: { id: string } }[]>('GET', '/numbers')
    ).find((n) => n.status === 'connected' && n.workspace.id === workspaceId);
    await number.selectOption(connected?.id as string);
    await card.getByLabel('Números do WhatsApp de teste').fill('12');
    await card.getByRole('button', { name: 'Salvar' }).click();
    await expect(card.getByRole('alert')).toContainText('Confira os números de teste');
    await card.getByLabel('Números do WhatsApp de teste').fill(`+${phone}`);
    await card.getByRole('button', { name: 'Salvar' }).click();
    await expect(toastSaying(page, 'Salvo.')).toBeVisible();
    await expect(card.getByLabel('Números do WhatsApp de teste')).toHaveValue(phone);
    await expect(card.getByRole('switch', { name: /Avisar a loja/ })).not.toBeChecked();
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBeLessThanOrEqual(0);
    await shot('card');

    expect(await ask()).toMatchObject({ status: 200, body: { status: 'queued' } });
    // the newest is first; the other size may have left one of its own
    const events = await openStorePart(page, workspaceId, 'Eventos');
    await events
      .getByRole('listitem')
      .filter({ hasText: 'Mensagem pedida pela loja' })
      .filter({ hasText: 'Feito' })
      .first()
      .getByRole('link')
      .click();
    const chat = page.getByRole('region', { name: 'Conversa', exact: true });
    await expect(chat.getByText(text)).toBeVisible();
    await expect(chat.getByText('Enviada pela loja, por Bia').last()).toBeVisible();
    await shot('conversation');
  } finally {
    await page.request.post(`/api/stores/${storeId}/active`, {
      headers: CSRF,
      data: { active: false },
    });
  }
});
