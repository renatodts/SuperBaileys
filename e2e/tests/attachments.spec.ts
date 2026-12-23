import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 59-inbox-media-v2 in the browser: several files, paste, drop, a failure in the middle and a
// batch that goes on in another conversation. Uploads are answered here, so nothing is stored.

const s = seeded();
const chat = (page: Page) => page.getByRole('region', { name: 'Conversa', exact: true });
const box = (page: Page) => page.locator('.composer').getByRole('textbox', { name: 'Mensagem' });
const list = (page: Page) => page.getByRole('list', { name: 'Arquivos para enviar' });
const input = (page: Page) => page.locator('.composer input[type="file"]');
const send = (page: Page) => page.locator('.composer button.primary');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const png = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });
const mp4 = (name: string) => ({ name, mimeType: 'video/mp4', buffer: Buffer.from('mp4') });
const pdf = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('pdf') });

async function openChat(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
  await page.goto(`/?c=${s.conversationId}`);
  await expect(box(page)).toBeVisible();
}

/** Answers each upload in turn with the given status and body; the rest are accepted. */
async function answerUploads(page: Page, answers: { status: number; error?: string }[] = []) {
  const sent: URLSearchParams[] = [];
  let release: (() => void) | null = null;
  let held = false;
  await page.route(
    (url) => /^\/api\/conversations\/[^/]+\/media$/.test(url.pathname),
    async (route) => {
      sent.push(new URL(route.request().url()).searchParams);
      const a = answers[sent.length - 1];
      if (held) await new Promise<void>((r) => (release = r));
      await route.fulfill({
        status: a?.status ?? 202,
        contentType: 'application/json',
        body: JSON.stringify(a?.error ? { error: a.error } : {}),
      });
    },
  );
  return {
    sent,
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      release?.();
    },
  };
}

test('lists files, chooses how each goes and sends them in order (12, 13) @phone', async ({
  page,
}) => {
  await openChat(page);
  const api = await answerUploads(page);
  await input(page).setInputFiles([png('foto.png'), mp4('video.mp4')]);
  await input(page).setInputFiles([pdf('contrato.pdf'), png('logo.png')]);
  await expect(list(page).getByRole('listitem')).toHaveCount(4);
  await expect(list(page).locator('img')).toHaveCount(2);
  await expect(page.getByLabel('Enviar foto.png como')).toHaveValue('image');
  await expect(page.getByLabel('Enviar video.mp4 como')).toHaveValue('video');
  await expect(page.getByLabel('Enviar contrato.pdf como')).toHaveCount(0);
  await page.getByLabel('Enviar foto.png como').selectOption('sticker');
  await page.getByRole('button', { name: 'Remover logo.png' }).click();
  await box(page).fill('legenda');
  await send(page).click();
  await expect(list(page)).toHaveCount(0);
  expect(api.sent.map((q) => [q.get('kind'), q.get('caption')])).toEqual([
    ['sticker', null],
    ['video', 'legenda'],
    ['document', null],
  ]);
  expect(new Set(api.sent.map((q) => q.get('clientMessageId'))).size).toBe(3);
  await expect(box(page)).toHaveValue('');
});

test('while sending, the box takes the next draft and nothing else is sent (16)', async ({
  page,
}) => {
  await openChat(page);
  const api = await answerUploads(page);
  api.hold();
  await input(page).setInputFiles([png('a.png'), png('b.png')]);
  await box(page).fill('legenda');
  await box(page).press('Enter');
  await expect(page.locator('.composer [role="status"]')).toContainText('Enviando 1 de 2');
  await expect(box(page)).toBeFocused();
  await expect(page.getByRole('button', { name: 'Remover b.png' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Anexar arquivo' })).toBeDisabled();
  await page.keyboard.type('proxima');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  expect(api.sent).toHaveLength(1);
  api.release();
  await expect(list(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue('proxima');
  expect(api.sent).toHaveLength(2);
});

test('a file whose answer was lost is frozen and goes again as it was (15)', async ({ page }) => {
  await openChat(page);
  const api = await answerUploads(page, [{ status: 502 }]);
  await input(page).setInputFiles([png('a.png'), pdf('b.pdf')]);
  await box(page).fill('legenda');
  await send(page).click();
  await expect(list(page)).toContainText('Legenda: legenda');
  await expect(page.getByLabel('Enviar a.png como')).toHaveCount(0);
  await expect(box(page)).toHaveValue('');
  await send(page).click();
  await expect(list(page)).toHaveCount(0);
  expect(api.sent).toHaveLength(3);
  expect(api.sent[1]?.toString()).toBe(api.sent[0]?.toString());
});

test('a text that failed goes again as itself beside a photo, and a frozen file gives its caption back (13, 15)', async ({
  page,
}) => {
  await openChat(page);
  const api = await answerUploads(page, [{ status: 202 }, { status: 502 }]);
  const texts: string[] = [];
  await page.route(`**/api/conversations/${s.conversationId}/messages`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    texts.push((route.request().postDataJSON() as { clientMessageId: string }).clientMessageId);
    return route.fulfill({ status: texts.length === 1 ? 502 : 200, body: '{}' });
  });
  await box(page).fill('oi');
  await send(page).click();
  await expect(page.locator('.composer [role="alert"]')).toBeVisible();
  await input(page).setInputFiles([png('a.png')]);
  await send(page).click();
  await expect.poll(() => texts.length).toBe(2);
  expect(texts[1]).toBe(texts[0]);
  expect(api.sent[0]?.get('caption')).toBeNull();
  await expect(list(page)).toHaveCount(0);

  await input(page).setInputFiles([png('b.png')]);
  await box(page).fill('legenda');
  await send(page).click();
  await expect(list(page)).toContainText('Legenda: legenda');
  await box(page).fill('depois');
  await page.getByRole('button', { name: 'Remover b.png' }).click();
  await expect(box(page)).toHaveValue('legenda\ndepois');
});

test('a batch goes on in another conversation and its failure is said there (21)', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'phone', 'the list is beside the conversation on a desktop');
  await openChat(page);
  const api = await answerUploads(page, [{ status: 202 }, { status: 409, error: 'not_owner' }]);
  api.hold();
  await input(page).setInputFiles([png('a.png'), png('b.png')]);
  await box(page).fill('legenda');
  await send(page).click();
  await expect(page.locator('.composer [role="status"]')).toContainText('Enviando 1 de 2');
  await page.locator('.thread-row', { hasText: 'Bia Cliente' }).click();
  await expect(chat(page).locator('header')).toContainText('Bia Cliente');
  await expect(list(page)).toHaveCount(0);
  api.release();
  const notice = page.locator('.banner[role="alert"]');
  await expect(notice).toContainText('Renato Cliente');
  expect(api.sent).toHaveLength(2);
  await notice.getByRole('button', { name: 'Abrir conversa' }).click();
  await expect(chat(page).locator('header')).toContainText('Renato Cliente');
  await expect(notice).toHaveCount(0);
  await expect(list(page).getByRole('listitem')).toHaveCount(1);
  await expect(page.locator('.composer [role="alert"]')).toBeVisible();
});
