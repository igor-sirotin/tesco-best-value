/*
 * End-to-end test: run the real content script against the demo pages, which
 * use Tesco-shaped markup. Covers tile discovery, price extraction, Clubcard
 * and multibuy handling, ranking, badging and sorting.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openDemo(file) {
  const dom = await JSDOM.fromFile(path.join(__dirname, '..', 'demo', file), {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true
  });
  await wait(900);                 // initial debounce + scan
  return dom;
}

function tiles(dom) {
  return Array.from(dom.window.document.querySelectorAll('li.product-list--list-item'));
}

// Sorting uses the CSS order property, so this is the order on screen.
function shown(dom) {
  return tiles(dom).sort((a, b) => (a.style.order || 0) - (b.style.order || 0));
}

function titleOf(li) {
  return li.querySelector('h3 a').textContent.trim();
}

function badgeOf(li) {
  const b = li.querySelector('.tbv-badge');
  return b ? b.textContent.replace(/\s+/g, ' ').trim() : null;
}

test('dishwasher tablets: compares per tablet and picks the cheapest', async (t) => {
  const dom = await openDemo('dishwasher-tablets.html');
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const all = tiles(dom);
  assert.strictEqual(all.length, 5, 'all five tiles were found');
  all.forEach((li) => assert.ok(badgeOf(li), `badged: ${titleOf(li)}`));

  // Tesco shows £/kg here; we must have switched the page to per-tablet.
  assert.ok(badgeOf(all[0]).includes('/tablet'), 'compares per tablet, not per kg');

  const best = doc.querySelector('.tbv-tile.tbv-best');
  assert.ok(best, 'a best-value tile is highlighted');
  assert.match(titleOf(best), /Tesco Dishwasher Tablets All In 1 Lemon 40 Pack/);
  assert.match(badgeOf(best), /11\.25p\/tablet/);
  assert.match(badgeOf(best), /BEST VALUE/);

  const byTitle = Object.fromEntries(all.map((li) => [titleOf(li), badgeOf(li)]));

  // £12.00 Clubcard on a 60 pack = 20p, beating the £18.00 shelf price (30p).
  const quantum = byTitle['Finish Quantum Ultimate Dishwasher Tablets 60 Tablets'];
  assert.match(quantum, /20p\/tablet/);
  assert.match(quantum, /Clubcard/);

  // "2 for £36.00 Clubcard Price" on an 80 pack = £18 each = 22.5p a tablet.
  const eighty = byTitle['Finish Powerball Quantum Ultimate Dishwasher Tablets 80 Pack'];
  assert.match(eighty, /22\.5p\/tablet/);
  assert.match(eighty, /buy 2/);

  // "All In 1" must not be read as a one-tablet pack.
  assert.match(byTitle['Finish Powerball All In 1 Max Dishwasher Tablets Lemon 30 Pack'], /30p\/tablet/);
  assert.match(byTitle['Fairy Platinum Plus All In One Dishwasher Tablets Lemon 46 Pack'], /30\.43p\/tablet/);
});

test('mini cans: the 5-for-£2.50 Clubcard offer changes the per-litre price', async (t) => {
  const dom = await openDemo('mini-cans.html');
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const all = tiles(dom);
  assert.strictEqual(all.length, 5);
  assert.ok(badgeOf(all[0]).includes('/litre'), 'mixed sizes compare per litre');

  const byTitle = Object.fromEntries(all.map((li) => [titleOf(li), badgeOf(li)]));

  const single = byTitle['Coca Cola Zero Sugar Mini Can 150Ml'];
  assert.match(single, /£3\.33\/litre/, 'uses 50p per can, not the 85p shelf price');
  assert.match(single, /buy 5/);
  assert.match(single, /Clubcard/);
  assert.match(single, /50p ea \(was 85p\)/);

  // ...which is better value than the 6-pack at its shelf price.
  assert.match(byTitle['Coca Cola Zero Sugar Mini Cans 6 X 150Ml'], /£3\.89\/litre/);

  const best = doc.querySelector('.tbv-tile.tbv-best');
  assert.match(titleOf(best), /Fanta Orange 2L/);
  assert.match(badgeOf(best), /£1\.25\/litre/);
});

test('turning Clubcard off falls back to shelf prices', async (t) => {
  const dom = await openDemo('mini-cans.html');
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const toggle = doc.querySelector('.tbv-panel .tbv-clubcard');
  assert.ok(toggle.checked, 'Clubcard is on by default');
  toggle.checked = false;
  toggle.dispatchEvent(new dom.window.Event('change'));
  await wait(200);

  const single = tiles(dom).map(badgeOf).find((b) => b && b.includes('£5.67/litre'));
  assert.ok(single, 'without Clubcard the single can is back to £5.67/litre');
});

test('sorting re-orders the grid by value and restores it', async (t) => {
  const dom = await openDemo('dishwasher-tablets.html');
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const originalOrder = tiles(dom).map(titleOf);

  const sortToggle = doc.querySelector('.tbv-panel .tbv-sort');
  sortToggle.checked = true;
  sortToggle.dispatchEvent(new dom.window.Event('change'));
  await wait(200);

  const sorted = shown(dom).map(titleOf);
  assert.match(sorted[0], /Tesco Dishwasher Tablets All In 1 Lemon 40 Pack/);
  assert.notDeepStrictEqual(sorted, originalOrder);

  // Values must be non-decreasing down the grid.
  const values = shown(dom).map((li) => parseFloat(badgeOf(li).match(/([\d.]+)p\/tablet/)[1]));
  for (let i = 1; i < values.length; i++) {
    assert.ok(values[i] >= values[i - 1], `sorted ascending: ${values}`);
  }

  sortToggle.checked = false;
  sortToggle.dispatchEvent(new dom.window.Event('change'));
  await wait(200);
  assert.deepStrictEqual(shown(dom).map(titleOf), originalOrder, 'original order restored');
  assert.ok(tiles(dom).every((li) => !li.hasAttribute('style')), 'nothing left on the tiles');
});

test('the panel reports what it compared', async (t) => {
  const dom = await openDemo('dishwasher-tablets.html');
  t.after(() => dom.window.close());
  const status = dom.window.document.querySelector('.tbv-panel .tbv-status').textContent;
  assert.match(status, /5/);
  assert.match(status, /tablet/);
});

/* ---------------------------------------------------------------------------
 * Markup variants. Tesco reshuffles its DOM regularly, so these check the
 * extension copes with shapes the demo pages do not cover.
 * ------------------------------------------------------------------------ */

