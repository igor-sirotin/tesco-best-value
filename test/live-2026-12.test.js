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
const { listing, tile, DISHWASHER, PAPER } = require('./listing.js');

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
    // As shown: sorting sets the CSS order property and leaves the elements alone.
    titles: () => [...doc.querySelectorAll('#list-content > li')]
      .sort((a, b) => (a.style.order || 0) - (b.style.order || 0)).map((li) => li.querySelector('h2').textContent),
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
  assert.match(page.titles()[0], /Tesco All-in-One/, 'still sorted');
  await page.set('.tbv-sort', false);
  assert.deepStrictEqual(page.titles(), want);
});

test('offers: conditions and savings that change what you pay', () => {
  const got = (text, base) => { const o = promo(text, base); return o && [o.qty, o.itemPrice]; };
  // The shelf price may have the saving in it already.
  assert.deepStrictEqual(got('Save 25% Was £8.00 Now £6.00', 6), [1, 6]);
  assert.strictEqual(got('Save 1/3 Was £9.00', 6), null);
  // Conditions after the dash.
  assert.deepStrictEqual(got('Save 25% Clubcard Price - When You Buy 6 Or More Selected Wines', 8), [6, 6]);
  assert.strictEqual(got('Save £5 Clubcard Price - When You Spend £40 On Pampers', 12), null);
  assert.strictEqual(got('Save 25% on any 75cl bottle', 8), null);
  assert.deepStrictEqual(got('£3.00 off Clubcard Price', 10), [1, 7]);
  assert.strictEqual(got('£10.00 Save £1 when you buy 2', 10), null);
});

test('counts: packs of packs, sheets and rounded unit prices', () => {
  const count = (...a) => { const c = mk(...a).measures.count; return c && [c.size, c.label, c.strong]; };
  assert.deepStrictEqual(count('Pampers Sensitive Baby Wipes 12 x 52 Pack', 10, '£0.02/each'), [624, 'wipe', true]);
  assert.deepStrictEqual(count('Finish Dishwasher Tablets 2 x 40 Pack', 8, '£0.10/each'), [80, 'tablet', true]);
  assert.deepStrictEqual(count('Nappies Size 4 x 44 Pack', 5), [44, 'nappy', true]);
  assert.deepStrictEqual(count('Kleenex Balsam Tissues 72 Sheets 8 Pack', 10, '£1.25/each'), [576, 'sheet', true]);
  assert.deepStrictEqual(count('Kleenex Ultra Soft 64 Pack', 1.6, '£2.50/100sht'), [64, 'sheet', true]);
  assert.deepStrictEqual(count('Lavazza Coffee Pods 16 x 7.5g', 4), [16, 'pod', true]);
  // £0.01 is anything from half a penny up, so 200 fits as well as 100.
  assert.strictEqual(count('Cotton Buds 100% Cotton 200 Pack', 1, '£0.01/each')[0], 200);
  assert.strictEqual(count('Tesco Cotton Buds', 1, '£0.00/each'), undefined);
  assert.strictEqual(count('Dishwasher Tablets 999999 Tablets', 5), undefined);
});

test('a drink sold per each keeps its litres, a bin bag does not', () => {
  close(mk('Monster Energy 12 x 500ml', 18, '£18.00/each').measures.volume.size, 6);
  assert.strictEqual(mk('Bin Bags 70 Litre 10 Pack', 3.75, '£0.38/each').measures.volume, undefined);
});

test('a long title does not hang the page', () => {
  const title = '1'.repeat(2500) + ' 1g'.repeat(800);
  const t0 = performance.now();
  T.parseSizeFromTitle(title);
  assert.ok(performance.now() - t0 < 500);
});

test('an offer or unit price in a product name is ignored', async (t) => {
  const page = await open(listing([
    { title: 'Tesco Dishwasher Tablets 40 Pack', price: '£4.00' },
    { title: 'Acme Dishwasher Tablets 50 Pack 2 for £1', price: '£30.00' },
    { title: 'Acme Dishwasher Tablets 50 Pack Save 95%', price: '£30.00' },
    { title: 'Acme Dishwasher Tablets 50 Pack £0.01/each', price: '£30.00' }
  ]));
  t.after(() => page.win.close());
  const b = page.badges();
  assert.match(b[0], /10p\/tablet.*BEST VALUE/);
  b.slice(1).forEach((x) => assert.match(x, /^60p\/tablet/));
});

