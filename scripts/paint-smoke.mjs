// Headless test of the paint tools in the built web app: a thin plate placed
// as a finished part, painted from above with each brush shape (only the top
// takes paint, never the underside through the plate), the eraser, a
// Shift-click line, the size keys, colour pick, the bucket, and panning with
// the middle button and with Space. Run `npx vite build` first.
//
//   node scripts/paint-smoke.mjs [outdir]

import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'smoke-out';
mkdirSync(out, { recursive: true });
const server = await preview({ preview: { port: 4177, strictPort: true } });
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
const g = (fn, arg) => page.evaluate(fn, arg);
const top = () => g(() => window.__goose.paintAreasFacing(0, 0, 1));
const under = () => g(() => window.__goose.paintAreasFacing(0, 0, -1));
const near = (a, b, tol) => Math.abs((a ?? 0) - (b ?? 0)) <= tol;

await page.goto(base);
await waitStatus(() => document.getElementById('status').textContent.startsWith('Goose loaded'), 60000);

// a 40 × 30 mm plate, 1.2 mm thick, in big triangles: what the brush paints inside them is all split paint
const W = 40, D = 30, H = 1.2;
await page.setInputFiles('#accessory-file', { name: 'plate.stl', mimeType: 'application/octet-stream', buffer: boxStl(W, D, H) });
await waitStatus(() => document.getElementById('status').textContent.includes('Place it'));
await page.click('#points li:has-text("prefitted")');
await waitStatus(() => document.getElementById('fit-result').textContent.startsWith('Placed as it is'));
await page.click('.tabs button[data-tab="paint"]');
const box = await g(() => window.__goose.fittedBox);
const mid = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2]];
// straight down at the plate, close
await g(([m]) => window.__goose.lookAt(m, [m[0], m[1] - 1, m[2] + 90]), [mid]);
await page.waitForTimeout(100);
const at = (dx, dy) => g(([x, y, z]) => window.__goose.worldOnScreen(x, y, z), [mid[0] + dx, mid[1] + dy, mid[2]]);
const dab = async (dx, dy, opts = {}) => {
  const [x, y] = await at(dx, dy);
  await page.mouse.move(x, y);
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up('Shift');
};
const setRadius = (r) => g((r) => { const b = document.getElementById('brush-num'); b.value = String(r); b.dispatchEvent(new Event('change')); }, r);
const shape = (s) => page.click(`#brush-shape button[data-shape="${s}"]`);
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(4)').click(); }); // red, colour 3

// 1. a circle dab of 3 mm: a disc on top, nothing underneath (the old brush painted a 2.7 mm disc there through the plate)
await setRadius(3);
await dab(0, 0);
let t = await top(), u = await under();
console.log('1. circle: top', JSON.stringify(t), 'under', JSON.stringify(u));
check(near(t[3], Math.PI * 9, 2), `the circle dab is not a 3 mm disc on top (${t[3]})`);
check(!u[3], 'paint went through the plate to its underside');
await page.screenshot({ path: join(out, 'paint-1-circle.png') });

// 2. a square of 2 mm beside it, and a sphere of 2.5 mm: still nothing underneath
await shape('square');
await setRadius(2);
await dab(-12, 0);
t = await top();
console.log('2. square: top', JSON.stringify(t));
check(near(t[3], Math.PI * 9 + 16, 2.5), `the square dab is not 4 × 4 mm (${t[3] - Math.PI * 9})`);
await shape('sphere');
await setRadius(2.5);
await dab(12, 0);
t = await top(); u = await under();
console.log('   sphere: top', JSON.stringify(t), 'under', JSON.stringify(u));
check(near(t[3], Math.PI * 9 + 16 + Math.PI * (2.5 ** 2 - 1.2 ** 2 / 4 * 0), 4), `the sphere dab is not about a 2.5 mm disc (${t[3]})`);
check(!u[3], 'the sphere reached the underside away from any edge');

// 3. a small brush: 0.2 mm
await shape('circle');
await setRadius(0.2);
const before = (await top())[3];
await dab(0, 9);
const small = (await top())[3] - before;
console.log('3. 0.2 mm dab:', small.toFixed(3), 'mm²');
check(small > 0.05 && small < 0.25, `a 0.2 mm dab painted ${small} mm²`);

