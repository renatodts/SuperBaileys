import { expect, type Page, test } from '@playwright/test';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 34-ai-extra-tools in the browser, at 1280x800 and 390x844: an AI agent's signed note (5), the
// contact switch (8, 8a) and the company switch on Bots › AI agents (9).

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

/** The Contact tab, which a wide screen keeps open from one visit to the next (88-chat-sales-panel 7). */
async function openContact(page: Page) {
  const panel = page.getByRole('complementary', { name: 'Contato' });
  await expect(page.locator('.chat > header')).toBeVisible();
  if (!(await panel.isVisible())) await chatAction(page, 'Contato');
  await expect(panel).toBeVisible();
}

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test.describe.configure({ mode: 'serial' });

test('an AI note is signed with the agent and the flow (5)', async ({ page }) => {
  await login(page);
  await page.goto(`/?c=${s.secondConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await expect(chat).toBeVisible();
  const note = chat.locator('.bubble.note.ai');
  await expect(note).toContainText('Nota interna · Vendas IA · fluxo Atendimento');
  await expect(note).toContainText('Cliente quer trocar o aroma do pedido.');
});

test('the contact and company switches (8, 8a, 9)', async ({ page }) => {
  await login(page);
  await page.goto(`/?c=${s.secondConversationId}`);
  await chatAction(page, 'Contato');
  const panel = page.getByRole('complementary', { name: 'Contato' });
  const contactSwitch = panel.getByRole('switch', { name: 'IA não altera este contato' });
  await expect(contactSwitch).not.toBeChecked();
  await contactSwitch.click();
  await expect(contactSwitch).toBeChecked();

  // the company switch turns it off for everyone; the contact's own choice is kept
  await page.goto('/bots/ai');
  const companySwitch = page.getByRole('switch', { name: 'Preenchimento automático pela IA' });
  if ((await page.getByLabel('Empresa').count()) > 0) {
    await page.getByLabel('Empresa').selectOption({ label: 'Romantize' });
  }
  await expect(companySwitch).toBeChecked();
  await companySwitch.click();
  await expect(page.getByRole('status').filter({ hasText: 'Salvo.' })).toBeVisible();
  await expect(companySwitch).not.toBeChecked();

  await page.goto(`/?c=${s.secondConversationId}`);
  await openContact(page);
  const again = page
    .getByRole('complementary', { name: 'Contato' })
    .getByRole('switch', { name: 'IA não altera este contato' });
  await expect(again).toBeDisabled();
  await expect(
    page.getByText('Desligado para toda a empresa em Bots › Agentes de IA.'),
  ).toBeVisible();

  // restore for the other project (desktop and phone share the seed)
  await page.goto('/bots/ai');
  if ((await page.getByLabel('Empresa').count()) > 0) {
    await page.getByLabel('Empresa').selectOption({ label: 'Romantize' });
  }
  await companySwitch.click();
  await expect(page.getByRole('status').filter({ hasText: 'Salvo.' })).toBeVisible();
  await page.goto(`/?c=${s.secondConversationId}`);
  await openContact(page);
  const last = page
    .getByRole('complementary', { name: 'Contato' })
    .getByRole('switch', { name: 'IA não altera este contato' });
  await expect(last).toBeChecked();
  await last.click();
  await expect(last).not.toBeChecked();
});
