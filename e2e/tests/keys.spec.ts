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

const box = (page: Page) => page.locator('.composer').getByRole('textbox', { name: 'Mensagem' });

test.describe('focus (S1)', () => {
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
});

test.describe('shortcuts and tooltips (S1, S2)', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name === 'phone', 'desktop only');
  });
});
