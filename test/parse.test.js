const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/parse.js');

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('parseMoney handles pounds and pence', () => {
  close(T.parseMoney('£1.25'), 1.25);
  close(T.parseMoney('£2'), 2);
  close(T.parseMoney('75p'), 0.75);
  close(T.parseMoney('33.0p'), 0.33);
  assert.strictEqual(T.parseMoney('20 pack'), null);      // "p" of "pack" is not pence
  assert.strictEqual(T.parseMoney('Clubcard Price'), null);
});

test('parseUnitPrice normalises to per kg / litre / item', () => {
  close(T.parseUnitPrice('£2.50/kg').perCanonical, 2.5);
  close(T.parseUnitPrice('£0.25/100ml').perCanonical, 2.5);
  close(T.parseUnitPrice('£1.50/100g').perCanonical, 15);
  close(T.parseUnitPrice('£7.50/75cl').perCanonical, 10);
  close(T.parseUnitPrice('33.0p/each').perCanonical, 0.33);
  assert.strictEqual(T.parseUnitPrice('£1.20/litre').basis, 'volume');
  assert.strictEqual(T.parseUnitPrice('£3.00/100 sheets').basis, 'count');
});

test('parseSizeFromTitle reads mass, volume and multipacks', () => {
  close(T.parseSizeFromTitle('Tesco Chicken Breast Fillets 640G').mass, 0.64);
  close(T.parseSizeFromTitle('Tesco British Semi Skimmed Milk 2.272L').volume, 2.272);
  const multi = T.parseSizeFromTitle('Coca Cola Zero Sugar 24 x 330Ml');
  close(multi.volume, 7.92);
  close(multi.count, 24);
  close(T.parseSizeFromTitle('Heinz Baked Beans 4 x 415g').mass, 1.66);
});

test('parseSizeFromTitle reads counts Tesco never prices', () => {
  const a = T.parseSizeFromTitle('Finish Powerball Quantum Ultimate 60 Dishwasher Tablets');
  close(a.count, 60);
  assert.strictEqual(a.countLabel, 'tablet');

  const b = T.parseSizeFromTitle('Fairy Platinum Plus Dishwasher Tablets 50 Pack');
  close(b.count, 50);

  const c = T.parseSizeFromTitle('Persil Non Bio Washing Liquid 53 Washes 1.431L');
  close(c.count, 53);
  assert.strictEqual(c.countLabel, 'wash');
  close(c.volume, 1.431);

  close(T.parseSizeFromTitle('Andrex Classic Clean Toilet Tissue 9 Rolls').count, 9);
  close(T.parseSizeFromTitle('Tesco Tea Bags Pack Of 240').count, 240);
  close(T.parseSizeFromTitle('Ariel All In 1 Pods x38').count, 38);
});

test('parsePromo: the mini cans multibuy from the brief', () => {
  const p = T.parsePromo(
    'Any 5 for £2.50 Clubcard Price - Selected Drinks Mini Cans 150ml ' +
    'Offer valid for delivery from 17/09/2026 until 07/10/2026', 0.85);
  assert.strictEqual(p.kind, 'multibuy');
  assert.strictEqual(p.qty, 5);
  close(p.itemPrice, 0.5);
  assert.strictEqual(p.clubcard, true);
});

test('parsePromo: other Tesco offer shapes', () => {
  close(T.parsePromo('£2.00 Clubcard Price', 2.75).itemPrice, 2);
  close(T.parsePromo('2 for £3.00 Clubcard Price', 1.95).itemPrice, 1.5);
  close(T.parsePromo('£1.50 each when you buy 2', 2.0).itemPrice, 1.5);
  close(T.parsePromo('3 for 2 on selected items', 2.0).itemPrice, 2 * 2 / 3);
  close(T.parsePromo('Buy 2 get 1 free', 3.0).itemPrice, 2);
  close(T.parsePromo('Half Price', 4.0).itemPrice, 2);
  close(T.parsePromo('Save 50p', 2.0).itemPrice, 1.5);
  assert.strictEqual(T.parsePromo('Free delivery on orders over £40', 2.0), null);
});

