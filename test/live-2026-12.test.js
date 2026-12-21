/*
 * Strings and markup taken from live tesco.com pages in December 2026, after
 * the move from /groceries/ to /shop/.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const T = require('../src/parse.js');
const S = require('../src/settings.js');
const { listing, DISHWASHER, PAPER } = require('./listing.js');

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const mk = (title, basePrice, unitPriceText, promoTexts = []) =>
  T.evaluateProduct({ title, basePrice, unitPriceText, promoTexts }, { clubcard: true });
const promo = (text, base) => T.parsePromo(text, base);

test('sizes: names that end in x, ranges, trailing counts', () => {
  close(T.parseSizeFromTitle('Pepsi Max 2L').volume, 2);
  close(T.parseSizeFromTitle('Pepsi Max 330Ml').volume, 0.33);
  close(T.parseSizeFromTitle('Weetabix 430g').mass, 0.43);
  close(T.parseSizeFromTitle('Volvic Still Water 1.5L x 6').volume, 9);
  assert.strictEqual(T.parseSizeFromTitle('Tesco Large Whole Chicken 1.7-2.1kg').mass, null);
  const pills = T.parseSizeFromTitle('Centrum Women 50+ Multivitamins & Minerals Tablets 30s');
  assert.deepStrictEqual([pills.count, pills.countLabel], [30, 'tablet']);
  const pods = T.parseSizeFromTitle('STARBUCKS House Blend by NESPRESSO Coffee Pods, Medium Roast, 57g Box of 10');
  assert.deepStrictEqual([pods.count, pods.countLabel], [10, 'pod']);
  const pants = T.parseSizeFromTitle('Fred & Flo Easy Fit Pants Size 8 28 Pack');
  assert.deepStrictEqual([pants.count, pants.countLabel], [28, 'nappy']);
  close(T.parseSizeFromTitle('Tesco Tropical Sunshine Detergent Capsules 25W washes 425ml').count, 25);
});

test('money: thousands, and pence before a unit price', () => {
  close(T.parseUnitPrice('£2,312.50/litre').perCanonical, 2312.5);
  close(T.parseMoney('60p Clubcard Price(£2.73/kg)'), 0.6);
});

test('unknown words are never units, even ones every object has', () => {
  assert.strictEqual(T.unitInfo('constructor'), null);
  assert.strictEqual(T.labelFamily('constructor'), 'constructor');
});

test('offers: the best of several multibuys', () => {
  const p = promo('2 for £20 or 3 for £29 or 4 for £38 Clubcard Price - Any 2 For £20, 3 For £29 Or 4 For £38', 14);
  assert.strictEqual(p.qty, 4);
  close(p.itemPrice, 9.5);
  assert.ok(T.countLooseMoney(p.text) <= 2, 'and the block is not thrown away for having three prices');
});

test('offers: discounts with a minimum quantity', () => {
  const wine = promo('Buy 6 or more Save 25% Clubcard Price - Save 25% On Selected Wines When You Buy 6 + Bottles', 20);
  assert.strictEqual(wine.qty, 6);
  close(wine.itemPrice, 15);
  close(promo('Buy 1 get 1 half price', 4).itemPrice, 3);
  assert.strictEqual(promo('Buy one get second half price', 4), null);
});

test('offers: a quantity is never dropped', () => {
  assert.deepStrictEqual([6, 6], [promo('Any 6 save 25% Clubcard Price', 8)].flatMap((o) => [o.qty, o.itemPrice]));
  assert.strictEqual(promo('Save 25% when you buy any 6', 8).qty, 6);
  assert.strictEqual(promo('Buy any 3 save £2 Clubcard Price', 5), null);
  assert.strictEqual(promo('Buy any three save 25%', 8), null);
});

test('a dash is not always a range, and nappy sacks are not nappies', () => {
  close(T.parseSizeFromTitle('Aptamil First Milk Stage 1 - 800g').mass, 0.8);
  assert.strictEqual(T.parseSizeFromTitle('Chicken 1.7 - 2.1kg').mass, null);
  assert.strictEqual(T.parseSizeFromTitle('Tesco Fred & Flo Nappy Sacks 300 Pack').countLabel, 'item');
  assert.strictEqual(T.parseSizeFromTitle('Mens Pants 5 Pack').countLabel, 'item');
});

test('offers: money that is not the price', () => {
  // A meal deal costs what it costs with a drink and a snack.
  assert.strictEqual(promo('£3.85 Meal Deal Main Clubcard Price £4.25 Meal Deal Main Regular Price - Selected Drink', 4.5), null);
  assert.strictEqual(promo('Spend £20 save £5 Clubcard Price', 25), null);
  // "Save 50p" is not "costs 50p".
  close(promo('Save 50p Clubcard Price', 2).itemPrice, 1.5);
  // The unit price in brackets is lower than the price here.
  close(promo('60p Clubcard Price(£0.27/100g)', 0.85).itemPrice, 0.6);
  close(promo('£10.00 Half Price Clubcard Price(£2.53/litre)', 20).itemPrice, 10);
  close(promo('£3.25 Save 1/3 Clubcard Price(£2.03/100sht)', 5).itemPrice, 3.25);
});

test('paper is compared per sheet, as Tesco prices it', () => {
  const roll = mk('Tesco Luxury Soft White Toilet Tissue 16 Long Rolls', 8, '£0.15/100sht');
  assert.strictEqual(T.formatUnitPrice(T.unitPriceFor(roll, 'count')), '15p/100 sheets');
  const towel = mk('Foxy Ultrawipe Kitchen towel 3ply 2 Roll 140 sheets', 3.75, '£2.68/100sht');
  assert.strictEqual(towel.measures.count.size, 140);
  assert.strictEqual(towel.measures.count.source, 'title');
});

test("Tesco's unit price corrects a pack size the title leaves open", () => {
  close(mk('Lager 330ml 12 Pack', 12, '£3.03/litre').measures.volume.size, 3.96);
  // Sold per bag: 70 litres is what a bag holds.
  const bags = mk('Beast Super Strong Drawstring Bin Bags 70 Litre 10 Pack', 3.75, '£0.38/each');
  assert.strictEqual(bags.measures.volume, undefined);
  assert.strictEqual(T.chooseBasis([bags, bags]), 'count');
});

test("Tesco's unit price picks the right number out of the title", () => {
  const count = (...a) => { const c = mk(...a).measures.count; return [c.size, c.label]; };
  assert.deepStrictEqual(count('Tesco 30 Bin Liner 50L Drawstring', 2.5, '£0.08/each'), [30, 'item']);
  assert.deepStrictEqual(count('Fred & Flo 26 Easy Fit Nappy Pants Size 9', 4.4, '£0.17/each'), [26, 'nappy']);
  assert.deepStrictEqual(count('Clarence Court Burford Buff Large 6 Eggs', 3.5, '£0.58/each'), [6, 'item']);
  assert.deepStrictEqual(count('Weetabix Original Breakfast Cereal 24 Pack', 3.5, '£0.15/each'), [24, 'item']);
  // Rounded to a penny on a 4p nappy, so 45 by Tesco's figure.
  assert.deepStrictEqual(count('Fred & Flo Newborn Nappy Size 1 50 Pack', 1.8, '£0.04/each'), [50, 'nappy']);
  assert.deepStrictEqual(count('GEEZY Kitchen Towel Paper 64 Sheets Pack of 2', 6.59, '£6.59/each'), [128, 'sheet']);
});

test('equal unit prices share a rank', () => {
  const page = [mk('Cola 2L', 2, '£1.00/litre'), mk('Cola 1L', 1, '£1.00/litre'), mk('Cola 1L', 3, '£3.00/litre')];
  T.rankProducts(page, 'volume');
  assert.deepStrictEqual(page.map((p) => p.rank), [1, 1, 3]);
});

test('sizes and prices read naturally', () => {
  assert.strictEqual(T.formatSize(53, 'wash'), '53 washes');
  assert.strictEqual(T.formatSize(22, 'nappy'), '22 nappies');
  assert.strictEqual(T.formatSize(2, 'kg'), '2 kg');
  assert.strictEqual(T.formatSize(1, 'roll'), '1 roll');
  assert.strictEqual(T.formatMoney(0.99999), '£1.00');
});

test('settings: anything unexpected in storage falls back to a default', () => {
  assert.deepStrictEqual(S.clean(null), S.DEFAULTS);
  assert.deepStrictEqual(S.clean({ basis: '<b>', sort: 'yes', highlightTop: 'x', extra: 1 }), S.DEFAULTS);
  assert.strictEqual(S.clean({ highlightTop: 500 }).highlightTop, 20);
  assert.strictEqual(S.clean({ highlightTop: -2 }).highlightTop, 3);
});

/* ------------------------------------------------------------- the page -- */

