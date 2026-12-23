import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 93-privacy criteria 14 to 18 in the browser: the copy of a person's data is downloaded, and a
// request is registered, answered and leaves the count. The rules are in the db and api tests.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

test('an admin downloads the data of a person and answers a request', async ({ page }, info) => {
  const phone = info.project.name.includes('phone') ? '5548977770004' : '5548977770003';
  const name = `Titular ${info.project.name}`;
  await login(page);
  const res = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: { companyId: s.companyId, name, phone },
  });
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };

  await page.goto(`/contacts/${id}`);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Baixar dados' }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  expect(
    readFileSync(await file.path())
      .subarray(0, 2)
      .toString(),
  ).toBe('PK');
  await expect(page.getByRole('button', { name: 'Baixar dados' })).toBeEnabled();
  const out = page.getByRole('switch', { name: 'Não enviar para a IA' });
  await expect(out).not.toBeChecked();
  await out.click();
  await expect(out).toBeChecked();
  await page.screenshot({ path: info.outputPath('contact.png'), fullPage: true });

  await page.goto(`/settings/service?tab=privacy&company=${s.companyId}`);
  const requests = page.getByRole('button', { name: 'Abrir Pedidos' });
  await requests.click();
  await page.getByRole('button', { name: 'Registrar pedido' }).click();
  const form = page.getByRole('dialog', { name: 'Registrar pedido' });
  await expect(form.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await form.getByRole('searchbox').fill(name);
  await form.getByRole('button', { name: new RegExp(name) }).click();
  await form.getByLabel('O que foi pedido').selectOption('correction');
  await page.screenshot({ path: info.outputPath('new-request.png') });
  await form.getByRole('button', { name: 'Salvar' }).click();

  const list = page.getByRole('dialog', { name: 'Pedidos' });
  const mine = list.getByRole('listitem').filter({ hasText: name });
  // the download answered a request by itself (criterion 20)
  await expect(mine.filter({ hasText: 'Cópia dos dados' })).toContainText('Feito');
  const row = mine.filter({ hasText: 'Correção' });
  await expect(row).toContainText('Responder até');
  await page.screenshot({ path: info.outputPath('requests.png') });
  await row.getByRole('button').click();
  await page.getByLabel('Resultado').selectOption('done');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(row).toContainText('Feito');
  await expect(row.getByRole('button')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(requests).toBeFocused();

  await page.getByRole('button', { name: 'Abrir Quem responde pelos dados' }).click();
  const details = page.getByRole('dialog', { name: 'Quem responde pelos dados' });
  await details.getByLabel('Razão social da empresa').fill('Empresa de Teste LTDA');
  await details.getByLabel('Base legal').selectOption('contract');
  await page.screenshot({ path: info.outputPath('details.png') });
  await details.getByRole('button', { name: 'Salvar' }).click();
  await expect(details).toBeHidden();
  await expect(page.getByText('Salvo.')).toBeVisible();
  await page.screenshot({ path: info.outputPath('privacy.png') });

  // the record of processing has what was just written
  const [record] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Baixar registro' }).click(),
  ]);
  const text = readFileSync(await record.path(), 'utf8');
  await info.attach('record.md', { body: text });
  expect(text).toContain('Empresa de Teste LTDA');

  // a time to keep says what goes before it is chosen; the other tests need the data, so not saved
  await page.getByRole('button', { name: 'Abrir Por quanto tempo guardar' }).click();
  await page.getByRole('dialog').getByRole('combobox').selectOption('24');
  await page.getByRole('button', { name: 'Continuar' }).click();
  const what = page.getByRole('dialog', { name: 'O que será apagado' });
  await expect(what.getByRole('button', { name: /^Guardar por/ })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('retention.png') });
  await what.getByRole('button', { name: 'Voltar' }).click();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Abrir Quem recebe dados' }).click();
  await expect(page.getByRole('dialog').getByText('WhatsApp', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('recipients.png') });
});