const fs = require('node:fs');
const SRC = ['settings.js', 'parse.js', 'content.js']
  .map((f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'));

async function runOn(bodyHtml, url) {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: url || 'https://www.tesco.com/groceries/en-GB/search?query=demo'
  });
  SRC.forEach((code) => dom.window.eval(code));
  await wait(700);
  return dom;
}

test('a Clubcard badge split across elements is not read as the shelf price', async (t) => {
  const dom = await runOn(`
    <ul>
      <li class="tile">
        <a href="/groceries/en-GB/products/111">Tesco Dishwasher Tablets 40 Pack</a>
        <div class="price"><p>£4.50</p><p>£6.25/kg</p></div>
        <div class="value-bar"><span>£3.00</span><span>Clubcard Price</span></div>
      </li>
      <li class="tile">
        <a href="/groceries/en-GB/products/222">Finish Dishwasher Tablets 40 Pack</a>
        <div class="price"><p>£8.00</p><p>£11.00/kg</p></div>
      </li>
    </ul>`);
  t.after(() => dom.window.close());

  const badges = Array.from(dom.window.document.querySelectorAll('.tbv-badge'))
    .map((b) => b.textContent.replace(/\s+/g, ' ').trim());

  // £3.00 Clubcard over 40 tablets = 7.5p, and the £4.50 shelf price is
  // still recognised so the "was" note is right.
  assert.match(badges[0], /7\.5p\/tablet/);
  assert.match(badges[0], /Clubcard/);
  assert.match(badges[0], /£3\.00 ea \(was £4\.50\)/);
  assert.match(badges[1], /20p\/tablet/);
});

test('tiles wrapped in extra layers are still found', async (t) => {
  const dom = await runOn(`
    <div><div><section><ul><li><article><div class="inner">
      <h3><a href="/groceries/en-GB/products/333">Tesco Kitchen Towels 6 Rolls</a></h3>
      <div><div><span>£4.20</span></div><div><span>70p/roll</span></div></div>
    </div></article></li>
    <li><article><div class="inner">
      <h3><a href="/groceries/en-GB/products/444">Tesco Kitchen Towels 2 Rolls</a></h3>
      <div><div><span>£1.80</span></div><div><span>90p/roll</span></div></div>
    </div></article></li></ul></section></div></div>`);
  t.after(() => dom.window.close());

  const best = dom.window.document.querySelector('.tbv-tile.tbv-best');
  assert.ok(best, 'found a winner through the nesting');
  assert.match(best.textContent, /6 Rolls/);
  assert.match(best.querySelector('.tbv-badge').textContent, /70p\/roll/);
});

