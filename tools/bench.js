#!/usr/bin/env node
/*
 * Measure what the extension costs on a saved Tesco page.
 *
 *   node tools/bench.js <page.html> [secondsToWatch]
 *
 * Reports first-scan cost, how many scans happen while the page just sits
 * there, and how much scripting time Chromium attributes to the tab.
 */
const path = require('node:path');
const { chromium } = require('playwright');

const pageArg = process.argv[2];
const watchFor = parseFloat(process.argv[3] || '6') * 1000;
if (!pageArg) { console.error('usage: node tools/bench.js <page.html> [seconds]'); process.exit(2); }

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 1200 } });
  await page.route('**/*', (r) => {
    const u = r.request().url();
    if (/\.js(\?|$)/i.test(u)) return r.abort();
    if (!u.startsWith('file:')) return r.abort();
    return r.continue();
  });
  await page.goto('file://' + path.resolve(pageArg), { waitUntil: 'load' });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

  const t0 = Date.now();
  await page.addStyleTag({ path: path.join(__dirname, '..', 'src', 'content.css') });
  await page.addScriptTag({ path: path.join(__dirname, '..', 'src', 'settings.js') });
  await page.addScriptTag({ path: path.join(__dirname, '..', 'src', 'parse.js') });
  await page.addScriptTag({ path: path.join(__dirname, '..', 'src', 'content.js') });

  await page.waitForFunction(() => globalThis.TBV_STATS && globalThis.TBV_STATS.scans > 0, null, { timeout: 20000 });
  const firstScanAt = Date.now() - t0;
  const afterFirst = await page.evaluate(() => ({ ...globalThis.TBV_STATS }));

  // Now leave the page completely alone and see whether it settles.
  await page.waitForTimeout(watchFor);
  const settled = await page.evaluate(() => ({ ...globalThis.TBV_STATS }));
  const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

  const idleScans = settled.scans - afterFirst.scans;
  console.log('\n%s', path.basename(pageArg));
  console.log('  tiles                    %d', settled.tiles);
  console.log('  first scan ready after   %d ms', firstScanAt);
  console.log('  first scan cost          %s ms', afterFirst.lastMs.toFixed(1));
  console.log('  slowest scan             %s ms', settled.maxMs.toFixed(1));
  console.log('  scans total              %d  (%d while idle over %ss)', settled.scans, idleScans, watchFor / 1000);
  console.log('  grid reorders            %d', settled.sorts);
  console.log('  mutation records seen    %d', settled.mutations);
  console.log('  time in scan()           %s ms', settled.totalMs.toFixed(1));
  console.log('  chromium script time     %s ms', ((after.ScriptDuration - before.ScriptDuration) * 1000).toFixed(1));
  console.log('  chromium layout time     %s ms', ((after.LayoutDuration - before.LayoutDuration) * 1000).toFixed(1));
  console.log('  chromium recalc style    %s ms', ((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000).toFixed(1));
  console.log('  VERDICT idle scanning    %s', idleScans > 2 ? 'RUNAWAY - rescanning with no page change' : 'settled');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
