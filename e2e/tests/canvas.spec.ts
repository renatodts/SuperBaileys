import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 49-flow-canvas in the browser (criteria 1-11, 15): the flow as a board, a block added from the
// palette, an arrow made by dragging (desktop) or in the side panel (phone), positions kept after a
// reload, an arrow removed with Delete, and "Test" lighting the path the conversation took,
// with what each step did.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const edge = (page: Page, id: string) => page.locator(`.react-flow__edge[data-id="${id}"]`);

test('the flow opens as a board, is edited on it and "Test" lights the path', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  const { workspaceId } = seeded();
  await login(page);
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { workspaceId, name: `Quadro ${info.project.name}` },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const saved = await page.request.patch(`/api/bot-agents/${id}`, {
    headers: CSRF,
    data: {
      flow: {
        version: 2,
        start: 'menu',
        steps: {
          menu: {
            type: 'menu',
            text: 'Como podemos ajudar?',
            options: [
              { label: 'Comprar', next: 'msg' },
              { label: 'Suporte', next: 'humano' },
            ],
          },
          msg: { type: 'message', text: 'Ótimo!', next: 'pergunta' },
          pergunta: { type: 'question', text: 'Seu e-mail?', save: { to: 'var', name: 'email' } },
          humano: { type: 'handoff', text: 'Já chamo alguém.' },
        },
      },
    },
  });
  expect(saved.ok()).toBe(true);

  // the canvas jumps instead of gliding, so a box read is where the block stays
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/bots/${id}`);
  // the trigger, one block per step, one arrow per connected output (criteria 1, 2)
  await expect(page.getByRole('button', { name: /^Gatilho/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Menu · menu, Início' })).toBeVisible();
  await expect(node(page, 'menu')).toContainText('1. Comprar');
  await expect(node(page, 'pergunta')).toContainText('Fim do fluxo (atendente assume)');
  await expect(edge(page, '$trigger:start')).toHaveCount(1);
  await expect(edge(page, 'menu:opt:0')).toHaveCount(1);
  await expect(edge(page, 'menu:opt:1')).toHaveCount(1);
  await noSideScroll(page);

  // the palette: a click adds a block and opens its panel (criterion 6)
  const blocks = page.locator('.react-flow__node');
  await expect(blocks).toHaveCount(5);
  await page.getByRole('button', { name: 'Adicionar bloco', exact: true }).click();
  const tiles = page.getByRole('navigation', { name: 'Blocos' });
  await tiles.getByRole('button', { name: 'Mensagem', exact: true }).click();
  await expect(blocks).toHaveCount(6);
  const panel = page.getByRole('dialog', { name: 'Mensagem · passo-1' });
  await expect(panel).toBeVisible();
  await panel.getByLabel('Texto').fill('Obrigado, até logo!');
  await expect(node(page, 'passo-1')).toContainText('Obrigado, até logo!');
  await panel.getByRole('button', { name: 'Fechar' }).click();

  // connect the question to the new step: by dragging the handle (desktop) or in the panel (criteria 7, 8)
  if (phone) {
    await page.getByRole('button', { name: /^Pergunta · pergunta/ }).click();
    const p = page.getByRole('dialog', { name: 'Pergunta · pergunta' });
    await p.getByRole('combobox', { name: 'Vai para' }).selectOption('passo-1');
    await p.getByRole('button', { name: 'Fechar' }).click();
  } else {
    await page.locator('.cv-board').scrollIntoViewIfNeeded();
    const from = await node(page, 'pergunta').locator('.react-flow__handle.source').boundingBox();
    const to = await node(page, 'passo-1').locator('.react-flow__handle.target').boundingBox();
    if (!from || !to) throw new Error('no box');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    // and move a block: its position is stored on save (criterion 9)
    const box = await node(page, 'humano').boundingBox();
    if (!box) throw new Error('no box');
    await page.mouse.move(box.x + 30, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + 132, { steps: 10 });
    await page.mouse.up();
  }
  await expect(edge(page, 'pergunta:next')).toHaveCount(1);
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();

  const stored = (await (await page.request.get(`/api/bot-agents/${id}`)).json()) as {
    flow: { steps: Record<string, { next?: string }> };
    layout: { nodes: Record<string, { x: number; y: number }> } | null;
  };
  expect(stored.flow.steps.pergunta?.next).toBe('passo-1');
  expect(Object.keys(stored.layout?.nodes ?? {}).sort()).toEqual(
    ['$trigger', 'humano', 'menu', 'msg', 'passo-1', 'pergunta'].sort(),
  );

  // a reload keeps the blocks where they were (criterion 9)
  await page.reload();
  await expect(edge(page, 'pergunta:next')).toHaveCount(1);
  await expect(node(page, 'passo-1')).toBeVisible();
  // each block is drawn at its stored position (review 6)
  for (const [nid, at] of Object.entries(stored.layout?.nodes ?? {})) {
    if (nid === '$trigger') continue;
    await expect(node(page, nid)).toHaveAttribute(
      'style',
      new RegExp(`translate\\(${at.x}px, ${at.y}px\\)`),
    );
  }

  // "Test" lights the blocks and arrows the conversation passed (criterion 11)
  await page.getByRole('button', { name: 'Testar', exact: true }).click();
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByRole('button', { name: 'Começar teste' }).click();
  await expect(tester.locator('.tline.bot').first()).toContainText('Como podemos ajudar?');
  await tester.getByLabel('Resposta do cliente').fill('1');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  // the trace: one entry per step, and the way back to its block (116-flow-test-trace)
  await expect(tester.locator('.tline.bot').last()).toContainText('Seu e-mail?');
  await tester.getByRole('button', { name: 'Rastreio' }).click();
  const entries = tester.locator('.trace-line');
  await expect(entries).toHaveCount(4);
  await entries.nth(3).click();
  await tester.getByRole('button', { name: 'Ver no fluxo' }).click();
  await expect(node(page, 'msg').locator('.cv-block.lit')).toBeVisible();
  await expect(node(page, 'pergunta').locator('.cv-block.waiting')).toContainText('Aguardando');
  await expect(edge(page, 'menu:opt:0')).toHaveClass(/lit/);
  await expect(edge(page, 'menu:opt:1')).not.toHaveClass(/lit/);
  await expect(node(page, 'humano').locator('.cv-block.lit')).toHaveCount(0);
  // a box over the step opens its entry
  await expect(page.locator('.cv-trace')).toHaveCount(3);
  await node(page, 'menu').locator('.cv-trace').click();
  await expect(tester.locator('.trace-line[aria-expanded="true"]')).toBeVisible();
  if (phone) await tester.getByRole('button', { name: 'Ver no fluxo' }).click();
  await noSideScroll(page);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/canvas-${info.project.name}.png`,
      fullPage: true,
    });
  }

  // an arrow selected on the board goes with Delete (criterion 8)
  if (!phone) {
    await edge(page, 'pergunta:next').dispatchEvent('click');
    await page.keyboard.press('Delete');
    await expect(edge(page, 'pergunta:next')).toHaveCount(0);
    await expect(node(page, 'pergunta')).toContainText('Fim do fluxo (atendente assume)');

    // the keys: undo brings it back, a copy is added and undone, and the guard keeps what is not
    // saved (98-flow-editor-full-page)
    await page.keyboard.press('ControlOrMeta+z');
    await expect(edge(page, 'pergunta:next')).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.getByText('6 selecionados')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(blocks).toHaveCount(11);
    await page.getByRole('link', { name: 'Voltar' }).click();
    const leave = page.getByRole('dialog', { name: 'Sair sem salvar?' });
    await leave.getByRole('button', { name: 'Cancelar' }).click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(blocks).toHaveCount(6);
    await expect(page.getByText('Não salvo')).toHaveCount(0);

    // an arrow dropped on nothing asks which block goes there; the test's panel lies over that spot
    await page
      .getByRole('dialog', { name: 'Testar' })
      .getByRole('button', { name: 'Fechar' })
      .click();
    // the whole flow again: the trace had brought one block near
    await page.keyboard.press('Shift+1');
    await page.waitForTimeout(300);
    const out = await node(page, 'passo-1').locator('.react-flow__handle.source').boundingBox();
    if (!out) throw new Error('no box');
    await page.mouse.move(out.x + out.width / 2, out.y + out.height / 2);
    await page.mouse.down();
    await page.mouse.move(out.x - 80, out.y + 110, { steps: 10 });
    await page.mouse.up();
    await expect(
      page.getByRole('dialog', { name: 'Adicionar bloco' }).getByRole('searchbox'),
    ).toBeFocused();
    await page.keyboard.type('encerrar');
    await page.keyboard.press('Enter');
    await expect(edge(page, 'passo-1:next')).toHaveCount(1);
    // Delete does nothing to an arrow an undo already took away, so the redo stays
    await page.keyboard.press('Escape');
    await edge(page, 'passo-1:next').dispatchEvent('click');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(edge(page, 'passo-1:next')).toHaveCount(0);
    await page.keyboard.press('Delete');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(edge(page, 'passo-1:next')).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+s');
    await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();
  }
});

