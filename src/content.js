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
  var S = globalThis.TBV_SETTINGS;
  if (!T || !S) return;

  var PRODUCT_ID_RE = /\/products?\/(\d+)/;
  var OFFER_KEYWORD_RE = /club\s*card|\bany\s*\d+\s*for\b|\b\d+\s*for\s*[£\d]|when you buy|buy\s*\d+\s*get|half price|\bsave\s*(?:£|\d+(?:\.\d+)?\s*(?:p\b|%|\/\s*\d))|\d\s*%\s*off|meal deal|multibuy/i;
  var PRODUCT_LINK_SEL = 'a[href*="/products/"], a[href*="/product/"]';
  // Something an offer gives you: money, a percentage, a fraction, N for M.
  var AMOUNT_RE = /£\s*\d|\d\s*p\b|\d\s*%|\d\s*\/\s*\d|\d\s*for\s*\d|half price|\bget\b/i;
  var STATE_ATTR = 'data-tbv';

  /*
   * Never badge the basket, the checkout or account pages. The manifest only
   * decides this when a page loads. Tesco moves between pages without loading
   * them, so the path is checked here too, and badges still appear when you go
   * from the basket back to a listing.
   *
   * Matched on the path only - a search for "basket liners" must still work.
   * The second half allows endings ("order-history") only right after the
   * locale, so a "basket-liners" category is not caught.
   */
  var EXCLUDED_PATH_RE = new RegExp(
    '/(basket|trolley|checkout|orders?|payment|account|login)(/|$)' +
    '|^/(shop|groceries)(/[a-z]{2}-[a-z]{2})?/' +
    '(checkout|orders?|my-orders|payment|(my-)?account|login|sign-?in|register|slots?)([-/.]|$)', 'i');

  // Mini-basket drawers and "added to basket" panels sit on listing pages.
  var BASKET_CONTAINER_SEL = [
    '[class*="basket" i]', '[class*="trolley" i]',
    '[id*="basket" i]', '[id*="trolley" i]',
    '[data-testid*="basket" i]', '[data-testid*="trolley" i]',
    '[data-auto*="basket" i]', '[data-auto*="trolley" i]',
    '[aria-label*="basket" i]', '[aria-label*="trolley" i]'
  ].join(',');

  var CAROUSEL_SEL = '[id*="carousel" i], [data-testid*="carousel" i], [aria-roledescription="carousel" i]';

  /*
   * The homepage is in the manifest only because a search from it opens the
   * results without loading a page, which is too late for Chrome to add us.
   * There, wait for the shop.
   */
  var SHOP_PATH_RE = /^\/(shop|groceries)\//;

  function onExcludedPage() {
    return EXCLUDED_PATH_RE.test(location.pathname) ||
      (!isDemo && !SHOP_PATH_RE.test(location.pathname));
  }

  // Cheap always-on counters so a slow page can be diagnosed in the console
  // via TBV_STATS rather than guessed at.
  var stats = { scans: 0, skipped: 0, tiles: 0, totalMs: 0, lastMs: 0, maxMs: 0, mutations: 0, sorts: 0 };
  globalThis.TBV_STATS = stats;

  var settings = S.clean();
  var observer = null;
  var writing = false;                 // true while we are mutating the DOM
  var cardCache = new WeakMap();       // tile -> the element that draws the card
  var badgeCache = new WeakMap();      // tile -> { key, node }
  var tileSig = new WeakMap();         // tile -> { id, text, badge } after painting
  var lastProducts = [];
  var sortedGrid = null;               // the grid whose tiles have our CSS order
  var active = false;                  // anything of ours on the page?
  var rescanTimer = null;
  var panel = null;

  // ------------------------------------------------------------- storage --

  /*
   * The demo pages and tools/ load this script from disk, without the extension
   * APIs; only there do settings live in localStorage. On tesco.com that would
   * be the site's own storage, so it is never read or written.
   */
  var isDemo = location.protocol === 'file:';

  function syncStorage() {
    try { return chrome.storage.sync || null; } catch (e) { return null; }
  }

  function loadSettings(cb) {
    var store = syncStorage();
    if (store) {
      store.get(S.DEFAULTS, function (stored) {
        settings = S.clean(chrome.runtime.lastError ? null : stored);
        cb();
      });
      return;
    }
    if (isDemo) {
      try { settings = S.clean(JSON.parse(localStorage.getItem('tbv'))); } catch (e) {}
    }
    cb();
  }

  // Writes one setting, so two tabs cannot overwrite each other's others.
  function saveSetting(key, value) {
    var next = Object.assign({}, settings);
    next[key] = value;
    settings = S.clean(next);
    value = settings[key];
    try {
      var store = syncStorage();
      if (store) {
        var change = {};
        change[key] = value;
        // Reading lastError stops Chrome logging a failed write as unchecked.
        store.set(change, function () { void chrome.runtime.lastError; });
      } else if (isDemo) {
        localStorage.setItem('tbv', JSON.stringify(settings));
      }
    } catch (e) {}      // the extension was updated under an open tab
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
    var anchors = document.querySelectorAll(PRODUCT_LINK_SEL);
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
   *
   * The product's name is left out. Marketplace sellers write it, and "2 for £1"
   * in a name is not an offer.
   */
  function textBlocks(tile) {
    var map = new Map();
    var isName = nameTest();
    var walker = document.createTreeWalker(tile, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      var raw = node.nodeValue;
      if (!raw || !raw.trim()) continue;
      var el = node.parentElement;
      if (!el || el.closest('.tbv-badge') || isName(el)) continue;   // nor our own badge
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

  // Headings and product links, unless the link is wrapped around the price too.
  function nameTest() {
    var byLink = new Map();
    return function (el) {
      if (el.closest('h1, h2, h3, h4')) return true;
      var link = el.closest(PRODUCT_LINK_SEL);
      if (!link) return false;
      if (!byLink.has(link)) {
        byLink.set(link, !Array.prototype.some.call(link.querySelectorAll('*'), function (e) {
          return !e.closest('.tbv-badge') && T.ONLY_MONEY_RE.test((e.textContent || '').trim());
        }));
      }
      return byLink.get(link);
    };
  }

  function getTitle(tile) {
    var best = '';
    var links = tile.querySelectorAll(PRODUCT_LINK_SEL);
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
    return best.slice(0, 300);
  }

  /*
   * The elements that hold one offer each. An offer can be split over siblings
   * ("Save 25%" + "when you buy 6"), and part of it reads as a better offer than
   * the whole, so take the largest element that has just the one. An element
   * around the shelf price, or around two amounts, is more than an offer.
   */
  function offerBlocks(blocks, baseEl) {
    var found = blocks.filter(function (b) {
      return OFFER_KEYWORD_RE.test(b.text) && T.countLooseMoney(b.text) <= 2 &&
        !(baseEl && b.el.contains(baseEl));
    });
    var single = found.filter(function (b) {
      var inner = found.filter(function (c) {
        return c !== b && b.el.contains(c.el) && AMOUNT_RE.test(c.text);
      });
      return !inner.some(function (x) {
        return inner.some(function (y) { return !x.el.contains(y.el) && !y.el.contains(x.el); });
      });
    });
    return single.filter(function (b) {
      return !single.some(function (c) { return c !== b && c.el.contains(b.el); });
    });
  }

  function extract(tile) {
    var blocks = textBlocks(tile);
    var title = getTitle(tile);

    // The shelf price: the first standalone money value outside any offer.
    var basePrice = null, baseEl = null;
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
      if (basePrice !== null) { baseEl = b2.el; break; }
    }
    if (basePrice === null) {
      for (var k = 0; k < blocks.length; k++) {
        if (OFFER_KEYWORD_RE.test(blocks[k].text)) continue;
        if (T.parseUnitPrice(blocks[k].text)) continue;
        var v = T.parseMoney(blocks[k].text);
        if (v !== null) { basePrice = v; baseEl = blocks[k].el; break; }
      }
    }

    var offers = offerBlocks(blocks, baseEl);
    var promoTexts = Array.from(new Set(offers.map(function (b) { return b.text; }))).slice(0, 8);

    // Tesco's own unit price, e.g. "£5.67/litre". A Clubcard price has one too,
    // "(£4.50/litre)", which does not go with the shelf price.
    var unitPriceText = null;
    for (var i = 0; i < blocks.length; i++) {
      var b1 = blocks[i];
      if (OFFER_KEYWORD_RE.test(b1.text) || /^\(/.test(b1.text)) continue;
      if (offers.some(function (o) { return o.el.contains(b1.el); })) continue;
      if (T.parseUnitPrice(b1.text)) { unitPriceText = b1.text; break; }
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

  /*
   * What the badge says, as [class, text] pairs. paint() compares this with
   * what is on screen before touching the DOM, and builds it with textContent:
   * nothing read off the page is ever parsed as HTML.
   */
  function badgeContent(product) {
    if (!product.unit) {
      return { cls: 'tbv-badge tbv-badge-unknown', parts: [['tbv-value', 'no unit data']] };
    }

    var rank = product.rank;
    var cls = 'tbv-badge';
    if (rank === 1) cls += ' tbv-badge-best';
    else if (rank && rank <= settings.highlightTop) cls += ' tbv-badge-good';

    var parts = [['tbv-value', T.formatUnitPrice(product.unit)]];
    if (rank === 1) parts.push(['tbv-tag', 'BEST VALUE']);
    else if (rank && product.pctWorse !== null) {
      parts.push(['tbv-tag tbv-delta', '+' + product.pctWorse.toFixed(0) + '%']);
    }

    var notes = [];
    if (product.requiredQty > 1) notes.push('buy ' + product.requiredQty);
    if (product.usedClubcard) notes.push('Clubcard');
    if (product.effectivePrice !== null && product.basePrice !== null &&
        product.effectivePrice < product.basePrice - 1e-9) {
      notes.push(T.formatMoney(product.effectivePrice) + ' ea (was ' + T.formatMoney(product.basePrice) + ')');
    }
    if (product.unit.source === 'title') notes.push(T.formatSize(product.unit.size, product.unit.label));
    if (product.offGrid) notes.push('not in these results');
    else if (product.unranked) notes.push('not compared here');
    if (notes.length) parts.push(['tbv-note', notes.join(' · ')]);

    return { cls: cls, parts: parts };
  }

  function span(cls, text) {
    var el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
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

      var content = badgeContent(p);
      var key = JSON.stringify(content);
      var cached = badgeCache.get(tile);

      if (cached && cached.node.isConnected && cached.key === key &&
          cached.node.parentElement === card) {
        // Nothing about this tile changed; leave its DOM alone entirely.
      } else {
        var node = (cached && cached.node.isConnected) ? cached.node : document.createElement('div');
        node.className = content.cls;
        node.replaceChildren.apply(node, content.parts.map(function (c) { return span(c[0], c[1]); }));
        if (node.parentElement !== card || card.firstChild !== node) {
          card.insertBefore(node, card.firstChild);
        }
        badgeCache.set(tile, { key: key, node: node, room: cached && cached.node === node ? cached.room : 0 });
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

  /*
   * Signed in, Tesco lays a favourite button over the top right corner of the
   * card. Whatever small control is there, the badge ends before it. Found by
   * where it is, because its name and classes are not ours to rely on.
   * All reads come first, then all writes, so the page is laid out once.
   */
  function leaveRoom(products) {
    var rooms = [];
    products.forEach(function (p) {
      var cached = badgeCache.get(p.tileEl);
      if (!cached || !cached.node.isConnected) return;
      var badge = cached.node.getBoundingClientRect();
      if (!badge.width) return;
      var old = cached.room || 0;
      var right = badge.right + old;             // where it ends with no room left
      var middle = (badge.left + right) / 2;
      var room = 0;
      p.tileEl.querySelectorAll('button, [role="button"], svg').forEach(function (el) {
        var r = el.getBoundingClientRect();
        if (!r.width || r.width > 64 || r.height > 64) return;
        if (r.bottom <= badge.top || r.top >= badge.bottom) return;
        if (r.left < middle || r.left >= right) return;
        room = Math.max(room, Math.ceil(right - r.left) + 6);
      });
      if (room !== old) rooms.push([cached, room]);
    });
    rooms.forEach(function (x) {
      x[0].room = x[1];
      x[0].node.style.setProperty('--tbv-room', x[1] + 'px');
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
    /*
     * The most products, but not a carousel: "More from Marketplace" sits in a
     * cell of the results and can hold more products than they do.
     */
    var lists = Array.from(counts.keys());
    var results = lists.filter(function (el) {
      return !el.closest(CAROUSEL_SEL) &&
        !lists.some(function (o) { return o !== el && counts.get(o) >= 2 && o.contains(el); });
    });
    var best = null, bestN = 0;
    (results.length ? results : lists).forEach(function (el) {
      if (counts.get(el) > bestN) { bestN = counts.get(el); best = el; }
    });
    return bestN >= 2 ? best : null;
  }

  /*
   * Sort with the CSS order property and leave the elements where they are.
   * Tesco's React keeps track of where it put them, and moving them makes its
   * own sorting and filtering come out scrambled. Undoing it is removing the
   * property.
   */
  function applySort(products) {
    var grid = settings.sort ? gridOf(products) : null;
    // The order property does nothing in any other layout.
    if (grid && !/grid|flex/.test(getComputedStyle(grid).display)) grid = null;
    if (sortedGrid && sortedGrid !== grid) restoreOrder();
    if (!grid) return;
    sortedGrid = grid;

    // Ranked by value, then shown-but-not-compared, then no unit price. The
    // unit price alone would put a 1p wipe above every toilet roll.
    var tier = function (p) { return p.rank ? 0 : (p.unit ? 1 : 2); };
    var wanted = products
      .filter(function (p) { return p.tileEl.parentElement === grid; })
      .sort(function (a, b) { return tier(a) - tier(b) || (a.rank || 0) - (b.rank || 0); })
      .map(function (p) { return p.tileEl; });

    // Anything that is not a product tile keeps its place. All negative, so
    // tiles that load later stay at the end until they are read.
    var children = Array.from(grid.children);
    var tiles = new Set(wanted);
    var next = 0, moved = false;
    children.map(function (el) { return tiles.has(el) ? wanted[next++] : el; })
      .forEach(function (el, i) {
        var order = String(i - children.length);
        if (el.style.order === order) return;
        el.style.order = order;
        moved = true;
      });
    if (moved) stats.sorts++;
  }

  function restoreOrder() {
    if (!sortedGrid) return;
    Array.from(sortedGrid.children).forEach(function (el) {
      el.style.removeProperty('order');
      if (!el.getAttribute('style')) el.removeAttribute('style');
    });
    sortedGrid = null;
  }

  // ------------------------------------------------------------- panel ----

  function buildPanel() {
    if (panel && panel.isConnected) return panel;
    panel = document.createElement('div');
    panel.className = 'tbv-panel';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Best value');
    panel.innerHTML = [
      '<div class="tbv-panel-head">',
      '  <span class="tbv-panel-title">Best value</span>',
      '  <button class="tbv-collapse" type="button" aria-label="Show the best value panel" aria-expanded="true">&minus;</button>',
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
      '  <button type="button" class="tbv-rescan">Rescan page</button>',
      '</div>'
    ].join('');
    document.body.appendChild(panel);

    function onChange(cls, key, read) {
      panel.querySelector(cls).addEventListener('change', function () {
        saveSetting(key, read(this));
        scan(true);
      });
    }
    panel.querySelector('.tbv-collapse').addEventListener('click', function () {
      saveSetting('collapsed', !settings.collapsed);
      syncCollapsed();
    });
    onChange('.tbv-basis', 'basis', function (el) { return el.value; });
    onChange('.tbv-clubcard', 'clubcard', function (el) { return el.checked; });
    onChange('.tbv-sort', 'sort', function (el) { return el.checked; });
    onChange('.tbv-top', 'highlightTop', function (el) { return S.clampTop(el.value); });
    panel.querySelector('.tbv-rescan').addEventListener('click', function () { scan(true); });

    return panel;
  }

  function syncCollapsed() {
    var button = panel.querySelector('.tbv-collapse');
    panel.classList.toggle('tbv-collapsed', settings.collapsed);
    button.textContent = settings.collapsed ? '+' : '−';
    button.setAttribute('aria-expanded', String(!settings.collapsed));
  }

  var BASIS_LABEL = { count: 'per item', mass: 'per kg', volume: 'per litre' };

  function syncPanel(products, basis) {
    var p = buildPanel();
    p.querySelector('.tbv-basis').value = settings.basis;
    p.querySelector('.tbv-clubcard').checked = !!settings.clubcard;
    p.querySelector('.tbv-sort').checked = !!settings.sort;
    p.querySelector('.tbv-top').value = settings.highlightTop;
    syncCollapsed();

    var comparable = products.filter(function (x) { return x.rank; }).length;
    var skipped = products.filter(function (x) { return !x.unit; }).length;
    var status = p.querySelector('.tbv-status');
    status.replaceChildren();
    if (basis) {
      var count = document.createElement('strong');
      count.textContent = comparable;
      var unitName = settings.basis === 'auto' && T.dominantLabel(products);
      status.append(count, ' compared ' + (unitName ? 'per ' + unitName : BASIS_LABEL[basis]) +
        (settings.basis === 'auto' ? ' (auto)' : ''));
    } else {
      status.append('Nothing comparable on this page');
    }
    if (skipped) {
      status.append(document.createElement('br'), span('tbv-muted', skipped + ' without size info'));
    }
  }

  // --------------------------------------------------------------- scan ---

  /*
   * Has anything we care about changed since the last pass? Tesco's app
   * mutates constantly - lazy images, hover state, carousels - and almost
   * none of it affects a price. Comparing the product ids and the text of each
   * tile is far cheaper than re-extracting and repainting 30 tiles. The text
   * itself, not its length: £1.50 becoming £1.25 is the case that matters.
   */
  function unchangedSince(tiles) {
    if (tiles.length !== lastProducts.length) return false;
    for (var i = 0; i < tiles.length; i++) {
      var rec = tileSig.get(tiles[i].el);
      if (!rec || rec.id !== tiles[i].id) return false;
      if (!rec.badge || !rec.badge.isConnected) return false;
      if (rec.text !== tiles[i].el.textContent) return false;
      if (rec.controls !== controlsIn(tiles[i].el)) return false;
    }
    return true;
  }

  // The favourite button has no text, and can arrive after the first pass.
  function controlsIn(tile) {
    return tile.getElementsByTagName('button').length + tile.getElementsByTagName('svg').length;
  }

  function recordSignatures(tiles) {
    for (var i = 0; i < tiles.length; i++) {
      var cached = badgeCache.get(tiles[i].el);
      tileSig.set(tiles[i].el, {
        id: tiles[i].id,
        text: tiles[i].el.textContent,
        controls: controlsIn(tiles[i].el),
        badge: cached ? cached.node : null
      });
    }
  }

  // Our own DOM writes, hidden from the observer so they never wake us up.
  function write(fn) {
    writing = true;
    try { fn(); } finally {
      writing = false;
      if (observer) observer.takeRecords();
    }
  }

  // Leave the page as Tesco drew it, in Tesco's order.
  function tearDown() {
    if (!active) return;
    active = false;
    write(function () {
      restoreOrder();
      clearBadges();
      if (panel) { panel.remove(); panel = null; }
    });
    lastProducts = [];
  }

  function scan(force) {
    if (!settings.enabled || onExcludedPage()) return tearDown();
    var t0 = (performance && performance.now) ? performance.now() : Date.now();

    var tiles = findTiles();
    if (!force && tiles.length && unchangedSince(tiles)) {
      stats.skipped++;
      return;
    }

    if (!tiles.length) return tearDown();
    active = true;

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

    write(function () {
      paint(products);
      leaveRoom(products);
      applySort(inGrid);
      syncPanel(inGrid, basis);
      recordSignatures(tiles);
    });

    lastProducts = products;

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

  /*
   * A scan already on its way is left to run, not pushed back: a page that
   * never stops mutating would otherwise put it off forever.
   */
  function scheduleScan(delay) {
    if (rescanTimer) return;
    rescanTimer = setTimeout(function () {
      rescanTimer = null;
      scan(false);
    }, delay === undefined ? 350 : delay);
  }

  // ------------------------------------------------------------ lifecycle -

  function isOurNode(n) {
    var el = n && (n.nodeType === 1 ? n : n.parentElement);
    return !!(el && el.closest('.tbv-badge, .tbv-panel'));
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
    // characterData: React updates a price by rewriting its text node in place.
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });

    var lastUrl = location.href;
    setInterval(function () {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        clearTimeout(rescanTimer);
        rescanTimer = null;
        scheduleScan(600);
      }
    }, 500);

    if (!syncStorage()) return;
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'sync') return;
      var next = Object.assign({}, settings);
      Object.keys(changes).forEach(function (k) { next[k] = changes[k].newValue; });
      next = S.clean(next);
      // Skips the echo of a change made in this tab's own panel.
      if (JSON.stringify(next) === JSON.stringify(settings)) return;
      settings = next;
      scan(true);
    });
  }

  loadSettings(function () {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { scheduleScan(400); watch(); });
    } else {
      scheduleScan(200);
      watch();
    }
  });

  // Handy when tuning against a real page: TBV_DEBUG() in the console, with the
  // extension selected as the JavaScript context.
  globalThis.TBV_DEBUG = function () {
    settings.debug = true;
    scan(true);
    return lastProducts;
  };
})();
