import { expect, type Locator, type Page, test } from '@playwright/test';
import { E2E_MASTER_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 113-chat-scroll in the browser (criteria 1 to 6): in every chat the box to type stays in place and
// only the messages scroll; new ones are followed, unless the person scrolled up. What answers is
// given here, so a long conversation takes no provider and no worker.

const CSRF = { 'x-sb-csrf': '1' };
const LONG = 'Uma resposta com texto bastante para ocupar mais de uma linha dentro do chat.';

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_MASTER_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

/** Review pictures, only when asked for: E2E_SHOTS=<folder>. */
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    // the buttons fade from one theme to the other
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${dir}/${name}-${width}x${height}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: null });
}

const fromEnd = (messages: Locator) =>
  messages.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
const followed = (messages: Locator) => expect.poll(() => fromEnd(messages)).toBeLessThanOrEqual(1);

interface Chat {
  name: string;
  /** Everything of the chat: its button to the end is in it. */
  root: Locator;
  messages: Locator;
  box: Locator;
  /** One more message from the other side. */
  arrive: () => Promise<void>;
  /** The person sends one; the answer comes with it. */
  send: () => Promise<void>;
}

/** What is the same in every chat, with a conversation already longer than the view. */
async function behaves(page: Page, chat: Chat) {
  const { root, messages, box } = chat;
  const fresh = root.getByRole('button', { name: 'Mensagens novas' });
  const latest = root.getByRole('button', { name: 'Ir para a última mensagem' });
  await followed(messages);
  expect(await messages.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(80);
  await expect(box).toBeInViewport({ ratio: 1 });
  const place = await box.boundingBox();

  await chat.arrive();
  await followed(messages);
  await expect(latest).toHaveCount(0);

  // up: what is read stays, and the button says when something arrives
  await messages.hover();
  await page.mouse.wheel(0, -150);
  await expect(latest).toBeVisible();
  const top = await messages.evaluate((el) => el.scrollTop);
  await shot(page, `${chat.name}-up`);
  await chat.arrive();
  await expect(fresh).toBeVisible();
  expect(await messages.evaluate((el) => el.scrollTop)).toBe(top);
  await shot(page, `${chat.name}-new`);
  await fresh.click();
  await followed(messages);
  await expect(fresh).toHaveCount(0);
  await expect(latest).toHaveCount(0);
  if ((page.viewportSize()?.width ?? 0) > 820) await expect(box).toBeFocused();

  // sending goes to the end, from wherever the person was
  await messages.hover();
  await page.mouse.wheel(0, -150);
  await expect(latest).toBeVisible();
  await chat.send();
  await followed(messages);
  await expect(latest).toHaveCount(0);

  await expect(box).toBeInViewport({ ratio: 1 });
  expect(await box.boundingBox()).toEqual(place);
  await shot(page, `${chat.name}-end`);
}

/** The sizes of a project: a desktop also gets a low window, as in Renato's screenshot. */
async function eachSize(page: Page, phone: boolean, run: () => Promise<void>) {
  const sizes = phone
    ? [{ width: 390, height: 844 }]
    : [
        { width: 1280, height: 800 },
        { width: 1280, height: 500 },
      ];
  for (const size of sizes) {
    await page.setViewportSize(size);
    await run();
  }
}

test('the test of a flow and of an AI agent: only the messages scroll @phone', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  const { companyId } = seeded();
  await login(page);
  const make = async (path: string, name: string) => {
    const r = await page.request.post(path, { headers: CSRF, data: { companyId, name } });
    expect(r.status()).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  const tag = `${info.project.name}${info.retry}`;
  const flowId = await make('/api/bot-agents', `Rolagem ${tag}`);
  // never called: what answers is given below
  const conn = await page.request.post('/api/ai-connections', {
    headers: CSRF,
    data: {
      name: `Rolagem ${tag}`,
      preset: 'custom',
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'sk-e2e-0000000000000113',
      defaultModel: 'modelo-a',
    },
  });
  expect(conn.status()).toBe(201);
  const agentId = await make('/api/ai-agents', `Rolagem ${tag}`);
  const tester = page.getByRole('complementary', { name: 'Testar' });
  const messages = tester.locator('.tester-lines');

  let replies = 8;
  const release: (() => void)[] = [];
  let wait = false;
  let refused = false;
  await page.route('**/api/bot-agents/simulate', async (route) => {
    if (wait) await new Promise<void>((r) => release.push(r));
    if (refused) {
      const problems = Array.from({ length: 14 }, (_, i) => ({
        stepId: `passo-${i}`,
        code: 'missing_agent',
      }));
      await route.fulfill({ status: 400, json: { error: 'invalid_flow', problems } });
      return;
    }
    await route.fulfill({
      json: {
        replies: Array.from({ length: replies }, () => LONG),
        path: ['um', 'dois', 'tres', 'quatro', 'cinco', 'seis'].map((id) => ({ id })),
        state: {
          run: { stepId: 'um', vars: {}, answers: [], retries: 0 },
          name: null,
          fields: {},
          tagIds: [],
        },
      },
    });
  });
  const open = async () => {
    if (phone) {
      await page.locator('.fe-actions .ui-menu-button').click();
      await page.getByRole('menuitem', { name: 'Testar', exact: true }).click();
    } else await page.getByRole('button', { name: 'Testar', exact: true }).click();
  };
  await eachSize(page, phone, async () => {
    replies = 8;
    await page.goto(`/bots/${flowId}`);
    await open();
    await shot(page, 'flow-start');
    await tester.getByRole('button', { name: 'Começar teste' }).click();
    await expect(messages.locator('.tline')).toHaveCount(8);
    await expect(tester).toContainText('Caminho: … → tres → quatro → cinco → seis');
    replies = 1;
    const box = tester.getByLabel('Resposta do cliente');
    const say = async () => {
      const before = await messages.locator('.tline').count();
      await box.fill('oi');
      await box.press('Enter');
      await expect(messages.locator('.tline')).toHaveCount(before + 2);
    };
    // an answer that takes long: the person scrolls up while it runs
    const slowly = async () => {
      const before = await messages.locator('.tline').count();
      const top = await messages.evaluate((el) => el.scrollTop);
      wait = true;
      await box.fill('oi');
      await box.press('Enter');
      await expect(messages.locator('.tline')).toHaveCount(before);
      await expect.poll(() => release.length).toBe(1);
      await messages.evaluate((el, to) => {
        el.scrollTop = to;
      }, top);
      wait = false;
      release.pop()?.();
      await expect(messages.locator('.tline')).toHaveCount(before + 2);
    };
    await behaves(page, { name: 'flow', root: tester, messages, box, arrive: slowly, send: say });
    // closed and open again, it is where it was
    await page
      .getByRole('dialog', { name: 'Testar' })
      .getByRole('button', { name: 'Fechar' })
      .click();
    await expect(messages).toBeHidden();
    await open();
    await followed(messages);
    // a long list of problems never pushes the box out
    refused = true;
    await tester.getByRole('button', { name: 'Recomeçar' }).click();
    await expect(tester.getByRole('alert')).toContainText('passo-13');
    await expect(box).toBeInViewport({ ratio: 1 });
    await shot(page, 'flow-problems');
    refused = false;
  });

  await page.route('**/api/ai-agents/test', async (route) => {
    if (wait) await new Promise<void>((r) => release.push(r));
    await route.fulfill({
      json: {
        ok: true,
        reply: `${LONG}\n${LONG}`,
        finishReason: 'stop',
        promptTokens: 10,
        completionTokens: 5,
        durationMs: 900,
        tools: [],
      },
    });
  });
  await eachSize(page, phone, async () => {
    await page.goto(`/bots/ai/${agentId}`);
    const box = tester.getByLabel('Mensagem do cliente');
    // a low window or a phone: down to the test once, then it stays
    await expect(box).toBeEnabled();
    await tester.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shot(page, 'agent-start');
    const say = async () => {
      const before = await messages.locator('.tline.bot').count();
      await box.fill('oi');
      await box.press('Enter');
      await expect(messages.locator('.tline.bot')).toHaveCount(before + 1);
    };
    for (let i = 0; i < 5; i++) await say();
    const slowly = async () => {
      const before = await messages.locator('.tline.bot').count();
      const top = await messages.evaluate((el) => el.scrollTop);
      const away = (await fromEnd(messages)) > 32;
      wait = true;
      await box.fill('oi');
      await box.press('Enter');
      await expect.poll(() => release.length).toBe(1);
      if (away)
        await messages.evaluate((el, to) => {
          el.scrollTop = to;
        }, top);
      wait = false;
      release.pop()?.();
      await expect(messages.locator('.tline.bot')).toHaveCount(before + 1);
    };
    await behaves(page, { name: 'agent', root: tester, messages, box, arrive: slowly, send: say });
  });
});

test('the builder: a long proposal is read from its top @phone', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  await login(page);
  const model = { connectionId: 'c', connection: 'Fake', model: 'modelo-a' };
  let result: Record<string, unknown> | null = null;
  await page.route(/\/api\/bot-builder\?/, (r) =>
    r.fulfill({
      json: {
        models: [model, { ...model, model: 'modelo-b' }],
        suggested: model,
        lastApply: null,
      },
    }),
  );
  await page.route('**/api/bot-builder/messages', (r) =>
    r.fulfill({ status: 202, json: { turnId: 't1' } }),
  );
  await page.route('**/api/bot-builder/turns/*', (r) =>
    r.fulfill({ json: result ? { status: 'done', result } : { status: 'running' } }),
  );
  await eachSize(page, phone, async () => {
    result = null;
    await page.goto('/bots');
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await page.getByRole('button', { name: 'Criar com IA' }).click();
    const panel = page.getByRole('dialog', { name: 'Criar com IA' });
    const messages = panel.getByRole('log');
    const box = panel.getByRole('textbox');
    const ask = async () => {
      await box.fill('oi');
      await box.press('Enter');
    };
    const answer = async (r: Record<string, unknown>) => {
      const before = await messages.locator('.tline.bot').count();
      result = r;
      await expect(messages.locator('.tline.bot')).toHaveCount(before + 1);
      result = null;
    };
    const turn = async () => {
      await ask();
      await answer({ reply: `${LONG}\n${LONG}` });
    };
    for (let i = 0; i < 4; i++) await turn();
    await behaves(page, {
      name: 'builder',
      root: panel,
      messages,
      box,
      arrive: async () => {
        const away = (await fromEnd(messages)) > 32;
        const top = await messages.evaluate((el) => el.scrollTop);
        await ask();
        if (away)
          await messages.evaluate((el, to) => {
            el.scrollTop = to;
          }, top);
        await answer({ reply: LONG });
      },
      send: turn,
    });

    await ask();
    await answer({
      reply: 'Montei a proposta.',
      draft: { v: 1, items: [{}], summary: 's', missing: ['Etiqueta VIP'] },
      preview: {
        names: {},
        warnings: ['Etiqueta “VIP”: crie em CRM › Etiquetas.'],
        items: Array.from({ length: 5 }, (_, i) => ({
          kind: 'agent',
          id: `a${i}`,
          name: `Vendedora ${i}`,
          isNew: true,
          settings: [{ field: 'goal', before: null, after: LONG }],
          lists: [],
          steps: [],
        })),
      },
    });
    const preview = page.getByRole('region', { name: 'Prévia das mudanças' });
    await expect(preview.getByRole('heading', { name: 'Prévia das mudanças' })).toBeInViewport();
    await expect(box).toBeInViewport({ ratio: 1 });
    await shot(page, 'builder-proposal');
  });
});

