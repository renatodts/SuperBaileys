import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, moreOption, seeded } from '../fixtures.js';

// 50-bot-builder in the browser: a question with choices, the preview, "See on the canvas", "Apply",
// a change to an existing agent and "Undo" (criteria 1, 5, 10-17, 21), against a fake
// OpenAI-compatible provider on 127.0.0.1. Runs at 1280x800 and 390x844.

const CSRF = { 'x-sb-csrf': '1' };
const KEY = 'sk-e2e-0000000000005050';

let server: http.Server;
let base = '';

interface Asked {
  model: string;
  messages: { role: string; content: string | null }[];
  tools?: { function: { name: string } }[];
}

/** What the fake model does next, from the person's last message. The model id carries the size. */
function answer({ model, messages, tools }: Asked): { tool?: [string, unknown]; text?: string } {
  // the reader of a proposal (104-builder-review), which gets other tools and no conversation of its own
  if (tools?.some((t) => t.function.name === 'verdict')) {
    return {
      tool: [
        'verdict',
        {
          requests: [
            { text: 'Conversar e vender velas', state: 'done' },
            { text: 'Passar para uma pessoa quando o cliente pedir', state: 'done' },
          ],
          problems: [],
        },
      ],
    };
  }
  const tag = model.replace('modelo-', '');
  const said = messages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
  const prompt = messages.find((m) => m.role === 'system')?.content ?? '';
  if (said.includes('mais formal')) {
    const alias = /^(?:- )?(A\d+) "Vendedora/m.exec(
      prompt
        .split('\n')
        .filter((l) => l.includes(`"Vendedora ${tag}"`))
        .join('\n'),
    )?.[1];
    return {
      tool: [
        'propose',
        {
          summary: 'Deixei o tom mais formal.',
          agents: [{ target: alias, instructions: 'Venda velas. Trate o cliente por senhor.' }],
        },
      ],
    };
  }
  if (said.includes('saudação')) {
    const alias = new RegExp(`(F\\d+) "Loja ${tag}"`).exec(prompt)?.[1];
    return {
      tool: [
        'propose',
        {
          summary: 'Troquei a saudação.',
          flows: [
            {
              target: alias,
              steps: [{ id: 'oi', type: 'message', text: 'Bem-vindo!', next: 'ia' }],
            },
          ],
        },
      ],
    };
  }
  if (said === 'Amigável') {
    return {
      tool: [
        'propose',
        {
          summary: 'Montei um bot que conversa e passa para uma pessoa.',
          agents: [
            {
              target: 'new:v',
              name: `Vendedora ${tag}`,
              instructions: 'Venda velas. Seja amigável.',
            },
          ],
          flows: [
            {
              target: 'new:b',
              name: `Loja ${tag}`,
              start: 'oi',
              steps: [
                { id: 'oi', type: 'message', text: 'Oi! Que bom te ver aqui.', next: 'ia' },
                {
                  id: 'ia',
                  type: 'ai',
                  agentId: 'new:v',
                  goal: 'Vender velas',
                  routes: [{ name: 'pessoa', when: 'pedir uma pessoa', next: 'humano' }],
                },
                { id: 'humano', type: 'handoff' },
              ],
            },
          ],
          missing: ['Etiqueta “VIP”: crie em CRM › Etiquetas.'],
        },
      ],
    };
  }
  return {
    tool: ['ask', { question: 'Qual tom o bot deve usar?', options: ['Formal', 'Amigável'] }],
  };
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      // as most providers do: only LiteLLM knows the address that says which models accept images
      if ((req.url ?? '').endsWith('/model/info')) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if ((req.url ?? '').endsWith('/models')) {
        res.end(JSON.stringify({ object: 'list', data: [] }));
        return;
      }
      const next = answer(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Asked);
      const message = next.tool
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: next.tool[0], arguments: JSON.stringify(next.tool[1]) },
              },
            ],
          }
        : { role: 'assistant', content: next.text };
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message, finish_reason: next.tool ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 6 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_MASTER_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

/** Review pictures, only when asked for: E2E_SHOTS=<folder>. */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

const openBuilder = async (page: Page) => {
  await page.getByRole('button', { name: 'Criar com IA' }).click();
  const panel = page.getByRole('dialog', { name: 'Criar com IA' });
  await expect(panel).toBeVisible();
  return panel;
};

