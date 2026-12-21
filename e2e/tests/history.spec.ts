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

test('the top of a chat asks for older messages and shows Sincronizando… (criteria 19, 22)', async ({
  page,
}) => {
  await login(page);
  await page.goto(`/?c=${s.historyConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await expect(chat.getByText('Obrigado pelo atendimento').first()).toBeVisible();
  const ask = chat.getByRole('button', { name: 'Buscar mensagens anteriores' });
  const syncing = chat.getByRole('status').filter({ hasText: 'Sincronizando…' });
  await expect(ask.or(syncing)).toBeVisible();
  if (await ask.isVisible()) await ask.click();
  await expect(syncing).toBeVisible();
  // the state is kept by the server: a reload still shows it
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Conversa' }).getByText('Sincronizando…'),
  ).toBeVisible();
});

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

// Review finding 1: with every stored page loaded, the refresh after the request kept turning
// "Mensagens anteriores" back on and hid "Sincronizando…". Stub: the newest page says there is
// more, the older page is empty; the request and its realtime event are real.
test('Sincronizando… stays after the request in a long conversation (criterion 22)', async ({
  page,
}) => {
  await login(page);
  const id = s.historyConversationId;
  await page.route(new RegExp(`/api/conversations/${id}/messages(\\?.*)?$`), async (route) => {
    if (new URL(route.request().url()).searchParams.get('before')) {
      return route.fulfill({ json: { items: [], hasMore: false } });
    }
    const body = await (await route.fetch()).json();
    return route.fulfill({ json: { ...body, hasMore: true } });
  });
  await page.route(new RegExp(`/api/conversations/${id}/history$`), (route) =>
    route.fulfill({
      status: 202,
      json: { history: { state: 'requested', at: new Date().toISOString() } },
    }),
  );
  await page.route(new RegExp(`/api/conversations/${id}$`), async (route) => {
    const body = await (await route.fetch()).json();
    return route.fulfill({ json: { ...body, history: { state: 'idle', at: null } } });
  });
  await page.goto(`/?c=${id}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await chat.getByRole('button', { name: 'Mensagens anteriores' }).click();
  await page.unroute(new RegExp(`/api/conversations/${id}$`));
  await page.route(new RegExp(`/api/conversations/${id}$`), async (route) => {
    const body = await (await route.fetch()).json();
    return route.fulfill({
      json: { ...body, history: { state: 'requested', at: new Date().toISOString() } },
    });
  });
  await chat.getByRole('button', { name: 'Buscar mensagens anteriores' }).click();
  await expect(chat.getByText('Sincronizando…')).toBeVisible();
  // a refresh of the newest page (what a realtime event does) keeps the state on top
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(1000);
  await expect(chat.getByText('Sincronizando…')).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Mensagens anteriores' })).toHaveCount(0);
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

// 28-history-progress: the number's history sync block on the Numbers page.
test('each number shows its history sync block (criteria 12, 14, 17)', async ({ page }) => {
  await login(page);
  await page.goto('/numbers');
  // 48-screen-layout criteria 15, 16: one line on the card, the block in "Detalhes"
  await expect(page.getByText(/^Histórico: .+ · \d+ conversas?$/).first()).toBeVisible();
  await details(page);
  const block = page.getByRole('region', { name: 'Sincronização do histórico' }).first();
  await expect(block.getByText('1 conversa · 1 mensagem trazida')).toBeVisible();
  // earlier tests may have left requests waiting (no gateway runs here)
  await expect(block.getByText(/^(Sincronizando…|Concluída)$/)).toBeVisible();
  await expect(block.getByText(/^Pedidos na última hora: \d+ de 40$/)).toBeVisible();
});

test('a waiting sync says when it resumes; a member who cannot manage sees no button (criteria 13, 14, 18)', async ({
  page,
}) => {
  await login(page);
  const until = new Date(Date.now() + 20 * 60_000);
  await page.route(/\/api\/numbers$/, async (route) => {
    const res = await route.fetch();
    const list = (await res.json()) as { canManage: boolean }[];
    await route.fulfill({ response: res, json: list.map((n) => ({ ...n, canManage: false })) });
  });
  await page.route(/\/api\/numbers\/history-progress$/, async (route) => {
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({
      response: res,
      json: list.map((p) => ({
        ...p,
        state: 'waiting',
        pending: 1,
        failed: 1,
        requestsUsed: 20,
        waitCap: 20,
        nextWindowAt: until.toISOString(),
      })),
    });
  });
  await page.goto('/numbers');
  // 48-screen-layout criteria 15, 16: one line on the card, the block in "Detalhes"
  await expect(page.getByText(/^Histórico: .+ · \d+ conversas?$/).first()).toBeVisible();
  await details(page);
  const block = page.getByRole('region', { name: 'Sincronização do histórico' }).first();
  await expect(
    block.getByText('Em espera: limite por hora atingido (20 de 20 pedidos)'),
  ).toBeVisible();
  const hhmm = await page.evaluate(
    (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    until.toISOString(),
  );
  await expect(block.getByText(`Retoma às ${hhmm}`)).toBeVisible();
  await expect(block.getByText('1 conversa na fila')).toBeVisible();
  await expect(
    block.getByText('1 conversa sem resposta do celular nas últimas 24 h'),
  ).toBeVisible();
  await expect(
    block.getByText('Confira se o celular está ligado e com internet', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sincronizar histórico recente' })).toHaveCount(0);
});

test('a failed progress request leaves the rest of the page working (criterion 16)', async ({
  page,
}) => {
  await login(page);
  await page.route(/\/api\/numbers\/history-progress$/, (route) =>
    route.fulfill({ status: 500, json: { error: 'internal' } }),
  );
  await page.goto('/numbers');
  await expect(
    page.getByText('Não foi possível carregar o progresso do histórico.').first(),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Loja' }).first()).toBeVisible();
});
