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
  var MONEY_SRC = '(?:£\\s*\\d+(?:,\\d{3})*(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*p(?![a-z]))';
  var ONLY_MONEY_RE = new RegExp('^\\s*' + MONEY_SRC + '\\s*$', 'i');

  function parseMoney(text) {
    if (text === null || text === undefined) return null;
    // Whichever comes first: "60p Clubcard Price (£2.73/kg)" is 60p.
    var m = String(text).match(/£\s*(\d+(?:,\d{3})*(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*p(?![a-z])/i);
    if (!m) return null;
    return m[1] ? parseFloat(m[1].replace(/,/g, '')) : parseFloat(m[2]) / 100;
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
    'load', 'loads', 'application', 'applications', 'pack', 'packs', 'pk',
    'sht', 'shts'
  ];
  var COUNT_WORD_SET = Object.create(null);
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
    if (w === 'sht' || w === 'shts') return 'sheet';     // Tesco's "£0.32/100sht"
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
    if (!price || !info) return null;        // "£0.00/each" says nothing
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

  // More than any pack holds. A bigger number is a mistake, or a seller's trick.
  var MAX_COUNT = 10000;

  // Priced per piece, a size like "50L" on these is what they hold.
  var CONTAINER_RE = /\b(?:bags?|sacks?|liners?|bins?|buckets?|storage|cadd(?:y|ies)|flasks?|jugs?|kettles?|coolers?)\b/i;

  // The last specific count word in a title, singular: what the pack holds.
  function countWord(title) {
    var t = String(title || '').toLowerCase();
    var words = t.match(new RegExp('\\b(?:' + STRONG_COUNT_SRC + ')\\b', 'g'));
    if (words) return singular(words[words.length - 1]);
    // "Nappy Pants Size 7 22 Pack", "Easy Fit Pants Size 8 28 Pack", but not
    // "Nappy Sacks 300 Pack" or a pack of boxers.
    if (/\b(?:sacks?|bags?|bins?|refills?|liners?|cream|buckets?)\b/.test(t)) return null;
    return /\bnappy\b|\bpants size\s*\d/.test(t) ? 'nappy' : null;
  }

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
      .replace(/(\d)w(?= wash)/g, '$1')          // "25W washes"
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

    // The other way round: "1.5L x 6".
    re = /(\d+(?:\.\d+)?)\s*(kg|kgs|g|gr|gm|ml|mls|l|lt|ltr|litres?|cl)\s*x\s*(\d+)\b(?!\.\d|\s*(?:kg|kgs|g|gr|gm|mg|ml|mls|l|lt|ltr|litres?|liters?|cl)\b)/g;
    while ((m = re.exec(t)) !== null) {
      var i3 = unitInfo(m[2]);
      if (!i3 || out[i3.basis] !== null) continue;
      var total2 = parseFloat(m[1]) * parseFloat(m[3]) * i3.factor;
      if (total2 > 0) out[i3.basis] = total2;
    }

    // 2. Plain size at the end of the title: "500g", "1.5 litre", "75cl".
    re = /(\d+(?:\.\d+)?)\s*(kg|kgs|g|gr|gm|ml|mls|l|lt|ltr|litres?|liters?|cl)\b/g;
    var lastMass = null, lastVolume = null;
    while ((m = re.exec(t)) !== null) {
      var i2 = unitInfo(m[2]);
      if (!i2) continue;
      // Don't re-read the per-item size of a multipack we already totalled.
      // The digit matters: "Pepsi Max 2L" and "Kleenex 200g" end in an x too.
      // Only the few characters before it: the whole prefix is slow on long titles.
      var before = t.slice(Math.max(0, m.index - 20), m.index);
      if (/\d\s*x\s*$/.test(before)) continue;
      // "1.7-2.1kg" is a range; Tesco's own unit price is the better source.
      // "Stage 1 - 800g" is not.
      var from = before.match(/(\d+(?:\.\d+)?)\s*[-–]\s*$/);
      if (from && +from[1] < +m[1] && +from[1] > m[1] / 3) continue;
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
      if (!(count > 0 && count <= MAX_COUNT)) return;
      opts = opts || {};
      var score = 10;
      score -= 4 * (opts.filler || 0);
      if (count === 1) score -= 8;                 // "All In 1" is not a pack size
      if (opts.modifierBefore) score -= 10;        // "in 1", "no 7", "size 4"
      if (opts.strong) score += 3;                 // "tablets" beats a bare "pack"
      if (opts.multi) score += 6;
      if (opts.weak) score -= 1;                   // bare "x38"
      if (label === 'sheet' && /\brolls?\b/.test(t)) score -= 5;   // "2 Rolls 100 Sheets"
      score += index / 10000;                      // pack size tends to come last
      candidates.push({ count: count, label: label, score: score, strong: !!opts.strong, pack: !!opts.pack, multi: !!opts.multi });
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

    // Packs of packs: "Wipes 12 x 52 Pack", "Tablets 2 x 40 Pack".
    re = new RegExp('\\b(\\d+)\\s*x\\s*(\\d+)\\s+((?:[a-z]+\\s+){0,2}?)(' + STRONG_COUNT_SRC + '|pack|pk)\\b', 'g');
    while ((m = re.exec(t)) !== null) {
      if (MODIFIER_BEFORE.test(t.slice(0, m.index))) continue;     // "Size 4 x 44 Pack"
      var unit = singular(m[4]);
      addCandidate(m[1] * m[2], unit, m.index, { strong: unit !== 'item', multi: true });
    }

    // Tesco writes some pack sizes with a trailing s: "Lemon 85s Dishwasher
    // Tablets", "Quantum 64s Dishwasher Tablets 665.6g".
    re = new RegExp('\\b(\\d+)s\\s+((?:[a-z]+\\s+){0,3}?)(' + STRONG_COUNT_SRC + ')\\b', 'g');
    while ((m = re.exec(t)) !== null) {
      var filler2 = m[2].trim() ? m[2].trim().split(/\s+/).length : 0;
      addCandidate(parseFloat(m[1]), singular(m[3]), m.index, { filler: filler2, strong: true });
    }

    // "Multivitamin Tablets 90s", "Cube Tissues 56s": the word came first.
    re = /\b(\d{1,3})s\b/g;
    while ((m = re.exec(t)) !== null) addCandidate(parseFloat(m[1]), 'item', m.index, { weak: true });

    re = /\b(?:pack|box|case|bag) of\s+(\d+)\b/g;
    while ((m = re.exec(t)) !== null) addCandidate(parseFloat(m[1]), 'item', m.index, { strong: true, pack: true });

    re = /\b(\d+)\s*(?:pack|pk)\b/g;
    while ((m = re.exec(t)) !== null) {
      addCandidate(parseFloat(m[1]), 'item', m.index, {
        pack: true,
        modifierBefore: MODIFIER_BEFORE.test(t.slice(0, m.index))
      });
    }

    // Bare "x38" - but never the per-item size of "24 x 330ml".
    re = /\bx\s*(\d+)\b(?!\.\d|\s*(?:kg|kgs|g|gr|gm|mg|ml|mls|l|lt|ltr|litres?|liters?|cl)\b)/g;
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
        var word = countWord(t);
        if (word) { out.countLabel = word; out.countStrong = true; }
      }

      // "64 Sheets Pack of 2" and "72 Sheets 8 Pack" are lots of 64 and 72.
      if (out.countLabel === 'sheet' && !winner.multi) {
        var top = function (test) {
          return candidates.filter(test).sort(function (a, b) { return b.score - a.score; })[0];
        };
        var perPack = top(function (c) { return c.label === 'sheet'; });
        var packs = top(function (c) { return c.pack && c.score > 0; });
        if (perPack && packs && packs.count !== perPack.count) out.count = perPack.count * packs.count;
      }
    }

    return out;
  }

  // -------------------------------------------------------------- promos ---

  // "(£3.75/kg)": Tesco repeats the unit price next to a Clubcard price. It is
  // never what you pay, so it goes before anything looks for money.
  var BRACKET_UNIT_RE = new RegExp(
    '\\(?\\s*' + MONEY_SRC + '\\s*\\/\\s*(?:\\d+(?:\\.\\d+)?)?\\s*[a-z]+(?:\\s+dr\\.?\\s*wt)?\\s*\\)?', 'gi');
  var N_FOR_MONEY_SRC = '(\\d+)\\s*for\\s*(' + MONEY_SRC + ')';

  /*
   * How many prices a block of text has once multibuys and unit prices are set
   * aside. More than a couple means it spans several offers and cannot be
   * trusted; "2 for £20 or 3 for £29 or 4 for £38" is one offer.
   */
  function countLooseMoney(text) {
    var rest = String(text || '')
      .replace(BRACKET_UNIT_RE, ' ')
      .replace(new RegExp(N_FOR_MONEY_SRC, 'gi'), ' ');
    var m = rest.match(new RegExp(MONEY_SRC, 'gi'));
    return m ? m.length : 0;
  }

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

    var all = full.toLowerCase()
      .replace(/offer valid[\s\S]*$/, ' ')
      .replace(/\bt&?c?s? apply\b[\s\S]*$/, ' ')
      .replace(/[×✕]/g, 'x')
      .replace(BRACKET_UNIT_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // Without "- Selected Drinks Mini Cans 150ml". Conditions can be in there
    // too ("Save 25% - When You Buy 6"), so those are looked for in `all`.
    var t = all.split(/\s+[-–—]\s+/)[0].trim();
    if (!t) return null;

    // The price of a meal deal is not the price of the sandwich, and a basket
    // spend threshold is not the price of anything.
    if (/meal deal|\bspend\b|\bup to\b/.test(all)) return null;

    function offer(kind, qty, itemPrice, extra) {
      return Object.assign({ kind: kind, qty: qty, itemPrice: itemPrice, clubcard: clubcard, text: full }, extra);
    }

    var m;

    // "£1.50 each when you buy 2"
    m = t.match(new RegExp('(' + MONEY_SRC + ')\\s*(?:each|ea)?\\s*when you buy\\s*(\\d+)', 'i'));
    if (m && !/\bsave\s*$/.test(t.slice(0, m.index))) {
      var p = parseMoney(m[1]), q = parseInt(m[2], 10);
      if (p !== null && q > 0) return offer('each-when-buy', q, p);
    }

    // "Any 5 for £2.50", "Buy 3 for £10", "2 for £19 or 3 for £28": the
    // cheapest per item wins.
    var multi = null, re = new RegExp(N_FOR_MONEY_SRC, 'gi');
    while ((m = re.exec(t)) !== null) {
      var qty = parseInt(m[1], 10), total = parseMoney(m[2]);
      if (!(qty > 0) || total === null) continue;
      if (!multi || total / qty < multi.itemPrice - 1e-9) {
        multi = offer('multibuy', qty, total / qty, { total: total });
      }
    }
    if (multi) return multi;

    // "3 for 2" - pay for fewer than you take.
    m = t.match(/\b(\d+)\s*for\s*(\d+)\b/);
    if (m && basePrice) {
      var take = parseInt(m[1], 10), pay = parseInt(m[2], 10);
      if (take > pay && pay > 0) return offer('n-for-m', take, basePrice * pay / take);
    }

    // "Buy 2 get 1 free", "Buy 1 get 1 half price"
    m = t.match(/buy\s*(\d+)\s*get\s*(\d+)\s*(free|half price)/);
    if (m) {
      var b = parseInt(m[1], 10), f = parseInt(m[2], 10);
      if (!basePrice || !(b > 0) || !(f > 0)) return null;
      var paid = m[3] === 'free' ? b : b + f / 2;
      return offer('bogof', b + f, basePrice * paid / (b + f));
    }
    // "Buy one get second half price" - not half price on what you pick up.
    if (/\bget\b|\b(?:2nd|second)\b/.test(t)) return null;

    // "Buy 6 or more Save 25%", "Save 25% when you buy any 6", "Any 6 save 25%",
    // but not "Save 25% on any 75cl bottle".
    var needRe = /\b(?:buy(?:\s*any)?|any)\s*(\d+)\b(?!\.\d|\s*(?:kg|g|mg|ml|cl|l|ltr|litres?|cm|mm|m)\b)|\b(\d+)\s*or more\b/;
    m = t.match(needRe) || all.match(needRe);
    var needs = m ? Math.max(1, parseInt(m[1] || m[2], 10)) : 1;
    // "Buy any three": several, but we can't tell how many.
    if (!m && (/\bany\b/.test(t) || /\bbuy\b|\bor more\b/.test(all))) return null;

    // "Save 25% Was £8.00 Now £6.00": the price after "now" is the one to pay.
    // With only a "was", the shelf price may have the saving in it already.
    m = t.match(new RegExp('\\bnow\\s*(?:only\\s*)?(' + MONEY_SRC + ')', 'i'));
    if (m) return needs === 1 ? offer('now', 1, parseMoney(m[1])) : null;

    // A price inside a Clubcard badge: "£2.00 Clubcard Price", "£8.00 Save 1/3
    // Clubcard Price". The money in "Save 50p Clubcard Price" and in "£3 off
    // Clubcard Price" is not a price.
    if (clubcard && needs === 1) {
      var v = parseMoney(t
        .replace(new RegExp('\\b(?:save|was)\\s*' + MONEY_SRC, 'gi'), ' ')
        .replace(new RegExp(MONEY_SRC + '\\s*off\\b', 'gi'), ' '));
      if (v !== null) return offer('clubcard', 1, v);
    }
    if (/\bwas\b/.test(all)) return null;

    // Discounts with no explicit new price.
    if (!basePrice) return null;
    if (/\bhalf price\b/.test(t)) return offer('half-price', needs, basePrice / 2);
    m = t.match(/\bsave\s*(\d+(?:\.\d+)?)\s*%|\b(\d+(?:\.\d+)?)\s*%\s*off\b/);
    if (m) {
      var pct = parseFloat(m[1] || m[2]);
      return pct > 0 && pct < 100 ? offer('percent', needs, basePrice * (1 - pct / 100)) : null;
    }
    m = t.match(/\b(?:save\s*)(\d)\s*\/\s*(\d)\b/);
    if (m) {
      var part = parseInt(m[1], 10) / parseInt(m[2], 10);
      return part > 0 && part < 1 ? offer('fraction', needs, basePrice * (1 - part)) : null;
    }
    // Only for a single item: "Save £2 when you buy 3" could mean either.
    m = t.match(new RegExp('\\bsave\\s*(' + MONEY_SRC + ')|(' + MONEY_SRC + ')\\s*off\\b', 'i'));
    if (m && needs === 1) {
      var save = parseMoney(m[0]);
      if (save !== null && save < basePrice) return offer('save', 1, basePrice - save);
    }

    return null;
  }

  // ------------------------------------------------------------ valuation --

  /*
   * raw: {
   *   title, basePrice, unitPriceText, promoTexts: [..]
   * }
   * opts: { clubcard: bool }   // false: the shelf price, whatever the offers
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
    (useClubcard ? raw.promoTexts || [] : []).forEach(function (text) {
      var promo = parsePromo(text, basePrice);
      if (!promo) return;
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

    /*
     * Tesco's unit price is based on the shelf price, so what it implies is a
     * check on the title. "Lager 330ml 12 Pack" reads as 330ml until Tesco says
     * the price covers twelve times that.
     */
    if (tescoUnit && derived > 0) {
      var own = measures[tescoUnit.basis];
      var n = titleSize.count;
      if (own && tescoUnit.basis !== 'count' && n > 1 &&
          Math.abs(derived / (own.size * n) - 1) < 0.06) own.size *= n;

      // "Bin Bags 70 Litre 10 Pack", sold per bag: the litres are not contents.
      if (tescoUnit.basis === 'count' && CONTAINER_RE.test(raw.title)) delete measures.volume;

      /*
       * Sold by the piece or the sheet: the published price is rounded, so the
       * count it implies is only approximate, but it says which number in
       * "Tesco 30 Bin Liner 50L" or "26 Easy Fit Nappy Pants Size 9" to use.
       *
       * Paper is always counted in sheets when Tesco does. That is a better
       * measure than the number of rolls, which come in every length.
       */
      var sheets = tescoUnit.label === 'sheet';
      if (tescoUnit.basis === 'count' && derived > 1.5) {
        // £0.01 can be anything from half a penny to a penny and a half.
        var shown = parseMoney(tescoUnit.raw);
        var least = derived * shown / (shown + 0.005) * 0.98;
        var most = shown > 0.005 ? derived * shown / (shown - 0.005) * 1.02 : Infinity;
        var fits = function (x) { return x >= least && x <= most; };
        var printed = (String(raw.title || '').match(/\d+/g) || []).map(Number).filter(fits)
          .sort(function (a, b) { return Math.abs(a - derived) - Math.abs(b - derived); })[0];
        var label = sheets ? 'sheet' : (countWord(raw.title) || tescoUnit.label);
        if (measures.count && !sheets && measures.count.label === 'sheet') {
          // "72 Sheets 8 Pack" at £1.25 each: that counts the packs.
        } else if (measures.count && fits(measures.count.size)) {
          if (sheets) { measures.count.label = 'sheet'; measures.count.strong = true; }
        } else if (printed) {
          measures.count = { size: printed, label: label, source: 'title', strong: label !== 'item' };
        } else if (sheets) {
          measures.count = { size: derived, label: label, source: 'tesco', strong: true };
        }
      }
    }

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
    if (!m || !(m.size > 0 && m.size <= MAX_COUNT)) return null;
    return { value: product.effectivePrice / m.size, label: m.label, size: m.size, source: m.source };
  }

  /*
   * Units that are interchangeable for comparison. A dishwasher capsule and a
   * dishwasher tablet are both one wash, so they belong in one ranking. A
   * moist wipe and a toilet roll are not, however much a search page mixes
   * them together.
   */
  var LABEL_FAMILY = Object.assign(Object.create(null), {
    tablet: 'dose', tab: 'dose', capsule: 'dose', pod: 'dose', sachet: 'dose',
    wash: 'dose', load: 'dose', cycle: 'dose', use: 'dose', dose: 'dose',
    application: 'dose',
    sheet: 'sheet', tissue: 'sheet', wipe: 'sheet',
    bag: 'bag', teabag: 'bag', 'tea bag': 'bag',
    serving: 'serving', portion: 'serving'
  });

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
      var tally = Object.create(null), dominant = null;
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
      // Same price per unit, same rank: two winners rather than a "+0%".
      var prev = scored[i - 1];
      p.rank = prev && p.unit.value - prev.unit.value < 1e-9 ? prev.rank : i + 1;
      p.pctWorse = bestValue ? (p.unit.value / bestValue - 1) * 100 : 0;
    });
    return { ranked: scored, basis: basis, bestValue: bestValue };
  }

  // -------------------------------------------------------------- format ---

  function formatMoney(v) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    if (v < 0.99995) {
      // Two decimals throughout: per-tablet gaps are often under a penny.
      return (v * 100).toFixed(2).replace(/\.?0+$/, '') + 'p';
    }
    return '£' + v.toFixed(2);
  }

  // The unit label most of the ranked products share.
  function dominantLabel(products) {
    var tally = Object.create(null), best = null;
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
    // Per sheet is a fraction of a penny; Tesco prints it per 100 too.
    if (unit.label === 'sheet') return formatMoney(unit.value * 100) + '/100 sheets';
    return formatMoney(unit.value) + '/' + unit.label;
  }

  // "40 tablets", "1 roll", "2.5 kg", "53 washes"
  function formatSize(size, label) {
    var n = String(Math.round(size * 1000) / 1000);
    if (label === 'kg' || size === 1) return n + ' ' + label;
    if (/(?:s|sh|ch)$/.test(label)) return n + ' ' + label + 'es';
    if (/[^aeiou]y$/.test(label)) return n + ' ' + label.slice(0, -1) + 'ies';
    return n + ' ' + label + 's';
  }

  var api = {
    parseMoney: parseMoney,
    ONLY_MONEY_RE: ONLY_MONEY_RE,
    MONEY_SRC: MONEY_SRC,
    unitInfo: unitInfo,
    parseUnitPrice: parseUnitPrice,
    parseSizeFromTitle: parseSizeFromTitle,
    parsePromo: parsePromo,
    countLooseMoney: countLooseMoney,
    evaluateProduct: evaluateProduct,
    unitPriceFor: unitPriceFor,
    chooseBasis: chooseBasis,
    isStrongCountPage: isStrongCountPage,
    covers: covers,
    labelFamily: labelFamily,
    dominantLabel: dominantLabel,
    rankProducts: rankProducts,
    formatMoney: formatMoney,
    formatUnitPrice: formatUnitPrice,
    formatSize: formatSize
  };

  root.TBV = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
