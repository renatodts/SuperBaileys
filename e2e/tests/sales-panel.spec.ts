import { expect, type Page, test } from '@playwright/test';
import {
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 88-chat-sales-panel: a sale made, closed, sent and paid beside the conversation, and how the panel keeps
// its place, at 1280x800 and 390x844. Each test leaves the store off and deletes its deals.

const CSRF = { 'x-sb-csrf': '1' };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;
const MUG = 'Caneca de cerâmica (300 ml)';
let sim: SimStore;
test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

async function call<T>(page: Page, method: string, path: string, data?: object) {
  const r = await page.request.fetch(`/api${path}`, {
    method,
    headers: CSRF,
    ...(data ? { data } : {}),
    failOnStatusCode: true,
  });
  return (r.status() === 204 ? null : await r.json()) as T;
}
const login = (page: Page) =>
  call(page, 'POST', '/auth/login', { email: E2E_EMAIL, password: E2E_PASSWORD });

/** The company's store on, taking sales and sending orders; `to` is where it sends them. */
async function storeOn(page: Page, companyId: string, baseURL: string | undefined) {
  const { store } = await call<{ store: { id: string } | null }>(
    page,
    'GET',
    `/stores?companyId=${companyId}`,
  );
  const data = {
    baseUrl: sim.baseUrl,
    secrets: {
      readKey: SIM_READ_KEY,
      sendSecret: SIM_SEND_SECRET,
      receiveSecret: SIM_RECEIVE_SECRET,
    },
  };
  const { id } = store
    ? await call<{ id: string }>(page, 'PATCH', `/stores/${store.id}`, data)
    : await call<{ id: string }>(page, 'POST', '/stores', { companyId, ...data });
  await call(page, 'POST', `/stores/${id}/active`, { active: true });
  await call(page, 'POST', `/stores/${id}/sending`, { sending: true });
  return {
    to: `${baseURL}/api/stores/${id}/events`,
    off: async () => {
      sim.reset();
      await call(page, 'POST', `/stores/${id}/sending`, { sending: false });
      await call(page, 'POST', `/stores/${id}/active`, { active: false });
    },
  };
}

/** Everything this test sold to the contact. */
async function clean(page: Page, contactId: string, title: string) {
  const { items } = await call<{ items: { id: string; title: string }[] }>(
    page,
    'GET',
    `/deals?contactId=${contactId}`,
  );
  for (const d of items) {
    if (d.title === title) await call(page, 'DELETE', `/deals/${d.id}`);
  }
}

const chatOf = (page: Page) => page.getByRole('region', { name: 'Conversa', exact: true });
const salesOf = (page: Page) => page.getByRole('complementary', { name: 'Vendas' });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: process.env.E2E_SHOTS
      ? `${process.env.E2E_SHOTS}/panel-${name}-${test.info().project.name}.png`
      : test.info().outputPath(`${name}.png`),
  });
async function fits(page: Page) {
  const over = await page.evaluate(() =>
    ['html', '.chat', '.chat-panel', '.chat-panel-sales'].filter((q) => {
      const e = document.querySelector(q);
      return !!e && e.scrollWidth > e.clientWidth;
    }),
  );
  expect(over).toEqual([]);
}
async function giveTitle(page: Page, title: string) {
  const panel = salesOf(page);
  await panel.locator('.new-deal-place > summary').click();
  await panel.getByLabel('Título').fill(title);
}

