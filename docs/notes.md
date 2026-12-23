# Notes

## Decisions

**Tiles are found structurally, not by class name.** A tile is the largest
ancestor of a product link that still refers to exactly one product. Tesco
reships its markup often; class-name selectors would break every few months,
this does not.

**Pack size comes from the product title first, checked against Tesco's unit
price.** Tesco bases that on the shelf price and rounds it, so on its own it
gives an approximate size. It decides which number in the title is the pack
size (`26 Easy Fit Nappy Pants Size 9`), catches `330ml 12 Pack`, and stands in
when the title has no size (loose fruit).

Title parsing scores candidates rather than taking the first number, because
product names are full of decoys — `Finish Powerball All In 1 Dishwasher
Tablets Lemon 30 Pack` is 30 tablets, not 1, and `Pampers Size 4 Nappies 52
Nappies` is 52, not 4.

## What real pages changed

The extension was checked against four captured Tesco pages — dishwasher
tablets, toilet roll, a mini-cans promotion, and an "Appletiser" search. Every
one of them broke something, and the fixes are the reason it behaves:

* **Per kg won on a dishwasher tablet page.** Nearly every title carries both a
  pack weight and a tablet count, and weight had marginally better coverage.
  Coverage is now the wrong tie-breaker: a specific unit of use — tablet, wash,
  roll, nappy — beats weight outright.
* **Cotton buds ranked first on a dishwasher page**, because a 200 pack is
  cheap per item. Only things measured in the page's unit are ranked now.
* **A dishwasher tablet won "best value" on the toilet roll page.** It came
  from outside the results grid — Tesco renders your basket in a side panel on
  every listing page, so the same five items showed up everywhere. Anything
  outside the main grid is badged but never ranked, and the basket panel is now
  skipped entirely (below).
* **Moist wipes outranked toilet rolls** at 1.33p/tissue. Units are grouped
  into families: a capsule and a tablet are both one wash and compete; a wipe
  and a roll do not.
* **`£61.99/item` on a slate serving platter.** A pack of one is a price, not a
  unit price — shown, never ranked.
* **Pack sizes Tesco writes oddly**: `85s`, `Rolls X4` (four rolls, not four
  tissues), and `50 Plastic Free Dishwasher Tablets` all failed to parse.

Offer wording found in the wild and now handled: `Any 4 for 3 Clubcard Price -
Cheapest Product Free`, `Any 3 for 2`, `£6.90 Better than Half Price Clubcard
Price`, `£8.00 Save 1/3 Clubcard Price`, and the `Any 5 for £2.50` mini-can
multibuy.

## December 2026

Tesco moved its shop from `/groceries/` to `/shop/`. Live searches also showed:

* **`Pepsi Max 2L` had no size.** A size after an "x" was taken for the second
  half of `6 x 330ml`, so "Max", "Kleenex" and "Weetabix 430g" lost theirs.
* **`Save 50p Clubcard Price` was read as a price of 50p**, and a £3.85 meal
  deal as the price of the sandwich.
* **`2 for £20 or 3 for £29 or 4 for £38`** was dropped for having too many prices.
* **Toilet and kitchen roll are now priced per 100 sheets**, which is fairer than
  per roll: a "long" roll has over twice the sheets.
* **A 70 litre bin bag** is not 70 litres of anything.

## Basket and checkout

The extension never touches your basket or the checkout.

* The manifest limits it to the homepage, `/shop/` and `/groceries/`, so it does
  not load on account or sign-in pages, and excludes the checkout.
* On the homepage it does nothing but wait. It has to be there: searching from
  the homepage opens the results without a page load, and Chrome adds content
  scripts only when a page loads. 1.2.0 left it out and never started.
* The basket, trolley, orders, checkout and account paths are checked at runtime: everything is
  removed there and nothing is read. They are not excluded in the manifest,
  because then badges would be missing after going from the basket back to a
  listing without a page load.
* The mini-basket panel on listing pages is skipped, matched on
  `basket`/`trolley` in a container's class, id, `data-testid`, `data-auto` or
  `aria-label`. Only the path excludes a page, never the query string, so
  searching for "basket liners" still works.

## Sorting

Sorting sets the CSS `order` property and leaves the elements in place. Moving
them breaks Tesco's own sorting: React moves only the tiles it thinks are out of
place, counting from where it last put them, so the result is a mix of both
orders. The cost is that the Tab key follows Tesco's order, not the sorted one.

## Performance

Early versions made Tesco noticeably slower. Measured on a captured
dishwasher-tablet page with `tools/bench.js`:

| | before | after |
| --- | --- | --- |
| Cost of one scan | 736 ms | **7 ms** |
| Rescans while the page sits idle (6s) | 6 | **0** |
| Time inside the extension | 4877 ms | **7 ms** |
| Style recalculation | 4549 ms | **28 ms** |
| Grid reorders | 7 | **0** |

What was wrong:

* **It kept waking itself up.** Repainting removed each badge before inserting
  a new one; the removal was a DOM mutation, the MutationObserver saw it and
  scheduled another scan — forever, about once a second. Our own writes are now
  fenced off with a flag and `takeRecords()`.
* **Every scan rebuilt everything.** A badge whose text has not changed is left
  alone, which is what removed nearly all the style recalculation.
* **Tile discovery was quadratic.** Each ancestor was asked for its product
  links with `querySelectorAll`, re-scanning the whole grid near the top of
  every chain. It now counts products in one upward pass.
* **Reading a tile was quadratic too.** `textContent` on every element re-walks
  that element's subtree; a single pass over text nodes replaced it.
* **The grid was re-sorted on every scan**, even with sorting off. It now
  only touches tiles that are out of place.
* **Layout was thrashed** by resolving each tile's card with
  `getComputedStyle` and `getBoundingClientRect` between DOM writes. Resolved
  once per tile and cached.
* **Nothing checked whether anything had changed.** A scan now compares product
  ids and tile text first and bails out early.

`TBV_STATS` in the console, with the extension selected as the JavaScript
context, reports scans, skipped scans, per-scan milliseconds
and mutation counts if you want to check it yourself.

```bash
node tools/bench.js fixtures/your-page.html 6
```

## Seeing it

`tools/shoot.js` renders a captured page in headless Chromium with the
extension injected, so design changes can be checked against Tesco's real card
styling rather than guessed at:

```bash
npx playwright install chromium     # one-off, ~150MB
node tools/shoot.js fixtures/your-page.html out.png 4 best
```

The page's own scripts are blocked (its React would otherwise re-render over
the saved DOM) while its stylesheets and images still load. `best` centres the
shot on the winning tile.

## Checking it against a real page

Tesco's edge blocks datacentre IPs, so a real page has to be captured from a
normal browser session. Save one (`fixtures/README.md` has a one-line console
snippet), drop it in `fixtures/`, and:

```bash
npm run check fixtures/your-page.html
```

That prints every tile the extension found — the price it read, the offer it
took, the pack size it derived and where from — ranked by unit price, followed
by anything that looks wrong and every offer string it saw. Unrecognised offer
wording shows up here first.

Captures anywhere under `fixtures/` (subfolders included) are picked up
automatically by `test/fixtures.test.js`, which asserts that tiles are
detected, prices are plausible, no "discount" is ever worse than the shelf
price, and every tile gets a badge. Browser "Save Page As" asset folders are
skipped.

Everything under `fixtures/` is gitignored except this README, because a saved
Tesco page contains your basket, your name and session tokens.
