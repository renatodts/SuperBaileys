// Shared by the seed and the tests (10-chat-voice-deals S3).

import { type Locator, type Page, request } from '@playwright/test';

export const E2E_EMAIL = 'ana@e2e.test';
export const E2E_PASSWORD = 'e2e-password-123';
/** The other admin of both workspaces (13-ai-agents). */
export const E2E_MANAGER_EMAIL = 'mara@e2e.test';
/** The one admin of a workspace of their own. */
export const E2E_ONLY_ADMIN_EMAIL = 'nina@e2e.test';
/** The admin of another workspace, who signs in for the first time (95-ux-review criteria 13-16). */
export const E2E_FIRST_TIME_EMAIL = 'duda@e2e.test';
/** The instance's super-admin (18-ai-tools): Platform › AI defaults and the shared AI connections. */
export const E2E_SUPER_EMAIL = 'sara@e2e.test';

/** Twelve custom fields: enough to overflow the contact panel (criterion 17). */
export const FIELD_LABELS = [
  'Aroma favorito',
  'Tipo preferido',
  'Canal de origem',
  'Data de aniversário',
  'Data da última compra',
  'Total já gasto',
  'Cidade',
  'CNPJ',
  'Bairro',
  'Indicado por',
  'Tamanho',
  'Observação fixa',
];

export interface Seeded {
  workspaceId: string;
  otherWorkspaceId: string;
  contactId: string;
  conversationId: string;
  secondConversationId: string;
  groupConversationId: string;
  historyConversationId: string;
  /** 125-inbox-search: 80 messages, 12 unread, the 10th asks for blue candles */
  searchConversationId: string;
  /** 27-audio-transcription */
  audioConversationId: string;
  /** 43-bot-typing: planned bot replies (waiting, typing) and one the bot stopped */
  simulatedConversationId: string;
  /** 32-chat-deals-ids: a contact the test gives 55 deals (52 open) */
  manyDealsContactId: string;
  manyDealsConversationId: string;
  /** 62-special-messages: a menu, a code, a list, a contact card, a poll and a hidden message */
  specialConversationId: string;
  /** 60-contact-merge: one customer as two contacts, by Playwright project */
  twins: Record<string, { contactA: string; contactB: string; conversationA: string }>;
  /** 61-crm-tools: a contact ready to start a conversation with, by Playwright project */
  starts: Record<string, string>;
  /** 70-store-sale-link: a contact that buys, by Playwright project */
  buyers: Record<string, string>;
  /** 64-tag-suggestions: a contact with suggested tags, by Playwright project */
  suggestions: Record<string, string>;
}

/** What run.mjs seeded, handed to the tests in `E2E_SEED`. */
export function seeded(): Seeded {
  const raw = process.env.E2E_SEED;
  if (!raw) throw new Error('E2E_SEED is missing: run the suite with `pnpm e2e`');
  return JSON.parse(raw) as Seeded;
}

/** What an action answered, in a toast over the page (106-toasts, AD-125). */
export const toastSaying = (page: Page, text: string | RegExp) =>
  page.locator('.toast').filter({ has: page.getByText(text, { exact: true }) });

/** Opens the filters of the conversation list and gives one of them (95-ux-review criterion 1). */
export async function inboxFilter(page: Page, name: string) {
  await page.getByRole('button', { name: /^Filtros/ }).click();
  return page.getByRole('combobox', { name });
}

/**
 * Runs one of the conversation header's actions (48-screen-layout criterion 21): a button above
 * 820 px; on a phone everything but the primary action sits in the "More options" menu.
 */
export async function chatAction(page: Page, name: string | RegExp) {
  const chat = page.getByRole('region', { name: 'Conversa' });
  const exact = typeof name === 'string';
  if ((page.viewportSize()?.width ?? 1280) > 820) {
    await chat.getByRole('button', { name, exact }).click();
    return;
  }
  const more = chat.getByRole('button', { name: 'Mais opções' });
  await more.waitFor();
  const direct = chat.locator('header').getByRole('button', { name, exact });
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  await more.click();
  await page
    .getByRole('menu', { name: 'Mais opções' })
    .getByRole('menuitem', { name, exact })
    .click();
}

/** Opens a part of the store in Settings, Sales, Store (92-sales-tabs) and answers its dialog. */
export async function openStorePart(page: Page, workspaceId: string, name: string) {
  await page.goto(`/settings/sales?tab=store&workspace=${workspaceId}`);
  await page.getByRole('button', { name: new RegExp(`^(Abrir|Open) ${name}$`) }).click();
  const part = page.getByRole('dialog', { name, exact: true });
  await part.waitFor();
  return part;
}

/** Picks an item of the "More options" menu of a row, a dialog or a page. */
export async function moreOption(scope: Page | Locator, item: string) {
  await scope.getByRole('button', { name: /^Mais opções de/ }).click();
  await scope.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Closes the sale from the menu beside "Save in the pipeline" of a new deal (111-deal-actions). */
export async function closeSale(form: Locator, name: string) {
  await form.getByRole('button', { name: 'Outras formas de salvar' }).click();
  await form.getByRole('menuitem', { name, exact: true }).click();
}

/**
 * Adds an AI connection as the super-admin, apart from who is signed in on the page, and lets the
 * two workspaces of the seed use it (118-workspaces-only).
 */
export async function addConnection(data: Record<string, unknown>): Promise<string> {
  const headers = { 'x-sb-csrf': '1' };
  const api = await request.newContext({ baseURL: process.env.E2E_BASE_URL as string });
  const ok = async (res: { ok(): boolean; status(): number; text(): Promise<string> }) => {
    if (!res.ok()) throw new Error(`${res.status()} ${await res.text()}`);
  };
  try {
    await ok(
      await api.post('/api/auth/login', {
        headers,
        data: { email: E2E_SUPER_EMAIL, password: E2E_PASSWORD },
      }),
    );
    const res = await api.post('/api/admin/ai/connections', {
      headers,
      data: { preset: 'custom', ...data },
    });
    // a retry of the test finds the one it added
    if (res.status() !== 409) await ok(res);
    const list = await api.get('/api/admin/ai/connections');
    const { connections } = (await list.json()) as { connections: { id: string; name: string }[] };
    const id = connections.find((c) => c.name === data.name)?.id;
    if (!id) throw new Error('the connection was not added');
    const { workspaceId, otherWorkspaceId } = seeded();
    for (const w of [workspaceId, otherWorkspaceId]) {
      await ok(
        await api.put(`/api/admin/ai/connections/${id}/workspaces/${w}`, {
          headers,
          data: { allowed: true },
        }),
      );
    }
    return id;
  } finally {
    await api.dispose();
  }
}