const SRC = ['settings.js', 'parse.js', 'content.js']
  .map((f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(html, url = 'https://www.tesco.com/shop/en-GB/search?query=demo') {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url });
  SRC.forEach((code) => dom.window.eval(code));
  await wait(700);
  const doc = dom.window.document;
  return {
    dom, doc, win: dom.window,
    titles: () => [...doc.querySelectorAll('#list-content > li h2')].map((h) => h.textContent),
    badges: () => [...doc.querySelectorAll('#list-content > li')].map((li) => li.querySelector('.tbv-badge')?.textContent),
    async set(sel, value) {
      const el = doc.querySelector(sel);
      if (typeof value === 'boolean') el.checked = value; else el.value = value;
      el.dispatchEvent(new dom.window.Event('change'));
      await wait(30);
    }
  };
}

test('the December 2026 markup is read correctly', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  const b = page.badges();
  assert.match(b[0], /15p\/tablet.*buy 4 · Clubcard · £12\.75 ea \(was £17\.00\) · 85 tablets/);
  assert.match(b[1], /9\.25p\/tablet.*BEST VALUE/);
  assert.match(b[5], /9\.33p\/tablet/);
});

test('sorting never puts an uncompared product first', async (t) => {
  const rows = [
    { title: 'Tesco Toilet Tissue 16 Long Rolls', price: '£8.00' },
    { title: 'Tesco Toilet Tissue 4 Rolls', price: '£2.25' },
    { title: 'Tesco Toilet Tissue 9 Rolls', price: '£4.00' },
    { title: 'Tesco 60 Flushable Toilet Tissue Spring Fresh', price: '80p' }
  ];
  const page = await open(listing(rows));
  t.after(() => page.win.close());
  await page.set('.tbv-sort', true);
  assert.deepStrictEqual(page.titles(), [rows[2], rows[0], rows[1], rows[3]].map((r) => r.title));
});

