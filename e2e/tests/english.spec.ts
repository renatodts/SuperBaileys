import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import {
  E2E_EMAIL,
  E2E_MASTER_EMAIL,
  E2E_PASSWORD,
  E2E_SUPER_EMAIL,
  FIELD_LABELS,
  seeded,
} from '../fixtures.js';

// 65-i18n-web: the panel for a browser in English (criteria 1-4, 11, 12, 14).

test.use({ locale: 'en-US' });

async function login(page: Page, email: string) {
  const res = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

/** A language of the panel, one catalog file at a time: the web's own index has no `.js` imports. */
async function catalog(language: 'en' | 'pt'): Promise<Record<string, string>> {
  const dir = new URL(`../../apps/web/lib/i18n/${language}/`, import.meta.url);
  const texts: Record<string, string> = {};
  for (const file of readdirSync(fileURLToPath(dir)).filter((f) => f !== 'index.ts')) {
    const area = file.replace('.ts', '');
    const m = (await import(fileURLToPath(new URL(file, dir)))) as Record<string, object>;
    for (const [k, text] of Object.entries(m[area] ?? {})) texts[`${area}.${k}`] = text;
  }
  return texts;
}

/** Names the seeded company gave its number, stages and fields: data, the same in every language. */
const NAMES = new Set([
  'Loja',
  'Novo',
  'Qualificação',
  'Proposta',
  'Negociação',
  'Vendas',
  ...FIELD_LABELS,
]);

/** The Portuguese texts that say something else in English. */
let portuguese: string[] = [];
test.beforeAll(async () => {
  const [en, pt] = await Promise.all([catalog('en'), catalog('pt')]);
  portuguese = Object.entries(pt)
    .filter(([k, text]) => text !== en[k] && !NAMES.has(text) && !/[{<]/.test(text))
    .map(([, text]) => text);
  expect(portuguese.length).toBeGreaterThan(1000);
});

/** What is on screen or spoken in Portuguese, and whether anything is cut off sideways. */
async function check(page: Page, where: string) {
  const left = await page.evaluate((texts) => {
    const all = new Set(texts);
    const found = new Set<string>();
    const look = (s: string | null | undefined) => {
      const t = s?.trim();
      if (t && all.has(t)) found.add(t);
    };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) look(walk.currentNode.textContent);
    for (const el of document.querySelectorAll('*')) {
      for (const a of ['aria-label', 'title', 'placeholder', 'alt']) look(el.getAttribute(a));
    }
    return [...found];
  }, portuguese);
  expect.soft(left, where).toEqual([]);
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect.soft(over, `${where} is wider than the screen`).toBeLessThanOrEqual(0);
  if (process.env.E2E_SHOTS) {
    const size = page.viewportSize()?.width;
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/${where.replace(/\W+/g, '-')}-${size}.png`,
    });
  }
}

const SCREENS: [who: string, path: string, heading: RegExp][] = [
  [E2E_EMAIL, '/contacts', /^Contacts$/],
  [E2E_EMAIL, '/sales', /^Sales$/],
  [E2E_EMAIL, '/sales?tab=closed', /^Closed sales$/],
  [E2E_EMAIL, '/settings/sales', /^New pipeline$/],
  [E2E_EMAIL, '/settings/sales?tab=fields', /^New field$/],
  [E2E_EMAIL, '/settings/sales?tab=store', /^Store$/],
  [E2E_EMAIL, '/numbers', /^WhatsApp numbers$/],
  [E2E_EMAIL, '/settings/profile', /^My profile$/],
  [E2E_EMAIL, '/settings/profile?tab=signature', /^Sign my messages$/],
  [E2E_EMAIL, '/settings/profile?tab=password', /^Change password$/],
  [E2E_MASTER_EMAIL, '/bots', /^Bots$/],
  [E2E_MASTER_EMAIL, '/bots/ai', /AI agents/],
  [E2E_MASTER_EMAIL, '/bots/connections', /AI connections/],
  [E2E_MASTER_EMAIL, '/bots/knowledge', /Knowledge base/],
  [E2E_MASTER_EMAIL, '/bots/reports', /Reports/],
  [E2E_MASTER_EMAIL, '/bots/transcription', /transcription/i],
  [E2E_MASTER_EMAIL, '/settings/people', /^Invite person$/],
  [E2E_MASTER_EMAIL, '/settings/people?tab=invitations', /^Invite person$/],
  [E2E_MASTER_EMAIL, '/settings/service', /^New queue$/],
  [E2E_MASTER_EMAIL, '/settings/service?tab=quick-replies', /^New reply$/],
  [E2E_MASTER_EMAIL, '/settings/brand', /^App name$/],
  [E2E_MASTER_EMAIL, '/settings/brand?tab=domain', /^Register domain$/],
  [E2E_MASTER_EMAIL, '/settings/agency', /^New company$/],
  [E2E_MASTER_EMAIL, '/settings/agency?tab=masters', /^Add master$/],
  [E2E_MASTER_EMAIL, '/settings/agency?tab=audit', /^What happened$/],
  [E2E_SUPER_EMAIL, '/settings/agency', /^New agency$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=accounts', /^Permission$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=ai', /^For every agency$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=audit', /^What happened$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=mode', /^Manage several clients/],
];

test('every screen opens in English with nothing cut off (14)', async ({ page }) => {
  // some thirty screens, each until its network rests
  test.slow();
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await check(page, '/login');
  let who = '';
  for (const [email, path, heading] of SCREENS) {
    if (email !== who) await login(page, email);
    who = email;
    await page.goto(path);
    await expect(page.getByText(heading).locator('visible=true').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await check(page, path);
  }
});

test('a conversation, a contact and a deal read in English (11, 12, 14)', async ({ page }) => {
  await login(page, E2E_EMAIL);
  await page.goto(`/?c=${seeded().conversationId}`);
  await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await check(page, 'conversation');
  await page.goto(`/contacts/${seeded().contactId}`);
  await expect(page.getByRole('heading', { name: 'Fields' }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await check(page, 'contact');
});

test("a number and an amount typed in a contact's fields read the English way (13)", async ({
  page,
}, info) => {
  await login(page, E2E_EMAIL);
  const run = `${info.project.name}_${info.retry}`;
  // in the other company, so the first one keeps the fields the other specs count
  const companyId = seeded().otherCompanyId;
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api${path}`, { headers: { 'x-sb-csrf': '1' }, data });
    expect(res.ok(), `${path} ${res.status()}`).toBe(true);
    return (await res.json()) as { id: string };
  };
  await post('/custom-fields', {
    companyId,
    key: `seats_${run}`,
    label: `Seats ${run}`,
    type: 'number',
  });
  await post('/custom-fields', {
    companyId,
    key: `fee_${run}`,
    label: `Fee ${run}`,
    type: 'money',
  });
  const k = `${info.project.name === 'phone' ? 1 : 0}${info.retry}`;
  const { id } = await post('/contacts', { companyId, name: run, phone: `(48) 97777-30${k}` });
  await page.goto(`/contacts/${id}`);
  await page.getByRole('button', { name: 'Edit fields' }).click();
  const form = page.getByRole('form', { name: 'Edit fields' });
  await form.getByLabel(`Seats ${run}`).fill('1,234');
  await form.getByLabel(`Fee ${run}`).fill('1.234,56');
  await form.getByRole('button', { name: 'Save fields' }).click();
  await expect(form).toContainText(`Invalid value in Fee ${run}. Use, for example, 1,234.56.`);
  await form.getByLabel(`Fee ${run}`).fill('1,234.56');
  await form.getByRole('button', { name: 'Save fields' }).click();
  await expect(form).toBeHidden();
  const saved = await (await page.request.get(`/api/contacts/${id}`)).json();
  expect(saved.fields).toMatchObject({ [`seats_${run}`]: 1234, [`fee_${run}`]: 1234.56 });
});

test('the language picked in the profile stays, also after signing out (1, 3, 4)', async ({
  page,
}) => {
  const lang = page.locator('html');
  await login(page, E2E_EMAIL);
  try {
    await page.goto('/settings/profile');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('pt-BR');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(lang).toHaveAttribute('lang', 'pt-BR');
    await expect(page.getByRole('heading', { name: 'Meu perfil' })).toBeVisible();
    // signed out, this browser keeps it
    await page.request.post('/api/auth/logout', { headers: { 'x-sb-csrf': '1' } });
    await page.goto('/login');
    await expect(lang).toHaveAttribute('lang', 'pt-BR');
    await login(page, E2E_EMAIL);
  } finally {
    await page.goto('/settings/profile');
    const back = page.waitForResponse((r) => r.url().endsWith('/api/me/preferences'));
    await page.getByRole('combobox', { name: 'Idioma' }).selectOption('');
    await page.getByRole('button', { name: 'Salvar' }).click();
    expect((await back).status()).toBe(200);
  }
  await expect(lang).toHaveAttribute('lang', 'en');
  await page.request.post('/api/auth/logout', { headers: { 'x-sb-csrf': '1' } });
  await page.goto('/login');
  await expect(lang).toHaveAttribute('lang', 'en');
});