test('sells without leaving the conversation: new deal, close, send, paid (9, 10, 13)', async ({
  page,
  baseURL,
}) => {
  test.slow();
  await login(page);
  const s = seeded();
  const title = `Caneca ${test.info().project.name}`;
  const { to, off } = await storeOn(page, s.companyId, baseURL);
  const opened: string[] = [];
  page.context().on('page', (p) => opened.push(p.url()));
  try {
    await page.goto(`/?c=${s.conversationId}`);
    const timeline = chatOf(page).locator('.timeline');
    const box = chatOf(page).getByRole('textbox', { name: 'Mensagem' });
    await box.fill('rascunho');
    // on a wide screen the conversation is in sight, beside the panel, all the way
    const inSight = async () => {
      await fits(page);
      if (isPhone(page)) return;
      const [t, b, p] = await Promise.all(
        [timeline, box, salesOf(page)].map((l) => l.boundingBox()),
      );
      if (!t || !b || !p) throw new Error('not on screen');
      expect(t.width).toBeGreaterThanOrEqual(360);
      expect(t.x + t.width).toBeLessThanOrEqual(p.x + 1);
      expect(b.x + b.width).toBeLessThanOrEqual(p.x + 1);
      await expect(box).toHaveValue('rascunho');
    };
    await chatAction(page, /^Vendas/);
    const panel = salesOf(page);
    // the other project leaves its order here, without its deal
    await expect(panel.locator('[aria-busy]')).toHaveCount(0);
    const before = await panel.getByText('Compra pelo site, pedido', { exact: false }).count();
    await panel.getByRole('button', { name: 'Novo negócio' }).click();
    await panel.getByRole('button', { name: `Adicionar ${MUG}` }).click();
    await giveTitle(page, title);
    await inSight();
    await shot(page, 'form');
    await panel.getByRole('button', { name: 'Fechar venda e gerar link' }).click();
    await expect(panel.getByLabel('Link de compra')).toHaveValue(/\/venda\//);
    await inSight();
    await shot(page, 'link');
    await panel.getByRole('button', { name: 'Enviar no WhatsApp' }).click();
    await expect(timeline.getByText(/link para concluir a sua compra/).last()).toBeAttached();
    await expect(panel.getByText(/^Enviado por/)).toBeVisible();
    // it is the conversation on screen, so nothing offers to open it
    await expect(panel.getByRole('link', { name: 'Abrir a conversa' })).toHaveCount(0);
    await inSight();
    await shot(page, 'sent');

    const { items } = await call<{ items: { id: string; title: string }[] }>(
      page,
      'GET',
      `/deals?contactId=${s.contactId}`,
    );
    const id = items.find((d) => d.title === title)?.id ?? '';
    const order = sim.pay(id);
    expect((await sendOrder(to, order)).status).toBe(200);
    // paid shows by itself, on the deal and in its row
    await expect(panel.getByRole('heading', { name: /: Pago$/ })).toBeVisible();
    await panel.getByRole('button', { name: 'Voltar para as vendas' }).click();
    const row = panel.getByRole('button', { name: title });
    await expect(row).toBeFocused();
    await expect(row).toContainText('Pago');
    // the order is in the row of its deal, not in one of its own
    await expect(panel.getByText('Compra pelo site, pedido', { exact: false })).toHaveCount(before);
    await inSight();
    await shot(page, 'list');
    expect(opened).toEqual([]);
  } finally {
    await clean(page, s.contactId, title);
    await off();
  }
});

test('what is typed and what is saving outlive the form (9, 10)', async ({ page }) => {
  await login(page);
  const s = seeded();
  const title = `Rascunho ${test.info().project.name}`;
  try {
    await page.goto(`/?c=${s.conversationId}`);
    await chatAction(page, /^Vendas/);
    const panel = salesOf(page);
    await panel.getByRole('button', { name: 'Novo negócio' }).click();
    // nothing typed: closing does not ask
    await panel.getByRole('button', { name: 'Voltar para as vendas' }).click();
    await expect(panel.getByRole('button', { name: 'Novo negócio' })).toBeFocused();
    await panel.getByRole('button', { name: 'Novo negócio' }).click();
    await panel.getByLabel('Valor').fill('180,00');
    await giveTitle(page, title);
    await panel.getByRole('button', { name: 'Voltar para as vendas' }).click();
    const ask = page.getByRole('dialog', { name: 'Descartar' });
    await expect(ask).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    // the other tab, the panel closed, and another conversation
    await panel.getByRole('tab', { name: 'Contato' }).click();
    await page.getByRole('tab', { name: 'Vendas' }).click();
    await expect(panel.getByLabel('Valor')).toHaveValue('180,00');
    await panel.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(panel).toHaveCount(0);
    const go = async (name: string) => {
      if (isPhone(page)) await chatOf(page).getByRole('button', { name: 'Conversas' }).click();
      await page.locator('.thread-row').filter({ hasText: name }).first().click();
      await expect(page.locator('.chat > header h2')).toContainText(name);
    };
    const other = await call<{ contact: { name: string } }>(
      page,
      'GET',
      `/conversations/${s.secondConversationId}`,
    );
    await go(other.contact.name);
    await chatAction(page, /^Vendas/);
    await expect(panel.getByRole('button', { name: 'Novo negócio' })).toBeVisible();
    if (isPhone(page)) await panel.getByRole('button', { name: 'Fechar', exact: true }).click();
    await go('Renato Cliente');
    if (isPhone(page)) await chatAction(page, /^Vendas/);
    await expect(panel.getByLabel('Valor')).toHaveValue('180,00');

    // a save the person did not wait for, first refused and then done
    let answer = () => {};
    let refuse = true;
    await page.route('**/api/deals', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await new Promise<void>((done) => {
        answer = done;
      });
      if (refuse) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      return route.continue();
    });
    const saved = panel.getByRole('button', { name: 'Salvar no funil' });
    const leaveAndComeBack = async () => {
      await expect(panel.getByRole('button', { name: 'Salvando…' })).toBeVisible();
      await panel.getByRole('button', { name: 'Fechar', exact: true }).click();
      await expect(panel).toHaveCount(0);
      const done = page.waitForResponse((r) => r.url().endsWith('/api/deals'));
      answer();
      await done;
      await chatAction(page, /^Vendas/);
    };
    await saved.click();
    await leaveAndComeBack();
    await expect(panel.locator('.new-deal-foot .error')).toBeVisible();
    await expect(panel.getByLabel('Valor')).toHaveValue('180,00');
    refuse = false;
    await saved.click();
    await leaveAndComeBack();
    await expect(panel.getByRole('button', { name: title })).toContainText('180,00');
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await clean(page, s.contactId, title);
  }
});

