# Tesco Best Value

A browser extension that ranks Tesco search and category pages by **what you
actually pay per kg / litre / tablet**, not by the sticker price.

Tesco already prints a unit price, but it is buried in each tile, it ignores
Clubcard and multibuy offers, and "sort by price" sorts by absolute price. This
extension recomputes the unit price from the offer you would really take,
badges every product with it, highlights the winner, and can re-sort the grid.

![badge example](docs/example.svg)

## What it does

* **Reads the price you'd really pay.** Shelf price, Clubcard price, `3 for 2`,
  `Buy 2 get 1 free`, `Half Price` and `£X each when you buy N` are all parsed;
  the cheapest one wins.
* **Handles multibuy offers properly.** `Any 5 for £2.50 Clubcard Price` on a
  150 ml can is scored as 50p a can (£3.33/litre), not the 85p shelf price
  (£5.67/litre). The badge says `buy 5` so you know what the offer costs you.
* **Prices things Tesco won't.** Dishwasher tablets, washing pods, toilet
  rolls, nappies and teabags get a **price per tablet / wash / roll**, worked
  out from the pack size in the product name. Bigger packs usually win, which
  is the point.
* **Picks a comparison basis automatically.** Per litre on a drinks page, per
  tablet on a dishwasher page. You can force per kg / per litre / per item.
* **Sorts the page.** Optional, and reversible — switching it off puts Tesco's
  original order back.

## Install

The extension is unpacked (not on any store), so load it as a developer build.

**Chrome / Edge / Brave**

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select this folder
4. Open any Tesco listing page, e.g.
   `https://www.tesco.com/groceries/en-GB/search?query=dishwasher%20tablets`

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on** and pick `manifest.json`

(Firefox drops temporary add-ons when it restarts.)

## Using it

A panel sits at the bottom right of every Tesco listing page:

| Control | What it does |
| --- | --- |
| **Compare by** | `Auto` picks the basis that covers most of the page. Force `Per item / tablet` when Tesco's £/kg is useless. |
| **Use Clubcard & multibuy prices** | On by default. Turn off to compare shelf prices only. |
| **Sort page by best value** | Reorders the grid, cheapest unit price first. |
| **Highlight top** | How many badges get the green treatment. |

Each tile gets a badge inside the product card, inset from its edges: the real
unit price, `BEST VALUE` or `+N%` versus the winner, and a note explaining the
numbers — `buy 5 · Clubcard · 50p ea (was 85p) · 40 tablets`. The winner's
badge is solid green, the next few are a lighter green, everything else is a
neutral chip.

Nothing is drawn on the tile itself — no tint, ring, glow or fade. Tesco's
cards are left exactly as Tesco draws them and the badge carries the ranking on
its own. The `tbv-best`, `tbv-good` and `tbv-unknown` classes are still set on
the card, so a userstyle can mark the item too if you want that.

The same controls are in the toolbar popup, and they sync across Tesco tabs.

## How it works

`src/parse.js` is the pricing engine — pure functions, no DOM, fully unit
tested. `src/content.js` reads the page and draws the UI.

Two decisions worth knowing about:

**Tiles are found structurally, not by class name.** A tile is the largest
ancestor of a product link that still refers to exactly one product. Tesco
reships its markup often; class-name selectors would break every few months,
this does not.

**Pack size comes from the product title first.** Tesco's own unit price is
used to back out the pack size when the title has none (loose fruit, for
example). The title is preferred because it describes the pack regardless of
which price Tesco based its unit price on.

Title parsing scores candidates rather than taking the first number, because
product names are full of decoys — `Finish Powerball All In 1 Dishwasher
Tablets Lemon 30 Pack` is 30 tablets, not 1, and `Pampers Size 4 Nappies 52
Nappies` is 52, not 4.

## Tests

```bash
npm install     # jsdom, for the DOM tests only
npm test
```

33 tests: the pricing engine against real Tesco offer strings and product
names, plus end-to-end runs of the actual content script against Tesco-shaped
markup in `demo/`. The offer strings and titles in `test/parse.test.js` are
verbatim from live pages captured in September 2026.

You can also open `demo/dishwasher-tablets.html` or `demo/mini-cans.html`
directly in a browser — they load the real extension code, so you can see the
badges without going near Tesco.

### Seeing it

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

### Checking it against a real page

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
  from a recommendation carousel. Carousels are badged but never ranked.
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

## Limits, honestly

* **Mixed search results can pick an odd basis.** Searching "Appletiser" also
  returns "Appetiser" serving platters, and on that page the platters are the
  main grid while the drinks sit in a carousel — so it compares per item and
  the drinks show no unit price. Force **Per litre** in the panel and it is
  right again. That override exists for exactly this.
* `Any 3 for 2 — Cheapest Product Free` is scored as if you buy three of the
  same item, which is correct for that case but optimistic if you mix products:
  the free one would be the cheapest of the three.
* If something looks wrong, tick **Log details to console** in the popup (or
  run `TBV_DEBUG()` in DevTools). It prints a table of every product: the price
  it read, the offers it found, the pack size it derived and where that came
  from. That table is the fastest way to see which step went wrong.
* Offers Tesco words unusually may be missed. A missed offer makes an item look
  *more* expensive than it is — the parser is built to fail in that direction
  rather than promise a discount that isn't there.
* Sorting fights with Tesco's own re-rendering on heavily dynamic pages. The
  extension reapplies the order, but a flicker on load is normal.
* Per-item comparison relies on the pack size being in the product name. Items
  without one are badged `no unit data` and left out of the ranking rather than
  guessed at.
