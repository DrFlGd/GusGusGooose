// Headless check of the importer for items made for another goose design:
// reads a 3MF, uses one object as a given kind, and saves a screenshot.
// Run `npx vite build` first.
//
//   node scripts/other-goose-smoke.mjs <file.3mf> <object id> <kind> [out.png]
//
// kind: press-on | hat | slip-over | clip-on. For a hat it also fits it.

import { chromium } from 'playwright';
import { preview } from 'vite';

const [file, object, kind, out = 'smoke-out/other-goose.png'] = process.argv.slice(2);
if (!file || !object || !kind) { console.error('usage: other-goose-smoke.mjs <file.3mf> <object id> <kind> [out.png]'); process.exit(2); }
const server = await preview({ preview: { port: 4174, strictPort: true } });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: Number(process.env.DPR ?? 1) });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const status = () => page.locator('#status').textContent();
try {
  await page.goto(base);
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Goose loaded'), null, { timeout: 60000 });
  await page.setInputFiles('#og-file', file);
  await page.waitForFunction(() => / read\. /.test(document.getElementById('status').textContent) || /: /.test(document.getElementById('og-info').textContent) && document.getElementById('status').textContent.includes('3mf:'), null, { timeout: 600000 });
  console.log('read:', await page.locator('#og-info').textContent());
  const guesses = await page.evaluate(() => [...document.querySelectorAll('.og-row')].map((r) => `${r.dataset.id} ${r.querySelector('.og-name').textContent} → ${r.querySelector('select').value}`));
  console.log(guesses.join('\n'));
  await page.selectOption(`#og-type-${object}`, kind);
  const t0 = Date.now();
  await page.locator(`.og-row[data-id="${object}"] button`).click();
  const done = kind === 'hat' ? /Place it, then Fit|Prepare failed|: / : /ready\. Export|Failed/;
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('status').textContent) && !/^Loading|^Fitting|^Wrapping/.test(document.getElementById('status').textContent), done.source, { timeout: 900000 });
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s:`, await status());
  if (kind === 'hat') {
    await page.click('#fit');
    await page.waitForFunction(() => /Fit done|Fit failed/.test(document.getElementById('status').textContent), null, { timeout: 600000 });
    console.log('fit:', await status());
  } else {
    console.log('result:', await page.locator('#cloth-result').textContent());
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: out });
  // the same from the front
  await page.locator('button', { hasText: /^Front$/ }).first().click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: out.replace(/\.png$/, '-front.png') });
  console.log('turn', await page.evaluate(() => document.getElementById('wrap-turn').value));
  if (errors.length) { console.log('page errors:', errors.join('\n')); process.exitCode = 1; }
} finally {
  await browser.close();
  server.httpServer.close();
}
