import { type CDPSession, expect, type Locator, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 48-screen-layout S9: the Sales board's manual card order, dragged by a handle with a mouse, a
// finger (CDP) or the keyboard, at 1280x800 and 390x844 (criteria 34-37). It works in the second
// company so the other specs' deals stay where they are.

const CSRF = { 'x-sb-csrf': '1' };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

/** Three deals on top of the first stage of the second company, newest first. */
async function setup(page: Page, tag: string) {
  const { otherCompanyId } = seeded();
  const contact = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: {
      companyId: otherCompanyId,
      name: `Cliente ${tag}`,
      phone: `55119${String(Date.now()).slice(-8)}`,
    },
  });
  expect(contact.status(), await contact.text()).toBe(201);
  const contactId = ((await contact.json()) as { id: string }).id;
  const titles = ['A', 'B', 'C'].map((x) => `${tag} ${x}`);
  for (const title of titles) {
    const r = await page.request.post('/api/deals', { headers: CSRF, data: { contactId, title } });
    expect(r.status()).toBe(201);
  }
  await page.goto(`/sales?companyId=${otherCompanyId}`);
  return titles;
}

const column = (page: Page, i: number) => page.locator('.kanban > .column').nth(i);
const titlesIn = (col: Locator) => col.locator('.card .deal-title').allInnerTexts();

/** Drags a card's handle to a point, with the mouse or one finger through CDP on a phone. */
async function dragTo(page: Page, handle: Locator, to: { x: number; y: number }) {
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error('handle not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const steps = 14;
  const at = (i: number) => ({ x: x + ((to.x - x) * i) / steps, y: y + ((to.y - y) * i) / steps });
  if (!isPhone(page)) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) await page.mouse.move(at(i).x, at(i).y);
    await page.mouse.up();
    return;
  }
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(i)] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('drags a card below its siblings and keeps the order after a reload (24, 26, 34, 37)', async ({
  page,
}, info) => {
  await login(page);
  const [a, b, c] = await setup(page, `Ordem ${info.project.name}`);
  const first = column(page, 0);
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([c, b, a]);
  const target = await first.locator('.card').nth(2).boundingBox();
  const sent: unknown[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && /\/api\/deals\//.test(r.url())) sent.push(r.postDataJSON());
  });
  const answer = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/api\/deals\//.test(r.url()),
  );
  await dragTo(page, first.getByRole('button', { name: `Mover ${c}` }), {
    x: (target?.x ?? 0) + 40,
    y: (target?.y ?? 0) + (target?.height ?? 0) - 4,
  });
  expect((await answer).status()).toBe(200);
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty('stageId');
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([b, a, c]);
  await page.reload();
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([b, a, c]);
});

test('moves a card to the next stage with the keys and puts one back with Esc (27, 35)', async ({
  page,
}, info) => {
  await login(page);
  const [a, b, c] = await setup(page, `Teclas ${info.project.name}`);
  const first = column(page, 0);
  const second = column(page, 1);
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([c, b, a]);
  const stage2 = (await second.locator('h2').innerText()).trim();
  const handle = first.getByRole('button', { name: `Mover ${b}` });
  await handle.focus();
  await page.keyboard.press('Space');
  const live = page.locator('.kanban [aria-live="assertive"]');
  await expect(live).toContainText(`Movendo ${b}.`);
  await page.keyboard.press('ArrowRight');
  await expect(live).toContainText(`Etapa ${stage2}, posição`);
  await page.keyboard.press('Home');
  await expect(live).toContainText(`Etapa ${stage2}, posição 1 de`);
  await expect(page.getByRole('button', { name: `Mover ${b}` })).toBeFocused();
  const answer = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/api\/deals\//.test(r.url()),
  );
  await page.keyboard.press('Space');
  const res = await answer;
  expect(res.status()).toBe(200);
  expect(res.request().postDataJSON()).toMatchObject({ after: null });
  await expect.poll(async () => (await titlesIn(second))[0]).toBe(b);
  // Esc puts a picked card back and sends nothing
  const back = first.getByRole('button', { name: `Mover ${c}` });
  await back.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await titlesIn(first)).slice(0, 2)).toEqual([a, c]);
  await page.keyboard.press('Escape');
  await expect(live).toHaveText('Movimento cancelado.');
  await expect.poll(async () => (await titlesIn(first)).slice(0, 2)).toEqual([c, a]);
  await expect(back).toBeFocused();
  // leaving a picked card for another control puts it back and keeps that control's focus
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await live.filter({ hasText: 'posição 2 de' }).waitFor();
  const search = page.getByPlaceholder(/Buscar por título/);
  await search.click();
  await page.keyboard.type('zz');
  await expect(search).toHaveValue('zz');
  await expect(live).toHaveText('Movimento cancelado.');
});

test('a card dragged to another stage goes back when the move fails (27, 34)', async ({
  page,
}, info) => {
  await login(page);
  const [a, b, c] = await setup(page, `Falha ${info.project.name}`);
  const first = column(page, 0);
  const second = column(page, 1);
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([c, b, a]);
  const sent: unknown[] = [];
  await page.route('**/api/deals/*', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, json: { error: 'internal' } });
  });
  // the part of the next column on screen once the card's handle is in view
  const handle = first.getByRole('button', { name: `Mover ${a}` });
  await handle.scrollIntoViewIfNeeded();
  const box = await second.boundingBox();
  const width = page.viewportSize()?.width ?? 1280;
  await dragTo(page, handle, {
    x: Math.min((box?.x ?? 0) + 60, width - 12),
    y: (box?.y ?? 0) + 90,
  });
  await expect(page.getByText('Não foi possível mover o negócio.')).toBeVisible();
  expect(sent[0]).toMatchObject({ stageId: expect.any(String) });
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([c, b, a]);
  expect(b).toBeTruthy();
});

test('a refused move puts the card back with the reason (34)', async ({ page }, info) => {
  await login(page);
  const [a, b, c] = await setup(page, `Recusa ${info.project.name}`);
  const first = column(page, 0);
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([c, b, a]);
  await page.route('**/api/deals/*', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 409, json: { error: 'order_changed' } })
      : route.fallback(),
  );
  const handle = first.getByRole('button', { name: `Mover ${c}` });
  await handle.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(page.getByText('A ordem mudou. Tente de novo.')).toBeVisible();
  await expect.poll(async () => (await titlesIn(first)).slice(0, 3)).toEqual([c, b, a]);
});
