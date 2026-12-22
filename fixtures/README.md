# Real Tesco page captures

Drop saved Tesco listing pages in this folder as `*.html`. Anything here is
picked up automatically by `test/fixtures.test.js` and can be inspected with:

```bash
node tools/check-page.js fixtures/your-page.html
```

Tesco's own JavaScript is never executed — the saved DOM is already rendered,
so only the extension's own scripts run against it.

## How to capture a page

Open the Tesco listing page you care about, scroll far enough that the
products you want are loaded, then open DevTools (F12) → Console and run:

```js
const b = new Blob([document.documentElement.outerHTML], { type: 'text/html' });
const a = document.createElement('a');
a.href = URL.createObjectURL(b);
a.download = 'tesco-page.html';
a.click();
```

That downloads the rendered DOM as a single file. Rename it to something
descriptive (`dishwasher-tablets-real.html`) and drop it in here.

`copy(document.documentElement.outerHTML)` also works for smaller pages, but
the download is more reliable once a page has a few hundred tiles.

Browser **Save Page As…** works too, but it writes a folder of assets and can
rewrite markup on the way out — the console snippet is cleaner.

## Which pages are most useful

* A category where Tesco's £/kg is useless — dishwasher tablets, washing pods,
  toilet roll, nappies. This exercises per-item pricing.
* A page with plenty of Clubcard offers, ideally including a multibuy
  (`Any 5 for £2.50`), a `3 for 2` and a plain Clubcard price.
* A mixed search result, e.g. `?query=coffee`, where pack formats vary.

## Privacy

These files are a snapshot of a page as you saw it, so they can contain your
basket contents, your name in the header, delivery slot details and session
tokens in inline JSON. Skim before committing anything, or keep captures out
of git: everything here except this file is gitignored for that reason.