// 4. [ and ] change the size by a fifth
await setRadius(2);
await page.mouse.move(...(await at(0, -9)));
await page.keyboard.press(']');
const bigger = await g(() => window.__goose.brushRadius);
await page.keyboard.press('[');
await page.keyboard.press('[');
const smaller = await g(() => window.__goose.brushRadius);
console.log('4. sizes:', bigger, smaller);
check(near(bigger, 2.5, 0.01) && near(smaller, 1.6, 0.01), 'the size keys do not scale the brush');

// 5. Shift-click: a straight line from the last dab (0, 9) to (0, -9), 1.6 mm wide each side
await setRadius(1);
await dab(-16, -12);
const lineBefore = (await top())[3];
await dab(16, -12, { shift: true });
const line = (await top())[3] - lineBefore;
console.log('5. line:', line.toFixed(1), 'mm²');
check(line > 32 * 2 * 0.85 && line < 32 * 2 + Math.PI + 4, `the Shift-click line painted ${line} mm²`);
await page.screenshot({ path: join(out, 'paint-2-shapes-line.png') });

// 6. the eraser takes paint back to the base
await page.click('#paint-tools button[data-tool="eraser"]');
await setRadius(3);
const preErase = (await top())[3];
await dab(0, 0);
const erased = preErase - (await top())[3];
console.log('6. erased', erased.toFixed(1), 'mm²');
check(near(erased, Math.PI * 9, 2), 'the eraser did not clear the first disc');

// 7. pick: Alt-click on the red line makes red the colour; the Pick tool on the base makes it the base
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(2)').click(); });
await page.click('#paint-tools button[data-tool="brush"]');
const [lx, ly] = await at(0, -12);
await page.keyboard.down('Alt');
await page.mouse.click(lx, ly);
await page.keyboard.up('Alt');
const picked = await g(() => window.__goose.activeColour);
await page.click('#paint-tools button[data-tool="pick"]');
await page.mouse.click(...(await at(-5, 5)));
const pickedBase = await g(() => window.__goose.activeColour);
console.log('7. picked', picked, pickedBase);
check(picked === 3 && pickedBase === 0, 'picking a colour did not take the colour under the cursor');

// 8. the bucket on the top fills the top only (its edges are creases), round the red marks
await page.evaluate(() => { document.querySelector('#palette .swatch:nth-child(3)').click(); });
await page.click('#paint-tools button[data-tool="bucket"]');
await page.mouse.click(...(await at(5, 5)));
t = await top(); u = await under();
console.log('8. bucket: top', JSON.stringify(t), 'under', JSON.stringify(u));
check(near((t[2] ?? 0) + (t[3] ?? 0), W * D, 1), 'the bucket did not fill the top round the red paint');
check(!u[2], 'the bucket went over the edge');
await page.screenshot({ path: join(out, 'paint-3-bucket.png') });

// 9. panning: the middle button, and Space with the left
const cam0 = await g(() => window.__goose.camera);
const [cx, cy] = await at(0, 0);
await page.mouse.move(cx, cy);
await page.mouse.down({ button: 'middle' });
await page.mouse.move(cx + 80, cy + 30, { steps: 6 });
await page.mouse.up({ button: 'middle' });
const cam1 = await g(() => window.__goose.camera);
await page.keyboard.down('Space');
await page.mouse.move(cx, cy);
const paintBefore = JSON.stringify(await top());
await page.mouse.down();
await page.mouse.move(cx - 120, cy, { steps: 6 });
await page.mouse.up();
await page.keyboard.up('Space');
const cam2 = await g(() => window.__goose.camera);
const moved = (a, b) => Math.hypot(a.target[0] - b.target[0], a.target[1] - b.target[1], a.target[2] - b.target[2]);
console.log('9. pan: middle', moved(cam0, cam1).toFixed(2), 'mm, space', moved(cam1, cam2).toFixed(2), 'mm');
check(moved(cam0, cam1) > 1 && moved(cam1, cam2) > 1, 'the view did not pan');
check(JSON.stringify(await top()) === paintBefore, 'panning with Space painted');
await page.screenshot({ path: join(out, 'paint-4-panned.png') });

console.log('status:', await status());
if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
console.log('paint smoke passed');
await browser.close();
server.httpServer.close();

function boxStl(x, y, z) {
  const v = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const buf = Buffer.alloc(84 + f.length * 50);
  buf.writeUInt32LE(f.length, 80);
  f.forEach((t, i) => {
    const o = 84 + i * 50;
    t.forEach((k, j) => v[k].forEach((c, d) => buf.writeFloatLE(c, o + 12 + j * 12 + d * 4)));
  });
  return buf;
}