test('builds a bot by conversation, changes it and undoes it', async ({ page }, info) => {
  // the longest walk of the suite: a busy runner takes it past the usual limit
  test.slow();
  // a retry meets what the first try left behind: its names are its own
  const tag = info.retry ? `${info.project.name}-r${info.retry}` : info.project.name;
  const phone = info.project.name === 'phone';
  const { companyId } = seeded();
  await login(page);
  const conn = await page.request.post('/api/ai-connections', {
    headers: CSRF,
    data: {
      name: `Builder ${tag}`,
      preset: 'custom',
      baseUrl: base,
      apiKey: KEY,
      defaultModel: `modelo-${tag}`,
    },
  });
  expect(conn.status()).toBe(201);

  await page.goto('/bots');
  const picker = page.getByRole('combobox', { name: 'Workspace' });
  if (await picker.isVisible()) await picker.selectOption(companyId);
  let panel = await openBuilder(page);
  await expect(panel).toContainText('Conte como o bot deve atender.');
  // other specs leave connections behind: pick this one's model
  const models = panel.getByRole('combobox', { name: 'Modelo' });
  await expect(panel.getByRole('button', { name: 'Enviar' })).toBeVisible();
  await page.waitForTimeout(500);
  if (await models.isVisible()) {
    await models.selectOption({ label: `modelo-${tag} (Builder ${tag})` });
  }

  // a question with choices; a tap on one answers it (criterion 10)
  await panel.getByLabel('Mensagem para a IA').fill('Quero um bot que venda velas');
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(panel).toContainText('Qual tom o bot deve usar?');
  await expect(panel.getByLabel('Mensagem para a IA')).toHaveValue('');
  await shot(page, `${tag}-1-question`);
  await panel.getByRole('button', { name: 'Amigável' }).click();

  // the preview: + created, ⚠ missing, nothing stored yet (criteria 11, 12, 16)
  const preview = page.getByRole('region', { name: 'Prévia das mudanças' });
  await expect(preview).toContainText(`Fluxo “Loja ${tag}” será criado`);
  await expect(preview).toContainText(`Agente de IA “Vendedora ${tag}” será criado`);
  await expect(preview).toContainText('Etiqueta “VIP”');
  // the proposal was checked, and what is missing keeps it from saying that all is done
  await expect(panel).toContainText('Conferido, mas há avisos na prévia.');
  await expect(panel.getByRole('button', { name: 'Amigável' })).toBeDisabled();
  await preview.scrollIntoViewIfNeeded();
  await shot(page, `${tag}-2-preview`);
  await noSideScroll(page);

  // the conversation and its proposal survive a reload (criterion 14)
  await page.reload();
  await expect(page.locator('td a', { hasText: `Loja ${tag}` })).toHaveCount(0);
  panel = await openBuilder(page);
  await expect(panel).toContainText('Quero um bot que venda velas');

  // "See on the canvas" of a new flow: a read-only board with the new blocks lit (criterion 13)
  await preview.getByRole('button', { name: 'Ver no canvas' }).click();
  const board = page.getByRole('dialog', { name: `Prévia de Loja ${tag}` });
  await expect(board.locator('.react-flow__node')).toHaveCount(4);
  await expect(board.locator('.cv-block.proposed')).toHaveCount(3);
  await page.waitForTimeout(400);
  await shot(page, `${tag}-3-canvas`);
  await board.getByRole('button', { name: 'Fechar' }).click();

  await preview.getByRole('button', { name: 'Aplicar' }).click();
  await expect(panel).toContainText('Mudanças aplicadas. Escolha este bot na página Dispositivos');
  await expect(preview).toHaveCount(0);
  await shot(page, `${tag}-4-applied`);

  // the new bot is off and linked to nothing (criterion 17)
  await panel.getByRole('link', { name: `Loja ${tag}` }).click();
  await expect(page.getByRole('heading', { name: `Loja ${tag}` })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Ativo' })).not.toBeChecked();
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await noSideScroll(page);

  // a change to the flow on screen shows on its own board, and nothing is saved (criterion 13)
  panel = await openBuilder(page);
  await panel.getByLabel('Mensagem para a IA').fill('troque a saudação');
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(preview).toContainText('~ Mensagem · oi (mudou)');
  await expect(panel).toContainText('Conferido: faz tudo o que você pediu.');
  await preview.getByRole('button', { name: 'Ver no canvas' }).click();
  const flow = page.getByRole('region', { name: 'Fluxo', exact: true });
  await expect(flow).toContainText('Prévia da IA');
  await expect(flow.locator('.cv-block.proposed:visible')).toHaveCount(1);
  await expect(flow.locator('.cv-block.proposed:visible')).toContainText('Bem-vindo!');
  expect((await flow.locator('.cv-board:visible').boundingBox())?.height).toBeGreaterThan(400);
  await page.waitForTimeout(400);
  await shot(page, `${tag}-5-own-board`);
  await noSideScroll(page);
  await flow.getByRole('button', { name: 'Voltar ao meu fluxo' }).click();
  await expect(flow.getByText('Oi! Que bom te ver aqui.')).toBeVisible();
  if (phone) await openBuilder(page);
  // discarding the proposal takes its board down
  await preview.getByRole('button', { name: 'Ver no canvas' }).click();
  await expect(flow).toContainText('Prévia da IA');
  if (phone) await openBuilder(page);
  await moreOption(preview, 'Descartar');
  await expect(preview).toHaveCount(0);
  await expect(flow).not.toContainText('Prévia da IA');
  await panel.getByRole('button', { name: 'Fechar' }).click();

  // unsaved edits hold the builder back (criterion 15)
  await page.getByRole('button', { name: 'Configurações', exact: true }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Outro nome');
  panel = await openBuilder(page);
  await expect(panel).toContainText('Salve suas mudanças antes de usar a IA.');
  await panel.getByLabel('Mensagem para a IA').fill('oi');
  await expect(panel.getByRole('button', { name: 'Enviar' })).toBeDisabled();
  await shot(page, `${tag}-5-flow-page`);

  // the agent's own page: "~" with today's text and the new one (criterion 11)
  const agents = (await (
    await page.request.get(`/api/ai-agents?companyId=${companyId}`)
  ).json()) as { id: string; name: string }[];
  const agentId = agents.find((a) => a.name === `Vendedora ${tag}`)?.id;
  await page.goto(`/bots/ai/${agentId}`);
  panel = await openBuilder(page);
  await expect(panel.getByRole('button', { name: 'Enviar' })).toBeVisible();
  await panel.getByLabel('Mensagem para a IA').fill('deixa o tom mais formal');
  await expect(panel.getByRole('button', { name: 'Enviar' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(preview).toContainText(`Agente de IA “Vendedora ${tag}” vai mudar`);
  await preview.getByText('Ver texto').click();
  await expect(preview).toContainText('Venda velas. Seja amigável.');
  await expect(preview).toContainText('Venda velas. Trate o cliente por senhor.');
  await preview.scrollIntoViewIfNeeded();
  await shot(page, `${tag}-6-agent`);
  await noSideScroll(page);
  await preview.getByRole('button', { name: 'Aplicar' }).click();
  await expect(panel).toContainText('Mudanças aplicadas.');
  const text = page.getByRole('textbox', { name: /^Instruções/ });
  await expect(text).toHaveValue('Venda velas. Trate o cliente por senhor.');

  // one step back (criterion 21)
  await panel.getByRole('button', { name: 'Desfazer' }).click();
  await expect(
    page.getByText(`Desfazer a última aplicação? Voltam ao que eram: Vendedora ${tag}.`),
  ).toBeVisible();
  await shot(page, `${tag}-7-undo`);
  await page.getByRole('button', { name: 'Desfazer' }).last().click();
  await expect(panel).toContainText('Aplicação desfeita.');
  await expect(text).toHaveValue('Venda velas. Seja amigável.');
  // "New conversation" clears it, also after a reload (criterion 14)
  await panel.getByRole('button', { name: 'Mais opções de Criar com IA' }).click();
  await panel.getByRole('menuitem', { name: 'Nova conversa' }).click();
  await expect(panel).not.toContainText('Aplicação desfeita.');
  await page.reload();
  panel = await openBuilder(page);
  await expect(panel).toContainText('O que você quer mudar neste agente?');
  await expect(panel).not.toContainText('deixa o tom mais formal');
  if (phone) await panel.getByRole('button', { name: 'Fechar' }).click();
  await noSideScroll(page);
});