test('evaluateProduct: clubcard multibuy beats the shelf price (note 1 + 2)', () => {
  const p = T.evaluateProduct({
    title: 'Coca Cola Zero Sugar Mini Cans 150Ml',
    basePrice: 0.85,
    unitPriceText: '£5.67/litre',
    promoTexts: ['Any 5 for £2.50 Clubcard Price - Selected Drinks Mini Cans 150ml']
  }, { clubcard: true });

  close(p.effectivePrice, 0.5);
  assert.strictEqual(p.requiredQty, 5);
  assert.strictEqual(p.usedClubcard, true);
  // 50p for 150ml = £3.33/litre, not the £5.67/litre Tesco prints.
  close(T.unitPriceFor(p, 'volume').value, 0.5 / 0.15, 1e-6);
});

test('evaluateProduct: clubcard can be switched off', () => {
  const raw = {
    title: 'Some Drink 500Ml',
    basePrice: 1.5,
    unitPriceText: '£3.00/litre',
    promoTexts: ['£1.00 Clubcard Price']
  };
  close(T.evaluateProduct(raw, { clubcard: true }).effectivePrice, 1.0);
  close(T.evaluateProduct(raw, { clubcard: false }).effectivePrice, 1.5);
});

test('evaluateProduct: per-tablet pricing for dishwasher tablets (note 3)', () => {
  const small = T.evaluateProduct({
    title: 'Finish Powerball All In 1 Dishwasher Tablets Lemon 30 Pack',
    basePrice: 9.0,
    unitPriceText: '£12.00/kg',
    promoTexts: []
  }, { clubcard: true });

  const big = T.evaluateProduct({
    title: 'Finish Powerball All In 1 Dishwasher Tablets Lemon 80 Pack',
    basePrice: 16.0,
    unitPriceText: '£10.67/kg',
    promoTexts: ['£12.00 Clubcard Price']
  }, { clubcard: true });

  close(T.unitPriceFor(small, 'count').value, 0.30);
  close(T.unitPriceFor(big, 'count').value, 0.15);

  const basis = T.chooseBasis([small, big]);
  assert.strictEqual(basis, 'count');

  const { ranked } = T.rankProducts([small, big], basis);
  assert.strictEqual(ranked[0].title, big.title);   // buying more is cheaper per tablet
  assert.strictEqual(ranked[0].rank, 1);
  close(ranked[1].pctWorse, 100);
});

test('pack size falls back to Tesco unit price when the title has no size', () => {
  const p = T.evaluateProduct({
    title: 'Tesco Loose Bananas',
    basePrice: 1.05,
    unitPriceText: '£1.05/kg',
    promoTexts: []
  }, { clubcard: true });
  close(T.unitPriceFor(p, 'mass').value, 1.05);
  assert.strictEqual(p.measures.mass.source, 'tesco');
});

test('chooseBasis prefers whichever basis covers the page', () => {
  const drinks = [
    T.evaluateProduct({ title: 'Cola 2L', basePrice: 2, unitPriceText: '£1.00/litre', promoTexts: [] }, {}),
    T.evaluateProduct({ title: 'Lemonade 1.5L', basePrice: 1.2, unitPriceText: '£0.80/litre', promoTexts: [] }, {})
  ];
  assert.strictEqual(T.chooseBasis(drinks), 'volume');
});

test('formatting stays readable at both ends', () => {
  assert.strictEqual(T.formatMoney(0.3), '30p');
  assert.strictEqual(T.formatMoney(0.0813), '8.13p');
  assert.strictEqual(T.formatMoney(2.5), '£2.50');
  assert.strictEqual(T.formatUnitPrice({ value: 0.15, label: 'tablet' }), '15p/tablet');
});

/* ---------------------------------------------------------------------------
 * Cases taken from real Tesco pages captured in September 2026. Titles and
 * offer strings are verbatim; prices are as listed at the time.
 * ------------------------------------------------------------------------ */

