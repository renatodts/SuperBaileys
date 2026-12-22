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
    // Enter while the first send's request runs starts nothing (31-enter-race criterion 3):
    // wait until the composer is free, the state a person sees as the enabled button
    await expect(page.locator('.composer button.primary')).toBeEnabled();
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

  test('on a slow network the box empties at Enter and keeps only what was typed after (31: 1, 3)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    const posts: string[] = [];
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      posts.push((route.request().postDataJSON() as { text: string }).text);
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await box(page).click();
    await page.keyboard.type('lenta-um');
    await page.keyboard.press('Enter');
    await page.keyboard.type('lenta-dois');
    // the sent text left the box at the press, while the request still waits
    await expect(box(page)).toHaveValue('lenta-dois');
    // Enter while that request runs posts nothing (17 criterion 2)
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue('lenta-dois');
    await expect(page.locator('.composer button.primary')).toBeEnabled();
    await expect(page.locator('.timeline')).toContainText('lenta-um');
    await expect(box(page)).toHaveValue('lenta-dois');
    await expect(box(page)).toBeFocused();
    expect(posts).toEqual(['lenta-um']);
    await page.keyboard.press('Enter');
    await expect(page.locator('.timeline')).toContainText('lenta-dois');
    await expect(box(page)).toHaveValue('');
    expect(posts).toEqual(['lenta-um', 'lenta-dois']);
  });

  test('the next Enter is accepted once the api answered, before the timeline refresh (31: 3)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    let posts = 0;
    let slowReads = false;
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (route.request().method() === 'POST') {
        posts += 1;
        slowReads = true;
        return route.continue();
      }
      if (slowReads) await new Promise((r) => setTimeout(r, 1500));
      return route.continue();
    });
    await box(page).click();
    await page.keyboard.type('refresh-um');
    const answered = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/messages'),
    );
    await page.keyboard.press('Enter');
    await page.keyboard.type('refresh-dois');
    await answered;
    await expect(page.locator('.composer button.primary')).toBeEnabled({ timeout: 1000 });
    await page.keyboard.press('Enter');
    await expect.poll(() => posts, { timeout: 1000 }).toBe(2);
    await expect(box(page)).toHaveValue('');
    await expect(page.locator('.timeline')).toContainText('refresh-dois');
  });

  test('Alt+↓ does not leave a conversation while its send runs (31: 4)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    const header = page.locator('.chat > header h2');
    await expect(header).toContainText('Renato Cliente');
    await box(page).click();
    await page.keyboard.type('fica-aqui');
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue('');
    await page.keyboard.press('Alt+ArrowDown');
    await page.waitForTimeout(200);
    await expect(header).toContainText('Renato Cliente');
    await expect(page.locator('.composer button.primary')).toBeEnabled();
    await expect(page.locator('.timeline')).toContainText('fica-aqui');
    await page.keyboard.press('Alt+ArrowDown');
    await expect(header).toContainText('Bia Cliente');
  });

  test('a caption leaves the box at Enter and Enter during the upload sends nothing (31: 1)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    let uploads = 0;
    // the caption travels in the query string (uploadFile)
    const media = `/api/conversations/${s.conversationId}/media`;
    await page.route(
      (url) => url.pathname === media,
      async (route) => {
        uploads += 1;
        await new Promise((r) => setTimeout(r, 800));
        await route.continue();
      },
    );
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: 'nota.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('arquivo de teste'),
    });
    await box(page).click();
    await page.keyboard.type('legenda-lenta');
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue('');
    await page.keyboard.press('Enter');
    await expect(page.locator('.composer button.primary')).toBeEnabled();
    await expect(page.locator('.timeline')).toContainText('legenda-lenta');
    await expect(box(page)).toHaveValue('');
    expect(uploads).toBe(1);
  });

  test('Enter during the refresh after an upload does not upload the file again (31 review 1)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    let uploads = 0;
    let slowReads = false;
    const media = `/api/conversations/${s.conversationId}/media`;
    await page.route(
      (url) => url.pathname === media,
      async (route) => {
        uploads += 1;
        await route.continue();
        slowReads = true;
      },
    );
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (slowReads && route.request().method() === 'GET') {
        await new Promise((r) => setTimeout(r, 2500));
      }
      return route.continue();
    });
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: 'dup.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('dup'),
    });
    await box(page).click();
    await page.keyboard.type('dup-legenda');
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === media);
    await page.keyboard.press('Enter');
    await answered;
    await page.waitForTimeout(150);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(page.locator('.composer')).not.toContainText('dup.txt');
    expect(uploads).toBe(1);
  });

  test('keys typed while an audio file uploads stay in the box (31 review 2)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    const posts: string[] = [];
    const media = `/api/conversations/${s.conversationId}/media`;
    // stubbed upload: nothing is stored, the page sees it accepted after 800 ms
    await page.route(
      (url) => url.pathname === media,
      async (route) => {
        await new Promise((r) => setTimeout(r, 800));
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      },
    );
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (route.request().method() === 'POST') {
        posts.push((route.request().postDataJSON() as { text: string }).text);
      }
      return route.continue();
    });
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: 'a.mp3',
      mimeType: 'audio/mpeg',
      buffer: Buffer.from('ID3'),
    });
    await box(page).click();
    await page.keyboard.type('audio-texto');
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveValue('');
    await page.keyboard.type('-depois');
    await expect.poll(() => posts, { timeout: 5000 }).toEqual(['audio-texto']);
    await expect(page.locator('.composer button.primary')).toBeEnabled();
    await expect(box(page)).toHaveValue('-depois');
    await box(page).fill('');
  });

  test('an upload after a failed text carries its own id; the text retry keeps its id (32: 5)', async ({
    page,
  }, info) => {
    test.skip(info.project.name === 'phone', 'keyboard flow is a desktop one');
    await openChat(page);
    const textIds: string[] = [];
    const uploadIds: string[] = [];
    const media = `/api/conversations/${s.conversationId}/media`;
    await page.route(
      (url) => url.pathname === media,
      async (route) => {
        uploadIds.push(new URL(route.request().url()).searchParams.get('clientMessageId') ?? '');
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      },
    );
    await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      textIds.push((route.request().postDataJSON() as { clientMessageId: string }).clientMessageId);
      // the first text fails with a 5xx before reaching the api; the retry goes through
      if (textIds.length === 1) return route.fulfill({ status: 503, body: '{}' });
      return route.continue();
    });
    await box(page).click();
    await page.keyboard.type('ids-texto');
    await page.keyboard.press('Enter');
    await expect(page.locator('.composer [role="alert"]')).toBeVisible();
    await expect(box(page)).toHaveValue('ids-texto');
    // an audio file goes first, then the failed text is retried after it
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: 'ids.mp3',
      mimeType: 'audio/mpeg',
      buffer: Buffer.from('ID3'),
    });
    await box(page).click();
    await page.keyboard.press('Enter');
    await expect.poll(() => textIds.length, { timeout: 5000 }).toBe(2);
    expect(uploadIds).toHaveLength(1);
    expect(uploadIds[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(uploadIds[0]).not.toBe(textIds[0]);
    expect(textIds[1]).toBe(textIds[0]);
    await expect(page.locator('.timeline')).toContainText('ids-texto');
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
    // AD-078: the customer sees "typing…" while a message is written, never for blank text
    await expect(page.locator('.composer .own-typing')).toHaveText('O cliente vê "digitando…"');
    await box(page).fill('   ');
    await expect(page.locator('.composer .own-typing')).toHaveCount(0);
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
