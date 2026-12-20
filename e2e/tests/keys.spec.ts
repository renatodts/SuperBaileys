import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 17-chat-focus-keys in the browser: focus after Responder / Enviar (S1), shortcuts and tooltips
// (S1, S2). Desktop runs everything; the phone checks that opening does not pop the keyboard.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function openChat(page: Page, id = s.conversationId) {
  await login(page);
  await page.goto(`/?c=${id}`);
  await expect(page.getByRole('region', { name: 'Conversa' })).toBeVisible();
}

async function voiceNotes(page: Page): Promise<number> {
  const res = await page.request.get(`/api/conversations/${s.conversationId}/messages`);
  const body = (await res.json()) as { items: { direction: string; kind: string }[] };
  return body.items.filter((m) => m.direction === 'out' && m.kind === 'audio').length;
}

const box = (page: Page) => page.locator('.composer').getByRole('textbox', { name: 'Mensagem' });

test.describe('focus (S1)', () => {
  test('opening on a desktop focuses the box; on a phone it does not (4)', async ({
    page,
  }, info) => {
    await openChat(page);
    if (info.project.name === 'phone') {
      await page.waitForTimeout(500);
      await expect(box(page)).not.toBeFocused();
    } else {
      await expect(box(page)).toBeFocused();
    }
  });

  test('Enter sends and the cursor stays; typing right after is kept (2)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    await box(page).click();
    await page.keyboard.type('primeira mensagem');
    await page.keyboard.press('Enter');
    await page.keyboard.type('segunda');
    await expect(page.locator('.timeline')).toContainText('primeira mensagem');
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue('segunda');
    await page.keyboard.press('Enter');
    await expect(page.locator('.timeline')).toContainText('segunda');
    await expect(box(page)).toHaveValue('');
    await expect(box(page)).toBeFocused();
  });

  test('a retry after a failed send keeps what was typed after Enter (review finding 1)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    let failed = false;
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (route.request().method() !== 'POST' || failed) return route.continue();
      failed = true;
      await route.fetch(); // the server stores it, the page sees a 502
      await new Promise((r) => setTimeout(r, 800));
      await route.fulfill({ status: 502, body: '{}' });
    });
    await box(page).click();
    await page.keyboard.type('retry-ok');
    await page.keyboard.press('Enter');
    await page.keyboard.type(' retry-bom-dia');
    await expect(page.locator('.composer [role="alert"]')).toBeVisible();
    await expect(box(page)).toHaveValue('retry-ok retry-bom-dia');
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue('retry-bom-dia');
    await expect(box(page)).toBeFocused();
    // Enter while the retry still runs does not start a second send (criterion 2): wait for it
    await expect(page.locator('.composer button.primary')).toBeEnabled();
    await page.keyboard.press('Enter');
    await expect(page.locator('.timeline')).toContainText('retry-bom-dia');
    await expect(box(page)).toHaveValue('');
  });

  test('the button Enviar also returns the cursor to the box (2)', async ({ page }, info) => {
    test.skip(info.project.name === 'phone', 'desktop flow');
    await openChat(page);
    await box(page).fill('pelo botão');
    await page.locator('.composer button.primary').click();
    await expect(page.locator('.timeline')).toContainText('pelo botão');
    await expect(box(page)).toBeFocused();
  });

  test('Responder puts the cursor in the box; Esc cancels the reply (1, 9)', async ({ page }) => {
    await openChat(page);
    await box(page).fill('rascunho');
    await page.locator('.timeline').getByRole('button', { name: 'Responder' }).first().click();
    await expect(page.locator('.replying')).toContainText('Respondendo');
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue('rascunho');
    await page.keyboard.press('Escape');
    await expect(page.locator('.replying')).toHaveCount(0);
    await expect(box(page)).toBeFocused();
    await box(page).fill('');
  });
});

