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
  // 48-screen-layout criterion 18: "Novo campo" opens a dialog; the form above the list is gone
  await expect(page.getByRole('form', { name: 'Novo campo' })).toHaveCount(0);
  await section.getByRole('button', { name: 'Novo campo' }).click();
  const form = page.getByRole('dialog', { name: 'Novo campo' });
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
  await expect(form).toHaveCount(0);
});

test('"Nova etiqueta" creates a tag in a dialog (19)', async ({ page }, info) => {
  await login(page);
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'Etiquetas', exact: true }).click();
  const section = page.getByRole('region', { name: 'Etiquetas da empresa' });
  await section.getByRole('combobox', { name: 'Empresa' }).selectOption(seeded().otherCompanyId);
  await expect(page.getByRole('form', { name: 'Nova etiqueta' })).toHaveCount(0);
  await section.getByRole('button', { name: 'Nova etiqueta' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova etiqueta' });
  const name = `Retorno ${info.project.name}`;
  await dialog.getByLabel('Nome da etiqueta').fill(name);
  await dialog.getByLabel('Cor').selectOption({ index: 1 });
  await dialog.getByRole('button', { name: 'Criar etiqueta' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section.getByText(name, { exact: true })).toBeVisible();
});

test('"Novo número" asks in a dialog and stays open with the refusal (17)', async ({ page }) => {
  await login(page);
  await page.route('**/api/numbers', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({
      status: 409,
      json: { error: 'limit_reached', limit: 1, resource: 'numbers' },
    });
  });
  await page.goto('/numbers');
  await expect(page.getByRole('form', { name: 'Adicionar número' })).toHaveCount(0);
  const open = page.getByRole('button', { name: 'Novo número' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Novo número' });
  await expect(dialog.getByLabel('Empresa')).toHaveValue(seeded().companyId);
  await dialog.getByLabel('Apelido do número').fill('Suporte');
  await dialog.getByRole('button', { name: 'Adicionar número' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('"Marcar como lida" is busy while it saves and goes back when the save fails (3)', async ({
  page,
}) => {
  // on a phone the switch is an item of "Mais opções", disabled while it saves (criterion 21)
  test.skip((page.viewportSize()?.width ?? 1280) <= 820, 'desktop header switch');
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

test('"Marcar como lida" shows on a conversation of nobody and keeps the last choice (07: 14, 15)', async ({
  page,
}) => {
  await login(page);
  const save = (on: boolean) =>
    page.request.patch('/api/me/preferences', {
      headers: { 'x-sb-csrf': '1' },
      data: { markReadOnWhatsApp: on },
    });
  expect((await save(false)).status()).toBe(200);
  const { simulatedConversationId, secondConversationId } = seeded();
  const phone = (page.viewportSize()?.width ?? 1280) <= 820;
  const chat = page.getByRole('region', { name: 'Conversa' });
  const elsewhere = 'Marcar como lida nos meus atendimentos';
  /** The control on the open conversation; on a phone it is an item of "Mais opções". */
  const control = async (name: string) => {
    if (!phone) return chat.getByRole('switch', { name: 'Marcar como lida', exact: true });
    await chat.getByRole('button', { name: 'Mais opções' }).click();
    return page.getByRole('menuitemcheckbox', { name, exact: true });
  };
  await page.goto(`/?c=${simulatedConversationId}`);
  const first = await control(elsewhere);
  await expect(first).toHaveAttribute('aria-checked', 'false');
  if (!phone) {
    await expect(first).toHaveAccessibleDescription('Vale para os seus atendimentos.');
    // the crowded header still fits just above the phone layout
    for (const width of [1280, 821]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(first).toBeInViewport({ ratio: 1 });
      const header = chat.locator('> header');
      expect(await header.evaluate((h) => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(0);
      await expect(chat.getByRole('button', { name: 'Reabrir', exact: true })).toBeInViewport({
        ratio: 1,
      });
    }
  }
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/me/preferences'));
  await first.click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(await control(elsewhere)).toHaveAttribute('aria-checked', 'true');
  await page.goto(`/?c=${secondConversationId}`);
  await expect(chat.getByText('Em atendimento por você')).toBeVisible();
  const mine = await control('Marcar como lida');
  await expect(mine).toHaveAttribute('aria-checked', 'true');
  await expect(mine).toHaveAccessibleDescription('');
  if (!phone) {
    // a live refresh that changes the owner keeps the focus on the switch
    await page.route(`**/api/conversations/${secondConversationId}`, async (route) => {
      const response = await route.fetch();
      const json = { ...(await response.json()), owner: { type: 'bot', id: null, name: 'Bot' } };
      await route.fulfill({ response, json });
    });
    await mine.focus();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(mine).toHaveAccessibleDescription('Vale para os seus atendimentos.');
    await expect(mine).toBeFocused();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
  expect((await save(false)).status()).toBe(200);
});

test('on a phone Sales keeps search and "Filtros" on one row; the panel applies at once (20)', async ({
  page,
}) => {
  await login(page);
  await page.goto('/sales');
  const search = page.getByRole('searchbox', { name: 'Buscar negócios' });
  const filters = page.getByRole('button', { name: /^Filtros/ });
  if ((page.viewportSize()?.width ?? 0) > 820) {
    await expect(filters).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Meus negócios' })).toBeVisible();
    return;
  }
  await expect(filters).toHaveText('Filtros');
  const a = await search.boundingBox();
  const b = await filters.boundingBox();
  expect(Math.abs((a?.y ?? 0) - (b?.y ?? 100))).toBeLessThan(12);
  await filters.click();
  const panel = page.getByRole('dialog', { name: 'Filtros' });
  await panel.getByRole('button', { name: 'Perdidos' }).click();
  await expect(panel.getByRole('button', { name: 'Perdidos' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await panel.getByRole('switch', { name: 'Meus negócios' }).click();
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await expect(filters).toHaveText('Filtros · 2');
  await expect(filters).toBeFocused();
});

test('on a phone the chat header has the primary action and "Mais opções" (21, 22)', async ({
  page,
}) => {
  await login(page);
  const { secondConversationId } = seeded();
  await page.goto(`/?c=${secondConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  const more = chat.getByRole('button', { name: 'Mais opções' });
  if ((page.viewportSize()?.width ?? 0) > 820) {
    await expect(more).toHaveCount(0);
    return;
  }
  const take = chat.getByRole('button', { name: 'Assumir', exact: true });
  if (await take.isVisible()) await take.click();
  // now the person owns it: the primary action is "Resolver"
  await expect(chat.getByRole('button', { name: 'Resolver', exact: true })).toBeVisible();
  await more.click();
  const menu = page.getByRole('menu', { name: 'Mais opções' });
  const items = menu.getByRole('menuitem');
  await expect(items.first()).toBeFocused();
  const labels = await menu.locator('[role^="menuitem"]').allInnerTexts();
  expect(labels.map((l) => l.trim())).toEqual(expect.arrayContaining(['Marcar como lida']));
  expect(labels[0]).toBe('Contato');
  expect(labels[1]).toMatch(/^Vendas/);
  expect(labels.map((l) => l.trim())).not.toContain('Resolver');
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Marcar como lida' })).toHaveAttribute(
    'aria-checked',
    /true|false/,
  );
  // keys: ↓ moves, Esc closes and gives focus back to the button
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  // a click outside closes it and gives focus back too (review part 2, finding 1)
  await more.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(200, 600);
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  // Enter runs an item: "Contato" opens the panel on its tab, over the conversation
  await more.click();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Contato' });
  await expect(panel.getByRole('tab', { name: 'Contato' })).toBeFocused();
  // and closing it gives the focus back
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(more).toBeFocused();
});

test('the internal note button shows it is on by its pressed colour, with no switch in it', async ({
  page,
}, info) => {
  await login(page);
  await page.goto(`/?c=${seeded().conversationId}`);
  const composer = page.locator('.composer');
  const note = composer.getByRole('button', { name: 'Nota interna', exact: true });
  await expect(note).toHaveAttribute('aria-pressed', 'false');
  await expect(composer.getByRole('switch')).toHaveCount(0);
  const background = () => note.evaluate((el) => getComputedStyle(el).backgroundColor);
  const off = await background();

  await note.click();
  await page.mouse.move(5, 5); // the hover colour is not the pressed one
  await expect(note).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(background).not.toBe(off);
  // the cursor goes to the box, now a note only the team sees (ui-guidelines, Focus 1)
  const box = composer.getByRole('textbox', { name: 'Nota interna' });
  await expect(box).toBeFocused();
  await expect(composer.locator('button.primary')).toHaveText(/Salvar nota/);
  await box.fill('rascunho');
  // every control of the row stays inside the message box at this width
  expect(await composer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // the same button turns it off and keeps the text; Space works like a click
  if (info.project.name === 'desktop') {
    await note.focus();
    await page.keyboard.press('Space');
  } else {
    await note.click();
  }
  await expect(note).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.move(5, 5);
  await expect.poll(background).toBe(off);
  const message = composer.getByRole('textbox', { name: 'Mensagem' });
  await expect(message).toBeFocused();
  await expect(message).toHaveValue('rascunho');

  // a second click of the mouse turns it off too
  await note.click();
  await expect(note).toHaveAttribute('aria-pressed', 'true');
  await note.click();
  await expect(note).toHaveAttribute('aria-pressed', 'false');
});
