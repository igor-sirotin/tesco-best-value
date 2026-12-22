/*
 * Opens a saved Tesco page in Chromium with the extension's scripts on it, for
 * shoot.js and bench.js.
 *
 * A saved page holds a basket, a name and session tokens, so nothing in it may
 * run or reach the network: a content security policy stops every script,
 * inline ones included, and all requests but local files are blocked. The
 * extension goes in through the debugger, which the policy does not cover.
 */
const fs = require('node:fs');
const path = require('node:path');

const src = (f) => path.join(__dirname, '..', 'src', f);
const POLICY = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; connect-src \'none\'; frame-src \'none\'; object-src \'none\'">';

async function openSavedPage(page, file) {
  const url = require('node:url').pathToFileURL(path.resolve(file)).href;
  await page.context().route('**/*', (route) => {
    const u = route.request().url();
    if (u === url) {
      // Ahead of the page's own markup; only a doctype may come first.
      const html = fs.readFileSync(path.resolve(file), 'utf8').replace(/^\s*<!doctype[^>]*>/i, '');
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><head>${POLICY}</head>${html}` });
    }
    if (!u.startsWith('file:') || /\.js(\?|$)/i.test(u)) return route.abort();
    return route.continue();
  });
  await page.goto(url, { waitUntil: 'load' });
}

async function addExtension(page) {
  await page.addStyleTag({ content: fs.readFileSync(src('content.css'), 'utf8') });
  for (const f of ['settings.js', 'parse.js', 'content.js']) {
    await page.evaluate(fs.readFileSync(src(f), 'utf8'));
  }
}

module.exports = { openSavedPage, addExtension };