test('products without size info are shown but not ranked', async (t) => {
  const dom = await runOn(`
    <ul>
      <li><a href="/groceries/en-GB/products/555">Tesco Chicken Breast Fillets 640G</a><span>£5.12</span><span>£8.00/kg</span></li>
      <li><a href="/groceries/en-GB/products/666">Tesco Gift Card</a><span>£10.00</span></li>
    </ul>`);
  t.after(() => dom.window.close());

  const badges = Array.from(dom.window.document.querySelectorAll('.tbv-badge'))
    .map((b) => b.textContent.replace(/\s+/g, ' ').trim());
  assert.strictEqual(badges.length, 2);
  assert.ok(badges.some((b) => /no unit data/.test(b)), 'unpriceable item is flagged, not hidden');
  assert.ok(dom.window.document.querySelector('.tbv-status').textContent.match(/without size info/));
});

test('recommendation carousels are badged but never win', async (t) => {
  // Tesco puts "you might also like" rows on category pages. A dishwasher
  // tablet from one of those must not be the best value on a toilet roll page.
  const dom = await runOn(`
    <main>
      <ul class="results">
        <li><a href="/groceries/en-GB/products/101">Tesco Luxury Soft White Toilet Tissue 16 Long Rolls</a><span>£7.50</span></li>
        <li><a href="/groceries/en-GB/products/102">Tesco Luxury Soft White Toilet Tissue 4 Rolls</a><span>£2.00</span></li>
        <li><a href="/groceries/en-GB/products/103">Tesco Luxury Soft Quilted Toilet Tissue 6 Long Rolls</a><span>£3.50</span></li>
      </ul>
      <section class="recommendations">
        <ul>
          <li><a href="/groceries/en-GB/products/201">Finish Quantum All In One 100 Dishwasher Tablets Lemon 1040g</a><span>£17.00</span></li>
          <li><a href="/groceries/en-GB/products/202">Johnson's Baby Cotton Buds 200 Pack</a><span>£1.25</span></li>
        </ul>
      </section>
    </main>`);
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const best = doc.querySelector('.tbv-tile.tbv-best');
  assert.ok(best, 'a winner was picked');
  assert.match(best.textContent, /16 Long Rolls/, 'the cheapest roll wins, not a carousel item');
  assert.match(best.querySelector('.tbv-badge').textContent, /46\.88p\/roll/);

  // The carousel tiles still get a badge, just no rank and no highlight.
  const tablets = Array.from(doc.querySelectorAll('li'))
    .find((li) => /Dishwasher Tablets/.test(li.textContent));
  assert.match(tablets.querySelector('.tbv-badge').textContent, /17p\/tablet/);
  assert.match(tablets.querySelector('.tbv-badge').textContent, /not in these results/);
  assert.ok(!tablets.classList.contains('tbv-best'));
  assert.ok(!tablets.classList.contains('tbv-good'));
});

test('a unit that is not what the page sells is shown but not ranked', async (t) => {
  const dom = await runOn(`
    <ul>
      <li><a href="/groceries/en-GB/products/301">Tesco Luxury Soft White Toilet Tissue 16 Long Rolls</a><span>£7.50</span></li>
      <li><a href="/groceries/en-GB/products/302">Tesco Luxury Soft White Toilet Tissue 4 Rolls</a><span>£2.00</span></li>
      <li><a href="/groceries/en-GB/products/303">Tesco Luxury Soft White Toilet Tissue 6 Long Rolls</a><span>£3.00</span></li>
      <li><a href="/groceries/en-GB/products/304">Tesco Luxury Soft 60 Flushable Toilet Tissue Spring Fresh</a><span>80p</span></li>
    </ul>`);
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  const wipes = Array.from(doc.querySelectorAll('li')).find((li) => /Flushable/.test(li.textContent));
  const badge = wipes.querySelector('.tbv-badge').textContent;
  assert.match(badge, /1\.33p\/tissue/, 'the shopper still sees the per-wipe price');
  assert.match(badge, /not compared here/);
  assert.ok(!wipes.classList.contains('tbv-best'), '1.33p/tissue must not beat 46.88p/roll');

  assert.match(doc.querySelector('.tbv-tile.tbv-best').textContent, /16 Long Rolls/);
});

