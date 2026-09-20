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
| **Highlight top** | How many tiles get the green outline. |

Each tile gets a badge: the real unit price, `BEST VALUE` or `+N%` versus the
winner, and a note explaining the numbers — `buy 5 · Clubcard · 50p ea (was
85p) · 40 tablets`.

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

20 tests: the pricing engine against real offer strings and product names, plus
end-to-end runs of the actual content script against Tesco-shaped markup in
`demo/`.

You can also open `demo/dishwasher-tablets.html` or `demo/mini-cans.html`
directly in a browser — they load the real extension code, so you can see the
badges without going near Tesco.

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

Captures in `fixtures/` are also picked up automatically by
`test/fixtures.test.js`, which asserts that tiles are detected, prices are
plausible, no "discount" is ever worse than the shelf price, and every tile
gets a badge. They are gitignored, because a saved page can contain your
basket, your name and session tokens.

## Limits, honestly

* It has been tested against the mock pages in `demo/`, which reproduce Tesco's
  tile structure, but **not against a live tesco.com session** — Tesco's Akamai
  edge returns 403 to datacentre IPs, so the build environment could not reach
  a real page. Capture one and run `npm run check` on it (see above); that is
  the five minutes worth spending.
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