const mk = (title, basePrice, unitPriceText, promoTexts = []) =>
  T.evaluateProduct({ title, basePrice, unitPriceText, promoTexts }, { clubcard: true });

test('real titles: pack sizes Tesco writes in awkward ways', () => {
  // A trailing "s" on the count.
  const a = T.parseSizeFromTitle('Finish Ultimate Plus All In One Lemon 85s Dishwasher Tablets 1037g');
  close(a.count, 85);
  assert.strictEqual(a.countLabel, 'tablet');
  close(a.mass, 1.037);

  // Three words between the number and the unit.
  const b = T.parseSizeFromTitle('OceanSaver Pearl All in One 50 Plastic Free Dishwasher Tablets 700g');
  close(b.count, 50);

  // The unit word comes before the number.
  const c = T.parseSizeFromTitle('Tesco Luxury Soft Coconut Oil Toilet Tissue Rolls X4');
  close(c.count, 4);
  assert.strictEqual(c.countLabel, 'roll', 'labelled by the last unit word, not "tissue"');

  // Moist wipes, counted in tissues.
  const d = T.parseSizeFromTitle('Tesco Luxury Soft 60 Flushable Toilet Tissue Spring Blossom');
  close(d.count, 60);
  assert.strictEqual(d.countLabel, 'tissue');

  // Multipacks of water and cans.
  close(T.parseSizeFromTitle('Tesco British Natural Mineral Water Still 12 x 500ml').volume, 6);
  close(T.parseSizeFromTitle('Coca-Cola Zero Sugar Soft Drink Cans 8 x 330 mL').volume, 2.64);
  close(T.parseSizeFromTitle('Tesco Lemon & Lime Zero Cans 6x330ml').volume, 1.98);
});

test('real offer strings from Tesco listing pages', () => {
  close(T.parsePromo('Clubcard PriceAny 4 for 3 Clubcard Price - Cheapest Product Free - ' +
    'Selected Household ProductsOffer valid for delivery from 16/09/2026', 16.95).itemPrice, 16.95 * 3 / 4);

  close(T.parsePromo('Clubcard PriceAny 3 for 2 Clubcard Price - Cheapest Product Free - ' +
    'Selected Oceansaver', 7.00).itemPrice, 7 * 2 / 3);

  // A named discount with the actual price alongside it.
  close(T.parsePromo('Clubcard Price£6.90 Better than Half Price Clubcard Price(£11.78/kg)' +
    'Offer valid for delivery from 09/09/2026 until 28/09/2026', 15.10).itemPrice, 6.90);

  close(T.parsePromo('Clubcard Price£8.00 Save 1/3 Clubcard Price(£14.34/kg)', 12.00).itemPrice, 8.00);

  // The mini-can multibuy, exactly as the page renders it.
  const cans = T.parsePromo('Clubcard PriceAny 5 for £2.50 Clubcard Price - Selected Drinks Mini Cans 150ml ' +
    'Offer valid for delivery from 16/09/2026 until 13/10/2026', 0.70);
  assert.strictEqual(cans.qty, 5);
  close(cans.itemPrice, 0.50);
});

test('a dishwasher page compares per tablet, not per kg', () => {
  // Every one of these titles carries a pack weight as well as a count.
  const page = [
    mk('Tesco All-in-One Dishwasher Tablets - Lemon 40 Pack 680g', 3.70, '£5.44/kg'),
    mk('Finish Quantum All In One 100 Dishwasher Tablets Lemon 1040g', 17.00, '£16.35/kg'),
    mk('Fairy All In One Lemon XL Mega pack Original 116 Dishwasher Tablets 1567g', 16.00, '£10.21/kg'),
    mk('Finish Ultimate All In One 21 Dishwasher Tablets Lemon 271g', 5.00, '£18.45/kg')
  ];
  assert.strictEqual(T.chooseBasis(page), 'count');

  const { ranked } = T.rankProducts(page, 'count');
  assert.match(ranked[0].title, /Tesco All-in-One/);
  close(ranked[0].unit.value, 0.0925);
});

