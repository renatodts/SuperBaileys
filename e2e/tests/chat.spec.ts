import { expect, type Page, test } from '@playwright/test';
import { chatAction, E2E_EMAIL, E2E_PASSWORD, FIELD_LABELS, seeded } from '../fixtures.js';

// 10-chat-voice-deals in the browser: the one send button (S1), the deals dialog (S2) and the
// contact panel with many fields (S3). Runs at 1280x800 and at 390x844 (playwright.config.ts).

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
  test('records with the primary button and sends exactly one voice note (3-5, 18)', async ({
    page,
  }) => {
    await openChat(page);
    const composer = page.locator('.composer');
    const box = composer.getByRole('textbox', { name: 'Mensagem' });
    // criterion 2: no separate microphone button, one primary button
    await expect(composer.locator('button.primary')).toHaveCount(1);
    const mic = composer.getByRole('button', { name: 'Gravar áudio' });
    await expect(mic).toBeVisible();

    // text typed: the same button is "Enviar" (criterion 1)
    await box.fill('rascunho');
    await expect(composer.getByRole('button', { name: 'Gravar áudio' })).toHaveCount(0);
    await expect(composer.locator('button.primary')).toHaveText(/Enviar/);
    await box.fill('');

    const before = await voiceNotes(page);

    // Cancelar sends nothing (criterion 5)
    await mic.click();
    await expect(composer.getByRole('status')).toContainText('Gravando');
    await expect(box).toBeDisabled();
    await composer.getByRole('button', { name: 'Cancelar' }).click();
    await expect(composer.getByRole('button', { name: 'Gravar áudio' })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await voiceNotes(page)).toBe(before);

    // Enviar on the same button sends one voice note (criteria 3, 4)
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
  test('shows the count, moves, creates and links to the funnel (10, 11, 11a, 13)', async ({
    page,
  }) => {
    await openChat(page);
    // A stage only the other company has: it must never show in this conversation (11a).
    const other = await page.request.get(`/api/board?companyId=${s.otherCompanyId}`);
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

    await chatAction(page, /^Negócios/);
    const dialog = page.getByRole('dialog', { name: 'Negócios de Renato Cliente' });
    await expect(dialog).toBeVisible();
    if (open === 0) await expect(dialog.getByText('Nenhum negócio ainda.')).toBeVisible();
    // the dialog's title row is whole, not clipped by the conversation header's rules
    const title0 = dialog.getByRole('heading', { name: 'Negócios de Renato Cliente' });
    await expect(title0).toBeInViewport({ ratio: 1 });
    const clipped = await dialog
      .locator('.chat-deals > header')
      .evaluate((h) => h.scrollHeight > h.clientHeight + 1);
    expect(clipped).toBe(false);

    // Novo negócio, already linked to the contact and this conversation (criterion 13)
    await dialog.getByRole('button', { name: 'Novo negócio' }).click();
    const form = page.getByRole('dialog', { name: 'Novo negócio' });
    await expect(form.getByText('Renato Cliente')).toBeVisible();
    const title = `Kit presente ${test.info().project.name}`;
    await form.getByText(/ · sem previsão$/).click();
    await form.getByLabel('Título').fill(title);
    await form.getByLabel('Valor').fill('180,00');
    await expect(
      form.getByLabel('Etapa').locator('option', { hasText: 'Só da outra' }),
    ).toHaveCount(0);
    await form.getByRole('button', { name: 'Salvar no funil' }).click();
    await expect(form).toHaveCount(0);
    if ((page.viewportSize()?.width ?? 1280) > 820) {
      const header = page.getByRole('region', { name: 'Conversa' }).locator('header').first();
      await expect(
        header.getByRole('button', { name: `Negócios: ${open + 1} abertos` }),
      ).toBeVisible();
    }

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

    // the list comes back with the new deal; move it there (criterion 11), only through this
    // company's stages (11a)
    const again = page.getByRole('dialog', { name: 'Negócios de Renato Cliente' });
    const select = again.getByLabel(`Etapa de ${title}`);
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

    // the title opens the deal in a new tab, so the chat stays (criterion 11, break H3)
    await expect(again.getByRole('link', { name: title })).toHaveAttribute('target', '_blank');

    // Ver todos no funil: a new tab with only this contact's deals (criterion 13)
    const funnel = again.getByRole('link', { name: 'Ver todos no funil' });
    await expect(funnel).toHaveAttribute(
      'href',
      // in the funnel of the newest open deal (63-sales-pipelines criterion 5a)
      `/sales?companyId=${s.companyId}&contact=${s.contactId}&pipeline=${mine?.pipeline.id}`,
    );
    const [tab] = await Promise.all([page.context().waitForEvent('page'), funnel.click()]);
    await tab.waitForLoadState();
    await expect(tab.getByText('Contato: Renato Cliente')).toBeVisible();
    await expect(tab.getByText(title)).toBeVisible();
    await tab.close();
  });
});

