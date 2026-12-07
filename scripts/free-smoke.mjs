// Headless test of the free placement and the crop in the built web app: a
// little tree on a stand is loaded onto the head, its stand is cropped away
// along a cut dragged in the view, it gets a puck (the plug), and is then
// moved and turned on its own while the plug stays on the magnet. Run
// `npx vite build` first.
//
//   node scripts/free-smoke.mjs [outdir]

import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'smoke-out';
mkdirSync(out, { recursive: true });
const { manifold, fromManifold } = await import('../src/fit.ts');
const { serializeStl } = await import('../src/stl.ts');
const { Manifold } = await manifold();
// a tree: a stand 26 × 26 × 3 mm, a trunk 6 mm across, a cone 20 mm across and 22 tall
const tree = Manifold.union([
  Manifold.cube([26, 26, 3], true).translate(0, 0, 1.5),
  Manifold.cylinder(6.5, 3, 3, 32, false).translate(0, 0, 2.5),
  Manifold.cylinder(22, 10, 0.5, 48, false).translate(0, 0, 8.5),
]);
const treeStl = serializeStl(fromManifold(tree));

const server = await preview({ preview: { port: 4176, strictPort: true } });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: Number(process.env.SMOKE_DPR ?? 1) });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const status = () => page.locator('#status').textContent();
const waitStatus = (fn, timeout = 120000) => page.waitForFunction(fn, null, { timeout });
const check = (ok, what) => { if (!ok) throw new Error(what); };
const g = (expr) => page.evaluate(expr);
const val = (id) => page.evaluate((i) => document.getElementById(i).value, id);
const fit = async () => {
  await page.click('#fit');
  await waitStatus(() => /^(Fitted|Placed)/.test(document.getElementById('fit-result').textContent) || document.getElementById('status').textContent.startsWith('Fit failed'));
  return page.locator('#fit-result').textContent();
};
const setNum = async (id, v) => { await page.fill(`#${id}-num`, String(v)); await page.dispatchEvent(`#${id}-num`, 'change'); };
/** looks at the head from close by: from its front, its right side, or between */
async function closeUp(from) {
  await page.evaluate((f) => {
    const p = window.__goose.profile.points, h = p.head.center, b = p.beak.center, l = Math.hypot(b[0] - h[0], b[1] - h[1]);
    const fw = [(b[0] - h[0]) / l, (b[1] - h[1]) / l], rt = [fw[1], -fw[0]];
    const d = f === 'front' ? fw : f === 'side' ? rt : [fw[0] * 0.7 + rt[0] * 0.7, fw[1] * 0.7 + rt[1] * 0.7];
    const t = [h[0], h[1], h[2] + 12];
    window.__goose.lookAt(t, [t[0] + d[0] * 110, t[1] + d[1] * 110, t[2] + 35]);
  }, from);
  await page.waitForTimeout(200);
}
/** hovers along a line on screen until a gizmo handle is under the pointer; returns that point */
async function findHandle(from, to, which, want) {
  for (let t = 0.05; t <= 1; t += 0.025) {
    const x = from[0] + (to[0] - from[0]) * t, y = from[1] + (to[1] - from[1]) * t;
    await page.mouse.move(x, y);
    const h = await g(() => window.__goose.handles);
    if (h[which] && (!want || h[which] === want)) return [x, y, h[which]];
  }
  return null;
}

await page.goto(base);
await waitStatus(() => document.getElementById('status').textContent.startsWith('Goose loaded'), 60000);

// 1. the tree on the head: too thin for the magnet, so it gets a puck under its stand
await page.setInputFiles('#accessory-file', { name: 'tree.stl', mimeType: 'application/octet-stream', buffer: Buffer.from(treeStl) });
await waitStatus(() => document.getElementById('status').textContent.includes('Place it'));
await page.selectOption('#point', 'head');
await page.waitForTimeout(300);
console.log('1.', await status(), '|', await page.locator('#puck-info').textContent());
check(await g(() => !document.getElementById('free-move').classList.contains('hidden') && document.getElementById('fixed-move').classList.contains('hidden')), 'the head does not offer the free move');