test.describe('shortcuts and tooltips (S1, S2)', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name === 'phone', 'desktop only');
  });

  test('Alt+R records, Enter on Enviar sends one voice note, focus returns (6, 7)', async ({
    page,
  }) => {
    await openChat(page);
    const before = await voiceNotes(page);
    await box(page).focus();
    await page.keyboard.press('Alt+KeyR');
    await expect(page.locator('.composer').getByRole('status')).toContainText('Gravando');
    await expect(box(page)).toHaveValue('');
    const primary = page.locator('.composer button.primary');
    await expect(primary).toBeFocused();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Enter');
    await expect(
      page.locator('.composer').getByRole('button', { name: 'Gravar áudio' }),
    ).toBeVisible();
    await expect.poll(() => voiceNotes(page), { timeout: 15_000 }).toBe(before + 1);
    await expect(box(page)).toBeFocused();
    await page.waitForTimeout(800);
    expect(await voiceNotes(page)).toBe(before + 1);
  });

  test('Esc cancels a recording and sends nothing (8)', async ({ page }) => {
    await openChat(page);
    const before = await voiceNotes(page);
    await box(page).focus();
    await page.keyboard.press('Alt+KeyR');
    await expect(page.locator('.composer').getByRole('status')).toContainText('Gravando');
    await page.keyboard.press('Escape');
    await expect(
      page.locator('.composer').getByRole('button', { name: 'Gravar áudio' }),
    ).toBeVisible();
    await expect(box(page)).toBeFocused();
    await page.waitForTimeout(800);
    expect(await voiceNotes(page)).toBe(before);
  });

  test('Alt+R with text typed does nothing (6)', async ({ page }) => {
    await openChat(page);
    await box(page).fill('texto');
    await page.keyboard.press('Alt+KeyR');
    await expect(page.locator('.composer').getByRole('status')).toHaveCount(0);
    await expect(box(page)).toHaveValue('texto');
    await box(page).fill('');
  });

  test('hovering the mic shows its keys; focus by keyboard too (10, 11)', async ({ page }) => {
    await openChat(page);
    const mic = page.locator('.composer').getByRole('button', { name: 'Gravar áudio' });
    await expect(mic).toHaveAttribute('aria-keyshortcuts', 'Alt+R');
    await mic.hover();
    const tip = page.getByRole('tooltip').filter({ hasText: 'Gravar áudio' });
    await expect(tip).toBeVisible();
    await expect(tip.locator('kbd')).toHaveText(['Alt', 'R']);
    await page.mouse.move(5, 5);
    await expect(tip).toBeHidden();
    const attach = page.locator('.composer').getByRole('button', { name: 'Anexar arquivo' });
    await attach.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const attachTip = page.getByRole('tooltip').filter({ hasText: 'Anexar arquivo' });
    await expect(attachTip).toBeVisible();
    await expect(attachTip.locator('kbd')).toHaveText(['Alt', 'A']);
    await page.keyboard.press('Escape');
    await expect(attachTip).toBeHidden();
  });

  test('"?" opens the list of shortcuts, Esc closes it (15)', async ({ page }) => {
    await openChat(page);
    await page.locator('.timeline').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Shift+Slash');
    const dialog = page.getByRole('dialog', { name: 'Atalhos de teclado' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Gravar áudio');
    await expect(dialog).toContainText('Próxima conversa');
    // shortcuts do nothing while a dialog is open (19)
    await page.keyboard.press('Alt+KeyR');
    await expect(page.locator('.composer').getByRole('status')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // the button opens it too; "?" in the box types
    await page.locator('.composer').getByRole('button', { name: 'Atalhos de teclado' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Fechar' }).click();
    await expect(dialog).toBeHidden();
    // focus goes back to the button that opened it (15)
    await expect(
      page.locator('.composer').getByRole('button', { name: 'Atalhos de teclado' }),
    ).toBeFocused();
    await box(page).focus();
    await page.keyboard.press('Shift+Slash');
    await expect(dialog).toBeHidden();
    await expect(box(page)).toHaveValue('?');
    await box(page).fill('');
  });

  test('Alt+↓ / Alt+↑ change conversation, never over a draft (13, 13a)', async ({ page }) => {
    await openChat(page);
    const header = page.locator('.chat > header h2');
    await expect(header).toContainText('Renato Cliente');
    await box(page).focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect(header).toContainText('Bia Cliente');
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('Alt+ArrowUp');
    await expect(header).toContainText('Renato Cliente');
    await box(page).fill('não perca isto');
    await page.keyboard.press('Alt+ArrowDown');
    await page.waitForTimeout(300);
    await expect(header).toContainText('Renato Cliente');
    await expect(box(page)).toHaveValue('não perca isto');
    await box(page).fill('');
  });

  test('a shortcut does nothing from another field (18)', async ({ page }) => {
    await openChat(page);
    // a header button is "another control" (criterion 18)
    await page
      .locator('.chat > header')
      .getByRole('button', { name: 'Contato', exact: true })
      .focus();
    await page.keyboard.press('Alt+KeyR');
    await expect(page.locator('.composer').getByRole('status')).toHaveCount(0);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page.locator('.chat > header h2')).toContainText('Renato Cliente');
  });
});
