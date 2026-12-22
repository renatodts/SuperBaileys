import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_MASTER_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 41-base-components: drag to reorder (mouse, finger, keyboard), the field side panel and the
// Bots section list, at 1280x800 and 390x844 (criterion 16).

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page, email = E2E_EMAIL) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;

/** Drags a handle by `dy` px with the mouse, or with one finger through CDP on the phone. */
async function dragHandle(page: Page, handle: Locator, dy: number) {
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error('handle not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (!isPhone(page)) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(x, y + (dy * i) / 12);
    await page.mouse.up();
    return;
  }
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y + (dy * i) / 12 }],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Every PATCH sent to `path` while `fn` runs. */
async function patchesTo(page: Page, path: RegExp, fn: () => Promise<void>) {
  const bodies: unknown[] = [];
  const on = (r: import('@playwright/test').Request) => {
    if (r.method() === 'PATCH' && path.test(r.url())) bodies.push(r.postDataJSON());
  };
  page.on('request', on);
  try {
    await fn();
  } finally {
    page.off('request', on);
  }
  return bodies;
}

async function stageNames(dialog: Locator) {
  return dialog
    .getByRole('textbox', { name: /^Nome da etapa / })
    .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
}

test('reorders funnel stages by drag and by keyboard; a click sends nothing (1-4, 8)', async ({
  page,
}) => {
  await login(page);
  await page.goto('/sales');
  // on a phone the header's secondary actions are in a menu (63-sales-pipelines)
  const open = page.getByRole('button', { name: isPhone(page) ? 'Mais opções' : 'Editar etapas' });
  await open.click();
  if (isPhone(page)) await page.getByRole('menuitem', { name: 'Editar etapas' }).click();
  const dialog = page.getByRole('dialog', { name: 'Etapas do funil' });
  await expect(dialog).toBeVisible();
  const start = await stageNames(dialog);
  // other specs may rename a stage (chat.spec), so names come from the screen
  expect(start).toHaveLength(4);
  const [top, , third, bottom] = start as [string, string, string, string];
  // no arrow buttons any more (criterion 1)
  await expect(dialog.getByRole('button', { name: /para a (esquerda|direita)/ })).toHaveCount(0);

  // a click on a handle sends nothing (criterion 2)
  const clicks = await patchesTo(page, /\/api\/stages\//, async () => {
    await dialog.getByRole('button', { name: `Reordenar ${third}` }).click();
    await page.waitForTimeout(400);
  });
  expect(clicks).toEqual([]);

  // drag the last stage to the top (criteria 2, 8)
  const last = dialog.getByRole('button', { name: `Reordenar ${bottom}` });
  const first = await dialog.getByRole('button', { name: `Reordenar ${top}` }).boundingBox();
  const from = await last.boundingBox();
  const dragged = await patchesTo(page, /\/api\/stages\//, async () => {
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && /\/api\/stages\//.test(r.url()),
    );
    await dragHandle(page, last, (first?.y ?? 0) - (from?.y ?? 0) - 20);
    expect((await answer).status()).toBe(200);
  });
  expect(dragged).toEqual([{ after: null }]);
  await expect.poll(() => stageNames(dialog)).toEqual([bottom, ...start.slice(0, 3)]);
  if (isPhone(page)) await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden();

  // keyboard: pick, End, drop puts it back last; focus stays on its handle (criterion 3)
  const handle = dialog.getByRole('button', { name: `Reordenar ${bottom}` });
  await handle.focus();
  const keyed = await patchesTo(page, /\/api\/stages\//, async () => {
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('status')).toContainText(`Movendo ${bottom}`);
    await page.keyboard.press('End');
    await expect(dialog.getByRole('status')).toHaveText('Posição 4 de 4.');
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && /\/api\/stages\//.test(r.url()),
    );
    await page.keyboard.press('Enter');
    expect((await answer).status()).toBe(200);
  });
  expect(keyed).toHaveLength(1);
  await expect.poll(() => stageNames(dialog)).toEqual(start);
  await expect(handle).toBeFocused();

  // Esc cancels a pick without a request and without closing the dialog
  const cancelled = await patchesTo(page, /\/api\/stages\//, async () => {
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => stageNames(dialog)).not.toEqual(start);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  });
  expect(cancelled).toEqual([]);
  await expect(dialog).toBeVisible();
  expect(await stageNames(dialog)).toEqual(start);

  // a half-typed rename is saved before a drag's move, by mouse and by finger (review finding 1)
  const box = dialog.getByRole('textbox', { name: `Nome da etapa ${bottom}` });
  await box.fill(`${bottom} X`);
  const topBox = await dialog.getByRole('button', { name: `Reordenar ${top}` }).boundingBox();
  const grip = dialog.getByRole('button', { name: `Reordenar ${bottom}` });
  const gripBox = await grip.boundingBox();
  const both = await patchesTo(page, /\/api\/stages\//, async () => {
    const moved = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && /"after"/.test(r.request().postData() ?? ''),
    );
    await dragHandle(page, grip, (topBox?.y ?? 0) - (gripBox?.y ?? 0) - 20);
    expect((await moved).status()).toBe(200);
  });
  expect(both).toEqual([{ name: `${bottom} X` }, { after: null }]);
  await expect.poll(() => stageNames(dialog)).toEqual([`${bottom} X`, ...start.slice(0, 3)]);
  // put it back: the old name, then last again by keyboard
  const renamed = dialog.getByRole('textbox', { name: `Nome da etapa ${bottom} X` });
  const back = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await renamed.fill(bottom);
  await renamed.blur();
  expect((await back).status()).toBe(200);
  const again = dialog.getByRole('button', { name: `Reordenar ${bottom}` });
  await again.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('End');
  const last2 = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await page.keyboard.press('Enter');
  expect((await last2).status()).toBe(200);
  await expect.poll(() => stageNames(dialog)).toEqual(start);

  // the title bar closes it; focus back on what opened it (criterion 1, 13)
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test('reorders contact fields and edits one in the side panel (9)', async ({ page }) => {
  await login(page);
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'Campos' }).click();
  const section = page.getByRole('region', { name: 'Campos da empresa' });
  await section.getByRole('combobox', { name: 'Empresa' }).selectOption({ label: 'Romantize' });
  const rows = section.locator('tbody tr');
  await expect(rows).toHaveCount(12);
  const labels = () => rows.locator('td:nth-child(2)').allInnerTexts();
  const start = await labels();
  expect(start[0]).toBe('Aroma favorito');
  await expect(section.getByRole('button', { name: /^(Subir|Descer) / })).toHaveCount(0);

  // drag the second field above the first
  const second = section.getByRole('button', { name: `Reordenar ${start[1]}` });
  const top = await section.getByRole('button', { name: `Reordenar ${start[0]}` }).boundingBox();
  const at = await second.boundingBox();
  const sent = await patchesTo(page, /\/api\/custom-fields\//, async () => {
    const answer = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && /\/api\/custom-fields\//.test(r.url()),
    );
    await dragHandle(page, second, (top?.y ?? 0) - (at?.y ?? 0) - 20);
    expect((await answer).status()).toBe(200);
  });
  expect(sent).toEqual([{ after: null }]);
  await expect.poll(labels).toEqual([start[1], start[0], ...start.slice(2)]);
  if (isPhone(page)) await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden();
  // put it back with the keyboard
  const back = section.getByRole('button', { name: `Reordenar ${start[1]}` });
  // the list takes no key until the drag's own save and reload are done
  await expect(async () => {
    await back.press('Space');
    await expect(back).toHaveAttribute('aria-pressed', 'true', { timeout: 500 });
  }).toPass();
  await page.keyboard.press('ArrowDown');
  const answer = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/api\/custom-fields\//.test(r.url()),
  );
  await page.keyboard.press('Space');
  expect((await answer).status()).toBe(200);
  await expect.poll(labels).toEqual(start);

  // "Editar" opens the side panel: docked beside the list on desktop, a sheet on the phone
  const edit = section.getByRole('button', { name: `Editar ${start[6]}` });
  await edit.click();
  const panel = page.getByRole('dialog', { name: 'Editar campo' });
  await expect(panel).toBeVisible();
  const modal = await panel.evaluate((d) => d.matches(':modal'));
  expect(modal).toBe(isPhone(page));
  if (!isPhone(page)) {
    // the list stays usable and the page does not scroll sideways
    await expect(section.getByRole('button', { name: `Editar ${start[0]}` })).toBeEnabled();
    const wide = await page.evaluate(() => {
      const el = document.querySelector('.page');
      return el ? el.scrollWidth > el.clientWidth : false;
    });
    expect(wide).toBe(false);
    // beside the docked panel a row keeps its height: type and actions on one line (review 2)
    const tall = await section
      .locator('tr.sortable-row')
      .evaluateAll((rows) => Math.max(...rows.map((r) => r.getBoundingClientRect().height)));
    expect(tall).toBeLessThan(100);
  }
  const name = panel.getByRole('textbox', { name: 'Nome do campo' });
  await expect(name).toHaveValue(start[6] ?? '');
  await name.fill('Cidade natal');
  if (!isPhone(page)) {
    // another field's "Editar" asks before discarding what was typed
    await section.getByRole('button', { name: `Editar ${start[0]}` }).click();
    const ask = page.getByRole('dialog', { name: 'Descartar as alterações?' });
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'Continuar editando' }).click();
    await expect(name).toHaveValue('Cidade natal');
  }
  // the window crosses 820 px: the panel switches and keeps the text
  const size = page.viewportSize();
  await page.setViewportSize(
    isPhone(page) ? { width: 1280, height: 800 } : { width: 390, height: 844 },
  );
  await expect(panel).toBeVisible();
  await expect(name).toHaveValue('Cidade natal');
  // the media query's change event arrives after the resize
  await expect.poll(() => panel.evaluate((d) => d.matches(':modal'))).toBe(!modal);
  if (size) await page.setViewportSize(size);
  // Esc closes without saving; focus back on "Editar"
  await name.focus();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(edit).toBeFocused();
  await expect.poll(labels).toEqual(start);
  // save for real, then rename back
  await edit.click();
  await name.fill('Cidade natal');
  await panel.getByRole('button', { name: 'Salvar' }).click();
  await expect(panel).toBeHidden();
  await expect(rows.nth(6).locator('td:nth-child(2)')).toHaveText('Cidade natal');
  await section.getByRole('button', { name: 'Editar Cidade natal' }).click();
  await name.fill(start[6] ?? '');
  await panel.getByRole('button', { name: 'Salvar' }).click();
  await expect.poll(labels).toEqual(start);
});

