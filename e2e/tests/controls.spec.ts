import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 48-screen-layout, review findings of part 1: a switch stays busy while its save runs, and a
// chip made on blur does not swallow the click on the form's button.

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test('"Criar campo" with an option still in the box creates the field in one click (7)', async ({
  page,
}, info) => {
  await login(page);
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'Campos' }).click();
  const section = page.getByRole('region', { name: 'Campos da empresa' });
  await section.getByRole('combobox', { name: 'Empresa' }).selectOption(seeded().otherCompanyId);
  const form = page.getByRole('form', { name: 'Novo campo' });
  const name = `Cidade ${info.project.name}`;
  await form.getByLabel('Nome do campo').fill(name);
  await form.getByRole('combobox', { name: 'Tipo' }).selectOption('select');
  const options = form.getByRole('textbox', { name: 'Opções' });
  await options.fill('Recife');
  await options.press('Enter');
  await options.fill('Campinas, SP');
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/api\/custom-fields$/.test(r.url()),
  );
  await form.getByRole('button', { name: 'Criar campo' }).click();
  const res = await created;
  expect(res.status()).toBe(201);
  expect((res.request().postDataJSON() as { options: string[] }).options).toEqual([
    'Recife',
    'Campinas, SP',
  ]);
  await expect(section.getByRole('button', { name: `Editar ${name}` })).toBeVisible();
});

test('"Marcar como lida" is busy while it saves and goes back when the save fails (3)', async ({
  page,
}) => {
  await login(page);
  const { secondConversationId } = seeded();
  await page.goto(`/?c=${secondConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  const take = chat.getByRole('button', { name: 'Assumir', exact: true });
  if (await take.isVisible()) await take.click();
  const toggle = chat.getByRole('switch', { name: 'Marcar como lida' });
  await expect(toggle).toBeVisible();
  const before = await toggle.getAttribute('aria-checked');
  let calls = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route('**/api/me/preferences', async (route) => {
    calls += 1;
    await held;
    await route.fulfill({ status: 500, body: '{"error":"internal"}' });
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-busy', 'true');
  await toggle.click({ force: true });
  release();
  await expect(toggle).not.toHaveAttribute('aria-busy', 'true');
  await expect(toggle).toHaveAttribute('aria-checked', before ?? 'false');
  expect(calls).toBe(1);
  await page.unroute('**/api/me/preferences');
});
