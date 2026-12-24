import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, moreOption, seeded } from '../fixtures.js';

// 63-sales-pipelines: several funnels, the new deal form, close dates and deal fields, at 1280x800
// and 390x844. Each test removes its funnels, deals and fields: other specs expect one funnel.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function post(page: Page, url: string, data: object): Promise<{ id: string }> {
  const r = await page.request.post(`/api${url}`, { headers: CSRF, data });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as { id: string };
}
const del = (page: Page, url: string) =>
  page.request.delete(`/api${url}`, { headers: CSRF, failOnStatusCode: true });

/** From Sales to its settings, by the one link in the header (92-sales-tabs). */
async function configure(page: Page, tab: string) {
  await page.getByRole('link', { name: 'Configurar' }).click();
  await expect(page).toHaveURL(/\/settings\/sales/);
  await page.getByRole('main').getByRole('button', { name: tab, exact: true }).click();
}

/** The page never scrolls sideways at this size. */
async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

/** Leaves the workspace as other specs expect it: only its default funnel, no deal of this test. */
async function clean(page: Page, workspaceId: string, contactId: string) {
  const deals = await page.request.get(`/api/deals?contactId=${contactId}`);
  for (const d of ((await deals.json()) as { items: { id: string; title: string }[] }).items) {
    if (d.title.startsWith('Funis ')) await del(page, `/deals/${d.id}`);
  }
  const r = await page.request.get(`/api/workspaces/${workspaceId}/pipelines`);
  const { pipelines } = (await r.json()) as { pipelines: { id: string; isDefault: boolean }[] };
  for (const p of pipelines) if (!p.isDefault) await del(page, `/pipelines/${p.id}`);
}