test('Bots sections: a side list on a wide screen, one scrolling row on a phone (11)', async ({
  page,
}) => {
  await login(page, E2E_MASTER_EMAIL);
  await page.goto('/bots/connections');
  const nav = page.getByRole('navigation', { name: 'Bots' });
  const links = nav.getByRole('link');
  await expect(links).toHaveText([
    'Fluxos',
    'Agentes de IA',
    'Skills',
    'Base de conhecimento',
    'MCPs',
    'Credenciais',
    'Relatórios',
    'Transcrição',
    'Conexões de IA',
  ]);
  const current = nav.getByRole('link', { name: 'Conexões de IA' });
  await expect(current).toHaveAttribute('aria-current', 'page');
  const boxes = await links.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  const navBox = await nav.boundingBox();
  if (isPhone(page)) {
    // one row: every item on the same line, the current one scrolled into view
    expect(new Set(boxes.map((t) => Math.round(t))).size).toBe(1);
    expect(navBox?.height ?? 0).toBeLessThan(60);
    const cur = await current.boundingBox();
    expect(cur?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((cur?.x ?? 0) + (cur?.width ?? 0)).toBeLessThanOrEqual(390);
    const pageWide = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(pageWide).toBe(false);
  } else {
    // a vertical list beside the content
    expect(boxes.every((t, i) => i === 0 || t > (boxes[i - 1] ?? 0))).toBe(true);
    const heading = await page
      .getByRole('heading', { name: 'Uso em' })
      .boundingBox()
      .catch(() => null);
    const content = await page.locator('.section-body').boundingBox();
    expect((content?.x ?? 0) > (navBox?.x ?? 0) + (navBox?.width ?? 0) - 1).toBe(true);
    expect(heading === null || (heading.x ?? 0) >= (content?.x ?? 0)).toBe(true);
  }
});
