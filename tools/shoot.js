#!/usr/bin/env node
/*
 * Screenshot the extension running on a saved Tesco page.
 *
 *   node tools/shoot.js <page.html> <out.png> [tileCount]
 *
 * The page's own scripts are blocked so Tesco's React cannot re-render over
 * the saved DOM; its stylesheets and images still load, so what you see is
 * the real tile design with the extension's badges in place.
 */
const path = require('node:path');
const { chromium } = require('playwright');

const [, , pageArg, outArg, countArg] = process.argv;
if (!pageArg || !outArg) {
  console.error('usage: node tools/shoot.js <page.html> <out.png> [tileCount]');
  process.exit(2);
}
const tileCount = parseInt(countArg || '6', 10);
// A 4th argument of "best" centres the clip on the winning tile.
const focusBest = process.argv[5] === 'best';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1360, height: 1200 },
    deviceScaleFactor: 2
  });

  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (/\.js(\?|$)/i.test(url)) return route.abort();       // no Tesco JS
    if (!url.startsWith('file:')) return route.abort();       // no network
    return route.continue();
  });

  await page.goto('file://' + path.resolve(pageArg), { waitUntil: 'load' });

  // Without the chrome APIs the content script reads settings from
  // localStorage, so TBV_SETTINGS lets a shot exercise sorting or a forced
  // basis: TBV_SETTINGS='{"sort":true}' node tools/shoot.js ...
  if (process.env.TBV_SETTINGS) {
    await page.evaluate((json) => localStorage.setItem('tbv', json), process.env.TBV_SETTINGS);
  }
  await page.addStyleTag({ path: path.join(__dirname, '..', 'src', 'content.css') });
  await page.addScriptTag({ path: path.join(__dirname, '..', 'src', 'settings.js') });
  await page.addScriptTag({ path: path.join(__dirname, '..', 'src', 'parse.js') });
  await page.addScriptTag({ path: path.join(__dirname, '..', 'src', 'content.js') });
  await page.waitForTimeout(2200);

  const n = await page.locator('.tbv-tile').count();
  if (!n) { console.error('no badged tiles rendered'); await browser.close(); process.exit(1); }

  // Clip to the first few tiles so the image shows detail, not a whole page.
  const box = await page.evaluate(({ count, focusBest }) => {
    let all = Array.from(document.querySelectorAll('.tbv-tile'));
    if (focusBest) {
      const best = document.querySelector('.tbv-card.tbv-best');
      const i = all.findIndex((t) => t === best || t.contains(best));
      if (i >= 0) all = all.slice(Math.max(0, i - 1));
    }
    const tiles = all.slice(0, count);
    const rects = tiles.map((t) => t.getBoundingClientRect());
    const pad = 14;
    const x = Math.min(...rects.map((r) => r.left)) - pad;
    const y = Math.min(...rects.map((r) => r.top)) - pad;
    const right = Math.max(...rects.map((r) => r.right)) + pad;
    const bottom = Math.max(...rects.map((r) => r.bottom)) + pad;
    return {
      x: Math.max(0, x + window.scrollX),
      y: Math.max(0, y + window.scrollY),
      width: right - x,
      height: bottom - y
    };
  }, { count: tileCount, focusBest });

  await page.screenshot({ path: outArg, clip: box, scale: 'css' });
  console.log('%s  (%d tiles badged, clip %dx%d)', outArg, n, Math.round(box.width), Math.round(box.height));
  await browser.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
