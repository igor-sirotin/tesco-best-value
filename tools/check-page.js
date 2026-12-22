#!/usr/bin/env node
/*
 * Run the extension against a saved Tesco page and report what it read.
 *
 *   node tools/check-page.js fixtures/dishwasher-tablets.html
 *
 * Tesco's own scripts are NOT executed - the saved DOM is already rendered,
 * and running their JS would only add noise and network calls. Only
 * src/parse.js and src/content.js are injected, exactly as the extension
 * would inject them.
 */
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const file = process.argv[2];
if (!file) {
  console.error('usage: node tools/check-page.js <saved-tesco-page.html>');
  process.exit(2);
}

const SRC = ['settings.js', 'parse.js', 'content.js'].map((f) =>
  fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'));

const pad = (s, n) => String(s === null || s === undefined ? '-' : s).padEnd(n).slice(0, n);
let money = (v) => (v === null || v === undefined ? '-' : String(v));   // replaced with TBV's formatter once loaded

(async () => {
  const html = fs.readFileSync(file, 'utf8');
  const vc = new VirtualConsole();          // swallow the page's own console noise
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });

  SRC.forEach((code) => dom.window.eval(code));
  await new Promise((r) => setTimeout(r, 1200));

  const win = dom.window;
  const T = win.TBV;
  const products = win.TBV_DEBUG ? win.TBV_DEBUG() : [];
  money = (v) => (v === null || v === undefined ? '-' : T.formatMoney(v));

  console.log('\nFile: %s  (%s KB)', file, Math.round(html.length / 1024));
  console.log('Product links in page: %d', win.document.querySelectorAll('a[href*="/products/"]').length);
  console.log('Tiles detected:        %d', products.length);

  if (!products.length) {
    console.log('\n!! No tiles detected. Either the page has no product grid, or tile');
    console.log('   detection needs adjusting for this markup. Check a product link:');
    const a = win.document.querySelector('a[href*="/products/"]');
    if (a) console.log('   sample href:', a.getAttribute('href'));
    process.exit(1);
  }

  const basis = T.dominantLabel(products);
  console.log('Comparison basis:      %s\n', basis ? 'per ' + basis : '(none - nothing comparable)');

  console.log(pad('#', 4) + pad('unit price', 15) + pad('shelf', 9) + pad('pay', 9) +
              pad('qty', 5) + pad('cc', 4) + pad('pack', 16) + pad('src', 7) + 'title');
  console.log('-'.repeat(120));

  const ranked = products.filter((p) => !p.offGrid && !p.unranked);
  console.log('Ranked:                %d of %d tiles', ranked.length, products.length);

  // Ranked products first, in value order; everything else after.
  const tier = (p) => (p.offGrid || p.unranked ? 1 : 0) + (p.unit ? 0 : 1);
  const sorted = products.slice().sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b);
    if (!a.unit) return 0;
    if (!b.unit) return -1;
    return a.unit.value - b.unit.value;
  });

  sorted.forEach((p, i) => {
    console.log(
      pad(i + 1, 4) +
      pad(p.unit ? T.formatUnitPrice(p.unit) : 'NO UNIT DATA', 15) +
      pad(money(p.basePrice), 9) +
      pad(money(p.effectivePrice), 9) +
      pad(p.requiredQty > 1 ? 'x' + p.requiredQty : '', 5) +
      pad(p.usedClubcard ? 'yes' : '', 4) +
      pad(p.unit ? (Math.round(p.unit.size * 1000) / 1000) + ' ' + p.unit.label : '', 16) +
      pad(p.unit ? p.unit.source : '', 7) +
      (p.offGrid ? '[carousel] ' : (p.unranked ? '[unranked] ' : '')) + p.title.slice(0, 52));
  });

  // Things worth a human look.
  const warn = [];
  products.forEach((p) => {
    const t = p.title.slice(0, 44) || '(no title)';
    if (p.basePrice === null) warn.push(`no price read           : ${t}`);
    if (!p.unit) {
      // Distinguish "we learnt nothing about this pack" from "this pack just
      // isn't measured in the unit the rest of the page is compared by".
      const has = Object.keys(p.measures || {});
      warn.push(has.length
        ? `not comparable per ${basis} (has ${has.join('/')}) : ${t}`
        : `no size found anywhere  : ${t}`);
    }
    if (p.basePrice !== null && (p.basePrice > 200 || p.basePrice < 0.05)) warn.push(`implausible price ${money(p.basePrice)} : ${t}`);
    if (p.unit && p.unit.value > 500) warn.push(`implausible unit price ${T.formatUnitPrice(p.unit)} : ${t}`);
    if (!p.title) warn.push('tile with no title - check title extraction');
    if (p.raw.promoTexts.length) {
      p.raw.promoTexts.forEach((txt) => {
        // Bare badge labels like "Clubcard Price" carry no price; ignore those.
        if (T.parseMoney(txt) !== null && !T.parsePromo(txt, p.basePrice)) {
          warn.push(`offer text not understood: "${txt.slice(0, 70)}"`);
        }
      });
    }
  });

  if (warn.length) {
    console.log('\nWorth checking (%d):', warn.length);
    [...new Set(warn)].slice(0, 40).forEach((w) => console.log('  - ' + w));
  } else {
    console.log('\nNothing suspicious.');
  }

  // Every offer string seen, so unrecognised wording is easy to spot.
  const offers = new Set();
  products.forEach((p) => p.raw.promoTexts.forEach((t) => offers.add(t.slice(0, 100))));
  if (offers.size) {
    console.log('\nOffer strings found (%d):', offers.size);
    [...offers].slice(0, 25).forEach((o) => console.log('  · ' + o));
  }

  win.close();
})().catch((e) => { console.error(e); process.exit(1); });
