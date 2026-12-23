import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded, toastSaying } from '../fixtures.js';

// 113-read-in-profile: what a person chose for all their conversations is in My profile, and only there.

const headers = { 'x-sb-csrf': '1' };
const s = seeded();
const READ = 'Marcar mensagens como lidas no WhatsApp';
const AFTER = 'Bot depois que eu resolver uma conversa';

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(500);
    await page.screenshot({
      path: `${dir}/profile-${name}-${colorScheme}-${page.viewportSize()?.width}.png`,
    });
  }
}

test('read receipts and the bot after resolving are chosen in the profile @phone', async ({
  page,
}, info) => {
  await page.request.post('/api/auth/login', {
    headers,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  const pref = async () => (await (await page.request.get('/api/me')).json()).preferences;
  const before = await pref();
  const conversation = `/api/conversations/${s.secondConversationId}`;
  try {
    // an inbox left open in another tab, on a number with a bot
    const inbox = await page.context().newPage();
    await inbox.route(`**${conversation}`, async (route) => {
      const res = await route.fetch();
      const bot = { available: true, off: false, contactDisabled: false };
      await route.fulfill({ response: res, json: { ...(await res.json()), bot } });
    });
    await page.request.post(`${conversation}/take`, { headers, data: {} });
    await inbox.goto(`/?c=${s.secondConversationId}`);
    const chat = inbox.getByRole('region', { name: 'Conversa' });
    await expect(chat.getByRole('button', { name: 'Resolver' })).toBeVisible();
    await chat.getByRole('button', { name: 'Mais opções' }).click();
    await expect(inbox.getByRole('menuitem', { name: 'Devolver à fila' })).toBeVisible();
    await expect(inbox.getByRole('menuitemcheckbox')).toHaveCount(0);
    await shot(inbox, 'menu');
    await inbox.keyboard.press('Escape');

    await page.goto('/settings/profile');
    await page.locator('.tabs').getByRole('button', { name: 'Conversas' }).click();
    const read = page.getByRole('switch', { name: READ });
    await expect(read).toBeChecked({ checked: before.markReadOnWhatsApp });
    await shot(page, 'conversations');
    // a refused save puts it back
    await page.route('**/api/me/preferences', (route) => route.fulfill({ status: 500, json: {} }));
    await read.click();
    await expect(toastSaying(page, 'Algo deu errado. Tente de novo.')).toBeVisible();
    await expect(read).toBeChecked({ checked: before.markReadOnWhatsApp });
    await shot(page, 'error');
    await page.unroute('**/api/me/preferences');
    await read.click();
    await expect(toastSaying(page, 'Salvo.')).toBeVisible();
    await shot(page, 'saved');
    expect((await pref()).markReadOnWhatsApp).toBe(!before.markReadOnWhatsApp);
    await page.getByLabel(AFTER).selectOption('on');
    await expect.poll(async () => (await pref()).botOnResolve).toBe('on');
    await page.getByLabel(AFTER).selectOption('ask');
    await expect.poll(async () => (await pref()).botOnResolve).toBe('ask');
    await page.reload();
    await expect(read).toBeChecked({ checked: !before.markReadOnWhatsApp });

    // the open inbox follows the choice when the person comes back to it
    const back = async () => {
      const got = inbox.waitForResponse((r) => new URL(r.url()).pathname === '/api/me');
      await inbox.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await (await got).finished();
    };
    await back();
    await chat.getByRole('button', { name: 'Resolver' }).click();
    await expect(inbox.getByRole('dialog', { name: 'Resolver conversa' })).toBeVisible();
    await shot(inbox, 'resolve');
    await inbox.keyboard.press('Escape');

    // on a computer the menu had only this: it goes away, and the focus stays in the header
    await chat.getByRole('button', { name: 'Mais opções' }).click();
    await inbox.keyboard.press('End');
    await inbox.keyboard.press('Enter');
    await expect(chat.getByRole('button', { name: 'Assumir' })).toBeVisible();
    if (info.project.name === 'desktop') {
      await expect(chat.getByRole('button', { name: 'Mais opções' })).toHaveCount(0);
      await expect.poll(() => inbox.evaluate(() => document.activeElement?.tagName)).toBe('BUTTON');
    }
    await shot(inbox, 'no-menu');
  } finally {
    await page.request.post(`${conversation}/release`, { headers, data: {} });
    await page.request.patch('/api/me/preferences', {
      headers,
      data: {
        markReadOnWhatsApp: before.markReadOnWhatsApp,
        botOnResolve: before.botOnResolve,
      },
    });
  }
});
