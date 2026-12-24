import { expect, type Page, test } from '@playwright/test';
import { E2E_MANAGER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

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

test('the theme picked under the name changes the page and stays (1-5, 7) @phone', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_MANAGER_EMAIL, password: E2E_PASSWORD },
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
  // the menu stays, with the choice marked (123-settings-order criterion 2)
  await expect(option('Escuro')).toBeChecked();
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
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Sair' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();

  // a tab that was open before the choice takes it when it is shown again
  const other = await page.context().newPage();
  await other.goto('/');
  await expect.poll(() => scheme(other)).toBe('dark');
  await account.click();

  // by keyboard, from My profile to the row, on the choice that holds, and back to Light, on a dark system
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.keyboard.press('ArrowDown');
  await expect(option('Escuro')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(option('Escuro')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect.poll(() => ink(page)).toBe(light);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Sair' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();
  await shot(page, 'light-on-dark-system');
  await other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => scheme(other)).toBe('light');
  await other.close();

  // back to the system's, which it follows live
  await account.click();
  await option('Sistema').click();
  await page.keyboard.press('Escape');
  await expect.poll(() => ink(page)).toBe(dark);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => ink(page)).toBe(light);

  await account.click();
  await expect(page.getByRole('menuitem', { name: 'Meu perfil' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/\/settings\/profile/);
  await account.click();
  await expect(page.getByRole('menuitem', { name: 'Meu perfil' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await option('Escuro').click();
  await shot(page, 'profile-dark');

  // signed out, the page of signing in keeps it
  await page.getByRole('menuitem', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => scheme(page)).toBe('dark');
  await shot(page, 'login-dark');
});
