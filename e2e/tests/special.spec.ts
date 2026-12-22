import { expect, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 61-special-messages in the browser (criteria 2-7, 15): what a menu, a code, a list, a contact
// card, a poll and a message hidden from linked devices look like. Runs at 1280x800 and 390x844.

const s = seeded();

test('special messages show as cards, and a code is copied with one press (criteria 2-7, 15)', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
  await page.goto(`/?c=${s.specialConversationId}`);
  const chat = page.getByRole('region', { name: 'Conversa' });
  const bubble = (text: string) => chat.locator('.bubble').filter({ hasText: text });

  // a menu: options are read-only, only a web address is a link, and nothing shows twice
  const menu = bubble('Pedido 123');
  await expect(menu.getByText('Falar com vendas')).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Falar com vendas' })).toHaveCount(0);
  await expect(menu.getByRole('link')).toHaveCount(1);
  await expect(menu.getByRole('link', { name: 'Ver o pedido' })).toHaveAttribute(
    'href',
    'https://loja.example/pedido/123',
  );
  await expect(menu.getByText('Como quer seguir?')).toHaveCount(1);

  const code = bubble('Seu código de acesso');
  await code.getByRole('button', { name: 'Copiar código' }).click();
  await expect(code.getByRole('button', { name: 'Copiado' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('482913');

  await expect(bubble('Escolha um horário').getByText('Com a Bia')).toBeVisible();
  await expect(bubble('Bia Entregas').getByText('+55 48 99999-0001')).toBeVisible();
  const poll = bubble('Qual dia é melhor?');
  await expect(poll.getByRole('listitem').filter({ hasText: 'Segunda' })).toContainText('0 votos');
  await expect(poll.getByRole('listitem').filter({ hasText: 'Terça' })).toContainText('2 votos');
  await expect(chat.getByText('Esta mensagem só pode ser vista no celular.')).toBeVisible();

  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
});
