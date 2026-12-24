import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, inboxFilter, seeded } from '../fixtures.js';

// 61-crm-tools in the browser: the new field types, the export, starting a conversation, the tag
// filter and the photo. No gateway runs here, so what WhatsApp answers is faked at the api call.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

test.beforeEach(async ({ page }) => {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
});

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

async function post<T>(page: Page, url: string, data: object): Promise<T> {
  const res = await page.request.post(`/api${url}`, { headers: CSRF, data });
  expect(res.ok(), `${url} ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

test('new field types are filled in and exported (8, 11, 17)', async ({ page }, info) => {
  // in the other workspace, so the first one keeps the fields the other specs count
  const workspaceId = s.otherWorkspaceId;
  const run = `${info.project.name}_${info.retry}`;
  const field = (key: string, label: string, type: string, options?: string[]) =>
    post(page, '/custom-fields', {
      workspaceId,
      key: `${key}_${run}`,
      label: `${label} ${run}`,
      type,
      ...(options ? { options } : {}),
    });
  await field('planos', 'Planos', 'multiselect', ['Ouro', 'Prata', 'Campinas, SP']);
  await field('cliente', 'Já é cliente', 'boolean');
  await field('site', 'Site', 'url');
  await field('renda', 'Renda', 'money');
  const k = `${info.project.name === 'phone' ? 1 : 0}${info.retry}`;
  const name = `Bruna ${run}`;
  const c = await post<{ id: string }>(page, '/contacts', {
    workspaceId,
    name,
    phone: `(48) 97777-10${k}`,
  });

  await page.goto(`/contacts/${c.id}`);
  await page.getByRole('button', { name: 'Editar campos' }).click();
  const form = page.getByRole('form', { name: 'Editar campos' });
  const plans = form.getByRole('group', { name: `Planos ${run}` });
  await plans.getByRole('switch', { name: 'Campinas, SP' }).check();
  await plans.getByRole('switch', { name: 'Ouro' }).check();
  await form.getByLabel(`Já é cliente ${run}`).selectOption('Sim');
  await form.getByLabel(`Site ${run}`).fill('www.bruna.com.br');
  await form.getByLabel(`Renda ${run}`).fill('12,345');
  await form.getByRole('button', { name: 'Salvar campos' }).click();
  await expect(form).toContainText(`Valor inválido em Renda ${run}.`);
  await form.getByLabel(`Renda ${run}`).fill('1.234,56');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('fields-edit.png'), fullPage: true });
  await form.getByRole('button', { name: 'Salvar campos' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('Ouro, Campinas, SP', { exact: true })).toBeVisible();
  await expect(page.getByText(/^R\$\s1\.234,56$/)).toBeVisible();
  const link = page.getByRole('link', { name: 'www.bruna.com.br' });
  await expect(link).toHaveAttribute('href', 'https://www.bruna.com.br');
  await expect(link).toHaveAttribute('rel', /noopener/);
  // this workspace has no number
  await expect(page.getByRole('button', { name: 'Iniciar conversa' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('contact.png') });

  await page.goto('/contacts');
  await page.getByRole('searchbox').fill(name);
  await expect(page.getByText(name)).toBeVisible();
  await noSideScroll(page);
  await page.getByRole('button', { name: 'Exportar CSV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Exportar CSV' });
  await dialog.getByLabel('Workspace').selectOption(workspaceId);
  await expect(dialog).toContainText(`1 contato de Outra Empresa, com a busca “${name}”.`);
  await page.screenshot({ path: info.outputPath('export.png') });
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Baixar arquivo' }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^contatos-outra-empresa-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = (await readFile(await file.path(), 'utf8')).trim().split('\r\n');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain(`${name};+55 48 97777-10${k}`);
  expect(lines[1]).toContain('Ouro | Campinas, SP');
  await expect(dialog).toContainText('Arquivo baixado.');
});

test('a conversation starts from the contact and is found by its tag (1, 3, 4, 12, 13)', async ({
  page,
}, info) => {
  const run = `${info.project.name} ${info.retry}`;
  const k = `${info.project.name === 'phone' ? 1 : 0}${info.retry}`;
  const name = `Davi ${run}`;
  const c = await post<{ id: string }>(page, '/contacts', {
    workspaceId: s.workspaceId,
    name,
    phone: `(48) 97777-20${k}`,
  });
  await page.goto(`/contacts/${c.id}`);
  const startButton = page.getByRole('button', { name: 'Iniciar conversa' });
  const starts = `**/api/contacts/${c.id}/conversations`;
  await page.route(starts, (route) =>
    route.fulfill({ status: 409, json: { error: 'not_on_whatsapp' } }),
  );
  await startButton.click();
  await expect(page.getByText('Este telefone não tem WhatsApp. Confira o número.')).toBeVisible();
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('no-whatsapp.png') });
  await page.unroute(starts);

  // a contact WhatsApp already showed starts for real; the photo is a stand-in
  const known = s.starts[info.project.name];
  if (!known) throw new Error('no contact seeded');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.route(`**/api/contacts/${known}/photo?*`, (route) =>
    route.fulfill({ body: png, contentType: 'image/png' }),
  );
  await page.goto(`/contacts/${known}`);
  await expect(page.locator('.contact-head img.avatar')).toBeVisible();
  await startButton.click();
  await expect(page).toHaveURL(/\/\?c=/);
  const chat = page.getByRole('region', { name: 'Conversa' });
  await expect(chat.getByRole('textbox', { name: 'Mensagem' })).toBeEditable();
  await expect(chat.getByText('Ana iniciou a conversa')).toBeVisible();
  await expect(chat.locator('header img.avatar')).toBeVisible();
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('started.png') });

  const tag = await post<{ id: string }>(page, '/tags', {
    workspaceId: s.workspaceId,
    name: `VIP ${run}`,
    color: 'gray',
  });
  const put = await page.request.put(`/api/contacts/${known}/tags/${tag.id}`, { headers: CSRF });
  expect(put.ok()).toBe(true);
  await page.goto('/');
  await (await inboxFilter(page, 'Etiqueta')).selectOption(tag.id);
  const list = page.getByRole('region', { name: 'Conversas' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('Elisa Pronta');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('tag-filter.png') });

  // nobody wrote: the contact goes away with its empty conversation (5a), and so does what the
  // other specs would find on top of the list
  const deleted = await page.request.delete(`/api/contacts/${known}`, { headers: CSRF });
  expect(deleted.status()).toBe(204);
  expect((await page.request.delete(`/api/tags/${tag.id}`, { headers: CSRF })).ok()).toBe(true);
});