test('the unit price of a Clubcard price is not taken for the shelf one', async (t) => {
  const page = await open(listing([
    { title: '<span><span>Lager 330ml 12 Pack</span></span>', price: '£12.00', unit: '£3.03/litre', offers: [{ text: '£9.00 Clubcard Price', unit: '£2.27/litre' }] },
    { title: 'Other Lager 10 x 440ml', price: '£11.00', unit: '£2.50/litre' }
  ]).replace(/<div class="(rating|shelf)"[\s\S]*?<\/div>/g, ''));
  t.after(() => page.win.close());
  assert.match(page.badges()[0], /£2\.27\/litre.*3\.96 litres/);
});

test('an offer split over elements is read as a whole', async (t) => {
  const page = await open(listing([
    { title: 'Red Wine 75cl', price: '£8.00', offers: ['<span>Save 25%</span><span>when you buy 6</span>'] },
    { title: 'White Wine 75cl', price: '£8.00', offers: ['<span>Save 25%</span><span>Clubcard Price</span>'] },
    { title: 'Rose Wine 75cl', price: '£7.00' }
  ]));
  t.after(() => page.win.close());
  assert.match(page.badges()[0], /buy 6 · £6\.00 ea/);
  assert.match(page.badges()[1], /Clubcard · £6\.00 ea/);
});

test('with offers off, only shelf prices count', async (t) => {
  const page = await open(listing([
    { title: 'Red Wine 75cl', price: '£8.00', offers: ['Buy 6 or more Save 25%'] },
    { title: 'White Wine 75cl', price: '£9.00', offers: ['Any 2 for £10'] },
    { title: 'Rose Wine 75cl', price: '£7.00' }
  ]));
  t.after(() => page.win.close());
  await page.set('.tbv-clubcard', false);
  assert.match(page.badges()[2], /BEST VALUE/);
  page.badges().forEach((b) => assert.doesNotMatch(b, /buy|ea \(was/));
});

test('sorting leaves the elements where Tesco put them', async (t) => {
  const page = await open(listing(DISHWASHER));
  t.after(() => page.win.close());
  const before = [...page.doc.querySelector('#list-content').children];
  await page.set('.tbv-sort', true);
  assert.match(page.titles()[0], /Tesco All-in-One/);
  assert.deepStrictEqual([...page.doc.querySelector('#list-content').children].map((e) => before.indexOf(e)), before.map((_, i) => i));
});

test('the panel counts only what was compared', async (t) => {
  const page = await open(listing([
    { title: 'Tesco Toilet Tissue 4 Rolls', price: '£2.25' },
    { title: 'Tesco Toilet Tissue 9 Rolls', price: '£4.00' },
    { title: 'Tesco 60 Flushable Toilet Tissue Spring Fresh', price: '80p' }
  ]));
  t.after(() => page.win.close());
  assert.match(page.doc.querySelector('.tbv-status').textContent, /^2 compared per roll/);
});

test('a carousel bigger than the results does not take their place', async (t) => {
  const rolls = [
    { title: 'Tesco Luxury Soft White Toilet Tissue 6 Long Rolls', price: '£3.25', unit: '£0.16/100sht' },
    { title: 'Springforce Toilet Tissue 8 White Longer Rolls', price: '£2.52', unit: '£0.10/100sht' },
    { title: 'Tesco Luxury Soft White Toilet Tissue 16 Long Rolls', price: '£8.00', unit: '£0.15/100sht' }
  ];
  const market = [16, 18, 36, 12, 60].map((n, i) => ({ title: `Marketplace Toilet Roll ${n} Rolls`, price: `£${9 + i}.00` }));
  const cells = (rows, from) => rows.map((r, i) => tile({ id: from + i, ...r }).replace(/<(\/?)li\b/g, '<$1div')).join('');
  // As served: the carousel is a cell of the results. And, below them, one that is not.
  const inside = listing(rolls).replace('</ul>', `<li id="mp-visibility-widget"><h2>More from Marketplace</h2><div><div>${cells(market, 400000000)}</div></div></li></ul>`);
  const below = listing(rolls).replace('</ul>', `</ul><div id="content-carousel"><div>${cells(market, 400000000)}</div></div>`);
  for (const html of [inside, below]) {
    const page = await open(html);
    t.after(() => page.win.close());
    const own = () => [...page.doc.querySelectorAll('#list-content > li[data-testid]')];
    assert.match(page.doc.querySelector('.tbv-status').textContent, /^3 compared per 100 sheets|^3 compared per sheet/);
    assert.match(own()[1].querySelector('.tbv-badge').textContent, /BEST VALUE/);
    assert.strictEqual(page.doc.querySelectorAll('.tbv-best').length, 1);
    await page.set('.tbv-sort', true);
    assert.match(own().sort((a, b) => a.style.order - b.style.order)[0].textContent, /Springforce/);
  }
});
