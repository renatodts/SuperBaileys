import { expect, type Page, test } from '@playwright/test';
import {
  SIM_READ_KEY,
  SIM_SEND_SECRET,
  type SimStore,
  startSimStore,
} from '@superbaileys/store/sim';
import { E2E_EMAIL, E2E_PASSWORD, openStorePart, seeded, toastSaying } from '../fixtures.js';

// 69-store-products and 70-store-sale-link: the store page and the store's products on a deal, against the simulated
// store, at 1280x800 and 390x844. A connection is never deleted, so the second size finds the
// first one's, at another address; each test leaves the store off: other specs expect none.

const CSRF = { 'x-sb-csrf': '1' };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 820;
let sim: SimStore;

test.beforeAll(async () => {
  sim = await startSimStore();
});
test.afterAll(async () => {
  await sim.close();
});

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

/** The page scrolls inside its frame: a tall window shows all of it. */
async function shot(page: Page, name: string) {
  const size = page.viewportSize();
  if (!size) return;
  await page.setViewportSize({ ...size, height: 1500 });
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
  await page.setViewportSize(size);
}

async function turnOff(page: Page, workspaceId: string) {
  const r = await page.request.get(`/api/stores?workspaceId=${workspaceId}`);
  const { store } = (await r.json()) as { store: { id: string } | null };
  if (!store) return;
  await page.request.post(`/api/stores/${store.id}/active`, {
    headers: CSRF,
    data: { active: false },
    failOnStatusCode: true,
  });
}

/** `R$ 1,00`, whatever space the browser writes after the symbol. */
const money = (value: string) => new RegExp(`R\\$\\s?${value.replace('.', '\\.')}`);

/** No test leaves this machine: the store's photos come from here. */
const servePhotos = (page: Page) =>
  page.route('https://loja.example.com/fotos/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="4"/>',
    }),
  );

