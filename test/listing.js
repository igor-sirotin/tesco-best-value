/*
 * Builds a listing page with the markup tesco.com served in December 2026
 * (/shop/en-GB/search), for the DOM tests, the e2e run and the screenshots.
 * Titles, prices and offer strings below are verbatim from live pages; the
 * hashed class names are left out, because the extension must not need them.
 */
// Over the corner of the card when signed in. The position is measured from a
// screenshot; the markup is a stand-in.
const HEART = '<button type="button" class="heart" aria-label="Favourite"><svg viewBox="0 0 24 24"><path d="M12 20 4 12a5 5 0 0 1 8-6 5 5 0 0 1 8 6z"/></svg></button>';

function tile({ id, title, price, unit, offers = [], heart = false }) {
  const href = `https://www.tesco.com/shop/en-GB/products/${id}`;
  const offer = ({ text, unit: per }) => `
    <div class="online-components-product-tile-clubcard-promotion__wrapper">
      <a href="https://www.tesco.com/shop/en-GB/promotions/1${id}" class="ddsweb-value-bar__container">
        <div class="ddsweb-value-bar__inner-container"><div class="ddsweb-value-bar__content-container">
          <p class="ddsweb-text ddsweb-value-bar__content-text">${text}</p>
          ${per ? `<p class="ddsweb-text ddsweb-value-bar__content-subtext">(${per})</p>` : ''}
        </div></div>
        <p class="ddsweb-text ddsweb-value-bar__terms">Offer valid for delivery from 09/12/2026 until 05/01/2027</p>
      </a>
    </div>`;
  return `
  <li data-testid="${id}" data-auto-available="true"><div class="cell"><div class="card">${heart ? HEART : ''}
    <div class="head"><h2 class="ddsweb-heading"><a class="ddsweb-link" href="${href}">${title}</a></h2></div>
    <div class="image"><a href="${href}" aria-hidden="true" tabindex="-1"><img alt=""></a></div>
    <div class="rating" data-testid="star-rating"><p aria-hidden="true"><span>5 (23)</span></p></div>
    <div class="shelf"><a href="https://www.tesco.com/shop/en-GB/browse/groceries-and-essentials/household"><span>More like this</span></a></div>
    <div class="offers">${offers.map((o) => offer(typeof o === 'string' ? { text: o } : o)).join('')}</div>
    <div class="buy"><div class="price">
      ${price ? `<p class="ddsweb-text online-components-product-tile-price__text">${price}</p>` : ''}
      ${unit ? `<p class="ddsweb-text online-components-product-tile-unit-price__subtext">${unit}</p>` : ''}
    </div><button type="submit" aria-label="add 1 ${title}"><span>Add</span></button></div>
  </div></div></li>`;
}

const STYLE = `
  body { margin: 0; padding: 24px; background: #fff; color: #333; font: 14px/1.4 Arial, sans-serif; }
  h1 { font-size: 26px; margin: 0 0 20px; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, 1fr); border-left: 1px solid #e5e5e5; border-top: 1px solid #e5e5e5; }
  li { border-right: 1px solid #e5e5e5; border-bottom: 1px solid #e5e5e5; }
  .cell, .card { height: 100%; box-sizing: border-box; }
  .heart { position: absolute; top: 12px; right: 12px; width: 24px; height: 24px; padding: 0; border: 0; background: none; }
  .heart svg { display: block; fill: #fff; stroke: #00539f; stroke-width: 2; }
  .card { position: relative; background: #fff; padding: 12px; display: flex; flex-direction: column; }
  h2 { font-size: 16px; line-height: 1.3; margin: 8px 0; } h2 a { color: #00539f; text-decoration: none; }
  .image, .rating, .shelf { display: none; }
  .offers a { display: block; color: #333; text-decoration: none; margin-top: 8px; }
  .offers p { margin: 0; } .ddsweb-value-bar__content-container { background: #fcd700; border-radius: 4px; padding: 6px 8px; font-weight: 700; }
  .ddsweb-value-bar__content-subtext, .ddsweb-value-bar__terms { font-size: 12px; font-weight: 400; }
  .buy { margin-top: auto; padding-top: 14px; display: flex; justify-content: space-between; align-items: end; } .price p { margin: 0; }
  .online-components-product-tile-price__text { font-size: 20px; font-weight: 700; } .online-components-product-tile-unit-price__subtext { font-size: 12px; color: #666; }
  button[type=submit] { border: 0; border-radius: 20px; background: #00539f; color: #fff; padding: 9px 22px; font: inherit; font-weight: 700; }`;

function listing(rows, heading = 'Results') {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${heading}</title><style>${STYLE}</style></head>
<body><div id="asparagus-root"><main id="main-content"><h1>${heading}</h1><div>
<ul id="list-content" data-testid="dynamic-grid">${rows.map((r, i) => tile({ id: 300000000 + i, ...r })).join('')}</ul>
</div></main></div></body></html>`;
}

const DISHWASHER = [
  { title: 'Finish Ultimate Plus All In One Lemon 85s Dishwasher Tablets 1037g', price: '£17.00', unit: '£16.39/kg',
    offers: [{ text: '£14.00 Clubcard Price', unit: '£13.50/kg' }, 'Any 4 for 3 Clubcard Price - Cheapest Product Free - Selected Clean &amp; Laundry Products'] },
  { title: 'Tesco All-in-One Dishwasher Tablets - Lemon 40 Pack 680g', price: '£3.70', unit: '£5.44/kg' },
  { title: 'Finish Quantum All In One 100 Dishwasher Tablets Lemon 1040g', price: '£17.00', unit: '£16.35/kg' },
  { title: 'Fairy All In One Lemon XL Mega pack Original 116 Dishwasher Tablets 1567g', price: '£16.00', unit: '£10.21/kg' },
  { title: 'Tesco Ultra Dishwasher Capsules - Lemon 40 Pack 500g', price: '£5.10', unit: '£10.20/kg' },
  { title: 'OceanSaver Pearl All in One 50 Plastic Free Dishwasher Tablets 700g', price: '£7.00', unit: '£10.00/kg',
    offers: ['Any 3 for 2 Clubcard Price - Cheapest Product Free - Selected Oceansaver'] }
];

const PAPER = [
  { title: 'Andrex Complete Clean Toilet Roll 16 Rolls', price: '£9.80', unit: '£0.32/100sht', offers: ['£8.00 Clubcard Price'] },
  { title: 'Tesco Luxury Soft White Toilet Tissue 16 Long Rolls', price: '£8.00', unit: '£0.15/100sht' },
  { title: 'Tesco Luxury Soft White Toilet Tissue 4 Rolls', price: '£2.25', unit: '£0.26/100sht' },
  { title: 'Springforce Toilet Tissue 8 White Longer Rolls', price: '£2.52', unit: '£0.10/100sht' },
  { title: 'Tesco Luxury Soft Flushable Moist Toilet Tissues - Coconut Oil 60 Pack', price: '£0.80', unit: '£1.33/100sht' }
];

module.exports = { listing, tile, HEART, DISHWASHER, PAPER };
