import { expect, type Page, test } from '@playwright/test';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 58-inbox-queues in the browser: queues in Settings, a number's queue, the inbox filter, moving a
// conversation, and the switch of round-robin. The round-robin itself runs in the worker, which
// the suite does not start: `packages/db/test/queues.test.ts` covers it.

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function makeQueue(page: Page, name: string, over: Record<string, unknown> = {}) {
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string } };
  const res = await page.request.post('/api/queues', {
    headers: CSRF,
    data: {
      companyId: s.companyId,
      name,
      autoAssign: false,
      maxOpen: 20,
      memberIds: [me.user.id],
      ...over,
    },
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
const removeQueue = (page: Page, id: string) =>
  page.request.delete(`/api/queues/${id}`, { headers: CSRF });

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

test('an admin creates, edits and deletes a queue; a number feeds it (1, 3, 4)', async ({
  page,
}, info) => {
  await login(page);
  await page.goto('/settings/service?tab=queues');
  const area = page.getByRole('main');
  await area.getByRole('combobox', { name: 'Empresa' }).selectOption(s.companyId);
  const name = `Vendas ${info.project.name} ${info.retry}`;
  await area.getByRole('button', { name: 'Nova fila' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova fila' });
  await dialog.getByLabel('Nome').fill(name);
  await dialog.getByRole('combobox', { name: 'Pessoas' }).fill('Ana');
  await dialog.getByRole('option', { name: 'Ana' }).first().click();
  // out of the box, so its list closes
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Limite de conversas abertas por pessoa')).toHaveCount(0);
  await dialog.getByRole('switch', { name: 'Distribuir automaticamente' }).click();
  await dialog.getByLabel('Limite de conversas abertas por pessoa').fill('5');
  await page.screenshot({ path: info.outputPath('queue-dialog.png') });
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog).toBeHidden();
  const row = area.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Automática');
  await expect(row).toContainText('Ana');

  await row.getByRole('button', { name: `Editar ${name}` }).click();
  const edit = page.getByRole('dialog', { name: `Editar ${name}` });
  await expect(edit.getByLabel('Limite de conversas abertas por pessoa')).toHaveValue('5');
  await edit.getByRole('switch', { name: 'Distribuir automaticamente' }).click();
  await edit.getByRole('button', { name: 'Salvar' }).click();
  await expect(row).toContainText('Manual');
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('queues-team.png') });

  await page.goto('/numbers');
  const pick = page.getByRole('combobox', { name: /^Fila: / }).first();
  await pick.selectOption({ label: name });
  await expect(pick).toBeEnabled();
  await page.reload();
  await expect(pick.locator('option:checked')).toHaveText(name);
  await noSideScroll(page);
  await page.screenshot({ path: info.outputPath('queues-numbers.png') });

  await page.goto('/settings/service?tab=queues');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: `Editar ${name}` }).click();
  await edit.getByRole('button', { name: 'Excluir' }).click();
  await page.getByRole('dialog', { name: 'Excluir', exact: true }).locator('button.danger').click();
  await expect(row).toHaveCount(0);
  await page.goto('/numbers');
  await expect(page.getByRole('link', { name: 'Criar fila' }).first()).toBeVisible();
});

test('a conversation moves to a queue and the list filters by it (5, 7)', async ({
  page,
}, info) => {
  await login(page);
  const name = `Suporte ${info.project.name} ${info.retry}`;
  const id = await makeQueue(page, name);
  try {
    await page.goto(`/?c=${s.secondConversationId}`);
    const chat = page.getByRole('region', { name: 'Conversa', exact: true });
    await chatAction(page, 'Transferir');
    const dialog = page.getByRole('dialog', { name: 'Transferir conversa' });
    await page.screenshot({ path: info.outputPath('queue-transfer.png') });
    await dialog.getByRole('button', { name }).click();
    await expect(chat).toContainText(`Ana transferiu para a fila ${name}`);
    await expect(chat.locator('header')).toContainText(`Fila ${name}`);
    await expect(chat.locator('header')).toContainText('Aguardando');

    await page.goto('/');
    const filter = page.getByRole('combobox', { name: 'Fila' });
    const rows = page.locator('.thread-row');
    await filter.selectOption({ label: name });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(name);
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-filter.png') });
    await filter.selectOption('mine');
    await expect(rows).toHaveCount(1);
    await filter.selectOption('none');
    await expect(rows.first()).toBeVisible();
    await expect(rows.filter({ hasText: name })).toHaveCount(0);
  } finally {
    await page.request.post(`/api/conversations/${s.secondConversationId}/take`, {
      headers: CSRF,
      data: {},
    });
    await removeQueue(page, id);
  }
  // no queue left: no control (7)
  await page.reload();
  await expect(page.locator('.thread-row').first()).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Fila' })).toHaveCount(0);
});

