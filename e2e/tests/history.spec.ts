import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 26-history-sync in the browser: the top of the timeline asks WhatsApp for older messages, and
// the number's "Sincronizar histórico recente" dialog. No gateway runs here, so a request stays
// "Sincronizando…". Runs at 1280x800 and at 390x844 against the same seed, so the second run
// may find the request already made.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

/** Opens the seeded number's details: other specs add numbers of their own. */
const details = (page: Page) =>
  page
    .getByRole('region', { name: 'Loja', exact: true })
    .getByRole('button', { name: 'Detalhes' })
    .click();

test('a company admin syncs a number’s recent history (criterion 23)', async ({ page }) => {
  await login(page);
  await page.goto('/numbers');
  await details(page);
  await page.getByRole('button', { name: 'Sincronizar histórico recente' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sincronizar histórico recente' });
  await expect(dialog.getByLabel('Período')).toHaveValue('30');
  await expect(dialog.getByLabel('Conversas')).toHaveValue('10');
  await dialog.getByRole('button', { name: 'Sincronizar' }).click();
  await expect(dialog.getByRole('status')).toHaveText(
    /conversas? na fila de sincronização\.|Nenhuma conversa para sincronizar\./,
  );
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  await expect(dialog).toHaveCount(0);
});

// Review finding 2: the scroll to the bottom when a conversation opens asked WhatsApp by itself.
// Only the person's own scroll to the top asks (criterion 21).
test('only the person scrolling to the top asks WhatsApp, never opening (criterion 21)', async ({
  page,
}) => {
  await login(page);
  const id = s.historyConversationId;
  const real = await (await page.request.get(`/api/conversations/${id}/messages`)).json();
  const base = real.items[0];
  const items = Array.from({ length: 30 }, (_, i) => ({
    ...base,
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    waMessageId: `scroll-${i}`,
    createdAt: new Date(Date.parse(base.createdAt) + i * 1000).toISOString(),
  }));
  await page.route(new RegExp(`/api/conversations/${id}/messages(\\?.*)?$`), (route) =>
    route.fulfill({ json: { items, hasMore: false } }),
  );
  await page.route(new RegExp(`/api/conversations/${id}$`), async (route) => {
    const body = await (await route.fetch()).json();
    return route.fulfill({ json: { ...body, history: { state: 'idle', at: null } } });
  });
  let posts = 0;
  await page.route(new RegExp(`/api/conversations/${id}/history$`), (route) => {
    posts++;
    return route.fulfill({
      status: 202,
      json: { history: { state: 'requested', at: new Date().toISOString() } },
    });
  });
  await page.goto(`/?c=${id}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await expect(chat.locator('.bubble').first()).toBeVisible();
  // a scroll the page makes by itself is not a request
  await page.evaluate(() => {
    const el = document.querySelector('.timeline') as HTMLElement;
    el.scrollTop = 0;
  });
  await page.waitForTimeout(500);
  expect(posts).toBe(0);
  // the person scrolls up to the top
  const timeline = chat.locator('.timeline');
  await timeline.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await timeline.hover();
  await page.mouse.wheel(0, -100_000);
  await expect.poll(() => posts).toBe(1);
  await expect(chat.getByText('Sincronizando…')).toBeVisible();
});