// 96-flow-variables (criteria 1 to 4, 7 to 9): a text marks its variables, the list gives the ones
// the step can use, a name nothing fills is refused with its block open, and Remove is in the menu.
test('a variable is picked from the list and an unknown one is refused on save @phone', async ({
  page,
}, info) => {
  const { workspaceId } = seeded();
  await login(page);
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { workspaceId, name: `Variáveis ${info.project.name}` },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const saved = await page.request.patch(`/api/bot-agents/${id}`, {
    headers: CSRF,
    data: {
      flow: {
        version: 2,
        start: 'pergunta',
        steps: {
          pergunta: {
            type: 'question',
            text: 'Qual é o número do pedido?',
            save: { to: 'var', name: 'pedido' },
            next: 'msg',
          },
          msg: { type: 'message', text: 'Oi, {{nome}}! Vou olhar o pedido ' },
        },
      },
    },
  });
  expect(saved.ok()).toBe(true);
  const shot = async (name: string) => {
    if (!process.env.E2E_SHOTS) return;
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${info.project.name}.png` });
  };

  await page.goto(`/bots/${id}`);
  await expect(node(page, 'msg').locator('mark')).toHaveText('{{nome}}');
  await page.getByRole('button', { name: 'Mensagem · msg' }).click();
  const panel = page.getByRole('dialog', { name: 'Mensagem · msg' });
  const text = panel.getByLabel('Texto', { exact: true });
  const list = page.getByRole('listbox', { name: 'Variáveis' });

  // typing "{{" opens the list inside the window; Esc closes only the list
  await text.press('ControlOrMeta+End');
  await text.pressSequentially('{{');
  await expect(list.getByRole('option', { name: /pedido/ })).toBeVisible();
  const box = await list.boundingBox();
  const size = page.viewportSize();
  if (!box || !size) throw new Error('no box');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  await shot('list');
  await text.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(panel).toBeVisible();
  await text.pressSequentially('ped');
  await list.getByRole('option', { name: /pedido/ }).click();
  await expect(text).toHaveValue('Oi, {{nome}}! Vou olhar o pedido {{pedido}}');
  await expect(list).toHaveCount(0);

  // a name nothing fills: marked, and the save is refused with its block open
  await text.pressSequentially(' {{cpf}}');
  await expect(panel.locator('mark.bad')).toHaveText('{{cpf}}');
  await shot('unknown');
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(panel).toBeVisible();
  await expect(page.getByText(/cpf/).first()).toBeVisible();
  await shot('refused');
  await text.press('ControlOrMeta+End');
  for (let i = 0; i < ' {{cpf}}'.length; i += 1) await text.press('Backspace');
  await expect(panel.locator('mark.bad')).toHaveCount(0);

  // Remove is in the menu beside Close
  await panel.getByRole('button', { name: /^Mais opções de/ }).click();
  const remove = page.getByRole('menuitem', { name: 'Remover' });
  await expect(remove).toBeVisible();
  await shot('menu');
  await page.keyboard.press('Escape');
  await expect(remove).toHaveCount(0);
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Mensagem · msg' }).click();
  await panel.getByRole('button', { name: /^Mais opções de/ }).click();
  await remove.click();
  await expect(node(page, 'msg')).toHaveCount(0);
});