test('who receives by turns has a switch, and reads when they are at the limit (18, 23)', async ({
  page,
}, info) => {
  await login(page);
  const beat = page.waitForRequest((r) => r.url().endsWith('/api/me/presence'));
  await page.goto('/');
  // the panel in use says so, on any page (10)
  await beat;
  await expect(page.locator('.thread-row').first()).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Receber conversas' })).toHaveCount(0);
  // Ana already has open conversations in the seed
  const id = await makeQueue(page, `Rodízio ${info.project.name} ${info.retry}`, {
    autoAssign: true,
    maxOpen: 1,
  });
  try {
    await page.reload();
    const receive = page.getByRole('switch', { name: 'Receber conversas' });
    await expect(receive).toBeChecked();
    await expect(page.locator('.receiving')).toContainText('limite de conversas abertas');
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-receiving.png') });
    await receive.click();
    await expect(receive).not.toBeChecked();
    await expect(page.locator('.receiving')).not.toContainText('limite');
    await page.reload();
    await expect(receive).not.toBeChecked();
    await receive.click();
    await expect(receive).toBeChecked();
  } finally {
    await removeQueue(page, id);
  }
});

test('a flow sends customers to a queue: block, AI chat, "Testar" and the deletion (74-flow-queue-step 1, 2, 11, 13)', async ({
  page,
}, info) => {
  await login(page);
  const tag = `${info.project.name} ${info.retry}`;
  const create = async (path: string, data: object) => {
    const r = await page.request.post(`/api${path}`, {
      headers: CSRF,
      data: { companyId: s.companyId, ...data },
      failOnStatusCode: true,
    });
    return ((await r.json()) as { id: string }).id;
  };
  const queue = `Suporte fluxo ${tag}`;
  const queueId = await makeQueue(page, queue);
  const ai = await create('/ai-agents', { name: `Fila IA ${tag}` });
  const bot = await create('/bot-agents', { name: `Fila ${tag}` });
  try {
    await page.request.patch(`/api/bot-agents/${bot}`, {
      headers: CSRF,
      data: {
        flow: {
          version: 2,
          start: 'p',
          steps: {
            p: { type: 'question', text: 'Seu nome?', save: { to: 'var', name: 'n' }, next: 'f' },
            f: { type: 'handoff', text: 'Já chamo alguém' },
            ia: { type: 'ai', agentId: ai, goal: 'Ajudar', routes: [] },
          },
        },
      },
      failOnStatusCode: true,
    });
    await page.goto(`/bots/${bot}`);
    const block = page.locator('.react-flow__node[data-id="f"]');
    await block.click();
    const handoff = page.getByRole('dialog', { name: 'Transferir para atendente · f' });
    await handoff.getByRole('combobox', { name: 'Tipo do passo' }).selectOption('queue');
    const panel = page.getByRole('dialog', { name: 'Transferir para fila · f' });
    const pick = panel.getByRole('combobox', { name: 'Fila', exact: true });
    await expect(pick.locator('option:checked')).toHaveText('Escolha');
    await pick.selectOption({ label: queue });
    await expect(block).toContainText(queue);
    await expect(panel.getByLabel('Mensagem antes de transferir')).toHaveValue('Já chamo alguém');
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('flow-queue-block.png') });
    await panel.getByRole('button', { name: 'Fechar' }).click();

    await page.getByRole('button', { name: /^Chat com IA · ia/ }).click();
    const chat = page.getByRole('dialog', { name: 'Chat com IA · ia' });
    const own = chat.getByRole('combobox', { name: 'Fila do atendente' });
    await expect(own.locator('option:checked')).toHaveText('Sem fila específica');
    await own.selectOption({ label: queue });
    await own.scrollIntoViewIfNeeded();
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('flow-queue-ai.png') });
    await chat.getByRole('button', { name: 'Fechar' }).click();

    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();
    await page
      .getByRole('toolbar', { name: 'Quadro do fluxo' })
      .getByRole('button', { name: 'Testar' })
      .click();
    const tester = page.getByRole('complementary', { name: 'Testar' });
    await tester.getByRole('button', { name: 'Começar teste' }).click();
    await expect(tester).toContainText('Seu nome?');
    await tester.getByRole('textbox').fill('Bia');
    await page.keyboard.press('Enter');
    await expect(tester).toContainText(`transferiu para a fila ${queue}`);
    await page.screenshot({ path: info.outputPath('flow-queue-tester.png') });

    await page.goto('/settings/service?tab=queues');
    const area = page.getByRole('main');
    await area.getByRole('combobox', { name: 'Empresa' }).selectOption(s.companyId);
    await area
      .getByRole('row', { name: new RegExp(queue) })
      .getByRole('button', { name: `Editar ${queue}` })
      .click();
    await page
      .getByRole('dialog', { name: `Editar ${queue}` })
      .getByRole('button', { name: 'Excluir' })
      .click();
    const ask = page.getByRole('dialog', { name: 'Excluir', exact: true });
    await expect(ask).toContainText(`Fluxos que enviam clientes para cá: Fila ${tag}.`);
    await page.screenshot({ path: info.outputPath('flow-queue-delete.png') });
    await ask.locator('button.danger').click();
    await expect(area.getByRole('row', { name: new RegExp(queue) })).toHaveCount(0);

    // the block says that its queue is gone
    await page.goto(`/bots/${bot}`);
    await expect(block).toContainText('Fila não encontrada');
  } finally {
    await page.request.delete(`/api/bot-agents/${bot}`, { headers: CSRF });
    await page.request.delete(`/api/ai-agents/${ai}`, { headers: CSRF });
    await removeQueue(page, queueId);
  }
});

