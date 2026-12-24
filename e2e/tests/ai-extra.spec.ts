import { expect, type Page, test } from '@playwright/test';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, seeded, toastSaying } from '../fixtures.js';

// 34-ai-extra-tools in the browser, at 1280x800 and 390x844: an AI agent's signed note (5), the
// contact switch (8, 8a) and the workspace switch on Bots › AI agents (9).

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

/** The Contact tab, which a wide screen keeps open from one visit to the next (88-chat-sales-panel 7). */
async function openContact(page: Page) {
  const panel = page.getByRole('complementary', { name: 'Contato' });
  await expect(page.getByRole('region', { name: 'Conversa', exact: true })).toBeVisible();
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

test('the contact and workspace switches (8, 8a, 9)', async ({ page }) => {
  await login(page);
  await page.goto(`/?c=${s.secondConversationId}`);
  await chatAction(page, 'Contato');
  const panel = page.getByRole('complementary', { name: 'Contato' });
  const contactSwitch = panel.getByRole('switch', { name: 'IA pode alterar este contato' });
  await expect(contactSwitch).toBeChecked();
  await contactSwitch.click();
  await expect(contactSwitch).not.toBeChecked();

  // the workspace switch turns it off for everyone; the contact's own choice is kept
  await page.goto('/bots/ai');
  const workspaceSwitch = page.getByRole('switch', { name: 'Preenchimento automático pela IA' });
  if ((await page.getByLabel('Workspace').count()) > 0) {
    await page.getByLabel('Workspace').selectOption({ label: 'Riviera' });
  }
  await page.getByRole('button', { name: 'Configurações', exact: true }).click();
  await expect(workspaceSwitch).toBeChecked();
  await workspaceSwitch.click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  await expect(workspaceSwitch).not.toBeChecked();

  await page.goto(`/?c=${s.secondConversationId}`);
  await openContact(page);
  const again = page
    .getByRole('complementary', { name: 'Contato' })
    .getByRole('switch', { name: 'IA pode alterar este contato' });
  await expect(again).toBeDisabled();
  await expect(
    page.getByText('Desligado para todo o workspace em Bots › Agentes de IA › Configurações.'),
  ).toBeVisible();

  // restore for the other project (desktop and phone share the seed)
  await page.goto('/bots/ai');
  if ((await page.getByLabel('Workspace').count()) > 0) {
    await page.getByLabel('Workspace').selectOption({ label: 'Riviera' });
  }
  await page.getByRole('button', { name: 'Configurações', exact: true }).click();
  await workspaceSwitch.click();
  await expect(toastSaying(page, 'Salvo.')).toBeVisible();
  await page.goto(`/?c=${s.secondConversationId}`);
  await openContact(page);
  const last = page
    .getByRole('complementary', { name: 'Contato' })
    .getByRole('switch', { name: 'IA pode alterar este contato' });
  await expect(last).not.toBeChecked();
  await last.click();
  await expect(last).toBeChecked();
});
