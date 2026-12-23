#!/usr/bin/env node
// Screenshots (2x) of the popup in light and dark, and of a listing page:
//   <out-dir>/{popup-light,popup-dark,listing,signed-in}.png
// With --store it writes docs/popup.png and docs/listing.png, used by store:assets.
// Usage: npm run shots -- <out-dir> | npm run shots -- --store
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { launch, root, POPUP, SEARCH } from './browser.mjs';

const store = process.argv[2] === '--store';
const dir = store ? path.join(root, 'docs') : path.resolve(process.argv[2] || 'shots');
mkdirSync(dir, { recursive: true });

for (const colorScheme of store ? ['light'] : ['light', 'dark']) {
  const ctx = await launch({ colorScheme, deviceScaleFactor: 2, viewport: { width: 1000, height: 640 } });
  const page = await ctx.newPage();
  if (colorScheme === 'light') {
    await page.goto(`${SEARCH}dishwasher%20tablets`);
    await page.waitForSelector('.tbv-badge-best');
    await page.screenshot({ path: path.join(dir, 'listing.png') });
    if (!store) {
      await page.goto(`${SEARCH}dishwasher%20tablets&signed-in`);
      await page.waitForSelector('.tbv-badge-best');
      await page.screenshot({ path: path.join(dir, 'signed-in.png') });
    }
  }
  await page.setViewportSize({ width: 340, height: 300 });
  await page.goto(POPUP);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.locator('body').screenshot({ path: path.join(dir, store ? 'popup.png' : `popup-${colorScheme}.png`) });
  await ctx.close();
}
