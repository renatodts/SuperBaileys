import { type CDPSession, expect, type Page, test } from '@playwright/test';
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

/** A one-finger drag through Chromium's touch input, `gapMs` between moves. */
async function drag(
  cdp: CDPSession,
  from: { x: number; y: number },
  to: { x: number; y: number },
  {
    steps = 10,
    gapMs = 0,
    end = 'touchEnd',
  }: { steps?: number; gapMs?: number; end?: 'touchEnd' | 'touchCancel' } = {},
) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= steps; i++) {
    const p = {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [p] });
    if (gapMs) await sleep(gapMs);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: end, touchPoints: [] });
}

test.describe('phone', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'phone', 'phone layout only');
  });

  test('the menu button opens the drawer with every item; Esc, backdrop and items close it (criteria 1-5, 17, 19, 21)', async ({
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
      'Números',
      'Bots',
      'Equipe',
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

    // "Fechar menu" closes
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

  test('swipes open and close the drawer; short, vertical and cancelled drags do not (criteria 9-11, 13, 20)', async ({
    page,
  }) => {
    await login(page);
    await page.goto('/contacts');
    const cdp = await page.context().newCDPSession(page);
    const menu = page.getByRole('button', { name: 'Abrir menu' });
    await expect(menu).toBeVisible();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    const bar = await page.locator('header.topbar').boundingBox();
    if (!bar) throw new Error('no top bar');
    const y = bar.y + bar.height / 2;

    // a drag right on the top bar opens
    await drag(cdp, { x: 120, y }, { x: 340, y });
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveJSProperty('open', true);
    // a drag left on the drawer closes
    await drag(cdp, { x: 260, y: 400 }, { x: 20, y: 400 });
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    // a drag from the left edge opens (Chromium has no Back gesture)
    await drag(cdp, { x: 4, y: 500 }, { x: 300, y: 500 });
    await expect(drawer).toBeVisible();
    // a short slow drag left keeps it open
    await drag(cdp, { x: 250, y: 400 }, { x: 210, y: 400 }, { steps: 8, gapMs: 40 });
    await sleep(300);
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();

    // a short slow drag right does not open
    await drag(cdp, { x: 120, y }, { x: 180, y }, { steps: 8, gapMs: 40 });
    await sleep(300);
    await expect(drawer).toBeHidden();
    // a mostly vertical move does not open
    await drag(cdp, { x: 10, y: 400 }, { x: 40, y: 700 });
    await sleep(300);
    await expect(drawer).toBeHidden();
    // a cancelled drag settles closed, never half open (criterion 13)
    await drag(cdp, { x: 120, y }, { x: 330, y }, { end: 'touchCancel' });
    await sleep(300);
    await expect(drawer).toBeHidden();
    await expect(page.locator('#main-menu')).toHaveJSProperty('open', false);

    // a tap with no move on the avatar still opens the profile (criterion 20)
    const who = await page.locator('header.topbar a.who').boundingBox();
    if (!who) throw new Error('no avatar');
    await page.touchscreen.tap(who.x + who.width / 2, who.y + who.height / 2);
    await expect(page).toHaveURL(/\/profile$/);
  });
});

test('desktop keeps the side rail and has no menu button (criterion 6)', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop layout only');
  await login(page);
  await page.goto('/contacts');
  const rail = page.locator('header.topbar > nav');
  await expect(rail).toBeVisible();
  await expect(rail.getByRole('link', { name: 'Contatos' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('button', { name: 'Abrir menu' })).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden();
});
