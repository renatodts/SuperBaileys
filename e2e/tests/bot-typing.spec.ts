import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 43-bot-typing in the browser (criteria 14, 15): an admin turns "Simular atendente" on in a flow
// agent, a refused range shows the error, and the chat shows planned bot replies waiting, typing,
// and one the bot stopped (seeded).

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

test('an admin turns "Simular atendente" on in a flow (criterion 15)', async ({ page }, info) => {
  const { companyId } = seeded();
  await login(page);
  const res = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId, name: `Simulado ${info.project.name}` },
  });
  expect(res.ok()).toBe(true);
  const bot = (await res.json()) as { id: string };
  await page.goto(`/bots/${bot.id}`);

  const toggle = page.getByRole('switch', { name: 'Simular atendente' });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByLabel('Esperar de (segundos)')).toHaveCount(0);
  await toggle.check();
  await expect(page.getByText('Responde com uma pausa e mostra “digitando…”')).toBeVisible();
  await page.getByLabel('Esperar de (segundos)').fill('30');
  await page.getByLabel('até (segundos)').fill('10');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Informe a espera de 1 a 120 segundos')).toBeVisible();

  await page.getByLabel('Esperar de (segundos)').fill('5');
  await page.getByLabel('até (segundos)').fill('40');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();
  await noSideScroll(page);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/bot-typing-editor-${info.project.name}.png`,
      fullPage: true,
    });
  }

  await page.reload();
  await expect(page.getByRole('switch', { name: 'Simular atendente' })).toBeChecked();
  await expect(page.getByLabel('Esperar de (segundos)')).toHaveValue('5');
  await expect(page.getByLabel('até (segundos)')).toHaveValue('40');
  const saved = await page.request.get(`/api/bot-agents/${bot.id}`);
  expect(((await saved.json()) as { simulate: unknown }).simulate).toEqual({
    on: true,
    minSeconds: 5,
    maxSeconds: 40,
  });
});

test('the chat shows the bot waiting, typing and a reply it stopped (criterion 14)', async ({
  page,
}, info) => {
  const { simulatedConversationId } = seeded();
  await login(page);
  await page.goto(`/?c=${simulatedConversationId}`);
  const typing = page.locator('.bubble.out', { hasText: 'Olá! Tudo bem?' });
  await expect(typing.locator('.bot-say')).toHaveText('Bot digitando…');
  const waiting = page.locator('.bubble.out', { hasText: 'Qual o seu nome?' });
  await expect(waiting.locator('.bot-say')).toHaveText(/^Bot aguardando · responde em \d+:\d\d$/);
  const stopped = page.locator('.bubble.out', { hasText: 'Mensagem que o bot não enviou' });
  await expect(stopped).toContainText('Não enviada: o bot parou nesta conversa');
  await expect(stopped).not.toContainText('bot_cancelled');
  // 56-bot-reevaluate criterion 14: a re-evaluated reply is struck through with its own line
  const struck = page.locator('.bubble.out.reevaluated', {
    hasText: 'Resposta que o bot repensou',
  });
  await expect(struck).toContainText('Reavaliado · cliente escreveu antes do envio');
  await expect(struck.getByText('Resposta que o bot repensou')).toHaveCSS(
    'text-decoration-line',
    'line-through',
  );
  await noSideScroll(page);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/bot-typing-chat-${info.project.name}.png`,
      fullPage: true,
    });
  }
});