// 32-chat-deals-ids S1: a contact with more deals than one page (criteria 1-3).
test.describe('S2b: every deal of the contact', () => {
  /** 52 open and 3 won deals on the seeded buyer, created once for both projects. */
  async function manyDeals(page: Page) {
    const first = await page.request.get(`/api/deals?contactId=${s.manyDealsContactId}`);
    const have = ((await first.json()) as { total: number }).total;
    for (let i = have; i < 55; i++) {
      const res = await page.request.post('/api/deals', {
        headers: CSRF,
        data: {
          contactId: s.manyDealsContactId,
          title: `Pedido ${String(i + 1).padStart(2, '0')}`,
        },
      });
      expect(res.status()).toBe(201);
      if (i >= 52) {
        const { id } = (await res.json()) as { id: string };
        const won = await page.request.patch(`/api/deals/${id}`, {
          headers: CSRF,
          data: { status: 'won' },
        });
        expect(won.status()).toBeLessThan(300);
      }
    }
  }

  test('the badge counts all 52 open deals and "Carregar mais" lists all 55 (1-3)', async ({
    page,
  }) => {
    await login(page);
    await manyDeals(page);
    await page.goto(`/?c=${s.manyDealsConversationId}`);
    const chat = page.getByRole('region', { name: 'Conversa' });
    const header = chat.locator('header').first();
    if ((page.viewportSize()?.width ?? 1280) > 820) {
      const button = header.getByRole('button', { name: 'Negócios: 52 abertos' });
      await expect(button).toBeVisible();
      await expect(button.locator('.count-badge')).toHaveText('52');
    }
    // on a phone the count is in the "Mais opções" item's name (48-screen-layout criterion 21)
    await chatAction(page, 'Negócios: 52 abertos');
    const dialog = page.getByRole('dialog', { name: 'Negócios de Eva Atacado' });
    const rows = dialog.locator('.chat-deal-list > li');
    await expect(rows).toHaveCount(50);
    const more = dialog.getByRole('button', { name: 'Carregar mais' });
    await more.scrollIntoViewIfNeeded();
    await expect(more).toBeInViewport();
    // by keyboard: the focus moves to the first deal the press added (review finding 1)
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(55);
    await expect(more).toHaveCount(0);
    await expect(rows.nth(50).locator('a.deal-title')).toBeFocused();
    // open first, then the closed ones; each deal once
    const titles = await dialog.locator('.chat-deal-list .deal-title').allTextContents();
    expect(new Set(titles).size).toBe(55);
    await expect(rows.last().locator('.chip.deal-won')).toBeVisible();

    // a change by someone else reloads every page shown, still each deal once (3)
    const list = await page.request.get(`/api/deals?contactId=${s.manyDealsContactId}&page=2`);
    const last = ((await list.json()) as { items: { id: string }[] }).items.at(-1);
    const renamed = await page.request.patch(`/api/deals/${last?.id}`, {
      headers: CSRF,
      data: { title: `Renomeado ${test.info().project.name}` },
    });
    expect(renamed.status()).toBeLessThan(300);
    await expect(dialog.getByText(`Renomeado ${test.info().project.name}`)).toBeVisible();
    await expect(rows).toHaveCount(55);
    await dialog.getByRole('button', { name: 'Fechar' }).click();

    // the contact panel lists them all the same way (Q2)
    await chatAction(page, 'Contato');
    const panel = page.getByRole('complementary', { name: 'Contato' });
    const deals = panel.getByRole('region', { name: 'Negócios do contato' });
    await expect(deals.locator('.deal-list > li')).toHaveCount(50);
    await deals.getByRole('button', { name: 'Carregar mais' }).click();
    await expect(deals.locator('.deal-list > li')).toHaveCount(55);
    await expect(deals.locator('.deal-list > li').nth(50).locator('a')).toBeFocused();
  });
});

test.describe('S3: the contact panel with many fields', () => {
  test('keeps its header and shows the last field when scrolled to the end (17)', async ({
    page,
  }) => {
    await openChat(page);
    await chatAction(page, 'Contato');
    const panel = page.getByRole('complementary', { name: 'Contato' });
    await expect(panel.getByText(FIELD_LABELS.at(-1) as string)).toBeAttached();
    const header = panel.locator(':scope > header');
    const before = await header.boundingBox();
    const panelBox = await panel.boundingBox();
    expect(before && panelBox).toBeTruthy();
    // the header is not squeezed: its height is its content's height
    const natural = await header.evaluate((h) => h.scrollHeight);
    expect(Math.round(before?.height ?? 0)).toBeGreaterThanOrEqual(natural - 1);

    await panel.evaluate((p) => {
      p.scrollTop = p.scrollHeight;
    });
    await page.waitForTimeout(100);
    const after = await header.boundingBox();
    expect(Math.round(after?.height ?? 0)).toBe(Math.round(before?.height ?? 0));
    expect(Math.abs((after?.y ?? 0) - (panelBox?.y ?? 0))).toBeLessThanOrEqual(1);
    await expect(header.getByRole('heading', { name: 'Contato' })).toBeVisible();

    // the last field and "Negócios" are fully visible below the header (Must never d)
    const last = panel.getByText(FIELD_LABELS.at(-1) as string);
    const lastBox = await last.boundingBox();
    const bottom = (panelBox?.y ?? 0) + (panelBox?.height ?? 0);
    expect(lastBox).toBeTruthy();
    expect(lastBox?.y ?? 0).toBeGreaterThanOrEqual((after?.y ?? 0) + (after?.height ?? 0) - 1);
    expect((lastBox?.y ?? 0) + (lastBox?.height ?? 0)).toBeLessThanOrEqual(bottom + 1);
    const deals = panel.getByRole('region', { name: 'Negócios do contato' });
    const dealsBox = await deals.boundingBox();
    expect((dealsBox?.y ?? 0) + (dealsBox?.height ?? 0)).toBeLessThanOrEqual(bottom + 1);

    // every section keeps its content height: nothing squeezed (criterion 17)
    const squeezed = await panel.evaluate(
      (p) =>
        [...p.children].filter((c) => (c as HTMLElement).offsetHeight + 1 < c.scrollHeight).length,
    );
    expect(squeezed).toBe(0);
  });
});