test('tiles that load while sorted survive switching the sort off', async (t) => {
  const page = await open(listing(PAPER));
  t.after(() => page.win.close());
  const before = page.titles();
  await page.set('.tbv-sort', true);
  assert.notDeepStrictEqual(page.titles(), before);

  const extra = page.doc.createElement('ul');
  extra.innerHTML = listing([{ title: 'Late Toilet Tissue 9 Rolls', price: '£1.00', unit: '£0.05/100sht', id: 399 }]);
  page.doc.querySelector('#list-content').append(extra.querySelector('li'));
  await wait(450);
  assert.strictEqual(page.titles()[0], 'Late Toilet Tissue 9 Rolls', 'sorted in');

  await page.set('.tbv-sort', false);
  assert.deepStrictEqual(page.titles(), [...before, 'Late Toilet Tissue 9 Rolls']);
});

test('changing "highlight top" repaints badges whose text stays the same', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  assert.strictEqual(page.doc.querySelectorAll('.tbv-badge-good').length, 2);
  await page.set('.tbv-top', '5');
  assert.strictEqual(page.doc.querySelectorAll('.tbv-badge-good').length, 4);
});

test('a price rewritten in place, to one of the same length, is noticed', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  page.doc.querySelectorAll('.online-components-product-tile-price__text')[1].firstChild.nodeValue = '£9.90';
  await wait(450);
  assert.match(page.badges()[1], /24\.75p\/tablet/);
});

test('scans still happen on a page that never stops changing', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  const before = page.win.TBV_STATS.scans + page.win.TBV_STATS.skipped;
  for (let i = 0; i < 10; i++) {
    page.doc.querySelector('h1').textContent = `tick ${i}`;
    await wait(100);
  }
  assert.ok(page.win.TBV_STATS.scans + page.win.TBV_STATS.skipped > before);
});

test('markup in a product name stays text', async (t) => {
  const page = await open(listing([
    { title: '&lt;img src=x onerror=alert(1)&gt; Tablets 40 Pack', price: '£4.00' },
    { title: 'Tablets 20 Pack', price: '£4.00' }
  ]));
  t.after(() => page.win.close());
  assert.strictEqual(page.doc.querySelectorAll('.tbv-badge img, .tbv-panel img').length, 0);
});

test('nothing is read from or written to the storage of tesco.com', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  await page.set('.tbv-sort', true);
  assert.strictEqual(page.win.localStorage.length, 0);
});

test('the basket under /shop/ is left alone, and coming back works', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  const before = page.titles();
  await page.set('.tbv-sort', true);

  page.win.history.pushState({}, '', '/shop/en-GB/trolley');
  await wait(1200);
  assert.strictEqual(page.doc.querySelectorAll('.tbv-badge, .tbv-panel').length, 0);
  assert.deepStrictEqual(page.titles(), before, "in Tesco's order");

  page.win.history.pushState({}, '', '/shop/en-GB/search?query=demo');
  await wait(1200);
  assert.strictEqual(page.doc.querySelectorAll('.tbv-badge').length, before.length);
});

test('discounts without the word Clubcard are picked up from the page', async (t) => {
  const page = await open(listing([
    { title: 'Red Wine 75cl', price: '£8.00', offers: ['Buy 6 or more Save 25%'] },
    { title: 'White Wine 75cl', price: '£9.00', offers: ['Save 1/3'] },
    { title: 'Rose Wine 75cl', price: '£7.00' }
  ]));
  t.after(() => page.win.close());
  const b = page.badges();
  assert.match(b[0], /£8\.00\/litre.*buy 6 · £6\.00 ea/);
  assert.match(b[1], /£8\.00\/litre.*£6\.00 ea/);
});

test("Tesco's own re-sort while sorted is what comes back", async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  await page.set('.tbv-sort', true);
  const grid = page.doc.querySelector('#list-content');
  const reversed = [...grid.children].reverse();
  const want = reversed.map((li) => li.querySelector('h2').textContent);
  reversed.forEach((li) => grid.append(li));
  await wait(450);
  assert.notDeepStrictEqual(page.titles(), want, 'sorted again');
  await page.set('.tbv-sort', false);
  assert.deepStrictEqual(page.titles(), want);
});