test('connect the store, pick its products on a deal, and follow its prices (2-20)', async ({
  page,
}) => {
  await login(page);
  await servePhotos(page);
  const { otherWorkspaceId } = seeded();
  const tag = `Loja ${test.info().project.name}`;
  const made = await page.request.post('/api/contacts', {
    headers: CSRF,
    data: {
      workspaceId: otherWorkspaceId,
      name: `${tag} cliente`,
      phone: `55119${String(Date.now()).slice(-8)}`,
    },
  });
  expect(made.status()).toBe(201);
  const contact = (await made.json()) as { id: string };
  const created = await page.request.post('/api/deals', {
    headers: CSRF,
    data: { contactId: contact.id, title: `${tag} venda`, valueCents: 5000 },
  });
  const deal = (await created.json()) as { id: string };
  try {
    // no store on: the deal has no products section (criterion 12)
    await page.goto(`/sales/${deal.id}`);
    await expect(page.getByRole('heading', { name: 'Dados', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Produtos' })).toHaveCount(0);

    // one link from Sales to its settings, on the same workspace (92-sales-tabs)
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await page.getByRole('link', { name: 'Configurar' }).click();
    await page.getByRole('main').getByRole('button', { name: 'Loja', exact: true }).click();
    // the second size finds the connection of the first
    const first = page.getByRole('heading', { name: 'Dados da conexão' });
    const part = page.getByRole('button', { name: 'Abrir Conexão' });
    await expect(first.or(part)).toBeVisible();
    if (await part.isVisible()) {
      await part.click();
      await page.getByRole('button', { name: 'Editar dados' }).click();
    }

    // the connection: refused, then saved; its secrets never come back (criteria 2-4)
    const form = page.getByRole('form', { name: 'Dados da conexão' });
    const address = form.getByLabel('URL da API da loja');
    const key = form.getByLabel('Chave de API da loja');
    const save = form.getByRole('button', { name: 'Salvar' });
    await address.fill('http://loja.exemplo');
    await key.fill(SIM_READ_KEY);
    await save.click();
    await expect(form.getByRole('alert')).toContainText('https://');
    await address.fill(sim.baseUrl);
    await form.getByLabel('Segredo do webhook de saída').fill('curto');
    await save.click();
    await expect(form.getByRole('alert')).toContainText('Segredo do webhook de saída: ');
    await form
      .getByLabel('Segredo do webhook de saída')
      .fill(`whsec_${Buffer.alloc(32, 3).toString('base64')}`);
    await save.click();
    // a first connection opens its part: what comes next is the test
    const connection = page.getByRole('dialog', { name: 'Conexão', exact: true });
    await expect(connection.getByText('Preenchido', { exact: true })).toHaveCount(2);
    await expect(connection.getByText('Falta preencher')).toHaveCount(2);
    await connection.getByRole('button', { name: 'Editar dados' }).click();
    await expect(key).toHaveValue('');
    await expect(form.getByPlaceholder('Já preenchido: deixe em branco para manter')).toHaveCount(
      2,
    );
    await fits(page);
    await connection.getByRole('button', { name: 'Cancelar' }).click();

    // the test, and on only after a good answer (criteria 8-10)
    const toggle = connection.getByRole('switch', { name: 'Loja ligada' });
    sim.state.info.test = false;
    await toggle.click();
    await expect(connection.locator('.store-check')).toContainText('não é do mesmo ambiente');
    await expect(toggle).not.toBeChecked();
    sim.reset();
    await connection.getByRole('button', { name: 'Testar conexão' }).click();
    await expect(connection.locator('.store-check')).toContainText(
      'Loja Simulada respondeu com 5 produtos. É uma loja de teste.',
    );
    await toggle.click();
    await expect(toggle).toBeChecked();
    await fits(page);
    // it sends from then on; this test is about the products alone, so an admin turns that off (AD-131)
    const shown = (await (
      await page.request.get(`/api/stores?workspaceId=${otherWorkspaceId}`)
    ).json()) as { store: { id: string; sales: { sending: boolean } } };
    expect(shown.store.sales.sending).toBe(true);
    await page.request.post(`/api/stores/${shown.store.id}/sending`, {
      headers: CSRF,
      data: { sending: false },
      failOnStatusCode: true,
    });

    // the products, with the price and stock of now (criteria 13-15)
    await page.goto(`/sales/${deal.id}`);
    const section = page.getByRole('region', { name: 'Produtos' });
    await section.getByRole('button', { name: 'Escolher produtos' }).click();
    const dialog = page.getByRole('dialog', { name: 'Produtos e valores' });
    await expect(dialog.getByRole('listitem')).toHaveCount(4);
    await expect(dialog.getByText('Boné')).toHaveCount(0);
    // the photo of the store beside the name, and a box for the one without it (120-product-photos)
    await expect(dialog.locator('.product-photo img')).toHaveCount(3);
    await expect(dialog.locator('.product-photo svg')).toHaveCount(1);
    await expect(dialog.getByRole('button', { name: 'Adicionar Agenda (Azul)' })).toBeDisabled();
    await dialog.getByRole('searchbox', { name: 'Buscar produtos' }).fill('basica g');
    await expect(dialog.getByRole('listitem')).toHaveCount(1);
    await expect(dialog.getByText('Restam 2')).toBeVisible();
    await dialog.getByRole('button', { name: 'Adicionar Camiseta básica (G)' }).click();
    const more = dialog.getByRole('button', { name: 'Um a mais de Camiseta básica (G)' });
    await more.click();
    await expect(more).toBeDisabled();
    // the focus stays in the row when its button can no longer be pressed
    await expect(
      dialog.getByRole('button', { name: 'Um a menos de Camiseta básica (G)' }),
    ).toBeFocused();
    await expect(dialog.getByText(/2 × R\$\s?69,00 = R\$\s?138,00/)).toBeVisible();
    await dialog.getByRole('searchbox').fill('');
    await dialog.getByRole('button', { name: 'Adicionar Caneca de cerâmica (300 ml)' }).click();
    await dialog.getByLabel('Quantidade de Caneca de cerâmica (300 ml)').fill('3');
    await expect(dialog.getByText('Total', { exact: false }).last()).toBeVisible();
    await expect(dialog.locator('.pick-total')).toHaveText(money('265,50'));
    await expect(dialog.getByText(/O total substitui o valor do negócio/)).toBeVisible();

    // the price changes between the list and the save: the new one is shown first (criterion 14)
    const mug = sim.state.products.find((p) => p.name.startsWith('Caneca'));
    if (!mug) throw new Error('no mug');
    mug.priceCents = 5000;
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog.getByRole('alert')).toContainText('acabou de mudar');
    await expect(dialog.locator('.pick-total')).toHaveText(money('288,00'));
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(section.getByRole('listitem')).toHaveCount(3);
    await expect(section.locator('.product-photo img')).toHaveCount(2);
    await expect(page.locator('.deal-worth')).toContainText(money('288,00'));
    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    const data = page.getByRole('dialog', { name: 'Editar dados' });
    await expect(data.getByLabel('Título')).toBeVisible();
    await expect(data.getByRole('textbox', { name: 'Valor' })).toHaveCount(0);
    await data.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.locator('.activity')).toContainText('mudou os produtos: ');

    // another day: what changed in the store is marked, and updated on request (criterion 20)
    mug.priceCents = 5500;
    const shirt = sim.state.products.find((p) => p.variant === 'G');
    if (shirt) shirt.available = 1;
    await page.reload();
    await expect(section.getByText(/Agora R\$\s?55,00 na loja/)).toBeVisible();
    await expect(section.getByText('Só resta 1')).toBeVisible();
    await fits(page);
    await section.getByRole('button', { name: 'Atualizar preços' }).click();
    await expect(page.locator('.deal-worth')).toContainText(money('303,00'));
    await expect(section.getByText(/Agora R\$/)).toHaveCount(0);

    // the store is read once for the page, not again when the deal changes elsewhere (criterion 20)
    await page.reload();
    await expect(section.getByText('Só resta 1')).toBeVisible();
    const reads = sim.requests.length;
    const api = (path: string, method: 'PATCH' | 'PUT', data: object) =>
      page.request.fetch(`/api/deals/${deal.id}${path}`, { method, headers: CSRF, data });
    await api('', 'PATCH', { title: `${tag} renomeada` });
    await expect(page.getByRole('heading', { name: `${tag} renomeada` })).toBeVisible();
    expect(sim.requests.length).toBe(reads);

    // somebody takes a product out while the dialog is open: what was picked stays (criterion 16)
    await section.getByRole('button', { name: 'Mudar produtos e valores' }).click();
    await dialog.getByRole('button', { name: 'Adicionar Camiseta básica (M)' }).click();
    const { products } = (await (await page.request.get(`/api/deals/${deal.id}`)).json()) as {
      products: { items: { variantId: string; quantity: number; priceCents: number }[] };
    };
    const base = products.items.map(({ variantId, quantity, priceCents }) => ({
      variantId,
      quantity,
      priceCents,
    }));
    const fewer = base.map(({ variantId, quantity }) => ({
      variantId,
      quantity: variantId === mug.variantId ? 2 : quantity,
    }));
    expect((await api('/items', 'PUT', { base, items: fewer })).status()).toBe(200);
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Alguém mudou os produtos');
    await expect(dialog.getByLabel('Quantidade de Camiseta básica (M)')).toHaveValue('1');
    await expect(dialog.getByLabel('Quantidade de Caneca de cerâmica (300 ml)')).toHaveValue('2');
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.deal-worth')).toContainText(money('313,00'));

    // the store is down: the deal stays, says why, and products can still go (criteria 17, 20)
    sim.state.fault = 503;
    await page.reload();
    await expect(section.getByText(/A loja está com problemas/)).toBeVisible();
    await expect(section.getByRole('listitem')).toHaveCount(4);
    await section.getByRole('button', { name: 'Mudar produtos e valores' }).click();
    await expect(dialog.getByText(/Ainda dá para tirar produtos/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Um a menos de Camiseta básica (G)' }).click();
    await dialog.getByRole('button', { name: 'Remover Camiseta básica (G)' }).click();
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(section.getByRole('listitem')).toHaveCount(3);
    await expect(page.locator('.deal-worth')).toContainText(money('175,00'));

    // a won deal keeps them and does not change them (criterion 19)
    await page.getByRole('button', { name: 'Marcar como ganho', exact: true }).click();
    await expect(section.getByText('Reabra o negócio para mudar os produtos.')).toBeVisible();
    // the store is still on: only the amounts may change, also while it is down (85-deal-page)
    await section.getByRole('button', { name: 'Mudar produtos e valores' }).click();
    await expect(dialog.getByLabel('Desconto')).toBeVisible();
    await expect(dialog.getByRole('listitem')).toHaveCount(0);
    await dialog.getByLabel('Desconto').fill('5');
    await dialog.getByRole('button', { name: 'Salvar' }).click();
    await expect(page.locator('.deal-worth')).toContainText(money('170,00'));
  } finally {
    await turnOff(page, otherWorkspaceId);
    await page.request.delete(`/api/deals/${deal.id}`, { headers: CSRF });
    sim.reset();
  }
});

test('win a deal, get its purchase link from the store and send it (70-store-sale-link)', async ({
  page,
}) => {
  test.slow();
  await login(page);
  const s = seeded();
  const { workspaceId } = s;
  const project = test.info().project.name;
  const contactId = s.buyers[project];
  if (!contactId) throw new Error('no contact seeded');
  const call = async <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', path: string, data?: object) => {
    const r = await page.request.fetch(`/api${path}`, {
      method,
      headers: CSRF,
      ...(data ? { data } : {}),
      failOnStatusCode: true,
    });
    return (await r.json()) as T;
  };
  // the second size finds the store of the first, at another address
  const { store } = await call<{ store: { id: string } | null }>(
    'GET',
    `/stores?workspaceId=${workspaceId}`,
  );
  const data = {
    baseUrl: sim.baseUrl,
    secrets: { readKey: SIM_READ_KEY, sendSecret: SIM_SEND_SECRET },
  };
  const { id: storeId } = store
    ? await call<{ id: string }>('PATCH', `/stores/${store.id}`, data)
    : await call<{ id: string }>('POST', '/stores', { workspaceId, ...data });
  await call('POST', `/stores/${storeId}/active`, { active: true });
  const numbers = await call<{ id: string; workspace: { id: string } }[]>('GET', '/numbers');
  const numberId = numbers.find((n) => n.workspace.id === workspaceId)?.id;
  await call('POST', `/contacts/${contactId}/conversations`, { numberId });
  const deal = await call<{ id: string }>('POST', '/deals', {
    contactId,
    title: `Link ${project}`,
  });
  const facts = page.locator('.deal-worth');
  const products = page.getByRole('region', { name: 'Produtos' });
  const section = page.getByRole('region', { name: 'Próximo passo' });
  try {
    // the workspace turns the sending on and says who may do what, in one save (criteria 1, 4)
    await call('POST', `/stores/${storeId}/sending`, { sending: false });
    const card = await openStorePart(page, workspaceId, 'Vendas');
    const toggle = card.getByRole('switch', { name: 'Enviar vendas e contatos para a loja' });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    const percent = card.getByLabel('Desconto que um atendente pode dar (%)');
    await percent.fill('101');
    await card.getByRole('button', { name: 'Salvar' }).click();
    await expect(card.getByRole('alert')).toContainText('de 0 a 100');
    // another one for each size: the second finds what the first saved
    await percent.fill(isPhone(page) ? '20' : '15');
    await card.getByRole('button', { name: 'Salvar' }).click();
    await expect(toastSaying(page, 'Salvo.')).toBeVisible();
    await expect(toggle).toBeChecked();
    await fits(page);
    await page.screenshot({ path: test.info().outputPath('store.png'), fullPage: true });

    // discount, shipping and money received make one amount (criteria 5, 6)
    await page.goto(`/sales/${deal.id}`);
    await products.getByRole('button', { name: 'Escolher produtos' }).click();
    const picker = page.getByRole('dialog', { name: 'Produtos e valores' });
    await picker.getByRole('button', { name: 'Adicionar Caneca de cerâmica (300 ml)' }).click();
    const terms = picker;
    await terms.getByLabel('Desconto').fill('40');
    await terms.getByRole('button', { name: 'Salvar' }).click();
    await expect(terms.getByRole('alert')).toContainText('O desconto vai até');
    await terms.getByLabel('Desconto').fill('2,50');
    await terms.getByLabel('Frete combinado').fill('10');
    await expect(terms.locator('.pick-total')).toHaveText(money('50,00'));
    await terms.getByRole('switch', { name: 'Dinheiro já recebido' }).click();
    await expect(terms.getByLabel('Valor recebido')).toHaveValue('50,00');
    await terms.getByLabel('Valor recebido').fill('45');
    await expect(terms.getByRole('status')).toContainText('A loja só aceita o valor exato');
    await fits(page);
    await page.screenshot({ path: test.info().outputPath('terms.png') });
    await terms.getByRole('switch', { name: 'Dinheiro já recebido' }).click();
    await terms.getByRole('button', { name: 'Salvar' }).click();
    await expect(terms).toHaveCount(0);
    await expect(facts).toContainText(money('50,00'));

    // the store's price changed: said before winning, and charged by the store (criterion 20)
    const mug = sim.state.products.find((p) => p.name.startsWith('Caneca'));
    if (!mug) throw new Error('no mug');
    mug.priceCents = 4500;
    const won = page.getByRole('button', { name: 'Marcar como ganho e gerar link' });
    await won.click();
    const check = page.getByRole('dialog', { name: 'Confira antes de marcar como ganho' });
    await expect(check).toContainText('que cobra o preço dela');
    await check.getByRole('button', { name: 'Voltar' }).click();
    await expect(won).toBeVisible();
    await won.click();
    await check.getByRole('button', { name: 'Marcar mesmo assim' }).click();

    // the link arrives by itself, with the store's sum (criteria 18, 19)
    await expect(section.getByRole('heading', { name: 'Link pronto' })).toBeVisible();
    // its button is gone: the focus is in the box, not lost (85-deal-page criterion 7)
    await expect(section).toBeFocused();
    const link = section.getByLabel('Link de compra');
    await expect(link).toHaveValue(new RegExp(`/venda/${deal.id}#`));
    await expect(section.getByText(/Os produtos somam R\$\s?45,00 na loja/)).toBeVisible();
    await expect(facts).toContainText(money('52,50'));
    await fits(page);

    // money received is what the store charges, not what the products cost here (criterion 6)
    await products.getByRole('button', { name: 'Mudar produtos e valores' }).click();
    await terms.getByRole('switch', { name: 'Dinheiro já recebido' }).click();
    await expect(terms.getByLabel('Valor recebido')).toHaveValue('52,50');
    await expect(terms.getByText('A loja só aceita')).toHaveCount(0);
    await terms.getByRole('button', { name: 'Cancelar' }).click();
    await page
      .getByRole('dialog', { name: 'Descartar' })
      .getByRole('button', { name: 'Descartar' })
      .click();
    await expect(terms).toHaveCount(0);

    // paid elsewhere meanwhile: what is typed stays and the refusal is said (85-deal-page criterion 9)
    await products.getByRole('button', { name: 'Mudar produtos e valores' }).click();
    await terms.getByLabel('Desconto').fill('1');
    await page.route('**/terms', (route) =>
      route.fulfill({ status: 409, json: { error: 'sale_ordered' } }),
    );
    await terms.getByRole('button', { name: 'Salvar' }).click();
    await expect(terms.getByRole('alert')).toContainText('A venda já tem um pedido na loja');
    await expect(terms.getByLabel('Desconto')).toHaveValue('1,00');
    await page.unroute('**/terms');
    await terms.getByRole('button', { name: 'Cancelar' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Descartar' }).click();

    // copied, and sent in one click to the contact named beside it (criteria 23, 24)
    const url = await link.inputValue();
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'])
      .catch(() => undefined);
    await section.getByRole('button', { name: 'Copiar link' }).click();
    await expect(section.getByRole('button', { name: 'Copiado' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await expect(section.getByText(`Para Bruna Compra ${project}`)).toBeVisible();
    const send = section.getByRole('button', { name: 'Enviar no WhatsApp' });
    await expect(send).toHaveClass(/primary/);
    await shot(page, 'ready');
    await send.dblclick();
    await expect(section.getByText(/Enviado por Ana em/)).toBeVisible();
    // sent: nothing is highlighted any more, and it can be sent again (85-deal-page criterion 5)
    await expect(section.getByRole('heading', { name: 'Aguardando pagamento' })).toBeVisible();
    await expect(section.getByRole('button', { name: 'Enviar de novo' })).toBeVisible();
    await expect(section.locator('.primary')).toHaveCount(0);
    await shot(page, 'deal');
    await section.getByRole('link', { name: 'Abrir a conversa' }).click();
    const chat = page.getByRole('region', { name: 'Conversa', exact: true });
    await expect(chat.getByText('Aqui está o link para concluir a sua compra')).toHaveCount(1);

    // expired there: seen when the page opens, and renewed on the same address (criteria 21, 22)
    sim.expire(deal.id);
    await page.goto(`/sales/${deal.id}`);
    await expect(section.getByText('O link venceu.', { exact: false })).toBeVisible();
    await expect(link).toHaveCount(0);
    await section.getByRole('button', { name: 'Renovar link' }).click();
    await expect(link).toHaveValue(url);

    // reopening breaks the link, so it asks; won again, the same link works (criterion 30)
    // the renewed link is news again (85-deal-page criterion 5)
    await expect(section.getByRole('button', { name: 'Enviar no WhatsApp' })).toHaveClass(
      /primary/,
    );
    await page.getByRole('button', { name: 'Mais opções' }).click();
    await page.getByRole('menuitem', { name: 'Reabrir' }).click();
    const reopen = page.getByRole('dialog', { name: 'Reabrir negócio' });
    await expect(reopen).toContainText('O link de compra do cliente deixa de funcionar.');
    await reopen.getByRole('button', { name: 'Reabrir' }).click();
    // it goes back to the link it had, and says so (111-deal-actions criterion 2)
    await expect(
      section.getByText('O link de compra está pausado.', { exact: false }),
    ).toBeVisible();
    await expect(section.getByText('Cancelada na loja.')).toHaveCount(0);
    await shot(page, 'reopened');
    await section.getByRole('button', { name: 'Marcar como ganho com o mesmo link' }).click();
    await check.getByRole('button', { name: 'Marcar mesmo assim' }).click();
    await expect(link).toHaveValue(url);

    // the store is down: it says so and waits, then the products changed go by themselves (14, 28)
    sim.state.saleFaults[deal.id] = 503;
    await products.getByRole('button', { name: 'Mudar produtos e valores' }).click();
    await picker.getByRole('button', { name: 'Um a mais de Caneca de cerâmica (300 ml)' }).click();
    await picker.getByRole('button', { name: 'Salvar' }).click();
    await expect(section.getByText(/A loja ainda não sabe da última mudança/)).toBeVisible();
    await expect(link).toHaveCount(0);
    delete sim.state.saleFaults[deal.id];
    await openStorePart(page, workspaceId, 'Vendas');
    await expect(card.getByText('1 venda esperando para ser enviada.')).toBeVisible();
    // off drops nothing that the store already knows, and on again catches up (criterion 2)
    await toggle.click();
    await card.getByRole('button', { name: 'Salvar' }).click();
    const stop = page.getByRole('dialog', { name: 'Parar de enviar vendas e contatos' });
    await expect(stop).toContainText('Ainda há 1 venda esperando.');
    await stop.getByRole('button', { name: 'Salvar e parar de enviar' }).click();
    await expect(toggle).not.toBeChecked();
    await page.goto(`/sales/${deal.id}`);
    await expect(section.getByText(/Nada está sendo enviado/)).toBeVisible();
    await call('POST', `/stores/${storeId}/sending`, { sending: true });
    await call('POST', `/stores/${storeId}/retry`, {});

    // paid: the order's number, and nothing here changes it any more (criteria 7, 19)
    await expect(link).toHaveValue(url);
    sim.pay(deal.id);
    await page.reload();
    await expect(section.getByRole('heading', { name: /^Pedido \d+: Pago$/ })).toBeVisible();
    await expect(products.getByRole('button')).toHaveCount(0);
    await expect(products.getByText('A venda já tem um pedido na loja')).toBeVisible();
    await fits(page);
    await shot(page, 'paid');
  } finally {
    await turnOff(page, workspaceId);
    await page.request.delete(`/api/deals/${deal.id}`, { headers: CSRF });
    sim.reset();
  }
});
