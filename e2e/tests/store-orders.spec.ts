import { expect, type Page, test } from '@playwright/test';
import {
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimOrder,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, openStorePart, seeded } from '../fixtures.js';

// 71-store-orders: orders of the simulated store arrive at the panel's own address, signed, and show in the
// conversation, on the contact, on the deal and in Sales, at 1280x800 and 390x844. The store is left off and
// the contacts made here are deleted, as in store.spec.ts.

const CSRF = { 'x-sb-csrf': '1' };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;
let sim: SimStore;

test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

test('orders of the store arrive and show where people work (71-store-orders)', async ({
  page,
  baseURL,
}) => {
  test.slow();
  const s = seeded();
  const { workspaceId } = s;
  const project = test.info().project.name;
  const shot = (name: string, fullPage = false) =>
    page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage });
  const login = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(login.status()).toBe(200);
  const call = async <T>(method: string, path: string, data?: object) => {
    const r = await page.request.fetch(`/api${path}`, {
      method,
      headers: CSRF,
      ...(data ? { data } : {}),
      failOnStatusCode: true,
    });
    return (await r.json()) as T;
  };
  const contactId = s.buyers[project];
  if (!contactId) throw new Error('no contact seeded');
  const { phone } = await call<{ phone: string }>('GET', `/contacts/${contactId}`);

  const { store } = await call<{ store: { id: string } | null }>(
    'GET',
    `/stores?workspaceId=${workspaceId}`,
  );
  const data = {
    baseUrl: sim.baseUrl,
    secrets: {
      readKey: SIM_READ_KEY,
      sendSecret: SIM_SEND_SECRET,
      receiveSecret: SIM_RECEIVE_SECRET,
    },
  };
  const { id: storeId } = store
    ? await call<{ id: string }>('PATCH', `/stores/${store.id}`, data)
    : await call<{ id: string }>('POST', '/stores', { workspaceId, ...data });
  await call('POST', `/stores/${storeId}/active`, { active: true });
  const to = `${baseURL}/api/stores/${storeId}/events`;
  const tell = async (order: SimOrder) => {
    expect(await sendOrder(to, order)).toEqual({ status: 200, body: { applied: true } });
  };
  const next = (order: SimOrder, over: Partial<SimOrder>) => {
    Object.assign(order, over, { version: order.version + 1 });
    return tell(order);
  };
  const numbers = await call<{ id: string; workspace: { id: string } }[]>('GET', '/numbers');
  const conversation = await call<{ id: string }>('POST', `/contacts/${contactId}/conversations`, {
    numberId: numbers.find((n) => n.workspace.id === workspaceId)?.id,
  });
  const deal = await call<{ id: string }>('POST', '/deals', {
    contactId,
    title: `Pedido ${project}`,
  });
  let made: string | null = null;
  try {
    // the address to give the store, and what is wrong while it is wrong (criterion 6)
    const card = await openStorePart(page, workspaceId, 'Pedidos');
    await expect(card.getByLabel('URL do webhook de entrada')).toHaveValue(to);
    await expect(card.getByText('Os pedidos desta loja estão sendo recebidos.')).toBeVisible();
    const first = sim.order({ customer: { name: 'Bruna C.', whatsapp: phone, email: null } });
    const other = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
    expect((await sendOrder(to, first, { secret: other })).status).toBe(401);
    await openStorePart(page, workspaceId, 'Pedidos');
    await expect(card.getByText(/A assinatura estava errada/)).toBeVisible();
    await fits(page);
    await shot('store', true);

    // the conversation: an order that arrives counts by itself with the open deal, beside the draft (15, 16, 22)
    await page.goto(`/?c=${conversation.id}`);
    const chat = page.getByRole('region', { name: 'Conversa', exact: true });
    const box = chat.getByRole('textbox', { name: 'Mensagem' });
    await box.fill('rascunho');
    if (!isPhone(page)) {
      await expect(chat.getByRole('button', { name: 'Vendas: 1 em andamento' })).toBeVisible();
    }
    await tell(first);
    if (!isPhone(page)) {
      await expect(chat.getByRole('button', { name: 'Vendas: 2 em andamento' })).toBeVisible();
    } else {
      await expect(async () => {
        await chat.getByRole('button', { name: 'Mais opções' }).click();
        const item = page.getByRole('menuitem', { name: 'Vendas: 2 em andamento' });
        const seen = await item.isVisible();
        await page.keyboard.press('Escape');
        expect(seen).toBe(true);
      }).toPass();
    }
    await chatAction(page, 'Vendas: 2 em andamento');
    const panel = page.getByRole('complementary', { name: 'Vendas' });
    const row = panel.getByRole('button', { name: `Compra pelo site, pedido ${first.number}` });
    await expect(row).toContainText('Aguardando pagamento');
    await shot('list');
    await row.click();
    const order = panel.getByRole('article', { name: `Pedido ${first.number}` });
    await expect(order.getByText('Aguardando pagamento')).toBeVisible();
    await expect(order.getByText('Teste')).toBeVisible();
    await expect(order.getByText('2 × Caneca de cerâmica (300 ml)')).toBeVisible();
    await expect(
      order.getByText('Comprado por Bruna C. · Contato encontrado pelo telefone'),
    ).toBeVisible();
    await next(first, {
      status: 'paid',
      stage: 'sent',
      paidAt: new Date().toISOString(),
      tracking: { carrier: 'Correios', code: 'BR123', url: `${sim.baseUrl}/rastreio/BR123` },
    });
    await expect(order.getByText('Enviado')).toBeVisible();
    await expect(order.getByText('Correios · BR123')).toBeVisible();
    await expect(order.getByRole('link', { name: 'Rastrear' })).toHaveAttribute('target', '_blank');
    await shot('chat');
    await next(first, {
      withdrawalAskedAt: new Date().toISOString(),
      refund: { state: 'waiting', cents: 4250 },
    });
    await expect(order.getByText('Em cancelamento')).toBeVisible();
    await expect(order.getByText(/Reembolso de R\$\s?42,50: pendente/)).toBeVisible();
    // the dialog of the contact opens over the panel, and closing it leaves the panel (criterion 13)
    await order.getByRole('button', { name: 'Trocar contato' }).click();
    const link = page.getByRole('dialog', { name: `Contato do pedido ${first.number}` });
    await expect(link.getByRole('button', { name: 'Ligar' })).toBeDisabled();
    await fits(page);
    await page.keyboard.press('Escape');
    await expect(link).toHaveCount(0);
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Fechar' }).click();
    await expect(panel).toBeHidden();
    await expect(box).toHaveValue('rascunho');
    await box.fill('');

    // without a phone it waits in the workspace's page for a person (criterion 20)
    const lost = sim.order({ customer: { name: 'Sem Fone', whatsapp: '12', email: null } });
    // it arrives while an admin types in the store's part, whose read then fails: nothing typed is lost
    await openStorePart(page, workspaceId, 'Conexão');
    await page.getByRole('button', { name: 'Editar dados' }).click();
    const typing = page.getByLabel('Segredo do webhook de entrada');
    await typing.fill('whsec_pela_metade');
    await page.route('**/api/stores?*', (route) => route.abort());
    const failing = page.waitForEvent('requestfailed', (r) => r.url().includes('/api/stores?'));
    await tell(lost);
    await failing;
    await expect(typing).toHaveValue('whsec_pela_metade');
    await page.unroute('**/api/stores?*');
    // the address there was before leads to the closed sales (92-sales-tabs)
    await page.goto(`/sales/orders?workspaceId=${workspaceId}`);
    await expect(page).toHaveURL(/\/sales\?tab=closed/);
    const closed = page.getByRole('list', { name: 'Ganhos' });
    const sale = (n: number) =>
      closed.getByRole('listitem').filter({ hasText: new RegExp(`Pedido ${n}(?!\\d)`) });
    await page.getByRole('button', { name: /^Sem contato · [1-9]\d*$/ }).click();
    await expect(sale(lost.number)).toContainText('Sem Fone');
    // the order linked by its phone is not here
    await expect(sale(first.number)).toHaveCount(0);
    await fits(page);
    await shot('closed');
    await sale(lost.number)
      .getByRole('button', { name: /^Ver detalhes/ })
      .click();
    const beside = page.locator('.side-panel');
    const alone = beside.getByRole('article', { name: `Pedido ${lost.number}` });
    await expect(alone.getByText(/Comprado por Sem Fone/)).toBeVisible();
    await shot('closed-order');
    await alone.getByRole('button', { name: 'Escolher contato' }).click();
    const pick = page.getByRole('dialog', { name: `Contato do pedido ${lost.number}` });
    await pick.getByRole('searchbox').fill(`Bruna Compra ${project}`);
    await pick.getByRole('button', { name: new RegExp(`Bruna Compra ${project}`) }).click();
    await shot('link');
    await pick.getByRole('button', { name: 'Ligar' }).click();
    await expect(pick).toHaveCount(0);
    await expect(alone.getByRole('link', { name: `Bruna Compra ${project}` })).toBeVisible();

    // a buyer nobody knew becomes a contact that says where it came from (criteria 11, 19)
    const site = sim.order({
      customer: {
        name: `Marina ${project}`,
        whatsapp: `55119${String(Date.now()).slice(-8)}`,
        email: null,
      },
    });
    await tell(site);
    // its row left the filter "without contact": closing leaves the focus on the list
    await expect(sale(lost.number)).toHaveCount(0);
    await beside.getByRole('button', { name: 'Fechar' }).click();
    await expect(page.locator('.closed-sales > div')).toBeFocused();
    await page.getByRole('button', { name: /^Todos · \d+$/ }).click();
    // the other size may have left an order of the same number
    const bought = sale(site.number).filter({ hasText: `Marina ${project}` });
    await expect(bought).toContainText('Direto no site');
    await bought.getByRole('button').click();
    // the contact opens in a tab of its own: the list stays as it was
    const itsLink = page.locator('.side-panel').getByRole('link', { name: `Marina ${project}` });
    await expect(itsLink).toHaveAttribute('target', '_blank');
    await page.goto((await itsLink.getAttribute('href')) as string);
    await expect(page.getByRole('heading', { name: `Marina ${project}` })).toBeVisible();
    made = page.url().split('/').pop() ?? null;
    await expect(page.getByText('Veio da loja')).toBeVisible();
    const its = page.getByRole('region', { name: 'Loja Simulada' });
    await expect(its.getByText('O contato foi criado por este pedido')).toBeVisible();
    await fits(page);
    await shot('contact', true);

    // the deal: its sale is paid while the page is open (criterion 21)
    const { products } = await call<{ products: { variantId: string; name: string }[] }>(
      'GET',
      `/deals/${deal.id}/store-products`,
    );
    const mug = products.find((p) => p.name.startsWith('Caneca'));
    await call('POST', `/stores/${storeId}/sending`, { sending: true });
    await page.goto(`/sales/${deal.id}`);
    const chosen = page.getByRole('region', { name: 'Produtos' });
    await chosen.getByRole('button', { name: 'Escolher produtos' }).click();
    const picker = page.getByRole('dialog', { name: 'Produtos e valores' });
    await picker.getByRole('button', { name: `Adicionar ${mug?.name}` }).click();
    await picker.getByRole('button', { name: 'Salvar' }).click();
    await expect(picker).toHaveCount(0);
    await page.getByRole('button', { name: 'Marcar como ganho e gerar link' }).click();
    const section = page.getByRole('region', { name: 'Próximo passo' });
    await expect(
      section.getByRole('heading', { name: /^(Link pronto|Aguardando pagamento)$/ }),
    ).toBeVisible();

    // among the closed sales it waits for its payment, until the order comes (criteria 23-26)
    const mine = closed.getByRole('listitem').filter({ hasText: `Pedido ${project}` });
    await page.goto(`/sales?workspaceId=${workspaceId}&tab=closed`);
    await expect(mine).toContainText(/Falta enviar o link|Aguardando pagamento/);
    await fits(page);
    await shot('waiting');
    await page.goto(`/sales/${deal.id}`);
    await expect(
      section.getByRole('heading', { name: /^(Link pronto|Aguardando pagamento)$/ }),
    ).toBeVisible();
    const paid = sim.pay(deal.id);
    await tell(paid);
    await expect(section.getByRole('article', { name: `Pedido ${paid.number}` })).toBeVisible();
    await expect(
      section.getByRole('heading', { name: `Pedido ${paid.number}: Pago` }),
    ).toBeVisible();
    await fits(page);
    await shot('deal', true);
    await page.goto(`/sales?workspaceId=${workspaceId}&tab=closed`);
    await page.getByRole('button', { name: /^Pagos · \d+$/ }).click();
    await expect(mine).toContainText('Pago');
    await expect(page.getByText('Pago este mês')).toBeVisible();
    // the whole row opens it, not only its button
    const before = await mine.boundingBox();
    await mine.click({ position: { x: 40, y: 20 } });
    await expect(
      page.locator('.side-panel').getByRole('article', { name: `Pedido ${paid.number}` }),
    ).toBeVisible();
    await fits(page);
    const sideways = await page.locator('.side-panel').evaluate((panel) => {
      const body = panel.querySelector('.side-panel-body') as HTMLElement;
      return [panel.scrollLeft, body.scrollWidth - body.clientWidth];
    });
    expect(sideways).toEqual([0, 0]);
    await shot('closed-deal');
    // it slides over the list, which keeps its layout, and a press outside closes it
    expect(await mine.boundingBox()).toEqual(before);
    await page.mouse.click(5, 300);
    await expect(page.locator('.side-panel')).toBeHidden();
    await expect(mine.getByRole('button')).toBeFocused();
  } finally {
    await page.request.post(`/api/stores/${storeId}/active`, {
      headers: CSRF,
      data: { active: false },
    });
    await page.request.delete(`/api/deals/${deal.id}`, { headers: CSRF });
    if (made) await page.request.delete(`/api/contacts/${made}`, { headers: CSRF });
    sim.reset();
  }
});
