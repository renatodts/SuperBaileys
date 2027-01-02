// The welcome, the tour and the first steps (95-ux-review criteria 13-16).

import { expect, type Page, test } from '@playwright/test';
import { E2E_FIRST_TIME_EMAIL, E2E_PASSWORD } from '../fixtures.js';

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;

test('a new person is welcomed once, takes the tour and sees the first steps (13-16) @phone', async ({
  page,
}) => {
  const signedIn = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_FIRST_TIME_EMAIL, password: E2E_PASSWORD },
  });
  expect(signedIn.ok()).toBe(true);
  await page.goto('/');
  const steps = page.locator('.first-steps');
  const welcome = page.getByRole('dialog', { name: /^Boas-vindas/ });
  await expect(welcome).toBeVisible();
  await expect(steps).toHaveCount(0);
  await welcome.getByRole('button', { name: 'Começar o tour' }).click();

  const tour = page.locator('dialog.tour');
  await expect(tour.getByRole('heading')).toHaveText('Toda conversa chega aqui');
  await expect(tour.getByRole('button', { name: 'Avançar' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tour.getByRole('heading')).toHaveText('Responda por aqui');
  await page.keyboard.press('ArrowLeft');
  await expect(tour.getByRole('heading')).toHaveText('Toda conversa chega aqui');
  // the menu is one step on the phone, each page of it is one on a wide screen
  const seen: string[] = [];
  const saved = page.waitForResponse((r) => r.url().endsWith('/me/preferences'));
  for (let i = 0; i < 12 && (await tour.count()) > 0; i++) {
    seen.push(await tour.getByRole('heading').innerText());
    await tour.getByRole('button', { name: /^(Avançar|Concluir)$/ }).click();
  }
  expect(seen.at(-1)).toBe('E este é você');
  expect(seen.includes('Seus números do WhatsApp')).toBe(!isPhone(page));
  expect(seen.includes('O resto fica no menu')).toBe(isPhone(page));
  expect((await saved).ok()).toBe(true);

  await page.reload();
  await expect(steps).toBeVisible();
  await expect(welcome).toHaveCount(0);
  if (isPhone(page)) await steps.locator('summary').click();
  await expect(steps.getByRole('link', { name: /Conectar um número/ })).toHaveAttribute(
    'href',
    '/numbers',
  );
  const hidden = page.waitForResponse((r) => r.url().endsWith('/me/preferences'));
  await steps.getByRole('button', { name: 'Esconder' }).click();
  await expect(steps).toHaveCount(0);
  expect((await hidden).ok()).toBe(true);

  // 135-powered-by: the invitation waited for the welcome; refused, it is gone for the account
  await expect(page.locator('.powered-by').first()).toHaveText('Feito com SuperBaileys');
  const invite = page.getByRole('complementary', { name: 'Dar estrela no GitHub' });
  await expect(invite).toBeVisible();
  const refused = page.waitForResponse((r) => r.url().endsWith('/me/preferences'));
  await invite.getByRole('button', { name: 'Dispensar' }).click();
  await expect(invite).toHaveCount(0);
  expect((await refused).ok()).toBe(true);

  // again, from the profile; Esc leaves it
  await page.goto('/settings/profile');
  await page.getByRole('link', { name: 'Fazer o tour de novo' }).click();
  await expect(tour).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tour).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Conversas' })).toBeVisible();
  await expect(tour).toHaveCount(0);
  await expect(steps).toHaveCount(0);
  await expect(invite).toHaveCount(0);
});