test('a queue has its own bot, and every screen says that it answers (75-queue-bot 1, 13)', async ({
  page,
}, info) => {
  await login(page);
  const tag = `${info.project.name} ${info.retry}`;
  const queue = `Pedidos ${tag}`;
  const name = `Vendedor ${tag}`;
  const queueId = await makeQueue(page, queue);
  const made = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId: s.companyId, name },
    failOnStatusCode: true,
  });
  const bot = ((await made.json()) as { id: string }).id;
  let fed: string | undefined;
  try {
    await page.goto('/settings/service?tab=queues');
    const area = page.getByRole('main');
    await area.getByRole('combobox', { name: 'Empresa' }).selectOption(s.companyId);
    const row = area.getByRole('row', { name: new RegExp(queue) });
    await row.getByRole('button', { name: `Editar ${queue}` }).click();
    const edit = page.getByRole('dialog', { name: `Editar ${queue}` });
    await edit.getByRole('combobox', { name: 'Bot' }).selectOption({ label: name });
    await expect(edit).toContainText('Quem já está esperando não recebe mensagem.');
    await expect(edit).toContainText('Este bot está desligado');
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-bot-form.png') });
    await edit.getByRole('button', { name: 'Salvar' }).click();
    await expect(edit).toBeHidden();
    await expect(row).toContainText(name);
    await expect(row).toContainText('Inativo');
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-bot-list.png') });

    // its page says where it is in use, and switched on it answers
    await page.request.patch(`/api/bot-agents/${bot}`, {
      headers: CSRF,
      data: {
        active: true,
        entry: { mode: 'after_minutes', minutes: 3 },
        flow: { version: 2, start: 'f', steps: { f: { type: 'handoff', text: 'Já chamo' } } },
      },
      failOnStatusCode: true,
    });
    await page.goto(`/bots/${bot}`);
    await expect(page.getByRole('region', { name: 'Onde está em uso' })).toContainText(
      `Fila ${queue}`,
    );
    await page.goto('/bots');
    await page.getByRole('combobox', { name: 'Empresa' }).selectOption(s.companyId);
    await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText(queue);
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-bot-bots.png') });

    await page.goto('/numbers');
    const pick = page.getByRole('combobox', { name: /^Fila: / }).first();
    await pick.selectOption({ label: queue });
    await expect(pick).toBeEnabled();
    fed = queue;
    await expect(page.getByText(`Na fila ${queue}, quem atende é ${name}.`)).toBeVisible();
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-bot-number.png') });

    await page.goto(`/?c=${s.secondConversationId}`);
    await chatAction(page, 'Transferir');
    const dialog = page.getByRole('dialog', { name: 'Transferir conversa' });
    await expect(dialog.getByRole('button', { name: queue })).toContainText(
      `O bot ${name} atende o cliente depois de 3 min, se ninguém assumir.`,
    );
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath('queue-bot-transfer.png') });
  } finally {
    if (fed) {
      await page.goto('/numbers');
      await page
        .getByRole('combobox', { name: /^Fila: / })
        .first()
        .selectOption('');
    }
    await removeQueue(page, queueId);
    await page.request.delete(`/api/bot-agents/${bot}`, { headers: CSRF });
  }
});
