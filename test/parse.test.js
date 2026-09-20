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
