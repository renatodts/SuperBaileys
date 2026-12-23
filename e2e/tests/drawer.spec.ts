import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 37-mobile-drawer: on the phone the bottom bar is gone and a drawer holds the navigation.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.describe('phone', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 820, 'phone layout only');

  test('the menu button opens the drawer with every item; Esc, backdrop and items close it (criteria 1-5, 17, 19, 21) @phone', async ({
    page,
  }) => {
    await login(page);
    await page.goto('/contacts');
    const menu = page.getByRole('button', { name: 'Abrir menu' });
    await expect(menu).toBeVisible();
    // no bottom bar: the top bar's own navigation is hidden
    await expect(page.locator('header.topbar > nav')).toBeHidden();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');

    await menu.click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    const links = drawer.getByRole('link');
    await expect(links).toHaveText([
      'Conversas',
      'Contatos',
      'Vendas',
      'Números do WhatsApp',
      'Bots',
      'Configurações',
    ]);
    await expect(drawer.getByRole('link', { name: 'Contatos' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // focus on the drawer itself, not a field (criterion 5)
    await expect(drawer).toBeFocused();
    // the agency name heads the drawer (criterion 21)
    await expect(drawer.locator('.menu-head strong')).not.toBeEmpty();
    // touch targets and full labels (criterion 19)
    for (const box of await links.all()) {
      const size = await box.evaluate((el) => ({
        h: el.getBoundingClientRect().height,
        cut: el.scrollWidth > el.clientWidth,
      }));
      expect(size.h).toBeGreaterThanOrEqual(44);
      expect(size.cut).toBe(false);
    }
    const close = drawer.getByRole('button', { name: 'Fechar menu' });
    expect((await close.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    // the page behind does not scroll (criterion 17)
    const before = await page.evaluate(() => [
      window.scrollY,
      document.querySelector('.page')?.scrollTop ?? 0,
    ]);
    await page.mouse.move(370, 600);
    await page.mouse.wheel(0, 600);
    await sleep(200);
    expect(
      await page.evaluate(() => [window.scrollY, document.querySelector('.page')?.scrollTop ?? 0]),
    ).toEqual(before);

    // Esc closes, focus back on the menu button (criterion 4)
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    // the backdrop closes
    await menu.click();
    await expect(drawer).toBeVisible();
    await page.mouse.click(375, 500);
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    // "Close menu" closes
    await menu.click();
    await drawer.getByRole('button', { name: 'Fechar menu' }).click();
    await expect(drawer).toBeHidden();

    // the current page's item only closes (criterion 3)
    await menu.click();
    await drawer.getByRole('link', { name: 'Contatos' }).click();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/contacts$/);

    // another item opens its page
    await menu.click();
    await drawer.getByRole('link', { name: 'Vendas' }).click();
    await expect(page).toHaveURL(/\/sales$/);
    await expect(page.getByRole('button', { name: 'Abrir menu' })).toBeVisible();
  });
});
