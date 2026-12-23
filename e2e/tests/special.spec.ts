import { expect, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 62-special-messages in the browser (criteria 2-7, 15): what a menu, a code, a list, a contact
// card, a poll and a message hidden from linked devices look like. Runs at 1280x800 and 390x844.

const s = seeded();

test('an attendant sends a poll; a refused one keeps what was typed (criteria 12, 13)', async ({
  page,
}, info) => {
  await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  await page.goto(`/?c=${s.specialConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await chat.getByRole('button', { name: 'Enquete' }).click();
  const dialog = page.getByRole('dialog', { name: 'Enquete' });
  const question = `Qual sabor ${info.project.name} ${info.retry}?`;
  await dialog.getByLabel('Pergunta').fill(question);
  await dialog.getByLabel('Pergunta').press('Enter');
  await page.keyboard.type('Uva, sem semente');
  const send = dialog.getByRole('button', { name: 'Enviar enquete' });
  await send.click();
  await expect(dialog.getByRole('alert')).toContainText('pelo menos 2 respostas');
  // Enter only walks the fields: a doubled one sends nothing
  await dialog.getByLabel('Resposta 1', { exact: true }).press('Enter');
  const long = 'm'.repeat(100);
  await page.keyboard.type(long);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(dialog.getByLabel('Resposta 3', { exact: true })).toBeFocused();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByLabel('Permitir várias respostas').click();
  // the api refuses once: everything typed stays, and the same id goes again
  const ids: string[] = [];
  await page.route('**/api/conversations/*/messages', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    ids.push(route.request().postDataJSON().clientMessageId);
    if (ids.length === 1) return route.fulfill({ status: 500, json: { error: 'internal' } });
    return route.fallback();
  });
  await send.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByLabel('Pergunta')).toHaveValue(question);
  await send.click();
  await expect(dialog).toBeHidden();
  const bubble = chat.locator('.bubble').filter({ hasText: question });
  await expect(bubble).toContainText('várias respostas');
  await expect(bubble.getByRole('listitem')).toHaveText([/Uva, sem semente/, /mmm/]);
  expect(ids[1]).toBe(ids[0]);
  await expect(chat.locator('.composer textarea')).toBeFocused();
});
