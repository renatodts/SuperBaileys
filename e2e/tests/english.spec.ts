import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import {
  E2E_EMAIL,
  E2E_MANAGER_EMAIL,
  E2E_PASSWORD,
  E2E_SUPER_EMAIL,
  FIELD_LABELS,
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

/** Names the seeded workspace gave its number, stages and fields: data, the same in every language. */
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
  [E2E_EMAIL, '/sales?tab=closed', /^Won$/],
  [E2E_EMAIL, '/sales?tab=lost', /^Lost$/],
  [E2E_EMAIL, '/settings/sales', /^New pipeline$/],
  [E2E_EMAIL, '/settings/sales?tab=fields', /^New field$/],
  [E2E_EMAIL, '/settings/sales?tab=store', /^Store$/],
  [E2E_EMAIL, '/numbers', /^Devices$/],
  [E2E_EMAIL, '/settings/profile', /^My profile$/],
  [E2E_EMAIL, '/settings/profile?tab=signature', /^Sign my messages$/],
  [E2E_EMAIL, '/settings/profile?tab=password', /^Change password$/],
  [E2E_MANAGER_EMAIL, '/bots', /New flow/],
  [E2E_MANAGER_EMAIL, '/bots/ai', /AI agents/],
  [E2E_MANAGER_EMAIL, '/bots/knowledge', /Knowledge base/],
  [E2E_MANAGER_EMAIL, '/bots/reports', /Reports/],
  [E2E_MANAGER_EMAIL, '/settings/people', /^Invite person$/],
  [E2E_MANAGER_EMAIL, '/settings/people?tab=invitations', /^Invite person$/],
  [E2E_MANAGER_EMAIL, '/settings/service', /^New department$/],
  [E2E_MANAGER_EMAIL, '/settings/service?tab=quick-replies', /^New reply$/],
  [E2E_MANAGER_EMAIL, '/settings/ai', /^New connection$/],
  [E2E_MANAGER_EMAIL, '/settings/ai?tab=transcription', /^Audio transcription$/],
  [E2E_MANAGER_EMAIL, '/settings/ai?tab=knowledge-search', /^Knowledge base search$/],
  [E2E_MANAGER_EMAIL, '/settings/brand', /^App name$/],
  [E2E_MANAGER_EMAIL, '/settings/brand?tab=domain', /^Register domain$/],
  [E2E_MANAGER_EMAIL, '/settings/workspace', /^Workspace name$/],
  [E2E_MANAGER_EMAIL, '/settings/workspace?tab=audit', /^(What happened|Nothing recorded yet\.)$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=workspaces', /^New workspace$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=accounts', /^Access$/],
  [E2E_SUPER_EMAIL, '/settings/ai?tab=connections&workspace=default', /^New connection$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=ai', /^For the whole platform$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=audit', /^What happened$/],
  [E2E_SUPER_EMAIL, '/settings/platform?tab=installation', /^Currency$/],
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
    if (path.endsWith('tab=installation')) {
      await page.getByRole('button', { name: 'Change mode' }).click();
      await check(page, `${path}, its dialog`);
    }
  }
});
