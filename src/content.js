/*
 * Tesco Best Value - content script.
 *
 * Finds product tiles on any Tesco listing page, works out the real price you
 * would pay per kg / litre / tablet (Clubcard and multibuy included), badges
 * every tile and optionally re-sorts the grid so the best value is first.
 *
 * Nothing here depends on Tesco's CSS class names: tiles are found by walking
 * up from product links, and prices are read from the rendered text. That is
 * deliberate - Tesco ships new markup often.
 */
(function () {
  'use strict';

  var T = globalThis.TBV;
  if (!T) return;

  var PRODUCT_ID_RE = /\/products?\/(\d+)/;
  var OFFER_KEYWORD_RE = /club\s*card|\bany\s*\d+\s*for\b|\b\d+\s*for\s*[£\d]|when you buy|buy\s*\d+\s*get|half price|\bsave\s*(?:£|\d+p)|meal deal|multibuy/i;
  var STATE_ATTR = 'data-tbv';

  /*
   * Never badge the basket or the checkout. The manifest already keeps the
   * script off those URLs, but Tesco is a single-page app: navigating to the
   * basket does not reload the page, so the script that started life on a
   * listing page is still running. Hence the runtime check too.
   *
   * Matched on the path only - a search for "basket liners" must still work.
   */
  var EXCLUDED_PATH_RE = /\/(basket|trolley|checkout|order-confirmation|orders|payment)(\/|$)/i;

  // Mini-basket drawers and "added to basket" panels sit on listing pages.
  var BASKET_CONTAINER_SEL = [
    '[class*="basket" i]', '[class*="trolley" i]',
    '[id*="basket" i]', '[id*="trolley" i]',
    '[data-testid*="basket" i]', '[data-testid*="trolley" i]',
    '[data-auto*="basket" i]', '[data-auto*="trolley" i]',
    '[aria-label*="basket" i]', '[aria-label*="trolley" i]'
  ].join(',');

  function onExcludedPage() {
    try { return EXCLUDED_PATH_RE.test(location.pathname); } catch (e) { return false; }
  }

  var DEFAULTS = {
    enabled: true,
    clubcard: true,
    basis: 'auto',        // auto | count | mass | volume
    sort: false,
    highlightTop: 3,
    debug: false
  };

  // Cheap always-on counters so a slow page can be diagnosed in the console
  // via TBV_STATS rather than guessed at.
  var stats = { scans: 0, skipped: 0, tiles: 0, totalMs: 0, lastMs: 0, maxMs: 0, mutations: 0, sorts: 0 };
  globalThis.TBV_STATS = stats;

  var settings = Object.assign({}, DEFAULTS);
  var observer = null;
  var writing = false;                 // true while we are mutating the DOM
  var cardCache = new WeakMap();       // tile -> the element that draws the card
  var badgeCache = new WeakMap();      // tile -> { html, node }
  var tileSig = new WeakMap();         // tile -> { id, len, badge } after painting
  var lastProducts = [];
  var lastBasis = null;
  var gridOrder = new WeakMap();   // grid element -> original child order
  var rescanTimer = null;
  var panel = null;

  // ------------------------------------------------------------- storage --

  function loadSettings(cb) {
    try {
      chrome.storage.sync.get(DEFAULTS, function (stored) {
        if (!chrome.runtime.lastError && stored) Object.assign(settings, stored);
        cb();
      });
    } catch (e) {
      try { Object.assign(settings, JSON.parse(localStorage.getItem('tbv') || '{}')); } catch (e2) {}
      cb();
    }
  }

  function saveSettings() {
    try { chrome.storage.sync.set(settings); }
    catch (e) { try { localStorage.setItem('tbv', JSON.stringify(settings)); } catch (e2) {} }
  }

  // ------------------------------------------------------- tile discovery --

  /*
   * A tile is the largest ancestor of a product link that still refers to
   * exactly one product. That definition survives markup changes.
   *
   * The count of distinct products per ancestor is built by walking up from
   * each link once - O(links x depth). Asking each ancestor directly, with
   * querySelectorAll, re-scans the whole grid subtree near the top of every
   * chain and dominates the scan on a busy page.
   */
  function findTiles() {
    var anchors = document.querySelectorAll('a[href*="/products/"], a[href*="/product/"]');
    var idsByEl = new Map();
    var found = [];

    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var m = (a.getAttribute('href') || '').match(PRODUCT_ID_RE);
      if (!m) continue;
      if (a.closest('.tbv-panel')) continue;
      found.push({ a: a, id: m[1] });

      var el = a.parentElement, depth = 0;
      while (el && el !== document.documentElement && depth < 20) {
        var set = idsByEl.get(el);
        if (!set) { set = new Set(); idsByEl.set(el, set); }
        set.add(m[1]);
        el = el.parentElement;
        depth++;
      }
    }

    var seen = new Set();
    var tiles = [];
    for (var j = 0; j < found.length; j++) {
      var link = found[j].a;
      var node = link, tile = null;
      for (var d = 0; d < 12; d++) {
        var parent = node.parentElement;
        if (!parent || parent === document.body || parent === document.documentElement) break;
        var ids = idsByEl.get(parent);
        if (!ids || ids.size !== 1) break;
        node = parent;
        tile = node;
      }
      if (!tile) tile = link.parentElement || link;
      if (seen.has(tile)) continue;
      seen.add(tile);
      if (tile.closest && tile.closest(BASKET_CONTAINER_SEL)) continue;
      tiles.push({ id: found[j].id, el: tile });
    }
    return tiles;
  }

  // ---------------------------------------------------------- extraction --

  /*
   * Elements carrying a bit of text - the price, the offer line, the unit
   * price. Built from a single pass over the tile's text nodes, pushing each
   * one into its parent and the few ancestors above it, because an offer is
   * often split across sibling spans ("£2.00" + "Clubcard Price").
   *
   * Reading textContent off every element instead is quadratic in the tile:
   * each call re-walks that element's whole subtree.
   */
  function textBlocks(tile) {
    var map = new Map();
    var walker = document.createTreeWalker(tile, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      var raw = node.nodeValue;
      if (!raw || !raw.trim()) continue;
      var el = node.parentElement;
      if (!el || el.closest('.tbv-badge')) continue;   // never read our own badge
      for (var lvl = 0; el && lvl < 4; lvl++) {
        var cur = map.get(el);
        map.set(el, cur === undefined ? raw : cur + ' ' + raw);
        if (el === tile) break;
        el = el.parentElement;
      }
    }

    var out = [];
    map.forEach(function (text, el) {
      var t = text.replace(/\s+/g, ' ').trim();
      if (t && t.length <= 260) out.push({ el: el, text: t });
    });
    return out;
  }

  function getTitle(tile) {
    var best = '';
    var links = tile.querySelectorAll('a[href*="/products/"], a[href*="/product/"]');
    for (var i = 0; i < links.length; i++) {
      var t = (links[i].textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length > best.length) best = t;
    }
    if (best.length < 4) {
      var h = tile.querySelector('h1, h2, h3, h4, [data-testid*="title" i]');
      if (h) best = (h.textContent || '').replace(/\s+/g, ' ').trim() || best;
    }
    if (best.length < 4) {
      var img = tile.querySelector('img[alt]');
      if (img) best = (img.getAttribute('alt') || '').trim() || best;
    }
    return best;
  }

  function countMoney(text) {
    var m = text.match(new RegExp(T.MONEY_SRC, 'gi'));
    return m ? m.length : 0;
  }

  function extract(tile) {
    var blocks = textBlocks(tile);
    var title = getTitle(tile);

    // Offer lines: anything that reads like a promotion.
    var promoTexts = [];
    var seenPromo = new Set();
    blocks.forEach(function (b) {
      if (!OFFER_KEYWORD_RE.test(b.text)) return;
      if (countMoney(b.text) > 2) return;          // too coarse a block to trust
      var key = b.text.toLowerCase();
      if (seenPromo.has(key)) return;
      seenPromo.add(key);
      promoTexts.push(b.text);
    });
    if (promoTexts.length > 8) promoTexts = promoTexts.slice(0, 8);

    // Tesco's own unit price, e.g. "£5.67/litre".
    var unitPriceText = null;
    for (var i = 0; i < blocks.length; i++) {
      if (OFFER_KEYWORD_RE.test(blocks[i].text)) continue;
      if (T.parseUnitPrice(blocks[i].text)) { unitPriceText = blocks[i].text; break; }
    }

    // The shelf price: the first standalone money value outside any offer.
    var basePrice = null;
    for (var j = 0; j < blocks.length; j++) {
      var b2 = blocks[j];
      if (!T.ONLY_MONEY_RE.test(b2.text)) continue;
      if (b2.el.closest('[class*="clubcard" i], [data-testid*="clubcard" i]')) continue;
      var ctx = ((b2.el.parentElement && b2.el.parentElement.textContent) || '')
        .replace(/\s+/g, ' ').toLowerCase();
      if (/\bwas\b|\brrp\b|\bbefore\b/.test(ctx) && !/now/.test(ctx)) continue;
      // Tesco sometimes splits a Clubcard badge into "£2.00" + "Clubcard Price".
      // The offer parser picks that price up; it must not pose as the shelf price.
      if (ctx.length <= 120 && /club\s*card/.test(ctx) && b2.el.parentElement !== tile) continue;
      basePrice = T.parseMoney(b2.text);
      if (basePrice !== null) break;
    }
    if (basePrice === null) {
      for (var k = 0; k < blocks.length; k++) {
        if (OFFER_KEYWORD_RE.test(blocks[k].text)) continue;
        if (T.parseUnitPrice(blocks[k].text)) continue;
        var v = T.parseMoney(blocks[k].text);
        if (v !== null) { basePrice = v; break; }
      }
    }

    return { title: title, basePrice: basePrice, unitPriceText: unitPriceText, promoTexts: promoTexts };
  }

  // -------------------------------------------------------------- badges --

  /*
   * A tile's visual card is usually an inner wrapper, not the <li> itself:
   * the <li> is a bare grid cell and the white, rounded, bordered box lives
   * one or two levels down. Putting the badge in the <li> leaves it stranded
   * above the card, so walk down the first-child chain to the styled box.
   */
  function cardFor(tile) {
    var cached = cardCache.get(tile);
    if (cached && cached.isConnected && tile.contains(cached)) return cached;
    var card = cardOf(tile);
    cardCache.set(tile, card);
    return card;
  }

  /*
   * getComputedStyle and getBoundingClientRect both force the browser to
   * flush pending style and layout work, so this is only ever called once per
   * tile - the result is cached in cardCache.
   */
  function cardOf(tile) {
    var tileWidth = tile.getBoundingClientRect().width;
    var el = tile;
    for (var i = 0; i < 4; i++) {
      var child = el.firstElementChild;
      if (!child || child.classList.contains('tbv-badge')) break;
      var rect = child.getBoundingClientRect();
      if (!tileWidth || rect.width < tileWidth * 0.8) break;
      var cs;
      try { cs = getComputedStyle(child); } catch (e) { break; }
      var bg = cs.backgroundColor;
      var painted = (bg && bg !== 'transparent' && !/rgba\(0,\s*0,\s*0,\s*0\)/.test(bg)) ||
        parseFloat(cs.borderTopWidth) > 0 ||
        (cs.borderTopLeftRadius && cs.borderTopLeftRadius !== '0px');
      el = child;
      if (painted) return child;
    }
    return tile;
  }

  function clearBadges() {
    cardCache = new WeakMap();
    badgeCache = new WeakMap();
    tileSig = new WeakMap();

    document.querySelectorAll('.tbv-badge').forEach(function (n) { n.remove(); });
    document.querySelectorAll('[' + STATE_ATTR + ']').forEach(function (n) {
      n.removeAttribute(STATE_ATTR);
      n.classList.remove('tbv-tile');
    });
    document.querySelectorAll('.tbv-card').forEach(function (n) {
      n.classList.remove('tbv-card', 'tbv-best', 'tbv-good', 'tbv-unknown');
    });
  }

  // Returns the badge's class list and inner HTML, so paint() can tell whether
  // anything actually changed before touching the DOM.
  function badgeMarkup(product) {
    if (!product.unit) {
      return {
        cls: 'tbv-badge tbv-badge-unknown',
        html: '<span class="tbv-value">no unit data</span>'
      };
    }

    var classes = ['tbv-badge'];
    var rank = product.rank;
    var cls = rank === 1 ? 'tbv-badge-best'
      : (rank && rank <= settings.highlightTop ? 'tbv-badge-good' : '');
    if (cls) classes.push(cls);

    var parts = [];
    parts.push('<span class="tbv-value">' + T.formatUnitPrice(product.unit) + '</span>');

    if (rank === 1) {
      parts.push('<span class="tbv-tag">BEST VALUE</span>');
    } else if (rank && product.pctWorse !== null) {
      parts.push('<span class="tbv-tag tbv-delta">+' + product.pctWorse.toFixed(0) + '%</span>');
    }

    var notes = [];
    if (product.requiredQty > 1) notes.push('buy ' + product.requiredQty);
    if (product.usedClubcard) notes.push('Clubcard');
    if (product.effectivePrice !== null && product.basePrice !== null &&
        product.effectivePrice < product.basePrice - 1e-9) {
      notes.push(T.formatMoney(product.effectivePrice) + ' ea (was ' + T.formatMoney(product.basePrice) + ')');
    }
    if (product.unit.source === 'title') {
      notes.push(trimNum(product.unit.size) + ' ' + product.unit.label + (product.unit.size > 1 ? 's' : ''));
    }
    if (product.offGrid) notes.push('not in these results');
    else if (product.unranked) notes.push('not compared here');
    if (notes.length) parts.push('<span class="tbv-note">' + notes.join(' · ') + '</span>');

    return { cls: classes.join(' '), html: parts.join('') };
  }

  function trimNum(n) {
    return (Math.round(n * 1000) / 1000).toString();
  }

  function rankClass(p) {
    if (!p.unit) return 'tbv-unknown';
    if (p.rank === 1) return 'tbv-best';
    if (p.rank && p.rank <= settings.highlightTop) return 'tbv-good';
    return '';
  }

  /*
   * Update the badges. A badge whose contents have not changed is left in
   * place: tearing every badge out and building a new one made the browser
   * restyle the whole grid on each pass, which was most of the cost.
   */
  function paint(products) {
    // Read first - resolving cards can force layout - then write.
    products.forEach(function (p) {
      if (p.tileEl && p.tileEl.isConnected) p.cardEl = cardFor(p.tileEl);
    });

    products.forEach(function (p) {
      var tile = p.tileEl;
      var card = p.cardEl;
      if (!tile || !card || !tile.isConnected) return;

      var markup = badgeMarkup(p);
      var cached = badgeCache.get(tile);

      if (cached && cached.node.isConnected && cached.html === markup.html &&
          cached.node.parentElement === card) {
        // Nothing about this tile changed; leave its DOM alone entirely.
      } else {
        var node = (cached && cached.node.isConnected) ? cached.node : document.createElement('div');
        node.className = markup.cls;
        node.innerHTML = markup.html;
        if (node.parentElement !== card || card.firstChild !== node) {
          card.insertBefore(node, card.firstChild);
        }
        badgeCache.set(tile, { html: markup.html, node: node });
      }

      if (!tile.hasAttribute(STATE_ATTR)) {
        tile.classList.add('tbv-tile');
        tile.setAttribute(STATE_ATTR, '1');
      }
      if (!card.classList.contains('tbv-card')) card.classList.add('tbv-card');

      var want = rankClass(p);
      ['tbv-best', 'tbv-good', 'tbv-unknown'].forEach(function (c) {
        if (c !== want && card.classList.contains(c)) card.classList.remove(c);
      });
      if (want && !card.classList.contains(want)) card.classList.add(want);
    });
  }

  // ---------------------------------------------------------- re-sorting --

  function gridOf(products) {
    var counts = new Map();
    products.forEach(function (p) {
      var parent = p.tileEl && p.tileEl.parentElement;
      if (!parent) return;
      counts.set(parent, (counts.get(parent) || 0) + 1);
    });
    var best = null, bestN = 0;
    counts.forEach(function (n, el) { if (n > bestN) { bestN = n; best = el; } });
    return bestN >= 2 ? best : null;
  }

  /*
   * Put the grid in the order the settings ask for - and, crucially, do
   * nothing at all when it is already in that order. Re-appending every tile
   * on every scan forced a full relayout of the grid each time, even with
   * sorting switched off.
   */
  function applySort(products) {
    var grid = gridOf(products);
    if (!grid) return;

    if (!gridOrder.has(grid)) {
      gridOrder.set(grid, Array.prototype.slice.call(grid.children));
    }

    var inGrid = products.filter(function (p) { return p.tileEl && p.tileEl.parentElement === grid; });
    var tiles = new Set(inGrid.map(function (p) { return p.tileEl; }));

    var wanted;
    if (settings.sort) {
      var ranked = inGrid.filter(function (p) { return p.unit; })
        .sort(function (a, b) { return a.unit.value - b.unit.value; });
      var unranked = inGrid.filter(function (p) { return !p.unit; });
      wanted = ranked.concat(unranked).map(function (p) { return p.tileEl; });
    } else {
      wanted = gridOrder.get(grid).filter(function (el) { return tiles.has(el); });
    }

    // Keep anything that is not a product tile where it already is.
    var children = Array.prototype.slice.call(grid.children);
    var target = children.slice();
    var next = 0;
    for (var i = 0; i < target.length; i++) {
      if (tiles.has(target[i]) && next < wanted.length) target[i] = wanted[next++];
    }

    var same = true;
    for (var j = 0; j < target.length; j++) {
      if (target[j] !== children[j]) { same = false; break; }
    }
    if (same) return;

    stats.sorts++;
    var frag = document.createDocumentFragment();
    for (var k = 0; k < target.length; k++) frag.appendChild(target[k]);
    grid.appendChild(frag);
  }

  // ------------------------------------------------------------- panel ----

  function buildPanel() {
    if (panel && panel.isConnected) return panel;
    panel = document.createElement('div');
    panel.className = 'tbv-panel';
    panel.innerHTML = [
      '<div class="tbv-panel-head">',
      '  <span class="tbv-panel-title">Best value</span>',
      '  <button class="tbv-collapse" title="Collapse">&minus;</button>',
      '</div>',
      '<div class="tbv-panel-body">',
      '  <label class="tbv-row"><span>Compare by</span>',
      '    <select class="tbv-basis">',
      '      <option value="auto">Auto</option>',
      '      <option value="count">Per item / tablet</option>',
      '      <option value="mass">Per kg</option>',
      '      <option value="volume">Per litre</option>',
      '    </select></label>',
      '  <label class="tbv-row tbv-check"><input type="checkbox" class="tbv-clubcard"><span>Use Clubcard &amp; multibuy prices</span></label>',
      '  <label class="tbv-row tbv-check"><input type="checkbox" class="tbv-sort"><span>Sort page by best value</span></label>',
      '  <label class="tbv-row"><span>Highlight top</span><input type="number" class="tbv-top" min="1" max="20" step="1"></label>',
      '  <div class="tbv-status"></div>',
      '  <button class="tbv-rescan">Rescan page</button>',
      '</div>'
    ].join('');
    document.body.appendChild(panel);

    panel.querySelector('.tbv-collapse').addEventListener('click', function () {
      panel.classList.toggle('tbv-collapsed');
      this.textContent = panel.classList.contains('tbv-collapsed') ? '+' : '−';
    });
    panel.querySelector('.tbv-basis').addEventListener('change', function () {
      settings.basis = this.value; saveSettings(); scan(true);
    });
    panel.querySelector('.tbv-clubcard').addEventListener('change', function () {
      settings.clubcard = this.checked; saveSettings(); scan(true);
    });
    panel.querySelector('.tbv-sort').addEventListener('change', function () {
      settings.sort = this.checked; saveSettings(); scan(true);
    });
    panel.querySelector('.tbv-top').addEventListener('change', function () {
      settings.highlightTop = Math.max(1, parseInt(this.value, 10) || 3); saveSettings(); scan(true);
    });
    panel.querySelector('.tbv-rescan').addEventListener('click', function () { scan(true); });

    return panel;
  }

  var BASIS_LABEL = { count: 'per item', mass: 'per kg', volume: 'per litre' };

  function syncPanel(products, basis) {
    var p = buildPanel();
    p.querySelector('.tbv-basis').value = settings.basis;
    p.querySelector('.tbv-clubcard').checked = !!settings.clubcard;
    p.querySelector('.tbv-sort').checked = !!settings.sort;
    p.querySelector('.tbv-top').value = settings.highlightTop;

    var comparable = products.filter(function (x) { return x.unit; }).length;
    var skipped = products.length - comparable;
    var lines = [];
    if (basis) {
      var unitName = T.dominantLabel(products);
      lines.push('<strong>' + comparable + '</strong> compared ' +
                 (settings.basis === 'auto' ? 'by ' + (unitName ? 'per ' + unitName : BASIS_LABEL[basis]) +
                  ' <em>(auto)</em>' : BASIS_LABEL[basis]));
    } else {
      lines.push('Nothing comparable on this page');
    }
    if (skipped) lines.push('<span class="tbv-muted">' + skipped + ' without size info</span>');
    p.querySelector('.tbv-status').innerHTML = lines.join('<br>');
  }

  // --------------------------------------------------------------- scan ---

  /*
   * Has anything we care about changed since the last pass? Tesco's app
   * mutates constantly - lazy images, hover state, carousels - and almost
   * none of it affects a price. Comparing the product ids and the amount of
   * text in each tile (excluding our own badge) is far cheaper than
   * re-extracting and repainting 30 tiles.
   */
  function unchangedSince(tiles) {
    if (tiles.length !== lastProducts.length) return false;
    for (var i = 0; i < tiles.length; i++) {
      var rec = tileSig.get(tiles[i].el);
      if (!rec || rec.id !== tiles[i].id) return false;
      if (!rec.badge || !rec.badge.isConnected) return false;
      if (rec.len !== tiles[i].el.textContent.length) return false;
    }
    return true;
  }

  function recordSignatures(tiles) {
    for (var i = 0; i < tiles.length; i++) {
      var cached = badgeCache.get(tiles[i].el);
      tileSig.set(tiles[i].el, {
        id: tiles[i].id,
        len: tiles[i].el.textContent.length,
        badge: cached ? cached.node : null
      });
    }
  }

  function scan(force) {
    if (!settings.enabled || onExcludedPage()) {
      clearBadges();
      if (panel) { panel.remove(); panel = null; }
      return;
    }
    var t0 = (performance && performance.now) ? performance.now() : Date.now();

    var tiles = findTiles();
    if (!force && tiles.length && unchangedSince(tiles)) {
      stats.skipped++;
      return;
    }

    if (!tiles.length) {
      clearBadges();
      if (panel) { panel.remove(); panel = null; }
      return;
    }

    var products = tiles.map(function (t) {
      var raw = extract(t.el);
      var product = T.evaluateProduct(raw, { clubcard: settings.clubcard });
      product.tileEl = t.el;
      product.productId = t.id;
      product.raw = raw;
      return product;
    });

    /*
     * Recommendation and sponsored carousels sit outside the main results
     * grid. Left in, a dishwasher tablet from a carousel wins "best value" on
     * a toilet roll page. They still get a badge - just no rank.
     */
    var grid = gridOf(products);
    var inGrid = grid
      ? products.filter(function (p) { return p.tileEl.parentElement === grid; })
      : products;
    var offGrid = products.filter(function (p) { return inGrid.indexOf(p) === -1; });
    products.forEach(function (p) { p.offGrid = false; });
    offGrid.forEach(function (p) { p.offGrid = true; });

    var basis = settings.basis === 'auto' ? T.chooseBasis(inGrid) : settings.basis;
    // Only in auto mode: forcing "per item" means the user asked for everything.
    var strongOnly = settings.basis === 'auto' && basis === 'count' && T.isStrongCountPage(inGrid);
    if (basis) {
      T.rankProducts(inGrid, basis, { strongOnly: strongOnly });
      offGrid.forEach(function (p) {
        p.unit = T.unitPriceFor(p, basis);
        p.rank = null;
        p.pctWorse = null;
      });
    } else {
      products.forEach(function (p) { p.unit = null; p.rank = null; p.pctWorse = null; });
    }

    writing = true;
    try {
      paint(products);
      applySort(inGrid);
      syncPanel(inGrid, basis);
      recordSignatures(tiles);
    } finally {
      writing = false;
      // Drop the records our own writes just queued, so the observer does not
      // wake us up again for work we did ourselves.
      if (observer) observer.takeRecords();
    }

    lastProducts = products;
    lastBasis = basis;

    var dt = ((performance && performance.now) ? performance.now() : Date.now()) - t0;
    stats.scans++;
    stats.tiles = products.length;
    stats.lastMs = dt;
    stats.totalMs += dt;
    if (dt > stats.maxMs) stats.maxMs = dt;

    if (settings.debug) {
      /* eslint-disable no-console */
      console.table(products.map(function (p) {
        return {
          title: p.title.slice(0, 48),
          base: p.basePrice,
          effective: p.effectivePrice,
          qty: p.requiredQty,
          clubcard: p.usedClubcard,
          unit: p.unit ? T.formatUnitPrice(p.unit) : '-',
          size: p.unit ? p.unit.size + ' ' + p.unit.label : '-',
          from: p.unit ? p.unit.source : '-',
          offers: p.raw.promoTexts.join(' | ').slice(0, 60)
        };
      }));
    }
  }

  function scheduleScan(delay) {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(scan, delay === undefined ? 350 : delay);
  }

  // ------------------------------------------------------------ lifecycle -

  function isOurNode(n) {
    if (!n || n.nodeType !== 1) return false;
    if (n.classList && (n.classList.contains('tbv-badge') || n.classList.contains('tbv-panel'))) return true;
    return !!(n.closest && n.closest('.tbv-badge, .tbv-panel'));
  }

  function causedByUs(record) {
    if (isOurNode(record.target)) return true;
    var i;
    for (i = 0; i < record.addedNodes.length; i++) {
      if (!isOurNode(record.addedNodes[i])) return false;
    }
    for (i = 0; i < record.removedNodes.length; i++) {
      if (!isOurNode(record.removedNodes[i])) return false;
    }
    return (record.addedNodes.length + record.removedNodes.length) > 0;
  }

  function watch() {
    observer = new MutationObserver(function (records) {
      stats.mutations += records.length;
      // Anything that happens while we are writing is ours by definition.
      if (writing) return;
      for (var i = 0; i < records.length; i++) {
        if (causedByUs(records[i])) continue;
        scheduleScan();
        return;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    var lastUrl = location.href;
    setInterval(function () {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        gridOrder = new WeakMap();
        scheduleScan(600);
      }
    }, 500);

    try {
      chrome.runtime.onMessage.addListener(function (msg) {
        if (msg && msg.type === 'tbv-settings') {
          Object.assign(settings, msg.settings || {});
          scan(true);
        }
      });
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'sync') return;
        var changed = false;
        Object.keys(changes).forEach(function (k) {
          if (k in settings) { settings[k] = changes[k].newValue; changed = true; }
        });
        if (changed) scan(true);
      });
    } catch (e) {}
  }

  loadSettings(function () {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { scheduleScan(400); watch(); });
    } else {
      scheduleScan(200);
      watch();
    }
  });

  // Handy when tuning against a real page: TBV_DEBUG() in the console.
  globalThis.TBV_DEBUG = function () {
    settings.debug = true;
    scan(true);
    return lastProducts;
  };
})();
