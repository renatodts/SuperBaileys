import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 57-inbox-replies in the browser: the `/` list and its button, the signature in the profile, who
// is viewing, the customer typing and its switch. Nothing is sent, so other specs keep their seed.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page, email = E2E_EMAIL) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function openChat(page: Page, email = E2E_EMAIL) {
  await login(page, email);
  await page.goto(`/?c=${s.secondConversationId}`);
  await expect(page.getByRole('region', { name: 'Conversa' })).toBeVisible();
}

const box = (page: Page) => page.locator('.composer').getByRole('textbox', { name: 'Mensagem' });

/** One quick reply of this run, removed by the test that made it. */
async function makeReply(page: Page, shortcut: string, text: string) {
  const res = await page.request.post('/api/quick-replies', {
    headers: CSRF,
    data: { workspaceId: s.workspaceId, shortcut, text },
  });
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  return () => page.request.delete(`/api/quick-replies/${id}`, { headers: CSRF });
}

test('/ lists, Enter inserts without sending, Esc closes (6, 7, 8, 9)', async ({ page }, info) => {
  const shortcut = `zoi-${info.project.name}-${info.retry}`;
  await login(page);
  const remove = await makeReply(page, shortcut, 'Aqui é {{atendente}}, tudo bem?');
  let posts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/messages')) posts++;
  });
  // the first answer comes late: a fast shortcut + Enter must not reach the customer
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route('**/api/quick-replies?*', async (route) => {
    await gate;
    await route.continue();
  });
  await openChat(page);
  await box(page).click();
  await page.keyboard.type(`/${shortcut}`);
  await page.keyboard.press('Enter');
  await expect(page.locator('.composer')).toContainText('Carregando respostas rápidas');
  await expect(box(page)).toHaveValue(`/${shortcut}`);
  // neither does the button, nor Enter after Esc
  await page.locator('.composer .bar button.primary').click();
  await box(page).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue(`/${shortcut}`);
  release();

  const list = page.getByRole('listbox', { name: 'Respostas rápidas' });
  await expect(list.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.keyboard.press('Backspace');
  await expect(list).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue('Aqui é Ana, tudo bem?');
  await expect(box(page)).toBeFocused();
  await expect(list).toBeHidden();

  // the button keeps what was typed
  await box(page).fill('Bom dia!');
  await page.getByRole('button', { name: 'Respostas rápidas' }).click();
  const pick = page.getByRole('region', { name: 'Escolher resposta rápida' });
  await pick.getByRole('searchbox').fill(shortcut);
  await pick.getByRole('option').click();
  await expect(box(page)).toHaveValue('Bom dia! Aqui é Ana, tudo bem?');

  // typed while the picker is open: kept, and the reply goes where the caret is now
  await box(page).fill('/zoi');
  await page.getByRole('button', { name: 'Respostas rápidas' }).click();
  await box(page).fill('Pedido enviado.');
  await pick.getByRole('searchbox').fill(shortcut);
  await pick.getByRole('option').click();
  await expect(box(page)).toHaveValue('Pedido enviado. Aqui é Ana, tudo bem?');

  // the send button picks the match too, and never sends the shortcut
  await box(page).fill(`/${shortcut}`);
  await expect(list).toBeVisible();
  await page.locator('.composer .bar button.primary').click();
  await expect(box(page)).toHaveValue('Aqui é Ana, tudo bem?');

  // over a lone slash the button's pick takes its place
  await box(page).fill('/');
  await page.getByRole('button', { name: 'Respostas rápidas' }).click();
  await pick.getByRole('searchbox').fill(shortcut);
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue('Aqui é Ana, tudo bem?');

  // no list in an internal note
  await page.getByRole('button', { name: 'Nota interna' }).click();
  await page.getByRole('textbox', { name: 'Nota interna' }).fill('/');
  await expect(list).toBeHidden();
  expect(posts).toBe(0);
  await remove();
});
