// Headless test of prefitted accessories and build history in the built web
// app: load a finished model, put it in the Prefitted position (it stands solid
// beside the goose without a Fit), paint it, turn it (the paint stays), save it
// to the library, recolour and save over it (the first save goes into its
// history), save a variant, open the earlier version again and check its paint
// came back. Run `npx vite build` first.
//
//   node scripts/prefitted-smoke.mjs [model.3mf|model.stl] [outdir]

import { chromium } from 'playwright';
import { preview } from 'vite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const modelPath = process.argv[2];
const out = process.argv[3] ?? 'smoke-out';
mkdirSync(out, { recursive: true });
const server = await preview({ preview: { port: 4175, strictPort: true } });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const status = () => page.locator('#status').textContent();
const waitStatus = (fn, timeout = 120000) => page.waitForFunction(fn, null, { timeout });
const check = (ok, what) => { if (!ok) throw new Error(what); };
const areas = () => page.evaluate(() => window.__goose.paintAreas);
const near = (a, b, tol = 1) => Math.abs((a ?? 0) - (b ?? 0)) < tol;

await page.goto(base);
await waitStatus(() => document.getElementById('status').textContent.startsWith('Goose loaded'), 60000);

// 1. a finished model, put in the Prefitted position: solid beside the goose, no Fit pressed
const file = modelPath && existsSync(modelPath)
  ? { name: basename(modelPath), mimeType: 'application/octet-stream', buffer: readFileSync(modelPath) }
  : { name: 'finished.stl', mimeType: 'application/octet-stream', buffer: boxStl(30, 20, 12) };
await page.setInputFiles('#accessory-file', file);
await waitStatus(() => document.getElementById('status').textContent.includes('Place it'));
check(await page.$('#points li:has-text("prefitted")'), 'Prefitted is not listed under Positions');
await page.click('#points li:has-text("prefitted")');
await waitStatus(() => document.getElementById('fit-result').textContent.startsWith('Placed as it is'));
const placed = await page.evaluate(() => ({ box: window.__goose.fittedBox, goose: window.__goose.characterBox, fitHidden: document.getElementById('fit').classList.contains('hidden'), pocketHidden: document.getElementById('pocket-details').classList.contains('hidden'), mountHidden: document.getElementById('mount-details').classList.contains('hidden'), paintOpen: !document.getElementById('paint-tab-button').disabled, exportOpen: !document.getElementById('export-3mf').disabled }));
console.log('1.', await status(), JSON.stringify(placed));
check(placed.box && placed.box.min[0] > placed.goose.max[0], 'the part is not beside the goose');
check(Math.abs(placed.box.min[2] - placed.goose.min[2]) < 0.01, 'the part does not stand on the plate');
check(placed.fitHidden && placed.pocketHidden && placed.mountHidden, 'fitting controls still show for a prefitted part');
check(placed.paintOpen && placed.exportOpen, 'paint or export is not ready without a fit');
await page.screenshot({ path: join(out, 'prefitted-beside.png') });

// 2. paint it red, then turn it: the paint stays, face for face
await page.click('.tabs button[data-tab="paint"]');
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(4)').click(); });
await page.click('#fill-all');
const red = await areas();
await page.click('.tabs button[data-tab="accessory"]');
await page.fill('#spin-num', '45');
await page.dispatchEvent('#spin-num', 'change');
await waitStatus(() => document.getElementById('status').textContent.includes('The paint moved with it'));
const turned = await areas();
console.log('2. red', JSON.stringify(red), 'after the turn', JSON.stringify(turned));
check(red[3] > 100 && near(turned[3], red[3]), 'the paint did not stay through a turn');
await page.click('.tabs button[data-tab="paint"]');
await page.screenshot({ path: join(out, 'prefitted-painted.png') });

// 3. save it, recolour it orange and save over it, then save a black variant as new
const save = async (name, asNew = false) => {
  await page.click('#save-library');
  await page.waitForSelector('#save-name');
  if (name) await page.fill('#save-name', name);
  await page.click(asNew ? '#save-as-new' : '#save-confirm');
  await page.waitForFunction((n) => document.getElementById('status').textContent.startsWith(`Saved ${n}`), name, { timeout: 120000 });
};
await save('Finished hat');
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(3)').click(); });
await page.click('#fill-all');
const orange = await areas();
await page.click('#save-library');
await page.waitForSelector('#save-as-new');
await page.click('#save-confirm');
await waitStatus(() => document.getElementById('status').textContent.includes('previous save is kept in its history (1 version)'));
console.log('3.', await status());
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(2)').click(); });
await page.click('#fill-all');
await page.click('#save-library');
await page.waitForSelector('#save-as-new');
await page.fill('#save-name', 'Finished hat black');
await page.click('#save-as-new');
await waitStatus(() => document.getElementById('status').textContent.startsWith('Saved Finished hat black'));

// 4. the library: the hat has its present version and one earlier; the variant names its original
await page.click('.tabs button[data-tab="library"]');
await page.waitForFunction(() => document.querySelectorAll('.lib-card').length === 2);
await page.click('.lib-card:has-text("Finished hat black")');
const variant = await page.textContent('.lib-origin');
console.log('4. variant:', variant);
check(variant.includes('A variant of Finished hat'), 'the variant does not name its original');
await page.click('.lib-origin button');
await page.waitForSelector('#lib-history .lib-version-open');
const versions = await page.$$eval('#lib-history .lib-version', (els) => els.map((e) => e.textContent));
const kind = await page.textContent('.lib-info');
console.log('   history:', JSON.stringify(versions), kind.includes('prefitted, beside the goose') ? '(prefitted)' : kind);
check(versions.length === 2 && versions[0].includes('present version'), 'the history does not list the earlier save');
check(kind.includes('prefitted, beside the goose'), 'the library does not say it is prefitted');
await page.screenshot({ path: join(out, 'prefitted-history.png') });

