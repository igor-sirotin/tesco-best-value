# Chrome Web Store listing

Source of truth for the fields the CWS API can't set. Paste into the Developer Dashboard
on first submission and whenever this file changes.
Keep the description free of keyword lists (product or brand names): CWS rejects them as spam ("Yellow Argon").

## Package

- Zip: `npm run package` → `dist/tesco-best-value-<version>.zip` (CI attaches it to each GitHub Release).

## Store listing tab

**Name** (from manifest): Best Value for Tesco

**Summary** (from manifest description, ≤132 chars):
Shows the real price per kg, litre, tablet or sheet on Tesco, with Clubcard and multibuy offers included, and marks the best value.

**Description:**

```
See what products on tesco.com really cost, and which one is the best value.

Tesco's unit price leaves out multibuy offers, and is per kg even for things you buy by the piece. This extension works out the unit price from the offer you would actually take, and puts it on every product in the list.

• Clubcard prices and multibuys are included, and the badge says how many you have to buy
• Compares in the unit that fits the page: weight, volume, tablets, washes or sheets, or the one you pick
• Marks the best value and shows how much more the others cost
• Can sort the page by best value, and put it back
• Leaves the basket, orders and checkout alone
• No analytics, no tracking, no network requests; the only thing it stores is your settings

It reads the offers as Tesco words them and can get one wrong, so check the price in your basket.

An independent project, not affiliated with or endorsed by Tesco.

Open source: https://github.com/igor-sirotin/tesco-best-value
```

**Category:** Shopping
**Language:** English (United Kingdom)
**Icon:** `icons/icon128.png`
**Screenshots (1280×800):** `store/out/screenshot-1.png`, `store/out/screenshot-2.png`
**Small promo tile (440×280):** `store/out/promo-440x280.png`
**Homepage URL:** https://igorsirotin.dev/projects/tesco-best-value/
**Support URL:** https://github.com/igor-sirotin/tesco-best-value/issues

Regenerate images with `npm run shots -- --store` and `npm run store:assets`.

## Privacy tab

**Single purpose:**
Show and compare unit prices of the products listed on tesco.com, with offers included.

**Permission justifications:**
- `storage`: Saves the user's settings: comparison unit, whether offers count, sorting, number of highlighted products, panel state, on/off.
- Host permission (content script on the `https://www.tesco.com/` homepage, `https://www.tesco.com/shop/*` and `https://www.tesco.com/groceries/*`): Reads product names, prices and offers on listing pages and adds the badges and the panel. On the homepage it only waits: a search from there opens the results without loading a new page.

**Remote code:** No, I am not using remote code.

**Data usage:**
- Collected: nothing. Leave every category unticked. The page is read locally; nothing leaves the browser.
- Certify all three: not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used or transferred to determine creditworthiness or for lending.

**Privacy policy URL:** https://igorsirotin.dev/projects/tesco-best-value/privacy/

## Distribution tab

Public. Regions: United Kingdom is enough, the extension only works on tesco.com.
