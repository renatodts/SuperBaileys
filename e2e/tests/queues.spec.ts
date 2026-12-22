import { expect, type Page, test } from '@playwright/test';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 58-inbox-queues in the browser: queues in Team, a number's queue, the inbox filter, moving a
// conversation, and the switch of round-robin. The round-robin itself runs in the worker, which
// the suite does not start: `packages/db/test/queues.test.ts` covers it.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function makeQueue(page: Page, name: string, over: Record<string, unknown> = {}) {
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string } };
  const res = await page.request.post('/api/queues', {
    headers: CSRF,
    data: {
      companyId: s.companyId,
      name,
      autoAssign: false,
      maxOpen: 20,
      memberIds: [me.user.id],
      ...over,
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
const removeQueue = (page: Page, id: string) =>
  page.request.delete(`/api/queues/${id}`, { headers: CSRF });

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

test('an admin creates, edits and deletes a queue; a number feeds it (1, 3, 4)', async ({
  page,
}, info) => {
  await login(page);
  await page.goto('/team?tab=queues');
  const area = page.getByRole('region', { name: 'Filas da empresa' });
  await area.getByRole('combobox', { name: 'Empresa' }).selectOption(s.companyId);
  const name = `Vendas ${info.project.name} ${info.retry}`;
  await area.getByRole('button', { name: 'Nova fila' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova fila' });
  await dialog.getByLabel('Nome').fill(name);
  await dialog.getByRole('combobox', { name: 'Pessoas' }).fill('Ana');
  await dialog.getByRole('option', { name: 'Ana' }).first().click();
  // out of the box, so its list closes
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Limite de conversas abertas por pessoa')).toHaveCount(0);
  await dialog.getByRole('switch', { name: 'Distribuir automaticamente' }).click();
  await dialog.getByLabel('Limite de conversas abertas por pessoa').fill('5');
  await page.screenshot({ path: info.outputPath('queue-dialog.png') });
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog).toBeHidden();
  const row = area.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Automática');
  await expect(row).toContainText('Ana');

  await row.getByRole('button', { name: `Editar ${name}` }).click();
  const edit = page.getByRole('dialog', { name: `Editar ${name}` });
  await expect(edit.getByLabel('Limite de conversas abertas por pessoa')).toHaveValue('5');
  await edit.getByRole('switch', { name: 'Distribuir automaticamente' }).click();
  await edit.getByRole('button', { name: 'Salvar' }).click();
  await expect(row).toContainText('Manual');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('queues-team.png') });

  await page.goto('/numbers');
  const pick = page.getByRole('combobox', { name: /^Fila: / }).first();
  await pick.selectOption({ label: name });
  await expect(pick).toBeEnabled();
  await page.reload();
  await expect(pick.locator('option:checked')).toHaveText(name);
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('queues-numbers.png') });

  await page.goto('/team?tab=queues');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Excluir' }).click();
  await page.getByRole('dialog', { name: 'Excluir' }).locator('button.danger').click();
  await expect(row).toHaveCount(0);
  await page.goto('/numbers');
  await expect(page.getByRole('link', { name: 'Criar fila' }).first()).toBeVisible();
});

test('a conversation moves to a queue and the list filters by it (5, 7)', async ({
  page,
}, info) => {
  await login(page);
  const name = `Suporte ${info.project.name} ${info.retry}`;
  const id = await makeQueue(page, name);
  try {
    await page.goto(`/?c=${s.secondConversationId}`);
    const chat = page.getByRole('region', { name: 'Conversa', exact: true });
    await chatAction(page, 'Transferir');
    const dialog = page.getByRole('dialog', { name: 'Transferir conversa' });
    await page.screenshot({ path: info.outputPath('queue-transfer.png') });
    await dialog.getByRole('button', { name }).click();
    await expect(chat).toContainText(`Ana transferiu para a fila ${name}`);
    await expect(chat.locator('header')).toContainText(`Fila ${name}`);
    await expect(chat.locator('header')).toContainText('Aguardando');

    await page.goto('/');
    const filter = page.getByRole('combobox', { name: 'Fila' });
    const rows = page.locator('.thread-row');
    await filter.selectOption({ label: name });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(name);
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-filter.png') });
    await filter.selectOption('mine');
    await expect(rows).toHaveCount(1);
    await filter.selectOption('none');
    await expect(rows.first()).toBeVisible();
    await expect(rows.filter({ hasText: name })).toHaveCount(0);
  } finally {
    await page.request.post(`/api/conversations/${s.secondConversationId}/take`, {
      headers: CSRF,
      data: {},
    });
    await removeQueue(page, id);
  }
  // no queue left: no control (7)
  await page.reload();
  await expect(page.locator('.thread-row').first()).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Fila' })).toHaveCount(0);
});

test('who receives by turns has a switch, and reads when they are at the limit (18, 23)', async ({
  page,
}, info) => {
  await login(page);
  const beat = page.waitForRequest((r) => r.url().endsWith('/api/me/presence'));
  await page.goto('/');
  // the panel in use says so, on any page (10)
  await beat;
  await expect(page.locator('.thread-row').first()).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Receber conversas' })).toHaveCount(0);
  // Ana already has open conversations in the seed
  const id = await makeQueue(page, `Rodízio ${info.project.name} ${info.retry}`, {
    autoAssign: true,
    maxOpen: 1,
  });
  try {
    await page.reload();
    const receive = page.getByRole('switch', { name: 'Receber conversas' });
    await expect(receive).toBeChecked();
    await expect(page.locator('.receiving')).toContainText('limite de conversas abertas');
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-receiving.png') });
    await receive.click();
    await expect(receive).not.toBeChecked();
    await expect(page.locator('.receiving')).not.toContainText('limite');
    await page.reload();
    await expect(receive).not.toBeChecked();
    await receive.click();
    await expect(receive).toBeChecked();
  } finally {
    await removeQueue(page, id);
  }
});
