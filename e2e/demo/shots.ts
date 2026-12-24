// Takes the pictures of the README and of docs/screenshots.md (126-readme-screenshots). `run.mjs --demo` starts
// the stack and calls it; names after the command take only those: `pnpm screenshots hero phone`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Locator, type Page } from '@playwright/test';
import { DEMO_EMAIL, DEMO_PASSWORD, type Demo, SHOP } from './data.js';
import { frame, type Layer } from './frame.js';
import { type Ready, setUp } from './setup.js';
import { photoAt } from './shop.js';

const baseURL = process.env.E2E_BASE_URL;
if (!baseURL || !process.env.E2E_SEED) throw new Error('run it with `pnpm screenshots`');
const out = fileURLToPath(new URL('../../docs/assets/screenshots/', import.meta.url));
const only = new Set(process.argv.slice(2));

/** Office hours, whatever the time is when the pictures are taken: a zone where it is now about 2 PM. */
const zone = (() => {
  const ahead = ((14 - new Date().getUTCHours() + 36) % 24) - 12;
  // the names of these zones have the sign the other way round
  return `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
})();

/** What must never be on a picture: the machine's address, the tests' data, a real phone, Portuguese. */
const WRONG = [
  /127\.0\.0\.1|localhost|e2e/i,
  /[ãõçáéíóúâêô](?!\w*fé\b)/i,
  // a phone is always written with its +, which is checked below
  /\(\d{2,3}\) ?\d|(?<![+\d])\d{10,13}\b/,
  /\b(loja|pedido|etapa|conversa|caracteres|participantes|votos?|cliente|voc[eê]|n[aã]o)\b/i,
];
async function check(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const fields = [...document.querySelectorAll('input, textarea')].map(
      (e) => (e as HTMLInputElement).value,
    );
    return [document.body.innerText, ...fields].join('\n');
  });
  const clean = text.replace(/café/g, '');
  for (const wrong of WRONG) {
    const found = wrong.exec(clean);
    if (found) throw new Error(`${name}: "${clean.slice(found.index - 30, found.index + 40)}"`);
  }
  for (const [phone] of clean.matchAll(/\+\d[\d ()-]{8,}/g)) {
    if (!/^1202555 ?01\d\d$/.test(phone.replace(/\D/g, ''))) throw new Error(`${name}: ${phone}`);
  }
}

/** A voice note without a voice: only its length shows. */
function silence(seconds: number): Buffer {
  const rate = 8000;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + rate * seconds, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write('data', 36);
  head.writeUInt32LE(rate * seconds, 40);
  return Buffer.concat([head, Buffer.alloc(rate * seconds, 128)]);
}

interface Size {
  width: number;
  height: number;
  dark?: boolean;
}
const DESKTOP: Size = { width: 1360, height: 860 };
const PHONE: Size = { width: 390, height: 800 };

async function open(browser: Browser, { width, height, dark }: Size): Promise<Page> {
  const context = await browser.newContext({
    baseURL: baseURL as string,
    locale: 'en-US',
    timezoneId: zone,
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: 'reduce',
    hasTouch: width < 820,
  });
  await context.route(`${SHOP}/**`, (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: photoAt(route.request().url()) ?? '' }),
  );
  await context.route('**/api/messages/*/media*', (route) =>
    route.fulfill({ contentType: 'audio/wav', body: silence(11) }),
  );
  const page = await context.newPage();
  const login = await page.request.post('/api/auth/login', {
    headers: { 'x-sb-csrf': '1' },
    data: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
  });
  if (!login.ok()) throw new Error(`login: ${login.status()}`);
  return page;
}

async function go(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}

/** The page at rest, without the focus of what was last pressed; whole, or one part with room around it. */
async function take(
  page: Page,
  name: string,
  crop?: { of?: Locator; pad?: number; x?: number; y?: number; width?: number; height?: number },
): Promise<Layer> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);
  await check(page, name);
  const view = page.viewportSize() as { width: number; height: number };
  const box = (await crop?.of?.boundingBox()) ?? { x: 0, y: 0, ...view };
  const pad = crop?.pad ?? 0;
  const x = Math.max(0, crop?.x ?? box.x - pad);
  const y = Math.max(0, crop?.y ?? box.y - pad);
  const clip = {
    x,
    y,
    width: Math.min(view.width - x, crop?.width ?? box.width + 2 * pad),
    height: Math.min(view.height - y, crop?.height ?? box.height + 2 * pad),
  };
  return { png: await page.screenshot({ clip }), width: clip.width, height: clip.height };
}