// 2. crop: tick it, the cut starts a fifth of the way up; set it to 3.5 mm, keeping the part above (the stand goes)
await page.click('#crop-details summary');
await page.check('#crop-on');
await waitStatus(() => window.__goose.crop && window.__goose.crop.shown && document.getElementById('status').textContent.includes('Cropped'));
const first = await g(() => window.__goose.crop);
console.log('2.', 'starts at', first.at, 'of', first.length, 'mm, removed', first.removed.toFixed(0), 'mm³ |', await status());
check(Math.abs(first.at - 6) < 0.6 && first.arrow, 'the crop did not start a fifth of the way up with its arrow');
await setNum('crop-at', 3.5);
await waitStatus(() => window.__goose.crop.at === 3.5);
await page.waitForTimeout(300);
const cropped = await g(() => window.__goose.crop);
const box = await g(() => window.__goose.accessoryBox);
console.log('2b. cut at 3.5 mm: removed', cropped.removed.toFixed(0), 'mm³; the model is now', box.max.map((v, i) => (v - box.min[i]).toFixed(1)).join(' × '), '|', await page.locator('#puck-info').textContent());
check(Math.abs(cropped.removed - 26 * 26 * 3) < 60 && box.max[0] - box.min[0] < 20.5, 'the stand was not cut away');
await closeUp('front');
await page.screenshot({ path: join(out, 'free-1-crop.png') });

// 3. drag the crop's arrow down the screen: the cut moves and, let go, the model is cut there
const arrow = await g(() => window.__goose.cropArrow);
const from = await page.evaluate((a) => window.__goose.toScreen(a.at), arrow);
const to = await page.evaluate((a) => window.__goose.toScreen(a.at.map((v, i) => v + a.normal[i] * 25)), arrow);
const handle = await findHandle(from, to, 'crop', 'Z');
check(handle, 'no handle on the crop arrow');
await page.mouse.down();
await page.mouse.move(handle[0] + (to[0] - from[0]) * 0.25, handle[1] + (to[1] - from[1]) * 0.25, { steps: 6 });
const during = Number(await val('crop-at'));
await page.mouse.up();
await waitStatus(() => window.__goose.crop.at !== 3.5);
const dragged = await g(() => window.__goose.crop);
console.log('3. dragged the', handle[2], 'arrow: cut at', during, '→ cropped at', dragged.at, '| removed', dragged.removed.toFixed(0), 'mm³');
check(dragged.at > 4, 'dragging the arrow did not move the cut up');
await setNum('crop-at', 3.5);
await waitStatus(() => window.__goose.crop.at === 3.5);
await page.click('#crop-details summary'); // closed: the sheet goes
await page.waitForTimeout(100);
check(!(await g(() => window.__goose.crop.shown)), 'the sheet stayed with the crop closed');

// 4. fitted where it starts: one body, the plug under the tree
await closeUp('iso');
const plugStart = await g(() => window.__goose.plugTop);
console.log('4.', await fit());
await page.screenshot({ path: join(out, 'free-2-fitted-start.png') });

// 5. tip it forward 10° and lower it 0.5 mm: the plug stays put, the tree turns about its own middle
const centreBefore = await g(() => window.__goose.freeCentre);
await setNum('turn-x', 10);
await setNum('mv-z', -0.5);
await page.waitForTimeout(100);
const plugNow = await g(() => window.__goose.plugTop);
const centreNow = await g(() => window.__goose.freeCentre);
console.log('5. plug top', plugStart.map((v) => v.toFixed(2)).join(','), '→', plugNow.map((v) => v.toFixed(2)).join(','), '| middle went', (centreNow[2] - centreBefore[2]).toFixed(2), 'mm up');
check(Math.hypot(...plugNow.map((v, i) => v - plugStart[i])) < 1e-6, 'the plug moved with the model');
check(Math.abs(centreNow[2] - centreBefore[2] + 0.5) < 1e-6 && Math.hypot(centreNow[0] - centreBefore[0], centreNow[1] - centreBefore[1]) < 1e-6, 'the turn did not keep the middle where it was');
await closeUp('side');
await page.screenshot({ path: join(out, 'free-3-tipped-side.png') });
const tipped = await fit();
console.log('5b.', tipped);
check(/1 body/.test(tipped) && !/plug/.test(tipped), 'the tipped tree did not stay joined to its plug');
await page.screenshot({ path: join(out, 'free-4-tipped-fitted.png') });

