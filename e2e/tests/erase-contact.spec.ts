import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 93-privacy criteria 1 and 2 in the browser: the dialog says what goes, waits for the word, and the
// contact is gone. The rules are covered in `packages/db/test/erasure.test.ts`.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function post(page: Page, url: string, data: object) {
  const res = await page.request.post(`/api${url}`, { headers: CSRF, data });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

test('an admin erases a person who has a deal', async ({ page }, info) => {
  const phone = info.project.name.includes('phone') ? '5548977770002' : '5548977770001';
  await login(page);
  const name = `Apagada ${info.project.name}`;
  const id = await post(page, '/contacts', { workspaceId: s.workspaceId, name, phone });

  // nothing but the contact: it is deleted as before, and there is one button only
  await page.goto(`/contacts/${id}`);
  const more = page.getByRole('button', { name: `Mais opções de ${name}` });
  await more.click();
  await expect(page.getByRole('menuitem')).toHaveText([
    'Mesclar com outro contato',
    'Baixar dados',
    'Excluir contato',
  ]);

  await post(page, '/deals', { contactId: id, title: 'Pedido que sai' });
  await page.reload();
  await more.click();
  await expect(page.getByRole('menuitem')).toHaveText([
    'Mesclar com outro contato',
    'Baixar dados',
    'Apagar dados',
  ]);
  const open = page.getByRole('menuitem', { name: 'Apagar dados' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: `Apagar dados de ${name}` });
  await expect(dialog.getByRole('listitem')).toHaveText(['O contato e seus campos', '1 negócio']);
  const erase = dialog.getByRole('button', { name: 'Apagar dados' });
  await expect(erase).toBeDisabled();
  await page.screenshot({ path: info.outputPath('erase.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();

  await more.click();
  await open.click();
  await dialog.getByRole('textbox').fill('apagar');
  await erase.click();
  await page.waitForURL('**/contacts');
  expect((await page.request.get(`/api/contacts/${id}`)).status()).toBe(404);
});
