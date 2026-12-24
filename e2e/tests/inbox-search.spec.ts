import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 123-inbox-search in the browser: finding a person and what was said, opening at the message without
// marking the later ones as read, and coming back to the same results.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

/** Review pictures, only when asked for: E2E_SHOTS=<folder>. */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${dir}/${name}-${width}x${height}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: null });
}

const field = (page: Page) => page.getByRole('searchbox', { name: 'Buscar', exact: true });
const group = (page: Page, name: string) =>
  page.locator('.search-results').getByRole('region', { name, exact: true });
const chat = (page: Page) => page.getByRole('region', { name: 'Conversa', exact: true });
const unread = async (page: Page) =>
  (await (await page.request.get(`/api/conversations/${s.searchConversationId}`)).json())
    .unreadCount as number;

test('finds a message, opens at it, reads only at the end, and comes back (1, 5, 7, 14, 16, 18) @phone', async ({
  page,
}, info) => {
  await login(page);
  await page.goto('/');
  const views = page.getByRole('navigation', { name: 'Visão' });
  await expect(views).toBeVisible();
  await shot(page, '1-list');

  await field(page).fill('ve');
  await expect(views).toBeHidden();
  await field(page).fill('azuis vela');
  const row = group(page, 'Mensagens').getByRole('button', { name: /Helena Prado/ });
  await expect(row).toContainText('velas azuis');
  await expect(group(page, 'Conversas').getByRole('button')).toHaveCount(0);
  await row.click();
  const found = chat(page).getByText(/velas azuis de baunilha/);
  await expect(found).toBeInViewport({ ratio: 1 });
  await expect(chat(page).locator('.bubble.found')).toHaveCount(1);
  await shot(page, '3-opened-at-message');
  await expect(chat(page).getByText('Mensagem 80 da conversa')).toHaveCount(0);
  expect(await unread(page)).toBe(12);

  // down through the newer ones, up to the last: only now it is read
  const messages = chat(page).locator('.timeline');
  await expect(async () => {
    await messages.hover();
    await page.mouse.wheel(0, 1500);
    await expect(chat(page).getByText('Mensagem 80 da conversa')).toBeInViewport({ timeout: 300 });
  }).toPass();
  await expect.poll(() => unread(page)).toBe(0);
  expect(await chat(page).locator('[data-message]').count()).toBe(80);

  if (info.project.name === 'phone')
    await chat(page).getByRole('button', { name: 'Conversas', exact: true }).click();
  await expect(row).toBeVisible();
  await expect(field(page)).toHaveValue('azuis vela');
  await field(page).press('Escape');
  await expect(views).toBeVisible();
  await expect(field(page)).toHaveValue('');
});

test('moving the chat while an old message is on its way reads nothing (18, review finding 1)', async ({
  page,
}) => {
  await login(page);
  await page.goto(`/?c=${s.searchConversationId}`);
  await expect(chat(page).getByText('Mensagem 80 da conversa')).toBeInViewport();
  let reads = 0;
  await page.route('**/messages?around=*', async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.route(`**/api/conversations/${s.searchConversationId}/read`, (route) => {
    reads += 1;
    return route.fulfill({ status: 204 });
  });
  // something unread, whatever the api says
  await page.route(`**/api/conversations/${s.searchConversationId}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), unreadCount: 3 } });
  });
  await field(page).fill('velas azuis');
  await group(page, 'Mensagens')
    .getByRole('button', { name: /Helena Prado/ })
    .click();
  await chat(page).locator('.timeline').hover();
  await page.mouse.wheel(0, -60);
  await page.mouse.wheel(0, 60);
  await expect(chat(page).getByText(/velas azuis de baunilha/)).toBeInViewport();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(500);
  expect(reads).toBe(0);
});

test('the round arrow and a note sent from an old message go to the latest ones (16, 17)', async ({
  page,
}) => {
  await login(page);
  await page.goto('/');
  await field(page).fill('velas azuis');
  const row = group(page, 'Mensagens').getByRole('button', { name: /Helena Prado/ });
  await row.click();
  await expect(chat(page).getByText(/velas azuis de baunilha/)).toBeInViewport();
  await page.getByRole('button', { name: 'Ir para a última mensagem' }).click();
  await expect(chat(page).getByText('Mensagem 80 da conversa')).toBeInViewport();

  // the same message again, in the conversation already open, keeping what is typed
  await chat(page).getByRole('button', { name: 'Nota interna' }).click();
  const box = chat(page).getByRole('textbox', { name: 'Nota interna' });
  await box.fill('Combinado com a Helena');
  await row.click();
  await expect(chat(page).getByText(/velas azuis de baunilha/)).toBeInViewport();
  await expect(box).toHaveValue('Combinado com a Helena');
  await box.press('Enter');
  await expect(chat(page).getByText('Combinado com a Helena')).toBeInViewport();
  await expect(chat(page).getByText('Mensagem 80 da conversa')).toBeInViewport();
  await expect(chat(page).getByText(/velas azuis de baunilha/)).toHaveCount(0);
});

test('people, a contact with no conversation, Back, and the keys (2, 4, 19)', async ({ page }) => {
  await login(page);
  const res = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: {
      workspaceId: s.workspaceId,
      name: 'Heleno Sem Conversa',
      phone: `+55 48 9${String(Date.now()).slice(-8)}`,
    },
  });
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await page.goto('/');
  await expect(page.locator('.list').getByRole('button', { name: /Renato Cliente/ })).toBeVisible();
  await page.keyboard.press('Alt+k');
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('helen');
  const contact = group(page, 'Contatos sem conversa').getByRole('link', { name: /Heleno/ });
  await expect(contact).toBeVisible();
  await expect(group(page, 'Conversas').getByRole('button', { name: /Helena/ })).toBeVisible();
  await shot(page, '2-results');
  await page.keyboard.press('Enter');
  await expect(chat(page).locator('header h2')).toContainText('Helena Prado');
  await contact.click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${id}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(field(page)).toHaveValue('helen');
  await expect(contact).toBeVisible();

  // erased meanwhile: it leaves the screen at once
  expect((await page.request.delete(`/api/contacts/${id}`, { headers: CSRF })).ok()).toBe(true);
  await expect(contact).toHaveCount(0);

  await field(page).fill('zzzz nada disso');
  await expect(page.getByText('Nada encontrado')).toBeVisible();
  await shot(page, '4-nothing');
  await page.route('**/api/search/messages', (r) =>
    r.fulfill({ status: 503, json: { error: 'search_preparing' } }),
  );
  await field(page).fill('helena');
  await expect(page.getByText('A busca de mensagens fica pronta em alguns minutos.')).toBeVisible();
  await expect(group(page, 'Conversas').getByRole('button', { name: /Helena/ })).toBeVisible();
  await shot(page, '5-preparing');
  await page.unroute('**/api/search/messages');
  await field(page).fill('velas azuis');
  await expect(group(page, 'Mensagens').getByText('velas', { exact: false })).toBeVisible();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(chat(page).getByText(/velas azuis de baunilha/)).toBeInViewport();
});
