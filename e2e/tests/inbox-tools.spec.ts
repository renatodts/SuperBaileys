import { type Browser, expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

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
    data: { companyId: s.companyId, shortcut, text },
  });
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  return () => page.request.delete(`/api/quick-replies/${id}`, { headers: CSRF });
}

test('an admin creates, edits and deletes a quick reply in Settings (5)', async ({
  page,
}, info) => {
  await login(page);
  await page.goto('/settings/service?tab=quick-replies');
  const area = page.getByRole('main');
  const picker = area.getByRole('combobox', { name: 'Empresa' });
  await picker.selectOption(s.companyId);
  const shortcut = `horario-${info.project.name}-${info.retry}`;
  await area.getByRole('button', { name: 'Nova resposta' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova resposta rápida' });
  await dialog.getByLabel('Atalho').fill('com espaço');
  await dialog.getByLabel('Texto').fill('Abrimos às 8h.');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog.getByRole('alert')).toContainText('sem espaços');
  await dialog.getByLabel('Atalho').fill(shortcut);
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog).toBeHidden();
  const row = area.getByRole('row', { name: new RegExp(`/${shortcut}`) });
  await expect(row).toContainText('Abrimos às 8h.');

  await row.getByRole('button', { name: `Editar /${shortcut}` }).click();
  const edit = page.getByRole('dialog', { name: `Editar /${shortcut}` });
  await edit.getByLabel('Texto').fill('Abrimos às 9h.');
  await edit.getByRole('button', { name: 'Salvar' }).click();
  await expect(row).toContainText('Abrimos às 9h.');

  await row.getByRole('button', { name: `Editar /${shortcut}` }).click();
  await edit.getByRole('button', { name: 'Excluir' }).click();
  await page.getByRole('dialog', { name: 'Excluir', exact: true }).locator('button.danger').click();
  await expect(row).toHaveCount(0);
});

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

test('signing messages shows how the customer reads them (10, 14)', async ({ page }) => {
  await login(page);
  await page.goto('/settings/profile?tab=signature');
  const on = page.getByRole('switch', { name: 'Assinar minhas mensagens' });
  await expect(on).not.toBeChecked();
  await on.click();
  await expect(on).toBeChecked();
  const preview = page.getByRole('figure', { name: 'Como o cliente lê' });
  await expect(preview).toContainText('Ana:');
  await page.getByLabel('Como assinar').fill('Ana da Loja');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status')).toContainText('Assinatura salva.');
  await expect(preview).toContainText('Ana da Loja:');
  await page.request.patch('/api/me/preferences', {
    headers: CSRF,
    data: { signMessages: false, signature: null },
  });
});

async function other(browser: Browser, page: Page) {
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  return { page: await context.newPage(), close: () => context.close() };
}

test('a colleague in the same conversation is named, and gone when they leave (15)', async ({
  page,
  browser,
}) => {
  await openChat(page);
  const seen = page.locator('.chat .viewers');
  await expect(seen).toBeHidden();
  const mara = await other(browser, page);
  await openChat(mara.page, E2E_MASTER_EMAIL);
  await expect(seen).toHaveText('Mara está vendo');
  await expect(mara.page.locator('.chat .viewers')).toHaveText('Ana está vendo');
  await mara.page.goto('/contacts');
  await expect(seen).toBeHidden();
  await mara.close();
});

test('shows the customer typing in the open conversation only (19)', async ({ page }) => {
  const event = (conversationId: string, typing: string) =>
    `event: change\ndata: ${JSON.stringify({ kind: 'typing', companyId: s.companyId, conversationId, typing })}\n\n`;
  await page.route('**/api/events', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: event(s.secondConversationId, 'composing') + event(s.conversationId, 'recording'),
    }),
  );
  await openChat(page);
  await expect(page.locator('.chat .sub')).toContainText('digitando…');
  await expect(page.locator('.chat .sub')).not.toContainText('gravando');
});

test('the typing switch of a number (20)', async ({ page }, info) => {
  await login(page);
  const label = `Digitando ${info.project.name} ${info.retry}`;
  const res = await page.request.post('/api/numbers', {
    headers: CSRF,
    data: { companyId: s.otherCompanyId, label },
  });
  expect(res.status()).toBe(201);
  await page.goto('/numbers');
  const card = page.getByRole('region', { name: label });
  const on = card.getByRole('switch', { name: 'Mostrar quando o cliente está digitando' });
  await expect(on).not.toBeChecked();
  await on.click();
  await expect(on).toBeChecked();
  await page.reload();
  await expect(on).toBeChecked();
});
