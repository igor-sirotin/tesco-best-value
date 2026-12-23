#!/usr/bin/env node
// Runs the real extension in Chromium against a copy of Tesco's markup: manifest matches,
// chrome.storage, and the popup talking to an open tab. No network needed.
// Usage: npm run e2e
import assert from 'node:assert/strict';
import { launch, POPUP, SEARCH, DISHWASHER, HEART } from './browser.mjs';

const ctx = await launch();
const page = await ctx.newPage();
const popup = await ctx.newPage();
const badges = () => page.locator('.tbv-badge').count();
const settle = (n) => page.waitForFunction((n) => document.querySelectorAll('.tbv-badge').length === n, n, { timeout: 5000 });
const stored = () => popup.evaluate(() => chrome.storage.sync.get());

let failed = false;
async function scenario(name, fn) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (e) {
    failed = true;
    console.log(`not ok - ${name}: ${e.message}`);
  }
}

await scenario('badges a listing and picks a winner', async () => {
  await page.goto(`${SEARCH}dishwasher%20tablets`);
  await settle(DISHWASHER.length);
  assert.match(await page.locator('.tbv-badge-best').innerText(), /9\.25p\/tablet/);
});

await scenario('the popup drives an open tab', async () => {
  await popup.goto(POPUP);
  await popup.locator('#sort').check();
  // The cheapest is on screen first, at the top left.
  await page.waitForFunction(() => {
    const at = (li) => { const r = li.getBoundingClientRect(); return r.top * 1e4 + r.left; };
    const [first] = [...document.querySelectorAll('#list-content > li')].sort((a, b) => at(a) - at(b));
    return /9\.25p/.test(first?.querySelector('.tbv-badge')?.textContent);
  });
  await popup.locator('#basis').selectOption('mass');
  await page.waitForFunction(() => /\/kg/.test(document.querySelector('.tbv-badge-best')?.textContent));
  await popup.locator('#basis').selectOption('auto');
  await popup.locator('#highlightTop').fill('99');
  await popup.locator('#highlightTop').blur();
  await popup.waitForFunction(() => document.querySelector('#highlightTop').value === '20');
});

await scenario('turning it off leaves the page as it was', async () => {
  await popup.locator('#enabled').uncheck();
  await settle(0);
  assert.equal(await page.locator('.tbv-panel, .tbv-tile, .tbv-card').count(), 0);
  assert.match(await page.locator('#list-content > li h2').first().innerText(), /85s Dishwasher/);
  assert.equal(await page.locator('#list-content > li[style]').count(), 0, 'no order left behind');
  await popup.locator('#enabled').check();
  await settle(DISHWASHER.length);
});

await scenario('the panel saves only what changed, and stays collapsed', async () => {
  await page.locator('.tbv-collapse').click();
  await popup.waitForFunction(async () => (await chrome.storage.sync.get()).collapsed === true);
  assert.ok(!('clubcard' in await stored()), 'untouched settings are not written');
  await page.reload();
  await settle(DISHWASHER.length);
  assert.equal(await page.locator('.tbv-panel-body').isVisible(), false);
});

await scenario('leaves room for the favourite button, also when it comes late', async () => {
  // Per tile: free space right of the badge, and whether it touches the button.
  const measure = () => page.evaluate(() => [...document.querySelectorAll('#list-content > li')].map((li) => {
    const box = (sel) => li.querySelector(sel)?.getBoundingClientRect();
    const [badge, heart, card] = [box('.tbv-badge'), box('.heart'), box('.card')];
    return { gap: Math.round(card.right - badge.right), clear: !heart || badge.right <= heart.left || badge.top >= heart.bottom };
  }));
  await page.goto(`${SEARCH}dishwasher%20tablets`);
  await settle(DISHWASHER.length);
  const plain = await measure();
  await page.evaluate((html) => document.querySelectorAll('.card').forEach((c) => c.insertAdjacentHTML('beforeend', html)), HEART);
  await page.waitForTimeout(900);
  const late = await measure();
  await page.goto(`${SEARCH}dishwasher%20tablets&signed-in`);
  await settle(DISHWASHER.length);
  const early = await measure();
  assert.ok(plain.every((t) => t.gap === plain[0].gap && t.gap < 25), 'full width without the button');
  assert.ok(late.every((t) => t.clear), 'clear of a late button');
  assert.ok(early.every((t) => t.clear), 'clear of the button');
  assert.deepEqual(late, early);
});

await scenario('starts on the homepage, and works once a search opens without a page load', async () => {
  await page.goto('https://www.tesco.com/');
  await page.waitForTimeout(900);
  assert.equal(await page.locator('.tbv-badge, .tbv-panel').count(), 0, 'nothing on the homepage');
  await page.evaluate(() => history.pushState({}, '', '/shop/en-GB/search?query=dishwasher+tablets'));
  await settle(DISHWASHER.length);
  await page.evaluate(() => history.pushState({}, '', '/'));
  await settle(0);
});

await scenario('basket, orders, checkout and sign-in stay untouched', async () => {
  for (const p of ['shop/en-GB/trolley', 'shop/en-GB/orders', 'shop/en-GB/checkout/delivery', 'account/auth/en-GB/login']) {
    await page.goto(`https://www.tesco.com/${p}`);
    await page.waitForTimeout(700);
    assert.equal(await badges(), 0, p);
    assert.equal(await page.locator('.tbv-panel').count(), 0, p);
  }
});

await ctx.close();
process.exit(failed ? 1 : 0);
