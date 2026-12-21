/*
 * Sanity checks against real Tesco captures in fixtures/.
 *
 * The folder is empty in a fresh clone (captures are gitignored - they can
 * contain personal data), so these tests skip rather than fail when there is
 * nothing to check. Drop a saved page in and it is covered automatically.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const SRC = ['settings.js', 'parse.js', 'content.js']
  .map((f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'));

// Walk fixtures/ so captures can be kept in subfolders. Browser "Save Page
// As" writes a sibling <name>_files directory of assets - those contain
// fragments, not listing pages, so they are skipped.
function findCaptures(dir, base = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = base ? path.join(base, entry.name) : entry.name;
    if (entry.isDirectory()) {
      return entry.name.endsWith('_files') ? [] : findCaptures(path.join(dir, entry.name), rel);
    }
    return entry.name.endsWith('.html') ? [rel] : [];
  });
}

const files = findCaptures(FIXTURES);

async function analyse(file) {
  const html = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole()
  });
  SRC.forEach((code) => dom.window.eval(code));
  await new Promise((r) => setTimeout(r, 1200));
  return dom;
}

test('real Tesco captures', { skip: files.length ? false : 'no captures in fixtures/' }, async (t) => {
  for (const file of files) {
    await t.test(file, async (st) => {
      const dom = await analyse(file);
      st.after(() => dom.window.close());
      const win = dom.window;
      const products = win.TBV_DEBUG();

      const links = win.document.querySelectorAll('a[href*="/products/"]').length;
      assert.ok(products.length > 0, `${links} product links but no tiles detected`);

      const priced = products.filter((p) => p.basePrice !== null);
      assert.ok(priced.length >= products.length * 0.8,
        `only ${priced.length}/${products.length} tiles yielded a price`);

      const comparable = products.filter((p) => p.unit);
      assert.ok(comparable.length >= products.length * 0.5,
        `only ${comparable.length}/${products.length} tiles are comparable`);

      products.forEach((p) => {
        if (p.basePrice !== null) {
          assert.ok(p.basePrice > 0.01 && p.basePrice < 500,
            `implausible price ${p.basePrice} for "${p.title}"`);
        }
        if (p.effectivePrice !== null && p.basePrice !== null) {
          assert.ok(p.effectivePrice <= p.basePrice + 1e-9,
            `effective price above shelf price for "${p.title}"`);
          assert.ok(p.effectivePrice > 0,
            `non-positive effective price for "${p.title}"`);
        }
        if (p.unit) {
          assert.ok(p.unit.value > 0 && p.unit.value < 1000,
            `implausible unit price ${p.unit.value} for "${p.title}"`);
          assert.ok(p.title.length > 3, 'tile produced no usable title');
        }
      });

      // Every tile must end up with a badge.
      assert.strictEqual(win.document.querySelectorAll('.tbv-badge').length, products.length);
      assert.ok(win.document.querySelector('.tbv-tile.tbv-best'), 'no winner highlighted');
    });
  }
});