/* ---------------------------------------------------------------------------
 * Where the extension must keep out of the way.
 * ------------------------------------------------------------------------ */

const GRID = `
  <ul class="results">
    <li><a href="/groceries/en-GB/products/401">Tesco Luxury Soft White Toilet Tissue 16 Long Rolls</a><span>£7.50</span></li>
    <li><a href="/groceries/en-GB/products/402">Tesco Luxury Soft White Toilet Tissue 4 Rolls</a><span>£2.00</span></li>
  </ul>`;

test('the mini-basket on a listing page is left alone', async (t) => {
  // Tesco renders the shopper's basket in a side panel on every listing page.
  const dom = await runOn(`
    <main>${GRID}</main>
    <div aria-label="Basket items" data-testid="basket-items-container">
      <ul>
        <li><a href="/groceries/en-GB/products/501">Finish Quantum All In One 100 Dishwasher Tablets Lemon 1040g</a><span>£17.00</span></li>
        <li><a href="/groceries/en-GB/products/502">Johnson's Baby Cotton Buds 200 Pack</a><span>£1.25</span></li>
      </ul>
    </div>`);
  t.after(() => dom.window.close());
  const doc = dom.window.document;

  assert.strictEqual(doc.querySelectorAll('.tbv-badge').length, 2, 'only the two search results are badged');
  const basket = doc.querySelector('[data-testid="basket-items-container"]');
  assert.strictEqual(basket.querySelectorAll('.tbv-badge').length, 0, 'nothing inside the basket panel');
  assert.match(doc.querySelector('.tbv-card.tbv-best').textContent, /16 Long Rolls/);
});

test('basket and checkout pages get nothing at all', async (t) => {
  for (const url of [
    'https://www.tesco.com/groceries/en-GB/basket',
    'https://www.tesco.com/groceries/en-GB/checkout/delivery',
    'https://www.tesco.com/groceries/en-GB/orders/12345',
    'https://www.tesco.com/shop/en-GB/checkout-confirmation',
    'https://www.tesco.com/shop/en-GB/order-history',
    'https://www.tesco.com/shop/en-GB/my-account',
    'https://www.tesco.com/shop/login'
  ]) {
    const dom = await runOn(`<main>${GRID}</main>`, url);
    assert.strictEqual(dom.window.document.querySelectorAll('.tbv-badge').length, 0, `no badges on ${url}`);
    assert.strictEqual(dom.window.document.querySelectorAll('.tbv-panel').length, 0, `no panel on ${url}`);
    dom.window.close();
  }
});

test('a search for basket liners still works', async (t) => {
  // The path is what excludes a page, not the query string.
  for (const url of [
    'https://www.tesco.com/groceries/en-GB/search?query=basket%20liners',
    'https://www.tesco.com/shop/en-GB/browse/home/basket-liners'
  ]) {
    const dom = await runOn(`<main>${GRID}</main>`, url);
    t.after(() => dom.window.close());
    assert.strictEqual(dom.window.document.querySelectorAll('.tbv-badge').length, 2, url);
  }
});

test('the page settles instead of rescanning itself forever', async (t) => {
  const dom = await runOn(`<main>${GRID}</main>`);
  t.after(() => dom.window.close());
  const win = dom.window;

  const afterFirst = win.TBV_STATS.scans;
  assert.ok(afterFirst >= 1, 'it scanned once');

  // Painting badges mutates the DOM, which the observer watches. If those
  // mutations are not recognised as ours, the extension rescans forever.
  await wait(900);
  assert.strictEqual(win.TBV_STATS.scans, afterFirst,
    `rescanned ${win.TBV_STATS.scans - afterFirst} times with nothing changing`);

  // A real change still gets picked up.
  const li = win.document.createElement('li');
  li.innerHTML = '<a href="/groceries/en-GB/products/403">Tesco Luxury Soft White Toilet Tissue 9 Long Rolls</a><span>£4.00</span>';
  win.document.querySelector('ul.results').appendChild(li);
  await wait(900);
  assert.ok(win.TBV_STATS.scans > afterFirst, 'a genuine DOM change still triggers a rescan');
  assert.strictEqual(win.document.querySelectorAll('.tbv-badge').length, 3);
});