// 5. open the earlier (red) version: the red paint comes back; reopen the present one: orange
await page.click('#lib-version-latest');
await waitStatus(() => document.getElementById('status').textContent.startsWith('Opened Finished hat as it was saved'), 180000);
const back = await page.evaluate(() => ({ areas: window.__goose.paintAreas, point: document.getElementById('point').value, spin: document.getElementById('spin').value, box: window.__goose.fittedBox, goose: window.__goose.characterBox }));
console.log('5.', await status(), JSON.stringify(back.areas));
check(back.point === 'prefitted' && back.spin === '45', 'the earlier version did not come back prefitted and turned');
check(near(back.areas[3], red[3]), 'the earlier version did not bring its red paint back');
check(back.box.min[0] > back.goose.max[0], 'the reopened part is not beside the goose');
await page.click('.tabs button[data-tab="library"]');
await page.click('.lib-card:has-text("Finished hat"):not(:has-text("black"))');
await page.click('#lib-open');
await waitStatus(() => document.getElementById('status').textContent.startsWith('Opened Finished hat.'), 180000);
const present = await areas();
console.log('   present:', JSON.stringify(present));
check(near(present[2], orange[2]) && !present[3], 'the present version is not the orange one');

// 6. a model fitted on the head, painted and saved; Refit from the Library puts it back on the original model,
// unfitted, with its settings; a new size and sink, then Fit: the paint follows; saving keeps the first fit in its history
await page.click('.tabs button[data-tab="accessory"]');
await page.click('#clear-model');
await page.setInputFiles('#accessory-file', { name: 'block.stl', mimeType: 'application/octet-stream', buffer: boxStl(16, 12, 10) });
await waitStatus(() => document.getElementById('status').textContent.includes('Place it'));
await page.selectOption('#point', 'head');
await waitStatus(() => document.getElementById('status').textContent.includes('Place it'));
await page.fill('#sink-num', '1.5');
await page.dispatchEvent('#sink-num', 'change');
await page.click('#fit');
await waitStatus(() => document.getElementById('fit-result').textContent.startsWith('Fitted'));
await page.click('.tabs button[data-tab="paint"]');
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(4)').click(); });
await page.click('#fill-all');
const headRed = await areas();
await save('Head block');
await page.click('.tabs button[data-tab="library"]');
await page.click('.lib-card:has-text("Head block")');
await page.click('#lib-refit');
await waitStatus(() => document.getElementById('status').textContent.startsWith('Head block is ready to refit'), 180000);
const refit = await page.evaluate(() => ({ tab: document.querySelector('.tabs button.active').dataset.tab, point: document.getElementById('point').value, sink: document.getElementById('sink').value, fitted: !!window.__goose.paintAreas, fit: document.getElementById('fit-result').textContent }));
console.log('6.', JSON.stringify(refit));
check(refit.tab === 'accessory' && refit.point === 'head' && refit.sink === '1.5' && !refit.fitted, 'Refit did not open the original, unfitted, with its settings');
await page.fill('#prep-scale', '1.25');
await page.dispatchEvent('#prep-scale', 'change');
await waitStatus(() => document.getElementById('status').textContent.includes('Place it'));
await page.fill('#sink-num', '3');
await page.dispatchEvent('#sink-num', 'change');
await page.click('#fit');
await waitStatus(() => document.getElementById('fit-result').textContent.startsWith('Fitted'));
const refitted = await areas();
console.log('   refitted:', await status(), JSON.stringify(headRed), '→', JSON.stringify(refitted));
check((await status()).includes('followed the model'), 'the paint was not carried through the new prepare settings');
const total = (a) => Object.values(a).reduce((x, y) => x + y, 0);
check(refitted[3] > 0.9 * total(refitted), 'the refitted part is not still red');
await page.screenshot({ path: join(out, 'refit-head.png') });
await page.click('#save-library');
await page.waitForSelector('#save-as-new');
await page.click('#save-confirm');
await waitStatus(() => document.getElementById('status').textContent.includes('previous save is kept in its history (1 version)'));
await page.click('.tabs button[data-tab="library"]');
await page.click('.lib-card:has-text("Head block")');
await page.waitForSelector('.lib-version-refit');
await page.screenshot({ path: join(out, 'refit-library.png') });

if (errors.length) { console.log('console errors:', errors.join('\n')); throw new Error('console errors'); }
console.log('prefitted smoke passed');
await browser.close();
await server.close();

function boxStl(x, y, z) {
  const v = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const buf = Buffer.alloc(84 + f.length * 50);
  buf.writeUInt32LE(f.length, 80);
  let o = 84;
  for (const t of f) {
    o += 12;
    for (const i of t) { buf.writeFloatLE(v[i][0], o); buf.writeFloatLE(v[i][1], o + 4); buf.writeFloatLE(v[i][2], o + 8); o += 12; }
    o += 2;
  }
  return buf;
}
