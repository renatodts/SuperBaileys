import { expect, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 77-store-conversation-link: the address a store keeps for a contact, opened by somebody who is not
// signed in, by somebody who is, and for a contact without a conversation.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

test('the link of a contact signs in and opens the latest conversation (5, 6)', async ({
  page,
}) => {
  await page.goto('/c/00000000-0000-4000-8000-000000000000');
  await expect(page).toHaveURL(/\/login\?next=/);
  const login = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const id = s.historyConversationId;
  const conversation = await (await page.request.get(`/api/conversations/${id}`)).json();
  const contactId = conversation.contact.id as string;
  await page.context().clearCookies();

  await page.goto(`/c/${contactId}`);
  await page.getByLabel('E-mail').fill(E2E_EMAIL);
  await page.getByLabel('Senha').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/\?c=/);
  await expect(page.getByRole('region', { name: 'Conversa', exact: true })).toBeVisible();

  const res = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: {
      workspaceId: s.workspaceId,
      name: 'Sem conversa',
      phone: `+55 48 9${String(Date.now()).slice(-8)}`,
    },
  });
  expect(res.status()).toBe(201);
  const quiet = ((await res.json()) as { id: string }).id;
  await page.goto(`/c/${quiet}`);
  await expect(page).toHaveURL(new RegExp(`/contacts/${quiet}$`));

  await page.goto('/c/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText('Contato não encontrado')).toBeVisible();
});