// 6. a click on the model shows arrows; drag the forward (green) one
await closeUp('iso');
await page.click('#fit'); // nothing changed, but a fit hides the preview: move to bring it back
await waitStatus(() => document.getElementById('fit-result').textContent.startsWith('Fitted'));
await setNum('mv-y', 0.5);
const c = await g(() => window.__goose.freeCentre);
const [cx, cy] = await page.evaluate((p) => window.__goose.toScreen(p), c);
const onModel = await page.evaluate((p) => window.__goose.toScreen([p[0], p[1], p[2] + 4]), c);
await page.mouse.click(onModel[0], onModel[1]);
await page.waitForTimeout(100);
const shown = await g(() => window.__goose.handles);
check(shown.mode === 'translate', `a click on the model did not show the arrows (${JSON.stringify(shown)})`);
await page.screenshot({ path: join(out, 'free-5-arrows.png') });
const fwd = await g(() => { const p = window.__goose.profile.points; const h = p.head.center, b = p.beak.center; const l = Math.hypot(b[0] - h[0], b[1] - h[1]); return [(b[0] - h[0]) / l, (b[1] - h[1]) / l, 0]; });
const fwdEnd = await page.evaluate(([p, f]) => window.__goose.toScreen(p.map((v, i) => v + f[i] * 30)), [c, fwd]);
const grab = await findHandle([cx, cy], fwdEnd, 'gizmo', 'Y');
check(grab && grab[2] === 'Y', `no forward arrow under the pointer (${grab && grab[2]})`);
const y0 = Number(await val('mv-y'));
await page.mouse.down();
await page.mouse.move(grab[0] + (fwdEnd[0] - cx) * 0.2, grab[1] + (fwdEnd[1] - cy) * 0.2, { steps: 5 });
await page.mouse.up();
const y1 = Number(await val('mv-y'));
console.log('6. dragged the forward arrow:', y0, '→', y1, 'mm forward');
check(y1 > y0 + 1, 'dragging the forward arrow did not move the model forward');
check(Math.hypot(...(await g(() => window.__goose.plugTop)).map((v, i) => v - plugStart[i])) < 1e-6, 'the plug moved with the arrow');

// 7. Turn: the rings
await page.click('#free-mode button[data-mode="rotate"]');
await page.waitForTimeout(100);
check((await g(() => window.__goose.handles)).mode === 'rotate', 'Turn did not show the rings');
await page.screenshot({ path: join(out, 'free-6-rings.png') });

// 8. too far off the plug: the fit says so
await page.click('#free-mode button[data-mode="translate"]');
await setNum('mv-x', 30);
const apart = await fit();
console.log('8.', apart);
check(/does not reach the plug/.test(apart), 'a model off its plug was not warned about');
// back onto the plug
await page.click('#free-reset');
check((await Promise.all(['mv-x', 'mv-y', 'mv-z', 'turn-z', 'turn-x', 'turn-y'].map(val))).every((v) => v === '0'), 'Back onto the plug did not clear the move');

// 9. the neck band keeps the old spin, tilt and slide
await page.selectOption('#point', 'neck');
await page.waitForTimeout(300);
check(await g(() => document.getElementById('free-move').classList.contains('hidden') && !document.getElementById('fixed-move').classList.contains('hidden')), 'the neck shows the free move');
await page.selectOption('#point', 'head');
await page.waitForTimeout(300);
check(await g(() => !document.getElementById('free-move').classList.contains('hidden')), 'back on the head, the free move is gone');

console.log(errors.length ? `console errors:\n${errors.join('\n')}` : 'ok, no console errors');
await browser.close();
await new Promise((r) => server.httpServer.close(r));
if (errors.length) process.exit(1);
