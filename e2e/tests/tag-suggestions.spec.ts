import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, moreOption, seeded, toastSaying } from '../fixtures.js';

// 64-tag-suggestions in the browser: who a suggested tag is about, applying, discarding and joining
// similar tags. The rules are covered in `packages/db/test/tag-suggestions.test.ts`.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

test('an admin sees the contacts of a suggested tag, applies it, discards one and joins two alike (8-10, 13)', async ({
  page,
}, info) => {
  const project = info.project.name;
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);

  await page.goto('/contacts');
  const tab = page.getByRole('button', { name: 'Etiquetas', exact: true });
  const tags = page.getByRole('region', { name: 'Etiquetas do workspace' });
  const area = page.getByRole('dialog', { name: 'Revisar etiquetas' });
  const review = async () => {
    await tab.click();
    await tags.getByRole('combobox', { name: 'Workspace' }).selectOption(s.workspaceId);
    await tags.getByRole('button', { name: 'Revisar' }).click();
  };
  await review();
  const wholesale = area.getByRole('listitem').filter({ hasText: `Quer atacado ${project}` });
  await expect(wholesale).toContainText('2 contatos');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('suggested.png'), fullPage: true });

  // the contacts it is about, in the list's own filter
  await wholesale.getByRole('button', { name: 'Ver contatos' }).click();
  const list = page.getByRole('region', { name: 'Lista de contatos' });
  await expect(list.getByText('Mostrando 1-2 de 2')).toBeVisible();
  await expect(list.getByRole('link', { name: `Gil Sugerido ${project}` })).toBeVisible();
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('filtered.png') });
  await list.getByRole('button', { name: /Tirar o filtro/ }).click();
  await expect(list.getByText('Mostrando 1-2 de 2')).toBeHidden();

  await review();
  await wholesale.getByRole('button', { name: 'Aplicar' }).click();
  const apply = page.getByRole('dialog', { name: 'Aplicar etiqueta' });
  // the name of an existing tag uses that tag, with its colour
  await apply.getByLabel('Nome da etiqueta').fill(`FIDELIDADE ${project}`);
  await expect(apply.getByText(/já existe e será usada/)).toBeVisible();
  await expect(apply.getByLabel('Cor')).toHaveCount(0);
  await apply.getByLabel('Nome da etiqueta').fill(`Atacado ${project}`);
  await apply.getByLabel('Cor').selectOption('green');
  await page.screenshot({ path: info.outputPath('apply.png') });
  await apply.getByRole('button', { name: 'Aplicar etiqueta' }).click();
  await expect(
    toastSaying(page, new RegExp(`^Etiqueta Atacado ${project} aplicada em 2 contatos\\.`)),
  ).toBeVisible();
  await expect(wholesale).toHaveCount(0);

  const passing = area.getByRole('listitem').filter({ hasText: `Assunto passageiro ${project}` });
  await moreOption(passing, 'Descartar');
  await page
    .getByRole('dialog', { name: 'Descartar' })
    .getByRole('button', { name: 'Descartar' })
    .click();
  await expect(passing).toHaveCount(0);

  const pair = area.getByRole('listitem').filter({ hasText: `Cliente fidelidade ${project}` });
  await expect(pair).toContainText('Palavras em comum');
  await pair.getByRole('button', { name: 'Juntar' }).click();
  const join = page.getByRole('dialog', { name: 'Juntar etiquetas' });
  await join.getByRole('radio', { name: new RegExp(`^Fidelidade ${project}`) }).check();
  await expect(join).toContainText(`1 contato recebe a etiqueta Fidelidade ${project}`);
  await expect(join).toContainText('A união não pode ser desfeita.');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('join.png') });
  await join.getByRole('button', { name: 'Juntar etiquetas' }).click();
  await expect(toastSaying(page, /^Etiquetas juntadas/)).toBeVisible();
  await expect(pair).toHaveCount(0);
  // the list behind has the new tag and lost the one that was joined
  await area.locator('.modal-foot button').click();
  await expect(tags.getByRole('row', { name: `Atacado ${project}` })).toBeVisible();
  await expect(tags.getByText(`Cliente fidelidade ${project}`)).toHaveCount(0);

  // the contact has both tags, and its history says who did it
  await page.goto(`/contacts/${s.suggestions[project]}`);
  await expect(page.getByText(`adicionou a etiqueta Atacado ${project}`)).toBeVisible();
  await expect(page.getByText(`Fidelidade ${project}`).first()).toBeVisible();

  const left = (await (
    await page.request.get(`/api/tags?workspaceId=${s.workspaceId}`)
  ).json()) as {
    id: string;
    name: string;
  }[];
  for (const t of left.filter((x) => /^(Atacado|Fidelidade) /.test(x.name))) {
    if (!t.name.endsWith(project)) continue;
    await page.request.delete(`/api/tags/${t.id}`, { headers: CSRF });
  }
});
