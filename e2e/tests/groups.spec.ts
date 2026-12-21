import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 24-wa-groups in the browser: the group in the list, its header and panel, the author of each
// message and a mention picked from the `@` list. Runs at 1280x800 and at 390x844.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test('the Groups view lists the group with its badge (criteria 5, 22)', async ({ page }) => {
  await login(page);
  await page.goto('/');
  const list = page.getByRole('region', { name: 'Conversas' });
  await list.getByRole('navigation', { name: 'Visão' }).getByText('Grupos').click();
  const row = list.getByText('Clientes VIP');
  await expect(row).toBeVisible();
  await expect(list.locator('.group-badge').first()).toBeVisible();
  await expect(list.getByText('Renato Cliente')).toHaveCount(0);
});

test('a group chat: author, participants and a picked mention (criteria 6, 16, 17, 19)', async ({
  page,
}) => {
  await login(page);
  await page.goto(`/?c=${s.groupConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await expect(chat).toBeVisible();
  await expect(chat.getByText('3 participantes')).toBeVisible();
  await expect(chat.locator('.bubble .sender').first()).toHaveText('Ana do grupo');
  await expect(chat.getByRole('button', { name: 'Ver contato' })).toHaveCount(0);

  await chat.getByRole('button', { name: 'Grupo', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Grupo' });
  await expect(panel.getByText('Beto Silva')).toBeVisible();
  await expect(panel.getByText('Avisos da loja')).toBeVisible();
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await expect(panel).toHaveCount(0);

  const box = chat.getByRole('textbox', { name: 'Mensagem' });
  await box.click();
  await box.pressSequentially('Oi @Be');
  const options = page.getByRole('listbox', { name: 'Mencionar' });
  await expect(options.getByRole('option')).toHaveCount(1);
  await expect(options.getByRole('option').first()).toContainText('Beto Silva');
  await box.press('Enter');
  await expect(box).toHaveValue('Oi @Beto Silva ');
  await box.pressSequentially('tudo certo?');

  // Capture what the composer sends and stop it there: a stored reply would make the seeded group
  // Ana's latest conversation and change the list order other specs rely on.
  let body: { text: string; mentions?: string[] } | null = null;
  await page.route(/\/api\/conversations\/[^/]+\/messages$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    body = route.request().postDataJSON();
    await route.abort();
  });
  await box.press('Enter');
  await expect.poll(() => body).not.toBeNull();
  expect(body).toMatchObject({
    text: 'Oi @222222222222222 tudo certo?',
    mentions: ['222222222222222@lid'],
  });
  // A stored message that mentions someone shows the name as a chip (criterion 16).
  await expect(chat.locator('.mention', { hasText: '@Beto Silva' })).toBeVisible();
});

test('the group bot is picked and saved in the group panel (25-group-bots criterion 27)', async ({
  page,
}, info) => {
  await login(page);
  const name = `Grupo e2e ${info.project.name}`;
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId: s.companyId, name },
  });
  expect(created.status()).toBe(201);
  await page.goto(`/?c=${s.groupConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await chat.getByRole('button', { name: 'Grupo', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Grupo' });
  const section = panel.getByRole('region', { name: 'Bot no grupo' });
  await expect(section.getByText('o fluxo não lê nem salva dados do CRM')).toBeVisible();
  await section.getByLabel('Fluxo').selectOption({ label: `${name} (desligado)` });
  await section.getByLabel('Palavras-chave (opcional)').fill('preço, horário');
  await section.getByLabel('Todos menos estes').check();
  await section.getByLabel('Beto Silva').check();
  await section.getByRole('button', { name: 'Salvar' }).click();
  await expect(section.getByRole('status')).toHaveText('Salvo.');
  const saved = await page.request.get(`/api/conversations/${s.groupConversationId}/group`);
  expect((await saved.json()).bot).toMatchObject({
    agentName: name,
    keywords: ['preço', 'horário'],
    participantMode: 'except',
  });
  await page.request.put(`/api/conversations/${s.groupConversationId}/group/bot`, {
    headers: CSRF,
    data: { agentId: null, keywords: [], participantMode: 'all', participants: [] },
  });
});