test('keeps its place beside the messages, and leaves them room (6, 7, 8)', async ({ page }) => {
  await login(page);
  const s = seeded();
  await page.goto(`/?c=${s.conversationId}`);
  const chat = chatOf(page);
  const aside = page.locator('.chat-panel');
  await expect(chat.locator('.composer')).toBeVisible();
  await expect(aside).toHaveCount(0);
  await chatAction(page, 'Contato');
  await expect(aside).toHaveAttribute('aria-label', 'Contato');
  await fits(page);
  await shot(page, 'contact');
  // arrow keys, one tab stop
  const tab = (name: string) => aside.getByRole('tab', { name });
  await tab('Contato').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Vendas')).toBeFocused();
  await expect(tab('Vendas')).toHaveAttribute('aria-selected', 'true');
  await expect(tab('Contato')).toHaveAttribute('tabindex', '-1');

  if (isPhone(page)) {
    // all of the conversation, its header too, and closed in the next visit
    expect(await aside.boundingBox()).toEqual(await chat.boundingBox());
    await page.keyboard.press('Escape');
    await expect(aside).toHaveCount(0);
    await expect(chat.getByRole('button', { name: 'Mais opções' })).toBeFocused();
    await chatAction(page, /^Vendas/);
    await page.reload();
    await expect(chat.locator('.composer')).toBeVisible();
    await expect(aside).toHaveCount(0);
    return;
  }

  // Esc in the message box is not for the panel; inside it, it closes and gives the focus back
  await chat.getByRole('textbox', { name: 'Mensagem' }).focus();
  await page.keyboard.press('Escape');
  await expect(aside).toBeVisible();
  await tab('Vendas').focus();
  await page.keyboard.press('Escape');
  await expect(aside).toHaveCount(0);
  const button = chat.locator('header').getByRole('button', { name: /^Vendas/ });
  await expect(button).toBeFocused();

  await button.click();
  await page.reload();
  await expect(aside).toHaveAttribute('aria-label', 'Vendas');
  // it opened by itself: the message box has the focus
  await expect(chat.getByRole('textbox', { name: 'Mensagem' })).toBeFocused();
  for (const width of [1200, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    const [t, p] = await Promise.all([
      chat.locator('.timeline').boundingBox(),
      aside.boundingBox(),
    ]);
    expect(t?.width ?? 0).toBeGreaterThanOrEqual(360);
    expect((t?.x ?? 0) + (t?.width ?? 0)).toBeLessThanOrEqual((p?.x ?? 0) + 1);
    await fits(page);
  }
  // narrower it is over the messages, where Esc closes it from anywhere
  await page.setViewportSize({ width: 1100, height: 800 });
  await fits(page);
  await shot(page, 'narrow');
  await chat.getByRole('textbox', { name: 'Mensagem' }).focus();
  await page.keyboard.press('Escape');
  await expect(aside).toHaveCount(0);
  // closed over the messages: a wide screen still has it open
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await expect(aside).toHaveAttribute('aria-label', 'Vendas');
});