test('capsules and tablets rank together; wipes and rolls do not', () => {
  const dish = [
    mk('Tesco All-in-One Dishwasher Tablets - Lemon 40 Pack 680g', 3.70, '£5.44/kg'),
    mk('Tesco Ultra Dishwasher Capsules - Lemon 40 Pack 500g', 5.10, '£10.20/kg'),
    mk('Finish Quantum All In One 100 Dishwasher Tablets Lemon 1040g', 17.00, '£16.35/kg')
  ];
  const dishRanked = T.rankProducts(dish, 'count').ranked;
  assert.strictEqual(dishRanked.length, 3, 'a capsule is a dose, same as a tablet');

  const loo = [
    mk('Tesco Luxury Soft White Toilet Tissue 16 Long Rolls', 7.50, '£0.47/each'),
    mk('Tesco Luxury Soft White Toilet Tissue 4 Rolls', 2.00, '£0.50/each'),
    mk('Tesco Luxury Soft White Toilet Tissue 6 Long Rolls', 3.00, '£0.50/each'),
    mk('Tesco Luxury Soft 60 Flushable Toilet Tissue Spring Fresh', 0.80, null),
    mk('Tesco Luxury Soft Ultimate XL Flushable Moist Toilet Tissues 40 Pack', 1.35, null)
  ];
  const looRanked = T.rankProducts(loo, 'count').ranked;
  assert.strictEqual(looRanked.length, 3, 'moist wipes are not toilet rolls');
  looRanked.forEach((p) => assert.strictEqual(p.unit.label, 'roll'));

  const wipes = loo.filter((p) => p.unit && p.unit.label === 'tissue');
  assert.strictEqual(wipes.length, 2, 'wipes keep a unit price');
  wipes.forEach((p) => {
    assert.strictEqual(p.rank, null, 'but no rank');
    assert.strictEqual(p.unranked, true);
  });
  // 80p for 60 wipes, still shown to the shopper.
  close(wipes[0].unit.value, 0.8 / 60);
  close(wipes[1].unit.value, 1.35 / 40);
});

test('a pack of one is a price, not a unit price', () => {
  const page = [
    mk('Artesà Appetiser Slate Serving Platter', 21.99, '£21.99/each'),
    mk('Artesà Appetiser Acacia Wood Serving Board', 19.99, '£19.99/each'),
    mk('Tesco Tea Bags 240 Pack 750g', 3.50, '£4.67/kg'),
    mk('Tesco Tea Bags 480 Pack 1500g', 6.00, '£4.00/kg')
  ];
  const { ranked } = T.rankProducts(page, 'count');
  assert.strictEqual(ranked.length, 2, 'single items are not ranked against each other');
  ranked.forEach((p) => assert.match(p.title, /Tea Bags/));
  assert.strictEqual(page[0].unranked, true);
  close(ranked[0].unit.value, 6.00 / 480);
});

test('a mini can on multibuy beats the multipack per litre', () => {
  // Mixed formats, so the page is compared per litre.
  const page = [
    mk('Appletiser 750ml', 3.80, '£5.07/litre'),
    mk('Appletiser 150ml', 0.75, '£5.00/litre',
       ['Any 5 for £2.50 Clubcard Price - Selected Drinks Mini Cans 150ml']),
    mk('Appletiser 100% Apple Juice Lightly Sparkling 6x250ml', 5.25, '£3.50/litre')
  ];
  assert.strictEqual(T.chooseBasis(page), 'volume');
  const { ranked } = T.rankProducts(page, 'volume');
  // 5 for £2.50 makes a 150ml can 50p, i.e. £3.33/litre.
  const can = page[1];
  close(can.effectivePrice, 0.50);
  close(can.unit.value, 0.5 / 0.15);
  // And it wins: a 50p mini can is £3.33/litre, where the 6-pack is £3.50.
  assert.match(ranked[0].title, /150ml/);
  close(ranked[1].unit.value, 5.25 / 1.5);
});
