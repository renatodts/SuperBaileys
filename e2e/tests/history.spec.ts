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

test('a company admin syncs a number’s recent history (criterion 23)', async ({ page }) => {
  await login(page);
  await page.goto('/numbers');
  await page.getByRole('button', { name: 'Sincronizar histórico recente' }).first().click();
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
