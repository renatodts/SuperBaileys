import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 49-flow-canvas in the browser (criteria 1-11, 15): the flow as a board, a block added from the
// palette, an arrow made by dragging (desktop) or in the side panel (phone), positions kept after a
// reload, an arrow removed with Delete, and "Testar" lighting the path the conversation took.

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

test('the flow opens as a board, is edited on it and "Testar" lights the path', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  const { companyId } = seeded();
  await login(page);
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId, name: `Quadro ${info.project.name}` },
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
  let tiles = page.getByRole('navigation', { name: 'Blocos' });
  if (phone) {
    await page.getByRole('button', { name: 'Adicionar bloco' }).click();
    tiles = page.getByRole('dialog', { name: 'Adicionar bloco' });
  }
  await tiles.getByRole('button', { name: 'Mensagem', exact: true }).click();
  await expect(blocks).toHaveCount(6);
  const panel = page.getByRole('dialog', { name: 'Mensagem · passo-1' });
  await expect(panel).toBeVisible();
  await panel.getByLabel('Texto').fill('Obrigado, até logo!');
  await expect(node(page, 'passo-1')).toContainText('Obrigado, até logo!');
  await panel.getByRole('button', { name: 'Fechar' }).click();

  // connect "pergunta" → passo-1: by dragging the handle (desktop) or in the panel (criteria 7, 8)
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

  // "Testar" lights the blocks and arrows the conversation passed (criterion 11)
  await page
    .getByRole('toolbar', { name: 'Quadro do fluxo' })
    .getByRole('button', { name: 'Testar' })
    .click();
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByRole('button', { name: 'Começar teste' }).click();
  await expect(tester.locator('.tline.bot').first()).toContainText('Como podemos ajudar?');
  await tester.getByLabel('Resposta do cliente').fill('1');
  await tester.getByRole('button', { name: 'Enviar' }).click();
  await expect(tester).toContainText('Caminho: menu → msg → pergunta');
  if (phone) await tester.getByRole('button', { name: 'Ver no fluxo' }).click();
  await expect(node(page, 'msg').locator('.cv-block.lit')).toBeVisible();
  await expect(node(page, 'pergunta').locator('.cv-block.waiting')).toContainText('Aguardando');
  await expect(edge(page, 'menu:opt:0')).toHaveClass(/lit/);
  await expect(edge(page, 'menu:opt:1')).not.toHaveClass(/lit/);
  await expect(node(page, 'humano').locator('.cv-block.lit')).toHaveCount(0);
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
  }
});

// 57-flow-deal-step (criteria 1, 2, 13): the "Negócio" block, its panel and what "Testar" says.
test('a "Negócio" block is filled in its panel, saved and tested without creating a deal', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  const { companyId } = seeded();
  await login(page);
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId, name: `Negócio ${info.project.name}` },
  });
  const { id } = (await created.json()) as { id: string };
  await page.request.patch(`/api/bot-agents/${id}`, {
    headers: CSRF,
    data: { flow: { version: 2, start: 'oi', steps: { oi: { type: 'message', text: 'Oi!' } } } },
  });
  const totalOf = async () =>
    JSON.stringify(
      (
        (await (await page.request.get(`/api/board?companyId=${companyId}`)).json()) as {
          stages: { count: number }[];
        }
      ).stages.map((s) => s.count),
    );
  const before = await totalOf();

  await page.goto(`/bots/${id}`);
  let tiles = page.getByRole('navigation', { name: 'Blocos' });
  if (phone) {
    await page.getByRole('button', { name: 'Adicionar bloco' }).click();
    tiles = page.getByRole('dialog', { name: 'Adicionar bloco' });
  }
  await tiles.getByRole('button', { name: 'Negócio', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Negócio · passo-1' });
  await panel.getByLabel('Título', { exact: true }).fill('Pedido da loja');
  await panel.getByLabel('Como preencher o valor').selectOption('text');
  await panel.getByLabel('Valor em reais').fill('1.234,56');
  await panel.getByLabel('Etapa do funil').selectOption({ label: 'Proposta' });
  await expect(node(page, 'passo-1')).toContainText('Pedido da loja · Proposta');
  // the agent is asked for only while the AI fills a field
  await expect(panel.getByText('Agente de IA', { exact: true })).toHaveCount(0);
  await panel.getByLabel('Como preencher o título').selectOption('ai');
  await expect(panel.getByText(/agente de IA/i).first()).toBeVisible();
  await noSideScroll(page);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/deal-${info.project.name}.png` });
  }
  await panel.getByLabel('Como preencher o título').selectOption('text');
  await panel.getByLabel('Título', { exact: true }).fill('Pedido da loja');
  await panel.getByRole('button', { name: 'Começar aqui' }).click();
  await panel.getByLabel('Vai para').selectOption('oi');
  await panel.getByRole('button', { name: 'Fechar' }).click();
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();

  await page
    .getByRole('toolbar', { name: 'Quadro do fluxo' })
    .getByRole('button', { name: 'Testar' })
    .click();
  const tester = page.getByRole('complementary', { name: 'Testar' });
  await tester.getByRole('button', { name: 'Começar teste' }).click();
  await expect(tester).toContainText(
    'Criaria o negócio Pedido da loja na etapa Proposta, R$ 1.234,56',
  );
  await expect(tester).toContainText('Caminho: passo-1 → oi');
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/deal-test-${info.project.name}.png` });
  }
  expect(await totalOf()).toBe(before);
});