test('funnels: create, switch, remember, new deal with owner and date, move, delete (1-10)', async ({
  page,
}) => {
  await login(page);
  const tag = `Funis ${test.info().project.name}`;
  const { otherWorkspaceId } = seeded();
  const contact = await post(page, '/contacts', {
    workspaceId: otherWorkspaceId,
    name: `${tag} cliente`,
    phone: `55119${String(Date.now()).slice(-8)}`,
  });
  try {
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await expect(page.locator('.kanban > .column').first()).toBeVisible();
    const selector = page.getByRole('combobox', { name: 'Funil' });
    await expect(selector).toHaveCount(0);

    await configure(page, 'Funis');
    const rows = page
      .getByRole('table', { name: 'Funis' })
      .getByRole('button', { name: /^Editar/ });
    await expect(rows).toHaveCount(1);
    await expect(page.getByText('Padrão', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Novo funil' }).click();
    const create = page.getByRole('dialog', { name: 'Novo funil' });
    await create.getByLabel('Nome').fill('Pós-venda');
    await create.getByRole('button', { name: 'Adicionar' }).click();
    // its stages come next
    const dialog = page.getByRole('dialog', { name: 'Editar Pós-venda' });
    await expect(dialog.getByRole('textbox', { name: /^Nome da etapa/ })).toHaveCount(4);
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await expect(rows).toHaveCount(2);
    await fits(page);
    await page.screenshot({ path: test.info().outputPath('pipelines.png') });
    await page.getByRole('button', { name: 'Novo funil' }).click();
    await create.getByLabel('Nome').fill('pós-venda');
    await create.getByRole('button', { name: 'Adicionar' }).click();
    await expect(create.getByText('Já existe um funil com esse nome.')).toBeVisible();
    await create.getByRole('button', { name: 'Cancelar' }).click();
    // making it the default asks first (criterion 3); this time the person gives up
    await page.getByRole('button', { name: 'Editar Pós-venda' }).click();
    await fits(page);
    await page.screenshot({ path: test.info().outputPath('pipeline.png') });
    // a stage typed and not added is not lost without a word
    await dialog.getByLabel('Nova etapa').fill('Suporte');
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    const discard = page.getByRole('dialog', { name: 'Descartar' });
    await discard.getByRole('button', { name: 'Continuar editando' }).click();
    await expect(dialog.getByLabel('Nova etapa')).toHaveValue('Suporte');
    await dialog.getByLabel('Nova etapa').fill('');
    await dialog.getByRole('button', { name: 'Tornar padrão' }).click();
    const ask = page.getByRole('dialog', { name: 'Tornar padrão' });
    await expect(ask.getByText('Os negócios ficam onde estão.')).toBeVisible();
    await ask.getByRole('button', { name: 'Cancelar' }).click();
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();

    // the other funnel on screen, and the new deal starts in it (criteria 5, 8)
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await expect(selector).toBeVisible();
    await selector.selectOption({ label: 'Pós-venda (0)' });
    await expect(page.getByRole('region', { name: 'Pós-venda' })).toBeVisible();
    await fits(page);
    await page.getByRole('button', { name: 'Novo negócio' }).click();
    const form = page.getByRole('dialog', { name: 'Novo negócio' });
    await form.getByRole('searchbox', { name: 'Buscar contato' }).fill(tag);
    await form.getByRole('button', { name: `${tag} cliente` }).click();
    const title = `${tag} contrato`;
    // where it goes comes filled in, folded under one line that says it (84-new-deal-form 10)
    await form.getByText('Pós-venda · Novo · Ana · sem previsão').click();
    await expect(form.getByLabel('Título')).toHaveValue(`${tag} cliente`);
    await form.getByLabel('Título').fill(title);
    const funnel = form.getByRole('combobox', { name: 'Funil' });
    await expect(funnel.locator('option:checked')).toHaveText('Pós-venda');
    await expect(form.getByLabel('Responsável').locator('option:checked')).toHaveText('Ana');
    // another funnel lists its stages and keeps what was typed
    await funnel.selectOption({ index: 0 });
    await funnel.selectOption({ label: 'Pós-venda' });
    await form.getByLabel('Etapa').selectOption({ label: 'Proposta' });
    await form.getByLabel('Previsão de fechamento').fill('2020-02-29');
    await expect(form.getByLabel('Título')).toHaveValue(title);
    await form.getByRole('button', { name: 'Salvar no funil' }).click();
    await expect(form).toHaveCount(0);

    const card = page.getByRole('region', { name: 'Proposta' }).locator('.card');
    await expect(card).toHaveCount(1);
    await expect(card.getByText('Atrasado, previsto para 29/02/2020')).toBeVisible();
    // remembered for the next visit (criterion 5)
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await expect(selector.locator('option:checked')).toHaveText('Pós-venda (1)');

    // a funnel with a deal is not deleted, and the screen says why (criterion 4)
    await configure(page, 'Funis');
    await page.getByRole('button', { name: 'Editar Pós-venda' }).click();
    const remove = () => moreOption(dialog.locator('header'), 'Excluir funil');
    await remove();
    await expect(dialog.getByText('Este funil tem 1 negócio aberto.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);

    // the deal page: its funnel, every stage by funnel, and the date (criteria 6, 7, 9)
    await card.getByRole('link').click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.locator('.deal-facts')).toContainText('Pós-venda');
    const stage = page.getByRole('combobox', { name: 'Etapa' });
    await expect(stage.locator('optgroup')).toHaveCount(2);
    const first = stage.locator('optgroup').first().locator('option').first();
    await stage.selectOption((await first.getAttribute('value')) as string);
    await expect(page.locator('.activity')).toContainText('(funil Pós-venda) para');
    await expect(page.locator('.deal-facts')).not.toContainText('Pós-venda');
    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    const data = page.getByRole('dialog', { name: 'Editar dados' });
    await data.getByLabel('Previsão de fechamento').fill('');
    await data.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(page.locator('.activity')).toContainText(
      'previsão de fechamento de 29/02/2020 para vazio',
    );
    await expect(page.getByText('Atrasado')).toHaveCount(0);
    await fits(page);

    // now empty, it goes; the remembered funnel is forgotten and the default opens (criterion 5)
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await configure(page, 'Funis');
    await page.getByRole('button', { name: 'Editar Pós-venda' }).click();
    await remove();
    const sure = page.getByRole('dialog', { name: 'Excluir funil' });
    await expect(sure.getByText('Excluir o funil "Pós-venda" e as etapas dele?')).toBeVisible();
    await sure.getByRole('button', { name: 'Excluir' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rows).toHaveCount(1);
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await expect(selector).toHaveCount(0);
    await expect(page.locator('.kanban .card').filter({ hasText: title })).toBeVisible();
  } finally {
    await clean(page, otherWorkspaceId, contact.id);
    await del(page, `/contacts/${contact.id}`);
  }
});

test('deal fields: created in Sales, filled on the deal, apart from the contact ones (12-14)', async ({
  page,
}) => {
  await login(page);
  const tag = `Funis ${test.info().project.name}`;
  const { otherWorkspaceId } = seeded();
  const contact = await post(page, '/contacts', {
    workspaceId: otherWorkspaceId,
    name: `${tag} campos`,
    phone: `55118${String(Date.now()).slice(-8)}`,
  });
  const deal = await post(page, '/deals', { contactId: contact.id, title: `${tag} campos` });
  try {
    await page.goto(`/sales?workspaceId=${otherWorkspaceId}`);
    await configure(page, 'Campos');
    const main = page.getByRole('main');
    await expect(main.getByRole('combobox', { name: 'Workspace' })).toHaveValue(otherWorkspaceId);
    await main.getByRole('button', { name: 'Novo campo' }).click();
    const form = page.getByRole('dialog', { name: 'Novo campo' });
    await form.getByLabel('Nome do campo').fill('Mensalidade');
    await form.getByLabel('Tipo').selectOption({ label: 'Valor em dinheiro' });
    await form.getByRole('button', { name: 'Criar campo' }).click();
    const edit = main.getByRole('button', { name: 'Editar Mensalidade' });
    await expect(edit).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('fields.png') });
    await fits(page);

    await page.goto(`/sales/${deal.id}`);
    // each fact is beside its name or under it, whatever the width
    const size = page.viewportSize() ?? { width: 1280, height: 800 };
    for (const width of [size.width, 1100, 800]) {
      await page.setViewportSize({ width, height: size.height });
      const names = page.locator('.deal-facts dt');
      const values = page.locator('.deal-facts dd');
      await expect(names).toHaveText([
        'Mensalidade',
        'Previsão de fechamento',
        'Responsável',
        'Criado em',
      ]);
      for (let i = 0; i < 4; i++) {
        const name = await names.nth(i).boundingBox();
        const value = await values.nth(i).boundingBox();
        if (!name || !value) throw new Error(`fact ${i} is not on screen at ${width}`);
        const under = value.x === name.x && value.y >= name.y + name.height;
        const beside = value.x >= name.x + name.width && value.y < name.y + name.height;
        expect(under || beside, `${i} at ${width}`).toBe(true);
      }
    }
    await page.setViewportSize(size);
    // everything of the deal in one dialog and one save (85-deal-page criterion 9)
    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    const data = page.getByRole('dialog', { name: 'Editar dados' });
    await data.getByLabel('Mensalidade').fill('muito');
    await data.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(data.getByRole('alert')).toContainText('Mensalidade');
    await data.getByLabel('Mensalidade').fill('1.234,50');
    // typed key by key, the mask groups and completes it (103-platform-currency criteria 7, 8)
    await data.getByLabel('Valor').pressSequentially('2500');
    await expect(data.getByLabel('Valor')).toHaveValue('2.500');
    await data.getByLabel('Mensalidade').focus();
    await expect(data.getByLabel('Valor')).toHaveValue('2.500,00');
    // a change made elsewhere never touches what is being typed, and is not undone by the save
    const other = await page.request.patch(`/api/deals/${deal.id}`, {
      headers: CSRF,
      data: { title: `${tag} outro título` },
    });
    expect(other.status()).toBe(200);
    await expect(page.locator('h1')).toHaveText(`${tag} outro título`);
    await expect(data.getByLabel('Mensalidade')).toHaveValue('1.234,50');
    await page.keyboard.press('Escape');
    const discard = page.getByRole('dialog', { name: 'Descartar' });
    await discard.getByRole('button', { name: 'Continuar editando' }).click();
    await fits(page);
    await page.screenshot({ path: test.info().outputPath('data.png') });
    await data.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(data).toHaveCount(0);
    await expect(page.locator('.deal-facts dd').first()).toHaveText(/R\$\s1\.234,50/);
    await expect(page.locator('.deal-worth')).toHaveText(/R\$\s2\.500,00/);
    await expect(page.locator('h1')).toHaveText(`${tag} outro título`);
    await page.screenshot({ path: test.info().outputPath('no-store.png'), fullPage: true });
    await expect(page.locator('.activity')).toContainText('alterou o campo "Mensalidade"');

    // the deletion says how many deals hold a value (criterion 14)
    // the address there was before (92-sales-tabs)
    await page.goto(`/sales/fields?workspaceId=${otherWorkspaceId}`);
    await expect(page).toHaveURL(`/settings/sales?tab=fields&workspace=${otherWorkspaceId}`);
    await edit.click();
    const field = page.getByRole('dialog', { name: 'Editar Mensalidade' });
    await moreOption(field, 'Excluir');
    const ask = page.getByRole('dialog', { name: 'Excluir' });
    await expect(ask.getByText('será apagado de 1 negócio.')).toBeVisible();
    await ask.getByRole('button', { name: 'Excluir' }).click();
    await expect(main.getByText('Nenhum campo ainda.')).toBeVisible();
  } finally {
    const r = await page.request.get(`/api/deal-fields?workspaceId=${otherWorkspaceId}`);
    for (const f of (await r.json()) as { id: string }[]) await del(page, `/deal-fields/${f.id}`);
    await del(page, `/deals/${deal.id}`);
    await del(page, `/contacts/${contact.id}`);
  }
});
