import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 60-contact-merge in the browser: the duplicates tab, the comparison, the joined conversation
// open on somebody's screen, and correcting a phone. The rules are covered in
// `packages/db/test/contact-merge.test.ts`.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

async function newContact(page: Page, name: string, phone: string) {
  const res = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: { companyId: s.companyId, name, phone },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

test('an admin joins two contacts; the chat open on the other one follows with its draft (1, 11, 14, 15)', async ({
  page,
  context,
}, info) => {
  const twin = s.twins[info.project.name];
  if (!twin) throw new Error('no twins seeded');
  await login(page);
  const chat = await context.newPage();
  await chat.goto(`/?c=${twin.conversationA}`);
  const box = chat.getByRole('textbox', { name: 'Mensagem' });
  await box.fill('Já te respondo');
  await expect(chat.getByText('Mensagem pelo id')).toBeVisible();

  await page.goto('/contacts');
  await page.getByRole('button', { name: 'Duplicados' }).click();
  const area = page.getByRole('region', { name: 'Contatos duplicados' });
  await area.getByRole('combobox', { name: 'Empresa' }).selectOption(s.companyId);
  const row = area.getByRole('listitem').filter({ hasText: `Clara Repetida ${info.project.name}` });
  await expect(row).toContainText('Mesmo nome');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('duplicates.png') });
  await row.getByRole('button', { name: 'Comparar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mesclar contatos' });
  const withPhone = dialog.getByRole('radio', { name: /\+55 48/ });
  if (!(await withPhone.isChecked())) await withPhone.click();
  await expect(withPhone).toBeChecked();
  await expect(dialog).toContainText('As duas conversas do número Loja viram uma');
  await expect(dialog).toContainText('A mesclagem não pode ser desfeita.');
  await page.screenshot({ path: info.outputPath('compare.png') });
  await dialog.getByRole('button', { name: 'Mesclar contatos' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);

  // the other screen goes to the conversation that remained, with what was being written
  await expect(chat.getByText('Mensagem pelo telefone')).toBeVisible();
  await expect(chat.getByText('Mensagem pelo id')).toBeVisible();
  await expect(chat.getByText(/juntou outra conversa deste cliente/)).toBeVisible();
  await expect(box).toHaveValue('Já te respondo');

  await page.goto(`/contacts/${twin.contactA}`);
  await expect(page).toHaveURL(new RegExp(`/contacts/${twin.contactB}$`));
  await expect(page.getByText(/mesclou o contato Clara Repetida/)).toBeVisible();
});

test('a phone is corrected; one that is taken offers the merge (1, 17, 18)', async ({
  page,
}, info) => {
  await login(page);
  const k = `${info.project.name === 'phone' ? 1 : 0}${info.retry}`;
  const name = `Rui ${info.project.name} ${info.retry}`;
  const first = await newContact(page, name, `(48) 98888-10${k}`);
  await newContact(page, `${name} Lima`, `(48) 98888-20${k}`);
  await page.goto(`/contacts/${first}`);
  await page.getByRole('button', { name: 'Editar telefone' }).click();
  const form = page.getByRole('form', { name: 'Editar telefone' });
  await form.getByLabel('Telefone').fill(`48 98888-30${k}`);
  await form.getByRole('button', { name: 'Salvar' }).click();
  await expect(form).toBeHidden();
  await expect(page.locator('.contact-head')).toContainText(`+55 48 98888-30${k}`);

  await page.getByRole('button', { name: 'Editar telefone' }).click();
  await form.getByLabel('Telefone').fill(`48 98888-20${k}`);
  await form.getByRole('button', { name: 'Salvar' }).click();
  await expect(
    page.getByText('Já existe um contato com esse telefone nesta empresa.'),
  ).toBeVisible();
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('phone-taken.png') });
  await page.getByRole('button', { name: 'Mesclar os dois' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mesclar contatos' });
  await expect(dialog).toContainText(`Nome: ${name} Lima`);
  await page.keyboard.press('Escape');

  // the same dialog from the contact's page, by search
  await page.getByRole('button', { name: 'Mesclar com outro contato' }).click();
  await dialog.getByRole('searchbox').fill(`${name} Lima`);
  await dialog.getByRole('button', { name: new RegExp(`${name} Lima`) }).click();
  await dialog.getByRole('button', { name: 'Mesclar contatos' }).click();
  await expect(page.getByText(/mesclou o contato/)).toBeVisible();
  await expect(page.locator('.contact-head h1')).toContainText(name);
});
