/*
 * Tesco Best Value - pricing engine.
 *
 * Pure, DOM-free logic so it can be unit tested under node.
 * Exposed as globalThis.TBV for the content script (MV3 content scripts share
 * one isolated-world global scope) and via module.exports for tests.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- money --

  // "£1.25", "£2", "75p", "33.0p"
  var MONEY_SRC = '(?:£\\s*\\d+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*p(?![a-z]))';
  var ONLY_MONEY_RE = new RegExp('^\\s*' + MONEY_SRC + '\\s*$', 'i');

  function parseMoney(text) {
    if (text === null || text === undefined) return null;
    var s = String(text);
    var pounds = s.match(/£\s*(\d+(?:\.\d+)?)/);
    if (pounds) return parseFloat(pounds[1]);
    var pence = s.match(/(\d+(?:\.\d+)?)\s*p(?![a-z])/i);
    if (pence) return parseFloat(pence[1]) / 100;
    return null;
  }

  // --------------------------------------------------------------- units ---

  // Words that mean "one countable thing". The label is kept so we can print
  // "9.3p/tablet" rather than a generic "per item".
  var COUNT_WORDS = [
    'each', 'ea', 'unit', 'units', 'item', 'items', 'piece', 'pieces', 'pce',
    'pc', 'pcs', 'tablet', 'tablets', 'tab', 'tabs', 'capsule', 'capsules',
    'caps', 'pod', 'pods', 'sachet', 'sachets', 'wash', 'washes', 'sheet',
    'sheets', 'roll', 'rolls', 'wipe', 'wipes', 'teabag', 'teabags',
    'tea bag', 'bag', 'bags', 'nappy', 'nappies', 'serving', 'servings',
    'portion', 'portions', 'dose', 'doses', 'pair', 'pairs', 'can', 'cans',
    'bottle', 'bottles', 'slice', 'slices', 'use', 'uses', 'cycle', 'cycles',
    'load', 'loads', 'application', 'applications', 'pack', 'packs', 'pk'
  ];
  var COUNT_WORD_SET = {};
  COUNT_WORDS.forEach(function (w) { COUNT_WORD_SET[w] = true; });

  // Count words specific enough that we allow a couple of filler words between
  // the number and the word ("60 dishwasher tablets", "51 large washes").
  var STRONG_COUNT_SRC =
    'tablets?|tabs?|capsules?|pods?|sachets?|washes|sheets?|rolls?|wipes?|' +
    'tea\\s?bags?|tissues?|nappies|servings?|portions?|doses?|pairs?|cycles?|loads?|' +
    'applications?|uses';

  function singular(word) {
    var w = String(word).toLowerCase();
    if (w === 'washes') return 'wash';
    if (w === 'nappies') return 'nappy';
    if (w === 'uses') return 'use';
    if (w === 'pk' || w === 'packs' || w === 'pack') return 'item';
    if (w === 'each' || w === 'ea' || w === 'pcs' || w === 'pc' ||
        w === 'pce' || w === 'units' || w === 'unit' || w === 'items' ||
        w === 'item' || w === 'pieces' || w === 'piece') return 'item';
    if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
  }

  // Returns {basis, factor, label}. `factor` converts the unit into the
  // canonical unit for its basis: kg for mass, litre for volume, 1 for count.
  function unitInfo(rawUnit) {
    var w = String(rawUnit || '').toLowerCase().trim().replace(/\./g, '');
    if (!w) return null;
    if (/^(kg|kgs|kilo|kilos|kilogram|kilograms)$/.test(w)) return { basis: 'mass', factor: 1, label: 'kg' };
    if (/^(g|gr|gm|gram|grams|grm)$/.test(w)) return { basis: 'mass', factor: 0.001, label: 'kg' };
    if (/^mg$/.test(w)) return { basis: 'mass', factor: 0.000001, label: 'kg' };
    if (/^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/.test(w)) return { basis: 'volume', factor: 1, label: 'litre' };
    if (/^(ml|mls|cc)$/.test(w)) return { basis: 'volume', factor: 0.001, label: 'litre' };
    if (/^cl$/.test(w)) return { basis: 'volume', factor: 0.01, label: 'litre' };
    if (COUNT_WORD_SET[w]) return { basis: 'count', factor: 1, label: singular(w) };
    return null;
  }

  // "£2.50/kg", "£0.25/100ml", "33.0p/each", "£1.99/75cl", "£3.00/100 sheets"
  var UNIT_PRICE_RE = new RegExp(
    '(' + MONEY_SRC + ')\\s*(?:\\/|\\s+per\\s+)\\s*(\\d+(?:\\.\\d+)?)?\\s*([a-z]+)', 'i');

  function parseUnitPrice(text) {
    if (!text) return null;
    var m = String(text).match(UNIT_PRICE_RE);
    if (!m) return null;
    var price = parseMoney(m[1]);
    var info = unitInfo(m[3]);
    if (price === null || !info) return null;
    var qty = m[2] ? parseFloat(m[2]) : 1;
    var sizeCanonical = qty * info.factor;   // e.g. 100ml -> 0.1 litre
    if (!(sizeCanonical > 0)) return null;
    return {
      basis: info.basis,
      label: info.label,
      // price expressed per canonical unit (per kg / per litre / per item)
      perCanonical: price / sizeCanonical,
      sizeCanonical: sizeCanonical,
      raw: m[0]
    };
  }

  // ---------------------------------------------------------- pack sizing --

  /*
   * Pull mass / volume / count out of a product title.
   *
   * Tesco publishes price-per-kg and price-per-litre itself, but never
   * price-per-tablet, so the count branch is what makes dishwasher tablets,
   * washing pods, toilet rolls etc. comparable.
   */
  function parseSizeFromTitle(title) {
    var out = { mass: null, volume: null, count: null, countLabel: null, countStrong: false };
    if (!title) return out;

    var t = ' ' + String(title).toLowerCase()
      .replace(/[×✕✖]/g, 'x')
      .replace(/(\d),(\d{3})\b/g, '$1$2')
      .replace(/\s+/g, ' ') + ' ';

    var m, re;

    // 1. Multipacks: "24 x 330ml", "4x415g". Gives both a count and a total.
    re = /(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|kgs|g|gr|gm|ml|mls|l|lt|ltr|litres?|cl)\b/g;
    while ((m = re.exec(t)) !== null) {
      var info = unitInfo(m[3]);
      if (!info) continue;
      var total = parseFloat(m[1]) * parseFloat(m[2]) * info.factor;
      if (!(total > 0)) continue;
      if (info.basis === 'mass') out.mass = total; else out.volume = total;
      if (out.count === null) { out.count = parseFloat(m[1]); out.countLabel = 'item'; }
    }

    // 2. Plain size at the end of the title: "500g", "1.5 litre", "75cl".
    re = /(\d+(?:\.\d+)?)\s*(kg|kgs|g|gr|gm|ml|mls|l|lt|ltr|litres?|liters?|cl)\b/g;
    var lastMass = null, lastVolume = null;
    while ((m = re.exec(t)) !== null) {
      var i2 = unitInfo(m[2]);
      if (!i2) continue;
      // Don't re-read the per-item size of a multipack we already totalled.
      if (/x\s*$/.test(t.slice(0, m.index)) || /\d\s*x\s*$/.test(t.slice(0, m.index))) continue;
      var v = parseFloat(m[1]) * i2.factor;
      if (!(v > 0)) continue;
      if (i2.basis === 'mass') lastMass = v; else lastVolume = v;
    }
    if (out.mass === null) out.mass = lastMass;
    if (out.volume === null) out.volume = lastVolume;

    // 3. Counts. Several numbers in a title can look like a pack size
    //    ("All In 1 Dishwasher Tablets ... 30 Pack"), so gather every
    //    candidate and score them instead of taking the first match.
    var candidates = [];
    function addCandidate(count, label, index, opts) {
      if (!(count > 0)) return;
      opts = opts || {};
      var score = 10;
      score -= 4 * (opts.filler || 0);
      if (count === 1) score -= 8;                 // "All In 1" is not a pack size
      if (opts.modifierBefore) score -= 10;        // "in 1", "no 7", "size 4"
      if (opts.strong) score += 3;                 // "tablets" beats a bare "pack"
      if (opts.weak) score -= 1;                   // bare "x38"
      score += index / 10000;                      // pack size tends to come last
      candidates.push({ count: count, label: label, score: score, strong: !!opts.strong });
    }

    // Words that turn a following number into part of a product name.
    var MODIFIER_BEFORE = /\b(?:in|no|size|number|step|stage|factor|spf|type|vol|age|month|months|year|years|plus|max|ultra|all)\s+$/;

    re = new RegExp('\\b(\\d+)\\s+((?:[a-z]+\\s+){0,3}?)(' + STRONG_COUNT_SRC + ')\\b', 'g');
    while ((m = re.exec(t)) !== null) {
      var filler = m[2].trim() ? m[2].trim().split(/\s+/).length : 0;
      addCandidate(parseFloat(m[1]), singular(m[3]), m.index, {
        filler: filler,
        strong: true,
        modifierBefore: MODIFIER_BEFORE.test(t.slice(0, m.index))
      });
    }

    // Tesco writes some pack sizes with a trailing s: "Lemon 85s Dishwasher
    // Tablets", "Quantum 64s Dishwasher Tablets 665.6g".
    re = new RegExp('\\b(\\d+)s\\s+((?:[a-z]+\\s+){0,3}?)(' + STRONG_COUNT_SRC + ')\\b', 'g');
    while ((m = re.exec(t)) !== null) {
      var filler2 = m[2].trim() ? m[2].trim().split(/\s+/).length : 0;
      addCandidate(parseFloat(m[1]), singular(m[3]), m.index, { filler: filler2, strong: true });
    }

    re = /\bpack of\s+(\d+)\b/g;
    while ((m = re.exec(t)) !== null) addCandidate(parseFloat(m[1]), 'item', m.index, { strong: true });

    re = /\b(\d+)\s*(?:pack|pk)\b/g;
    while ((m = re.exec(t)) !== null) {
      addCandidate(parseFloat(m[1]), 'item', m.index, {
        modifierBefore: MODIFIER_BEFORE.test(t.slice(0, m.index))
      });
    }

    // Bare "x38" - but never the per-item size of "24 x 330ml".
    re = /\bx\s*(\d+)\b(?!\s*(?:kg|kgs|g|gr|gm|mg|ml|mls|l|lt|ltr|litres?|liters?|cl)\b)/g;
    while ((m = re.exec(t)) !== null) addCandidate(parseFloat(m[1]), 'item', m.index, { weak: true });

    // The count implied by a multipack ("24 x 330ml" -> 24 cans).
    if (out.count !== null) addCandidate(out.count, out.countLabel || 'item', 0, { weak: true });

    if (candidates.length) {
      var winner = candidates[0];
      candidates.forEach(function (c) { if (c.score > winner.score) winner = c; });
      out.count = winner.count;
      out.countLabel = winner.label;
      out.countStrong = winner.strong;

      // If any specific count word appears in the title, use it as the label
      // even when the winning number came from a generic "30 Pack". A pack of
      // 40 described as tablets is still counted in tablets.
      if (out.countLabel === 'item') {
        var wordRe = new RegExp('\\b(' + STRONG_COUNT_SRC + ')\\b', 'g');
        var lastWord = null, wm;
        while ((wm = wordRe.exec(t)) !== null) lastWord = wm[1];
        if (lastWord) { out.countLabel = singular(lastWord); out.countStrong = true; }
      }
    }

    return out;
  }

  // -------------------------------------------------------------- promos ---

  /*
   * Understand one promotion line.
   *
   * Returns {kind, qty, itemPrice, clubcard, text} where `itemPrice` is what a
   * single item costs once you commit to buying `qty` of them.
   */
  function parsePromo(rawText, basePrice) {
    if (!rawText) return null;
    var full = String(rawText);
    var clubcard = /club\s*card/i.test(full);

    var t = full.toLowerCase()
      .replace(/offer valid[\s\S]*$/, ' ')
      .replace(/\bt&?c?s? apply\b[\s\S]*$/, ' ')
      .replace(/[×✕]/g, 'x')
      .split(/\s+[-–—]\s+/)[0]          // drop "- Selected Drinks Mini Cans 150ml"
      .replace(/\s+/g, ' ')
      .trim();
    if (!t) return null;

    var m;

    // "£1.50 each when you buy 2"
    m = t.match(new RegExp('(' + MONEY_SRC + ')\\s*(?:each|ea)?\\s*when you buy\\s*(\\d+)', 'i'));
    if (m) {
      var p = parseMoney(m[1]), q = parseInt(m[2], 10);
      if (p !== null && q > 0) return { kind: 'each-when-buy', qty: q, itemPrice: p, clubcard: clubcard, text: full };
    }

    // "Any 5 for £2.50", "2 for £3", "Buy 3 for £10"
    m = t.match(new RegExp('(?:any|buy)?\\s*(\\d+)\\s*for\\s*(' + MONEY_SRC + ')', 'i'));
    if (m) {
      var qty = parseInt(m[1], 10), total = parseMoney(m[2]);
      if (qty > 0 && total !== null) {
        return { kind: 'multibuy', qty: qty, total: total, itemPrice: total / qty, clubcard: clubcard, text: full };
      }
    }

    // "3 for 2" - pay for fewer than you take.
    m = t.match(/\b(\d+)\s*for\s*(\d+)\b/);
    if (m && basePrice) {
      var take = parseInt(m[1], 10), pay = parseInt(m[2], 10);
      if (take > pay && pay > 0) {
        return { kind: 'n-for-m', qty: take, itemPrice: basePrice * pay / take, clubcard: clubcard, text: full };
      }
    }

    // "Buy 2 get 1 free"
    m = t.match(/buy\s*(\d+)\s*get\s*(\d+)\s*free/);
    if (m && basePrice) {
      var b = parseInt(m[1], 10), f = parseInt(m[2], 10);
      if (b > 0 && f > 0) {
        return { kind: 'bogof', qty: b + f, itemPrice: basePrice * b / (b + f), clubcard: clubcard, text: full };
      }
    }

    // A bare price inside a Clubcard badge: "£2.00 Clubcard Price".
    if (clubcard) {
      var v = parseMoney(t);
      if (v !== null) return { kind: 'clubcard', qty: 1, itemPrice: v, clubcard: true, text: full };
    }

    // "Half Price" / "Save 50p" with no explicit new price.
    if (basePrice && /\bhalf price\b/.test(t)) {
      return { kind: 'half-price', qty: 1, itemPrice: basePrice / 2, clubcard: clubcard, text: full };
    }
    if (basePrice) {
      m = t.match(new RegExp('save\\s*(' + MONEY_SRC + ')', 'i'));
      if (m) {
        var save = parseMoney(m[1]);
        if (save !== null && save < basePrice) {
          return { kind: 'save', qty: 1, itemPrice: basePrice - save, clubcard: clubcard, text: full };
        }
      }
    }

    return null;
  }

  // ------------------------------------------------------------ valuation --

  /*
   * raw: {
   *   title, basePrice, unitPriceText, promoTexts: [..]
   * }
   * opts: { clubcard: bool }
   *
   * Returns a product record with every measure we could establish and the
   * cheapest achievable per-item price.
   */
  function evaluateProduct(raw, opts) {
    opts = opts || {};
    var useClubcard = opts.clubcard !== false;

    var basePrice = raw.basePrice;
    var tescoUnit = parseUnitPrice(raw.unitPriceText);
    var titleSize = parseSizeFromTitle(raw.title);

    // Every offer we could take, cheapest per-item first.
    var offers = [];
    if (basePrice !== null && basePrice !== undefined) {
      offers.push({ kind: 'base', qty: 1, itemPrice: basePrice, clubcard: false, text: 'Regular price' });
    }
    (raw.promoTexts || []).forEach(function (text) {
      var promo = parsePromo(text, basePrice);
      if (!promo) return;
      if (promo.clubcard && !useClubcard) return;
      if (!(promo.itemPrice > 0)) return;
      offers.push(promo);
    });

    var best = null;
    offers.forEach(function (o) {
      if (!best || o.itemPrice < best.itemPrice - 1e-9) best = o;
    });

    // Pack size in each basis. Title wins when present (it describes the pack
    // regardless of which price Tesco based its own unit price on); otherwise
    // we back it out of Tesco's published unit price.
    var derived = null;
    if (tescoUnit && basePrice) derived = basePrice / tescoUnit.perCanonical;

    var measures = {};
    if (titleSize.mass) measures.mass = { size: titleSize.mass, label: 'kg', source: 'title' };
    if (titleSize.volume) measures.volume = { size: titleSize.volume, label: 'litre', source: 'title' };
    if (titleSize.count) measures.count = { size: titleSize.count, label: titleSize.countLabel || 'item', source: 'title', strong: !!titleSize.countStrong };

    if (tescoUnit && derived > 0 && !measures[tescoUnit.basis]) {
      measures[tescoUnit.basis] = { size: derived, label: tescoUnit.label, source: 'tesco' };
    }
    // A product priced "each" with no pack info is still comparable per item.
    if (!measures.count && tescoUnit && tescoUnit.basis === 'count') {
      measures.count = { size: derived > 0 ? derived : 1, label: tescoUnit.label, source: 'tesco' };
    }

    return {
      title: raw.title || '',
      basePrice: basePrice === undefined ? null : basePrice,
      tescoUnit: tescoUnit,
      offers: offers,
      best: best,
      effectivePrice: best ? best.itemPrice : null,
      requiredQty: best ? best.qty : 1,
      usedClubcard: !!(best && best.clubcard),
      measures: measures
    };
  }

  // Unit price for a product on a given basis, or null when not comparable.
  function unitPriceFor(product, basis) {
    if (!product || product.effectivePrice === null) return null;
    var m = product.measures[basis];
    if (!m || !(m.size > 0)) return null;
    return { value: product.effectivePrice / m.size, label: m.label, size: m.size, source: m.source };
  }

  /*
   * Pick the basis that lets us compare the most products on the page.
   * Ties break towards count, which is the basis Tesco never shows and the one
   * that actually answers "which dishwasher tablet is cheapest".
   */
  /*
   * Units that are interchangeable for comparison. A dishwasher capsule and a
   * dishwasher tablet are both one wash, so they belong in one ranking. A
   * moist wipe and a toilet roll are not, however much a search page mixes
   * them together.
   */
  var LABEL_FAMILY = {
    tablet: 'dose', tab: 'dose', capsule: 'dose', pod: 'dose', sachet: 'dose',
    wash: 'dose', load: 'dose', cycle: 'dose', use: 'dose', dose: 'dose',
    application: 'dose',
    sheet: 'sheet', tissue: 'sheet', wipe: 'sheet',
    bag: 'bag', teabag: 'bag', 'tea bag': 'bag',
    serving: 'serving', portion: 'serving'
  };

  function labelFamily(label) {
    return LABEL_FAMILY[String(label || '').toLowerCase()] || String(label || '');
  }

  /*
   * Does this basis say anything useful about this product? A pack size of one
   * backed out of an "each" price (a slate platter, an apple corer) is true but
   * vacuous, and enough of them on a page will drag the whole page onto a
   * per-item basis where the actual groceries stop being comparable.
   */
  function covers(product, basis) {
    var u = unitPriceFor(product, basis);
    if (!u) return false;
    if (basis === 'count' && u.source === 'tesco' && u.size <= 1) return false;
    return true;
  }

  // True when most of what is on the page is sold in discrete units of use.
  function isStrongCountPage(products) {
    var bases = ['count', 'mass', 'volume'];
    var comparable = 0, strong = 0;
    products.forEach(function (p) {
      var any = false;
      bases.forEach(function (b) { if (unitPriceFor(p, b)) any = true; });
      if (!any) return;
      comparable++;
      if (covers(p, 'count') && p.measures.count && p.measures.count.strong) strong++;
    });
    return !!comparable && strong >= Math.max(2, comparable * 0.5);
  }

  function chooseBasis(products) {
    /*
     * Things sold as discrete units of use - tablets, washes, rolls, nappies -
     * are compared per unit even when Tesco prints a price per kg and the pack
     * weight also appears in the title. Raw coverage alone gets this wrong:
     * on a dishwasher tablet page nearly every title carries both, and the
     * weight is the useless one.
     */
    if (isStrongCountPage(products)) return 'count';

    /*
     * Otherwise weight and volume beat a generic "pack of N", which is usually
     * an accident of the title rather than how you would compare the thing.
     * This order matters on mixed search results: "Appletiser" also returns
     * slate serving platters, and the bottles are what you want compared.
     */
    var order = ['mass', 'volume', 'count'];
    var bestBasis = null, bestScore = -1;
    order.forEach(function (basis, idx) {
      var n = 0;
      products.forEach(function (p) { if (covers(p, basis)) n++; });
      var score = n * 10 + (order.length - idx);
      if (n > 0 && score > bestScore) { bestScore = score; bestBasis = basis; }
    });
    return bestBasis;
  }

  /*
   * Rank products on a basis. Returns the same array annotated with
   * `unit`, `rank` (1 = best value) and `pctWorse` vs the winner.
   */
  function rankProducts(products, basis, opts) {
    opts = opts || {};
    var scored = [];
    products.forEach(function (p) {
      var u = unitPriceFor(p, basis);
      /*
       * A search for dishwasher tablets also returns cotton buds. Both are
       * countable, so per-item both are "comparable" - but calling a 200 pack
       * of cotton buds the best value on that page is nonsense. When the page
       * is being compared per unit of use, rank only the things measured in
       * such a unit.
       */
      if (u && opts.strongOnly && basis === 'count' &&
          !(p.measures.count && p.measures.count.strong)) u = null;
      p.unit = u;
      p.rank = null;
      p.pctWorse = null;
      p.unranked = false;
      if (u) scored.push(p);
    });

    /*
     * A "pack of one" backed out of an each-price is not a unit price, it is
     * just the price. Show it, never rank on it.
     */
    if (basis === 'count') {
      scored = scored.filter(function (p) {
        if (p.unit.source === 'tesco' && p.unit.size <= 1) { p.unranked = true; return false; }
        return true;
      });

      // Compare like with like: rank only the dominant family of unit.
      var tally = {}, dominant = null;
      scored.forEach(function (p) {
        var f = labelFamily(p.unit.label);
        tally[f] = (tally[f] || 0) + 1;
      });
      Object.keys(tally).forEach(function (f) {
        if (dominant === null || tally[f] > tally[dominant]) dominant = f;
      });
      if (dominant !== null) {
        scored = scored.filter(function (p) {
          if (labelFamily(p.unit.label) === dominant) return true;
          p.unranked = true;
          return false;
        });
      }
    }
    scored.sort(function (a, b) { return a.unit.value - b.unit.value; });
    var bestValue = scored.length ? scored[0].unit.value : null;
    scored.forEach(function (p, i) {
      p.rank = i + 1;
      p.pctWorse = bestValue ? (p.unit.value / bestValue - 1) * 100 : 0;
    });
    return { ranked: scored, basis: basis, bestValue: bestValue };
  }

  // -------------------------------------------------------------- format ---

  function formatMoney(v) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    if (v < 1) {
      // Two decimals throughout: per-tablet gaps are often under a penny.
      return (v * 100).toFixed(2).replace(/\.?0+$/, '') + 'p';
    }
    return '£' + v.toFixed(2);
  }

  // The unit label most of the ranked products share.
  function dominantLabel(products) {
    var tally = {}, best = null;
    products.forEach(function (p) {
      if (!p.unit || p.unranked) return;
      tally[p.unit.label] = (tally[p.unit.label] || 0) + 1;
    });
    Object.keys(tally).forEach(function (k) {
      if (best === null || tally[k] > tally[best]) best = k;
    });
    return best;
  }

  function formatUnitPrice(unit) {
    if (!unit) return '-';
    return formatMoney(unit.value) + '/' + unit.label;
  }

  var api = {
    parseMoney: parseMoney,
    ONLY_MONEY_RE: ONLY_MONEY_RE,
    MONEY_SRC: MONEY_SRC,
    unitInfo: unitInfo,
    parseUnitPrice: parseUnitPrice,
    parseSizeFromTitle: parseSizeFromTitle,
    parsePromo: parsePromo,
    evaluateProduct: evaluateProduct,
    unitPriceFor: unitPriceFor,
    chooseBasis: chooseBasis,
    isStrongCountPage: isStrongCountPage,
    covers: covers,
    labelFamily: labelFamily,
    dominantLabel: dominantLabel,
    rankProducts: rankProducts,
    formatMoney: formatMoney,
    formatUnitPrice: formatUnitPrice
  };

  root.TBV = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
