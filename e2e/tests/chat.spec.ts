import { expect, type Page, test } from '@playwright/test';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, seeded } from '../fixtures.js';

// 10-chat-voice-deals in the browser: the one send button (S1), the contact's deals (S2) and the
// contact tab with many fields (S3). Runs at 1280x800 and at 390x844 (playwright.config.ts).

const CSRF = { 'x-sb-csrf': '1' };
const s = seeded();

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function openChat(page: Page) {
  await login(page);
  await page.goto(`/?c=${s.conversationId}`);
  await expect(page.getByRole('region', { name: 'Conversa' })).toBeVisible();
}

interface Item {
  direction: string;
  kind: string;
}

async function voiceNotes(page: Page): Promise<number> {
  const res = await page.request.get(`/api/conversations/${s.conversationId}/messages`);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { items: Item[] };
  return body.items.filter((m) => m.direction === 'out' && m.kind === 'audio').length;
}

test.describe('S1: one send button', () => {
  test('records with the primary button and sends exactly one voice note (3-5, 18) @phone', async ({
    page,
  }) => {
    await openChat(page);
    const composer = page.locator('.composer');
    const box = composer.getByRole('textbox', { name: 'Mensagem' });
    // criterion 2: no separate microphone button, one primary button
    await expect(composer.locator('button.primary')).toHaveCount(1);
    const mic = composer.getByRole('button', { name: 'Gravar áudio' });
    await expect(mic).toBeVisible();

    // text typed: the same button is "Send" (criterion 1)
    await box.fill('rascunho');
    await expect(composer.getByRole('button', { name: 'Gravar áudio' })).toHaveCount(0);
    await expect(composer.locator('button.primary')).toHaveText(/Enviar/);
    await box.fill('');

    const before = await voiceNotes(page);

    // "Cancel" sends nothing (criterion 5)
    await mic.click();
    await expect(composer.getByRole('status')).toContainText('Gravando');
    await expect(box).toBeDisabled();
    await composer.getByRole('button', { name: 'Cancelar' }).click();
    await expect(composer.getByRole('button', { name: 'Gravar áudio' })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await voiceNotes(page)).toBe(before);

    // Send on the same button sends one voice note (criteria 3, 4)
    await composer.getByRole('button', { name: 'Gravar áudio' }).click();
    await expect(composer.getByRole('status')).toContainText('Gravando');
    await page.waitForTimeout(1200);
    const send = composer.locator('button.primary');
    await expect(send).toHaveText(/Enviar/);
    await send.click();
    await expect(composer.getByRole('button', { name: 'Gravar áudio' })).toBeVisible();
    await expect.poll(() => voiceNotes(page), { timeout: 15_000 }).toBe(before + 1);
    await page.waitForTimeout(800);
    expect(await voiceNotes(page)).toBe(before + 1);
  });
});

test.describe('S2: deals in the conversation', () => {
  test('shows the count, moves, creates and links to the funnel (10, 11, 11a, 13) @phone', async ({
    page,
  }) => {
    await openChat(page);
    // A stage only the other workspace has: it must never show in this conversation (11a).
    const other = await page.request.get(`/api/board?workspaceId=${s.otherWorkspaceId}`);
    const otherBoard = (await other.json()) as { stages: { id: string; name: string }[] };
    const first = otherBoard.stages[0];
    if (first && first.name !== 'Só da outra') {
      const r = await page.request.patch(`/api/stages/${first.id}`, {
        headers: CSRF,
        data: { name: 'Só da outra' },
      });
      expect(r.status()).toBeLessThan(300);
    }

    const deals = await page.request.get(`/api/deals?contactId=${s.contactId}`);
    const open = ((await deals.json()) as { items: { status: string }[] }).items.filter(
      (d) => d.status === 'open',
    ).length;

    await chatAction(page, /^Vendas/);
    const panel = page.getByRole('complementary', { name: 'Vendas' });
    await expect(panel).toBeVisible();

    // New deal, already linked to the contact and this conversation (criterion 13)
    await panel.getByRole('button', { name: 'Novo negócio' }).click();
    const form = panel;
    await expect(form.getByRole('heading', { name: 'Novo negócio' })).toBeFocused();
    await expect(form.getByText('Contato: Renato Cliente')).toBeVisible();
    const title = `Kit presente ${test.info().project.name}`;
    await form.getByText(/ · sem previsão$/).click();
    await form.getByLabel('Título').fill(title);
    await form.getByLabel('Valor').fill('180,00');
    await expect(
      form.getByLabel('Etapa').locator('option', { hasText: 'Só da outra' }),
    ).toHaveCount(0);
    await form.getByRole('button', { name: 'Salvar no funil' }).click();
    if ((page.viewportSize()?.width ?? 1280) > 820) {
      const header = page.getByRole('region', { name: 'Conversa' }).locator('header').first();
      await expect(
        header.getByRole('button', { name: `Vendas: ${open + 1} em andamento` }),
      ).toBeVisible();
    }

    await expect(panel.getByRole('button', { name: title })).toBeVisible();
    const created = await page.request.get(`/api/deals?contactId=${s.contactId}`);
    const mine = (
      (await created.json()) as {
        items: {
          id: string;
          title: string;
          conversationId: string | null;
          pipeline: { id: string };
        }[];
      }
    ).items.find((d) => d.title === title);
    expect(mine?.conversationId).toBe(s.conversationId);

    // the list comes back with the new deal; it opens here and moves (criterion 11), only through
    // this workspace's stages (11a)
    await panel.getByRole('button', { name: title }).click();
    const select = panel.getByRole('combobox', { name: 'Etapa' });
    await expect(select.locator('option', { hasText: 'Só da outra' })).toHaveCount(0);
    await expect.poll(() => select.locator('option').count()).toBeGreaterThan(1);
    const options = await select.locator('option').allTextContents();
    const target = options[1];
    expect(target).toBeTruthy();
    await select.selectOption({ label: target as string });
    await expect
      .poll(async () => {
        const r = await page.request.get(`/api/deals/${mine?.id}`);
        return ((await r.json()) as { stage: { name: string } }).stage.name;
      })
      .toBe(target);

    // its page opens in a new tab, so the chat stays (criterion 11, break H3)
    await expect(panel.getByRole('link', { name: 'Abrir a página do negócio' })).toHaveAttribute(
      'target',
      '_blank',
    );
    await panel.getByRole('button', { name: 'Voltar para as vendas' }).click();
    await expect(panel.getByRole('button', { name: title })).toBeFocused();

    // See all in the pipeline: a new tab with only this contact's deals (criterion 13)
    const funnel = panel.getByRole('link', { name: 'Ver todos no funil' });
    await expect(funnel).toHaveAttribute(
      'href',
      // in the funnel of the newest open deal (63-sales-pipelines criterion 5a)
      `/sales?workspaceId=${s.workspaceId}&contact=${s.contactId}&pipeline=${mine?.pipeline.id}`,
    );
    const [tab] = await Promise.all([page.context().waitForEvent('page'), funnel.click()]);
    await tab.waitForLoadState();
    await expect(tab.getByText('Contato: Renato Cliente')).toBeVisible();
    await expect(tab.getByText(title)).toBeVisible();
    await tab.close();
  });
});

// 32-chat-deals-ids S1: a contact with more deals than one page (criteria 1-3).
