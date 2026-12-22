# tesco-best-value

Chrome extension (MV3, plain JS, no build step) that shows real unit prices on tesco.com. Store name: "Best Value for Tesco". Public repo.

- `src/parse.js`: pricing engine, no DOM. `src/content.js`: reads the page, draws badges and panel. `src/settings.js`: defaults and validation, shared with the popup. Why things are the way they are: `docs/notes.md`.
- `npm test`, `npm run e2e`, `npm run package`. CI runs all three on PRs.
- Never commit a saved Tesco page: it holds a basket, a name and session tokens. `fixtures/` is gitignored. For test markup use `test/listing.js` and add verbatim titles and offer strings.
- tesco.com blocks datacentre IPs; look at live pages from Igor's browser.
- When unsure about an offer, skip it. A missed offer makes a product look dearer; a misread one promises a price that does not exist.
- Tesco's class names are hashed and change: find things by structure and text.
- Sort with the CSS `order` property, never by moving tiles: Tesco's React loses track of moved elements.
- Product names come from Marketplace sellers. Offers and prices are never read from them.
- Page text goes into the DOM with `textContent` only. No new permissions, hosts or network requests without asking Igor.
- Design: badges and panel stay neutral on Tesco's page, don't bring the design system there. Popup, icon and store images do follow it (`src/tokens.css` is verbatim, don't edit).
- No keyword lists in `store/listing.md`: the Chrome Web Store rejects them as spam.
- UI changes: screenshots in the PR (`npm run shots`), light and dark for the popup, hosted on the orphan `pr-screenshots` branch under `pr-<n>/`.
- Changes go through PRs against `main`.
