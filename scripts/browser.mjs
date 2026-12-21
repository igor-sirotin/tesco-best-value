// Chromium with the unpacked extension loaded, for the e2e run and the screenshots.
// tesco.com is answered from test/listing.js, so nothing here touches the network.
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '..');
export const { listing, DISHWASHER, PAPER } = createRequire(import.meta.url)('../test/listing.js');

// Chrome derives unpacked extension IDs from the directory path.
const id = [...createHash('sha256').update(root).digest('hex').slice(0, 32)]
  .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
export const POPUP = `chrome-extension://${id}/src/popup.html`;
export const SEARCH = 'https://www.tesco.com/shop/en-GB/search?query=';

export async function launch(options = {}) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'tbv-')), {
    channel: 'chromium',
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
    ...options,
  });
  await ctx.route('https://www.tesco.com/**', (route) => {
    const paper = new URL(route.request().url()).searchParams.get('query') === 'toilet roll';
    return route.fulfill({
      contentType: 'text/html',
      body: paper ? listing(PAPER, 'Results for “toilet roll”') : listing(DISHWASHER, 'Results for “dishwasher tablets”'),
    });
  });
  return ctx;
}
