# Best Value for Tesco

A Chrome extension that shows what each product on [Tesco](https://www.tesco.com/shop/en-GB) really
costs per kg, litre, tablet or sheet, and marks the best value on the page.

Tesco prints a unit price, but in small type, before Clubcard and multibuy offers, and per kg for
things nobody buys by weight, such as dishwasher tablets. This extension works it out from the offer
you would actually take.

Not affiliated with, endorsed by or connected to Tesco. Tesco and Clubcard are trade marks of their owner.

![A listing with a badge on every product and the panel in the corner](docs/listing.png)

- **Offers included.** Clubcard prices, `Any 5 for £2.50`, `2 for £19 or 3 for £28`, `Any 3 for 2`,
  `Buy 6 or more Save 25%`. The cheapest one counts, and the badge says how many you have to buy.
- **Units that make sense.** Per tablet for dishwasher tablets, per wash for detergent, per 100 sheets
  for toilet and kitchen roll. Picked per page, or force per kg, litre or item.
- **Sorts the page** by best value if you want, and puts Tesco's order back when you don't.
- **Stays out of the basket**, orders, checkout and sign-in.
- No data collected, no network requests. The only permission is `storage`, for your settings.

## Install

From the Chrome Web Store (link on [igorsirotin.dev/projects/tesco-best-value](https://igorsirotin.dev/projects/tesco-best-value/)
once it is published), or unpacked: `chrome://extensions` → enable *Developer mode* → *Load unpacked* → pick this directory.

## Using it

A panel sits at the bottom right of every listing page; the toolbar popup has the same settings.

| Control | What it does |
| --- | --- |
| **Compare by** | `Auto` picks the unit that fits the page. |
| **Use Clubcard & multibuy prices** | On by default. Off compares shelf prices only. |
| **Sort page by best value** | Cheapest per unit first. |
| **Highlight top** | How many badges are green. |

A badge shows the unit price, `BEST VALUE` or how much worse than the winner it is, and how it got there:
`buy 4 · Clubcard · £12.75 ea (was £17.00) · 85 tablets`. Products measured in another unit, and those in
carousels outside the results, get a badge but no rank.

## Limits

- `Any 3 for 2 - Cheapest Product Free` is scored as three of the same product. Mix products and you save less.
- `Buy 6 or more Save 25%` is taken off the shelf price only, even where Tesco also takes it off a Clubcard price.
- Meal deals are ignored: the price covers more than the product.
- Mixed search results can get an odd unit. Pick one under *Compare by*.
- An offer worded in a way the parser does not know is skipped, so a product can look dearer than it is, not cheaper.

If a number looks wrong, turn on *Log details to the console* in the popup: it prints what was read for
every product. Please include that row in an [issue](https://github.com/igor-sirotin/tesco-best-value/issues).

## Development

```sh
npm ci
npm test              # pricing engine and content script (jsdom)
npm run e2e           # the real extension in Chromium against a copy of Tesco's markup (no network)
npm run check -- fixtures/page.html   # what the extension reads on a page you saved, see fixtures/README.md
npm run shots -- <dir>      # popup (light and dark) and listing screenshots; --store writes docs/*.png
npm run store:assets  # icons from store/icon.svg, promo tile and store screenshots
npm run package       # dist/tesco-best-value-<version>.zip
```

`src/parse.js` is the pricing engine, without DOM access. `src/content.js` reads the page and draws the
badges and the panel. [docs/notes.md](docs/notes.md) has the reasoning behind both, and what real pages broke.

The badges and the panel are styled to sit quietly on Tesco's page. The popup, the icon and the store
images follow the Igor Sirotin Design System: `src/tokens.css` is copied verbatim from it, and the fonts in
`src/fonts/` are bundled.

## Releasing

1. Bump `version` in `manifest.json`, `package.json` and `package-lock.json`, and add a CHANGELOG entry.
2. Merge, then publish a GitHub Release `vX.Y.Z`.
3. `.github/workflows/release.yml` tests, attaches the zip, waits for approval in the `chrome-web-store`
   environment, then submits to the Chrome Web Store (keyless auth).

The first upload is manual. Listing text and privacy answers: [store/listing.md](store/listing.md).
Privacy policy: [igorsirotin.dev/projects/tesco-best-value/privacy](https://igorsirotin.dev/projects/tesco-best-value/privacy/).

## License

MIT. The fonts are under the SIL Open Font License 1.1, see [`src/fonts`](src/fonts).
