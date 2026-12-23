import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 109-theme-choice: the menu under the person's name picks the theme of this device.

const scheme = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
const ink = (page: Page) => page.evaluate(() => getComputedStyle(document.body).color);
async function shot(page: Page, name: string) {
  if (process.env.E2E_SHOTS)
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/theme-${name}-${page.viewportSize()?.width}.png`,
    });
}

test('the theme picked under the name changes the page and stays (1-5) @phone', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_MASTER_EMAIL, password: E2E_PASSWORD },
  });
  await page.goto('/');
  const account = page.getByRole('button', { name: /^Conta de / });
  const option = (name: string) => page.getByRole('menuitemradio', { name });
  const light = await ink(page);

  await account.click();
  await expect(option('Sistema')).toBeChecked();
  await expect(page.getByRole('menuitem', { name: 'Sair' })).toBeInViewport();
  await shot(page, 'menu-light');
  await option('Escuro').click();
  await expect.poll(() => scheme(page)).toBe('dark');
  const dark = await ink(page);
  expect(dark).not.toBe(light);

  // the server writes it: there from the first paint, whatever the system says
  const html = await (await page.request.get('/')).text();
  expect(html).toMatch(/<html[^>]*data-theme="dark"/);
  await page.reload();
  expect(await ink(page)).toBe(dark);
  await account.click();
  await expect(option('Escuro')).toBeChecked();
  await shot(page, 'menu-dark');

  // by keyboard, from My profile past the system's to Light, on a dark system
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => ink(page)).toBe(light);
  await expect(account).toBeFocused();
  await shot(page, 'light-on-dark-system');

  // back to the system's, which it follows live
  await account.click();
  await option('Sistema').click();
  await expect.poll(() => ink(page)).toBe(dark);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => ink(page)).toBe(light);

  await account.click();
  await expect(page.getByRole('menuitem', { name: 'Meu perfil' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/\/settings\/profile/);
  await shot(page, 'profile');
});
