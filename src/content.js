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

  var DEFAULTS = {
    enabled: true,
    clubcard: true,
    basis: 'auto',        // auto | count | mass | volume
    sort: false,
    highlightTop: 3,
    debug: false
  };

  var settings = Object.assign({}, DEFAULTS);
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

  function productIdsIn(el, cache) {
    if (cache.has(el)) return cache.get(el);
    var ids = new Set();
    var links = el.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var m = (links[i].getAttribute('href') || '').match(PRODUCT_ID_RE);
      if (m) ids.add(m[1]);
    }
    cache.set(el, ids);
    return ids;
  }

  /*
   * A tile is the largest ancestor of a product link that still refers to
   * exactly one product. That definition survives markup changes.
   */
  function findTiles() {
    var cache = new WeakMap();
    var anchors = document.querySelectorAll('a[href*="/products/"], a[href*="/product/"]');
    var seen = new Set();
    var tiles = [];

    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var m = (a.getAttribute('href') || '').match(PRODUCT_ID_RE);
      if (!m) continue;
      if (a.closest('.tbv-panel')) continue;

      var el = a, tile = null;
      for (var depth = 0; depth < 12; depth++) {
        var parent = el.parentElement;
        if (!parent || parent === document.body || parent === document.documentElement) break;
        if (productIdsIn(parent, cache).size !== 1) break;
        el = parent;
        tile = el;
      }
      if (!tile) tile = a.parentElement || a;
      if (seen.has(tile)) continue;
      seen.add(tile);

      var text = (tile.textContent || '').trim();
      if (!text) continue;
      tiles.push({ id: m[1], el: tile });
    }
    return tiles;
  }

  // ---------------------------------------------------------- extraction --

  // Smallest elements that carry a bit of text - the price, the offer line...
  function textBlocks(tile) {
    var out = [];
    var all = tile.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.classList && el.classList.contains('tbv-badge')) continue;
      if (el.closest('.tbv-badge')) continue;
      var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 260) continue;
      out.push({ el: el, text: t });
    }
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
    document.querySelectorAll('.tbv-badge').forEach(function (n) { n.remove(); });
    document.querySelectorAll('[' + STATE_ATTR + ']').forEach(function (n) {
      n.removeAttribute(STATE_ATTR);
      n.classList.remove('tbv-tile');
    });
    document.querySelectorAll('.tbv-card').forEach(function (n) {
      n.classList.remove('tbv-card', 'tbv-best', 'tbv-good', 'tbv-unknown');
    });
  }

  function badgeFor(product) {
    var badge = document.createElement('div');
    badge.className = 'tbv-badge';

    if (!product.unit) {
      badge.classList.add('tbv-badge-unknown');
      badge.innerHTML = '<span class="tbv-value">no unit data</span>';
      return badge;
    }

    var rank = product.rank;
    var cls = rank === 1 ? 'tbv-badge-best'
      : (rank && rank <= settings.highlightTop ? 'tbv-badge-good' : '');
    if (cls) badge.classList.add(cls);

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

    badge.innerHTML = parts.join('');
    return badge;
  }

  function trimNum(n) {
    return (Math.round(n * 1000) / 1000).toString();
  }

  function paint(products) {
    products.forEach(function (p) {
      var tile = p.tileEl;
      if (!tile || !tile.isConnected) return;

      var existing = tile.querySelector('.tbv-badge');
      if (existing) existing.remove();

      tile.classList.add('tbv-tile');
      tile.setAttribute(STATE_ATTR, '1');

      var card = cardOf(tile);
      card.classList.add('tbv-card');
      card.classList.remove('tbv-best', 'tbv-good', 'tbv-unknown');

      if (!p.unit) card.classList.add('tbv-unknown');
      else if (p.rank === 1) card.classList.add('tbv-best');
      else if (p.rank && p.rank <= settings.highlightTop) card.classList.add('tbv-good');

      card.insertBefore(badgeFor(p), card.firstChild);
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

  function applySort(products) {
    var grid = gridOf(products);
    if (!grid) return;

    if (!gridOrder.has(grid)) {
      gridOrder.set(grid, Array.prototype.slice.call(grid.children));
    }

    if (!settings.sort) {
      var original = gridOrder.get(grid);
      original.forEach(function (child) { if (child.parentElement === grid) grid.appendChild(child); });
      return;
    }

    var inGrid = products.filter(function (p) { return p.tileEl && p.tileEl.parentElement === grid; });
    var ranked = inGrid.filter(function (p) { return p.unit; })
      .sort(function (a, b) { return a.unit.value - b.unit.value; });
    var unranked = inGrid.filter(function (p) { return !p.unit; });

    ranked.concat(unranked).forEach(function (p) { grid.appendChild(p.tileEl); });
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
      settings.basis = this.value; saveSettings(); scan();
    });
    panel.querySelector('.tbv-clubcard').addEventListener('change', function () {
      settings.clubcard = this.checked; saveSettings(); scan();
    });
    panel.querySelector('.tbv-sort').addEventListener('change', function () {
      settings.sort = this.checked; saveSettings(); scan();
    });
    panel.querySelector('.tbv-top').addEventListener('change', function () {
      settings.highlightTop = Math.max(1, parseInt(this.value, 10) || 3); saveSettings(); scan();
    });
    panel.querySelector('.tbv-rescan').addEventListener('click', function () { scan(); });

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

  function scan() {
    if (!settings.enabled) { clearBadges(); if (panel) panel.remove(); panel = null; return; }

    var tiles = findTiles();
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

    paint(products);
    applySort(inGrid);
    syncPanel(inGrid, basis);

    lastProducts = products;
    lastBasis = basis;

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

  function watch() {
    var observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.target && r.target.closest && r.target.closest('.tbv-panel')) continue;
        // Ignore our own badge insertions.
        var ours = true;
        for (var j = 0; j < r.addedNodes.length; j++) {
          var n = r.addedNodes[j];
          if (!(n.classList && n.classList.contains('tbv-badge'))) { ours = false; break; }
        }
        if (r.addedNodes.length && ours) continue;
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
          scan();
        }
      });
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'sync') return;
        var changed = false;
        Object.keys(changes).forEach(function (k) {
          if (k in settings) { settings[k] = changes[k].newValue; changed = true; }
        });
        if (changed) scan();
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
    scan();
    return lastProducts;
  };
})();
