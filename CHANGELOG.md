# Changelog

## 1.2.1

- Nothing appeared when you started from the Tesco homepage: a search there opens the results without
  loading a page, so the extension never started. It now loads on the homepage too, and waits there.
- The badge covered part of the favourite button that Tesco shows when you are signed in.

## 1.2.0

First public release, renamed from "Tesco Best Value" to "Best Value for Tesco".

### Fixed

- Works on Tesco's new `/shop/` addresses, including keeping out of the basket, orders and checkout there.
- "Save 50p Clubcard Price" was read as a price of 50p, "Buy 1 get 1 half price" as half price, and the
  price of a meal deal as the price of one product in it.
- "Pepsi Max 2L", "Kleenex 200g" and other sizes after a word ending in x were ignored.
- "2 for £20 or 3 for £29 or 4 for £38" was ignored; now the cheapest per item counts.
- The pack size is checked against Tesco's own unit price, which fixes "330ml 12 Pack",
  "Bin Bags 70 Litre 10 Pack" and "26 Easy Fit Nappy Pants Size 9".
- The "More from Marketplace" carousel could be taken for the results, which left the real ones unranked.
- Offers with a condition after a dash, a "was" and "now" price, or split over several elements were misread.
- The unit price next to a Clubcard price could be taken for the shelf one.
- Packs of packs ("12 x 52 Pack", "72 Sheets 8 Pack") were counted as one pack.
- With Clubcard and multibuy prices off, other multibuys still counted.
- Tesco's own sorting came out scrambled while the page was sorted by best value.
- Sorting could put a product that is not compared above the best value.
- Turning sorting off after more products loaded left the page out of order, and turning the extension
  off left it sorted.
- Changing "Highlight top" did not recolour the badges.
- The panel covered the buttons of Tesco's cookie banner.
- Prices that Tesco updates in place were missed, and a page that never stops changing was never scanned.

### Added

- "Buy 6 or more Save 25%", "Save 1/3" and similar discounts.
- Toilet roll, kitchen roll and tissues are compared per 100 sheets.
- The panel remembers whether it is collapsed.
- The popup, icon and store images follow the Igor Sirotin Design System, in light and dark.
- End-to-end test, CI, packaging, a release workflow to the Chrome Web Store, and the store listing.

### Security

- Loads only on `/shop/` and `/groceries/`, not on account or sign-in pages. No host permission.
- Offers are no longer read from product names, which Marketplace sellers write.
- Text from the page is never inserted as HTML, stored settings are validated, and the site's own
  `localStorage` is no longer used as a fallback.

## 1.1.0

- Faster scanning, badge inside the product card, basket and checkout left alone.

## 1.0.0

- First version.
