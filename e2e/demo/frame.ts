import type { Browser } from '@playwright/test';

// The frame around the pictures of the panel: the same green, corners and shadow for all of them.

/** A picture of the panel, taken with two pixels for each of its own. */
export interface Layer {
  png: Buffer;
  width: number;
  height: number;
}

const PAD = 44;
const GAP = 34;

/** One picture, or phones side by side, on the background, as WebP: Chromium itself writes it. */
export async function frame(
  browser: Browser,
  layers: Layer[],
  { phones = false }: { phones?: boolean } = {},
): Promise<Buffer> {
  const width = layers.reduce((sum, l) => sum + l.width, 2 * PAD + GAP * (layers.length - 1));
  const height = Math.max(...layers.map((l) => l.height)) + 2 * PAD;
  const context = await browser.newContext({
    viewport: { width: Math.ceil(width), height: Math.ceil(height) },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.setContent(`<style>
    body { margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center; gap: ${GAP}px;
      background: radial-gradient(90% 120% at 8% 0%, #3f9a7c 0%, transparent 60%),
        radial-gradient(80% 110% at 100% 100%, #2b6f8c 0%, transparent 62%), #17503f; }
    img { display: block; border-radius: ${phones ? 34 : 16}px;
      box-shadow: 0 0 0 ${phones ? '7px #10201b, 0 0 0 8px #ffffff40' : '1px #ffffff59'}, 0 26px 60px -12px #04140ea6, 0 8px 20px #04140e40; }
  </style>${layers.map((l) => `<img width="${l.width}" height="${l.height}" src="data:image/png;base64,${l.png.toString('base64')}">`).join('')}`);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  const cdp = await context.newCDPSession(page);
  const size = { width: Math.ceil(width), height: Math.ceil(height) };
  // this call gives one pixel for each of the page, whatever the context says: the clip asks for two
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'webp',
    quality: 88,
    clip: { x: 0, y: 0, ...size, scale: 2 },
  });
  const saved = await page.evaluate(async (src) => {
    const i = new Image();
    i.src = src;
    await i.decode();
    return i.naturalWidth;
  }, `data:image/webp;base64,${data}`);
  if (saved !== 2 * size.width)
    throw new Error(`saved ${saved} pixels wide, not ${2 * size.width}`);
  await context.close();
  return Buffer.from(data, 'base64');
}