test('a conversation keeps the place of who scrolled up, also with older ones on top @phone', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  await login(page);
  const id = seeded().historyConversationId;
  const real = await (await page.request.get(`/api/conversations/${id}/messages`)).json();
  const base = { ...real.items[0], kind: 'text', direction: 'in', media: null };
  const message = (n: number, from: Record<string, unknown> = {}) => ({
    ...base,
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    waMessageId: `chat-scroll-${n}`,
    author: { type: 'contact', id: null, name: null },
    text: `${n}: ${LONG}`,
    createdAt: new Date(Date.parse(base.createdAt) + n * 1000).toISOString(),
    ...from,
  });
  let items: ReturnType<typeof message>[] = [];
  await page.route(new RegExp(`/api/conversations/${id}/messages(\\?.*)?$`), (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      items = [...items, message(items.length + 100, { direction: 'out' })];
      return route.fulfill({ status: 201, json: {} });
    }
    return req.url().includes('before=')
      ? route.fulfill({
          json: { items: Array.from({ length: 20 }, (_, i) => message(i)), hasMore: false },
        })
      : route.fulfill({ json: { items, hasMore: true } });
  });
  await eachSize(page, phone, async () => {
    items = Array.from({ length: 20 }, (_, i) => message(i + 100));
    await page.goto(`/?c=${id}`);
    const chat = page.getByRole('region', { name: 'Conversa' });
    const messages = chat.locator('.timeline');
    const box = chat.locator('.composer textarea');
    await expect(chat.locator('.bubble')).toHaveCount(20);
    const refresh = () =>
      page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await behaves(page, {
      name: 'inbox',
      root: chat,
      messages,
      box,
      arrive: async () => {
        items = [...items, message(items.length + 100)];
        await refresh();
        await expect(chat.locator('.bubble')).toHaveCount(items.length);
      },
      send: async () => {
        await box.fill('oi');
        await box.press('Enter');
        await expect(chat.locator('.bubble')).toHaveCount(items.length);
        await expect(box).toHaveValue('');
      },
    });
    // older ones come on top of what is being read
    const first = chat.locator('.bubble').filter({ hasText: '100: ' });
    await messages.hover();
    await page.mouse.wheel(0, -100_000);
    await expect(chat.locator('.bubble')).toHaveCount(items.length + 20);
    await expect(first).toBeInViewport();
    await expect(chat.getByRole('button', { name: 'Mensagens novas' })).toHaveCount(0);
  });
});
