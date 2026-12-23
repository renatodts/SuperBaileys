import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD, seeded, toastSaying } from '../fixtures.js';

// 27-audio-transcription in the browser (criterion 27): a company admin turns transcription on in
// Bots › Transcription, and the audio bubbles show the transcript, a failure and "Transcribe". No
// worker runs here, so a requested transcript stays "Transcribing…". Runs at 1280x800 and at
// 390x844 against the same seed, so the second run finds the first run's setting and request.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

test('an admin turns transcription on and the audio bubbles show it (criteria 5, 16, 21-24, 27)', async ({
  page,
}, info) => {
  // a master adds a connection once (the agency's connections are what the tab offers)
  await login(page, E2E_MASTER_EMAIL);
  const name = `Transcrição ${info.project.name}`;
  const list = await page.request.get('/api/ai-connections');
  expect(list.status()).toBe(200);
  const known = (await list.json()) as { name: string }[];
  if (!known.some((c) => c.name === name)) {
    const res = await page.request.post('/api/ai-connections', {
      headers: CSRF,
      data: {
        name,
        preset: 'custom',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'e2e-transcription-key-0000',
      },
    });
    expect(res.status()).toBe(201);
  }
  await page.request.post('/api/auth/logout', { headers: CSRF });

  await login(page, E2E_EMAIL);
  await page.goto('/bots');
  const tabs = page.getByRole('navigation', { name: 'Bots' });
  await tabs.getByRole('link', { name: 'Integrações' }).click();
  await page
    .getByRole('navigation', { name: 'Integrações' })
    .getByRole('link', { name: 'Transcrição' })
    .click();
  await expect(page).toHaveURL(/\/bots\/transcription$/);
  await page.getByLabel('Workspace').selectOption({ label: 'Riviera' });
  const box = page.getByRole('region', { name: 'Transcrição de áudio' });
  await expect(box).toContainText('enviados ao provedor da conexão escolhida');
  await box.getByLabel('Conexão').selectOption({ label: name });
  await box.getByLabel('Modelo').fill('whisper-large-v3-turbo');
  await box.getByLabel('Transcrever áudios').check();
  await box.getByRole('button', { name: 'Salvar' }).click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  // the connection's audio budget, shown once a connection is saved
  await expect(box).toContainText('Usados este mês: 0 de 300 min');
  await noSideScroll(page);

  // the chat: a transcript, a failure with "Try again", and "Transcribe" on the third audio
  await page.goto(`/?c=${s.audioConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await expect(chat.getByText('entregam no sábado de manhã')).toBeVisible();
  // a transcript the clamp cuts shows "See more", whatever its length (review finding 1)
  const long = chat.locator('.transcript[data-status="done"]', { hasText: 'Lista:' });
  const hidden = () => long.locator('.text').evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(await hidden()).toBeGreaterThan(1);
  await long.getByRole('button', { name: 'Ver mais' }).click();
  await expect(long.getByRole('button', { name: 'Ver mais' })).toHaveCount(0);
  expect(await hidden()).toBeLessThanOrEqual(1);
  await expect(
    chat.locator('.transcript[data-status="done"]', { hasText: 'sábado' }).getByRole('button'),
  ).toHaveCount(0);
  const failed = chat.locator('.transcript[data-status="failed"]');
  await expect(failed).toContainText(
    'Não foi possível transcrever. Formato de áudio não suportado.',
  );
  await expect(failed.getByRole('button', { name: 'Tentar de novo' })).toBeVisible();
  const ask = chat.locator('.transcript[data-status="none"]').getByRole('button', {
    name: 'Transcrever',
  });
  const pending = chat.locator('.transcript[data-status="pending"]');
  await expect(ask.or(pending).first()).toBeVisible();
  if (await ask.count()) await ask.first().click();
  await expect(pending.first()).toHaveText('Transcrevendo…');
  // the request is kept by the server: a reload still shows it
  await page.reload();
  await expect(
    page
      .getByRole('region', { name: 'Conversa' })
      .locator('.transcript[data-status="pending"]')
      .first(),
  ).toBeVisible();
  await noSideScroll(page);
});