/** Inside the white sheet of a page, beside the menu: `top` leaves out the room above the title. */
const sheet = (page: Page, top = 60, bottom = 18) => {
  const { width, height } = page.viewportSize() as { width: number; height: number };
  return { x: 236, y: top, width: width - 236 - 34, height: height - top - bottom };
};

const chatOf = (demo: Demo, name: string) => `/?c=${demo.conversations[name]}`;
const chat = (page: Page) => page.getByRole('region', { name: 'Conversation', exact: true });
const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });

async function openSales(page: Page) {
  if ((page.viewportSize()?.width ?? 0) > 820) {
    await button(chat(page), /^Sales/).click();
  } else {
    await button(chat(page), 'More options').click();
    await page.getByRole('menuitem', { name: /^Sales/ }).click();
  }
  const panel = page.getByRole('complementary', { name: 'Sales' });
  await panel.waitFor();
  return panel;
}

/** The customer's side of a test, one message at a time. */
async function say(scope: Locator, page: Page, field: string, texts: string[]) {
  for (const text of texts) {
    await scope.getByLabel(field).fill(text);
    await scope.getByLabel(field).press('Enter');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(400);
  }
}

type Shot = (b: Browser, d: Ready) => Promise<Buffer>;

const SHOTS: Record<string, Shot> = {
  async hero(b, d) {
    const page = await open(b, { width: 1560, height: 940 });
    await go(page, chatOf(d, 'Sofia Marshall'));
    const panel = await openSales(page);
    await button(panel, /Living room set/).click();
    const desk = await take(page, 'hero');
    return frame(b, [desk]);
  },
  async 'store-deal'(b, d) {
    const page = await open(b, { width: 1360, height: 1004 });
    await go(page, `/sales/${d.sofaDeal}`);
    return frame(b, [await take(page, 'store-deal', sheet(page, 66))]);
  },
  async 'ai-agent'(b, d) {
    const page = await open(b, { width: 1360, height: 900 });
    await go(page, `/bots/ai/${d.agent}`);
    // the raw answer of a tool is written for the model, in Portuguese, and the time
    // of a scripted answer means nothing: docs/screenshots.md says both are out
    await page.addStyleTag({ content: '.tline.tool, .tline-meta { display: none }' });
    await say(page.locator('.tester'), page, 'Customer message', [
      'Do you have something warm for the sofa?',
      'Can I return it if it doesn’t match?',
    ]);
    return frame(b, [await take(page, 'ai-agent', sheet(page))]);
  },
  async 'flow-trace'(b, d) {
    const page = await open(b, { width: 1580, height: 760 });
    await go(page, `/bots/${d.flow}`);
    await button(page, 'Test').click();
    const tester = page.locator('.tester');
    await button(tester, 'Start test').click();
    await say(tester, page, "Customer's answer", [
      '1',
      'Something warm for the sofa',
      'I’ll take it',
    ]);
    await button(tester, 'Trace').click();
    await tester.locator('.tester-trace').evaluate((e) => e.scrollTo(0, e.scrollHeight));
    // the end of the path would be under the test: the canvas moves until it is not
    await button(page, 'Minimap').click();
    const test = (await tester.boundingBox()) as { x: number };
    const deal = (await page.locator('.react-flow__node[data-id="new_deal"]').boundingBox()) as {
      x: number;
      width: number;
    };
    const by = deal.x + deal.width + 40 - test.x;
    await button(page, 'Hand').click();
    await page.mouse.move(600, 640);
    await page.mouse.down();
    await page.mouse.move(600 - by, 640, { steps: 5 });
    await page.mouse.up();
    await button(page, 'Select').click();
    return frame(b, [await take(page, 'flow-trace')]);
  },
  async board(b) {
    const page = await open(b, { width: 1600, height: 780 });
    await go(page, '/sales');
    return frame(b, [
      await take(page, 'board', { ...sheet(page), x: 250, width: 1600 - 250 - 34 }),
    ]);
  },
  async contact(b, d) {
    const page = await open(b, { width: 1360, height: 1274 });
    await go(page, `/contacts/${d.contacts['Sofia Marshall']}`);
    return frame(b, [await take(page, 'contact', sheet(page, 66))]);
  },
  async phone(b, d) {
    const page = await open(b, PHONE);
    await go(page, '/');
    const list = await take(page, 'phone');
    await go(page, chatOf(d, 'Sofia Marshall'));
    const talk = await take(page, 'phone');
    const panel = await openSales(page);
    await button(panel, /Living room set/).click();
    return frame(b, [list, talk, await take(page, 'phone')], { phones: true });
  },
  async products(b, d) {
    const page = await open(b, { width: 1480, height: 900 });
    await go(page, chatOf(d, 'Ava Lindqvist'));
    const panel = await openSales(page);
    await button(panel, 'New deal').click();
    for (const n of [2, 2]) await panel.getByRole('button', { name: /^Add/ }).nth(n).click();
    await panel
      .getByText('Soy candle (Cedar and fig)', { exact: true })
      .evaluate((e) => e.closest('li')?.scrollIntoView());
    return frame(b, [await take(page, 'products', { of: chat(page) })]);
  },
  async won(b) {
    const page = await open(b, { width: 1360, height: 940 });
    await go(page, '/sales?tab=closed');
    return frame(b, [await take(page, 'won', sheet(page))]);
  },
  async order(b, d) {
    const page = await open(b, { width: 1480, height: 760 });
    await go(page, chatOf(d, 'Chloe Martin'));
    const panel = await openSales(page);
    await button(panel, /1044/).click();
    return frame(b, [await take(page, 'order', { of: chat(page) })]);
  },
  async store(b) {
    const page = await open(b, { width: 1360, height: 860 });
    await go(page, '/settings/sales?tab=store');
    return frame(b, [
      await take(page, 'store', { ...sheet(page, 24), x: 222, width: 1360 - 222 - 34 }),
    ]);
  },
  async search(b, d) {
    const page = await open(b, DESKTOP);
    await go(page, chatOf(d, 'Sofia Marshall'));
    await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('lamps');
    await page.locator('.search-results').getByRole('region', { name: 'Messages' }).waitFor();
    await page
      .locator('.search-results')
      .getByRole('region', { name: 'Messages' })
      .getByRole('button', { name: /Sofia Marshall/ })
      .click();
    await page.locator('.bubble.found').waitFor();
    return frame(b, [
      await take(page, 'search', {
        x: 218,
        y: 14,
        width: 1360 - 218 - 16,
        height: DESKTOP.height - 28,
      }),
    ]);
  },
  async group(b, d) {
    const page = await open(b, { width: 1480, height: 960 });
    await go(page, `/?c=${d.group}`);
    return frame(b, [await take(page, 'group', { of: chat(page) })]);
  },
  async notes(b, d) {
    const page = await open(b, { width: 1480, height: 960 });
    await go(page, chatOf(d, 'Sofia Marshall'));
    return frame(b, [await take(page, 'notes', { of: chat(page) })]);
  },
  async builder(b) {
    const page = await open(b, { width: 1360, height: 860 });
    await go(page, '/bots');
    await button(page, 'Create with AI').click();
    const panel = page.getByRole('dialog', { name: 'Create with AI' });
    await panel
      .getByLabel('Message to the AI')
      .fill(
        'Create a bot that greets wholesale customers, finds out what they need and hands over to a person',
      );
    await button(panel, 'Send').click();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
    return frame(b, [await take(page, 'builder', sheet(page))]);
  },
  async reports(b) {
    const page = await open(b, { width: 1360, height: 740 });
    await go(page, '/bots/reports');
    return frame(b, [await take(page, 'reports', sheet(page, 50))]);
  },
  async dark(b, d) {
    const page = await open(b, { ...DESKTOP, dark: true });
    await go(page, chatOf(d, 'Sofia Marshall'));
    return frame(b, [await take(page, 'dark')]);
  },
};

const wrong = [...only].filter((n) => !SHOTS[n]);
if (wrong.length > 0)
  throw new Error(`no picture ${wrong.join(', ')}: ${Object.keys(SHOTS).join(', ')}`);
mkdirSync(out, { recursive: true });
const ready = await setUp(baseURL, JSON.parse(process.env.E2E_SEED) as Demo);
const browser = await chromium.launch();
let failed = 0;
try {
  for (const [name, shot] of Object.entries(SHOTS)) {
    if (only.size > 0 && !only.has(name)) continue;
    try {
      const file = await shot(browser, ready);
      writeFileSync(`${out}${name}.webp`, file);
      console.log(`${name}.webp ${Math.round(file.length / 1024)} KB`);
    } catch (err) {
      failed += 1;
      console.error(`${name}: ${err instanceof Error ? err.message : err}`);
    }
    for (const c of browser.contexts()) await c.close();
  }
} finally {
  await browser.close();
  await ready.close();
}
process.exit(failed > 0 ? 1 : 0);
