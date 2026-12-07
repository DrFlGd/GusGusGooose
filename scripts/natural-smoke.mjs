// Headless test of the natural clothing fit in the built web app: a two-colour
// garment (a tube with sleeves) is loaded on the Clothing tab, fitted with the
// back open, with the back covered and split in two (the cut placed, cut again, laid
// flat with a magnet moved by hand, and exported as two halves), then wrapped the old way;
// it is saved to the library and opened again after a reload, and a build
// saved before the natural fit existed opens with the wrap. Run
// `npx vite build` first.
//
//   node scripts/natural-smoke.mjs [outdir] [garment.3mf|.stl]

import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const out = process.argv[2] ?? 'smoke-out';
const given = process.argv[3];
mkdirSync(out, { recursive: true });
const server = await preview({ preview: { port: 4175, strictPort: true } });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
// The Clothing tab shows its settings a group at a time, so each control is reached through its group's tab, as by hand.
const GROUPS = [
  [/^#nat-(back|push|size|bottom|top|draw)|^#cloth-(fit|form-fit|thick|clear|hem|neck)\b/, 'fit'],
  [/^#cloth-(collar|gap|spread|neckline|front|lean)/, 'neck'],
  [/^#nat-(grab|apply|plain)|^\.handle-row|^#wrap-(turn|dx|dy|band|crop)/, 'adjust'],
  [/^#cloth-(split|recut)/, 'split'],
];
for (const method of ['click', 'fill', 'check', 'uncheck', 'selectOption', 'dispatchEvent']) {
  const plain = page[method].bind(page);
  page[method] = async (selector, ...rest) => {
    const group = GROUPS.find(([re]) => re.test(selector))?.[1];
    if (group && !(await page.locator(`#cloth-groups [data-group="${group}"]`).evaluate((b) => b.classList.contains('active')))) await page.locator(`#cloth-groups [data-group="${group}"]`).click();
    return plain(selector, ...rest);
  };
}
const status = () => page.locator('#status').textContent();
const result = () => page.locator('#cloth-result').textContent();
const check = (ok, what) => { if (!ok) throw new Error(what); };
const loaded = () => page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Goose loaded'), null, { timeout: 60000 });
/** Waits for the build opened from the library. */
const opened = async () => {
  await page.waitForFunction(() => /^(Opened|Could not open) Natural tube/.test(document.getElementById('status').textContent), null, { timeout: 300000 });
  check((await status()).startsWith('Opened'), await status());
};
/** Presses Fit and waits for a new result. */
const fit = async () => {
  await page.evaluate(() => { document.getElementById('cloth-result').textContent = ''; });
  await page.click('#wrap-garment');
  await page.waitForFunction(() => document.getElementById('cloth-result').textContent.startsWith('Done') || document.getElementById('status').textContent.startsWith('Failed'), null, { timeout: 300000 });
  check(!(await status()).startsWith('Failed'), await status());
  return result();
};

// the garment: the file given, or a tube 60 mm tall with 4 mm walls, a sleeve each side, in two colours
let file;
if (given) file = { name: basename(given), mimeType: 'application/octet-stream', buffer: readFileSync(given) };
else {
  const { write3mfParts } = await import('../src/threemf-write.ts');
  const { fromManifold, manifold } = await import('../src/fit.ts');
  const { Manifold } = await manifold();
  const hole = Manifold.cylinder(64, 24, 24, 96, false).translate(0, 0, -2);
  const wall = Manifold.cylinder(60, 28, 28, 96, false).subtract(hole);
  const sleeves = Manifold.union([1, -1].map((s) => Manifold.sphere(9, 32).scale([1, 1, 1.6]).translate(s * 31, 0, 36))).subtract(hole).subtract(wall);
  const bytes = write3mfParts([{ name: 'body', mesh: fromManifold(wall), material: 0 }, { name: 'sleeves', mesh: fromManifold(sleeves), material: 1 }], [{ name: 'Green', color: '#3f8f4f' }, { name: 'White', color: '#f2f2f2' }], 'tube');
  file = { name: 'tube.3mf', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) };
}

await page.goto(base);
await loaded();
await page.click('.tabs button[data-tab="clothing"]');
await page.setInputFiles('#cloth-file', file);
await page.waitForFunction(() => document.getElementById('cloth-model').textContent.includes('ready to fit'), null, { timeout: 120000 });
// 1. the natural fit is the default, its fields show and the wrap's own are hidden; the model stands as a ghost
const panel = await page.evaluate(() => ({
  fit: document.getElementById('cloth-fit').value, natural: !document.getElementById('fit-natural').classList.contains('hidden'), wrap: !document.getElementById('fit-wrap').classList.contains('hidden'),
  push: !document.getElementById('nat-push-row').classList.contains('hidden'), button: document.getElementById('wrap-garment').textContent,
  back: document.getElementById('nat-back').value,
}));
console.log('1.', JSON.stringify(panel));
check(panel.fit === 'natural' && panel.natural && !panel.wrap && panel.button === 'Fit loaded model', 'the natural fit is not the default for a loaded model');
// the back is covered (over the tail) unless asked otherwise, so the push limit for an open back is not shown
check(panel.back === 'cover' && !panel.push, `the back does not default to covered: ${panel.back}`);
await page.waitForTimeout(600);
await page.screenshot({ path: join(out, 'natural-1-placed.png') });
// it is a garment: no accessory prompt, no puck under it, and no list of magnet positions beside it
const asGarment = await page.evaluate(() => ({ status: document.getElementById('status').textContent, points: !document.getElementById('points-section').classList.contains('hidden') }));
console.log('1b.', JSON.stringify(asGarment));
check(asGarment.status.includes('loaded as a garment') && !/[Pp]uck|Place it, then Fit/.test(asGarment.status), `the status is the accessory's: ${asGarment.status}`);
check(!asGarment.points, 'the magnet positions still show on the Clothing tab');

// 1c. the height range: two rings on the goose, shaped to it, at the bottom and top; a slider, a typed value or a drag of a ring's knob moves them
const rings = () => page.evaluate(() => window.__goose.rings);
let r = await rings();
console.log('1c.', JSON.stringify(r));
check(r.visible && r.lo === 40 && r.hi === 124 && r.loKnob && r.hiKnob && !r.hiDim, `the height range's rings do not show: ${JSON.stringify(r)}`);
check(r.loSize[0] > 30 && r.loSize[0] < 110 && r.hiSize[0] < r.loSize[0], `the rings are not shaped to the goose: ${JSON.stringify(r)}`);
await page.fill('#nat-bottom', '50');
await page.dispatchEvent('#nat-bottom', 'input');
r = await rings();
check(r.lo === 50 && (await page.inputValue('#nat-bottom-range')) === '50', `typing the bottom did not move its ring and slider: ${JSON.stringify(r)}`);
await page.locator('#nat-top-range').evaluate((el) => { el.value = '118'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
r = await rings();
check(r.hi === 118 && (await page.inputValue('#nat-top')) === '118', `the top slider did not move its box and ring: ${JSON.stringify(r)}`);
await page.waitForTimeout(200);
const loKnob = (await rings()).loKnob;
await page.mouse.move(loKnob[0], loKnob[1]);
await page.mouse.down();
await page.mouse.move(loKnob[0], loKnob[1] - 15, { steps: 3 });
await page.mouse.move(loKnob[0], loKnob[1] - 30, { steps: 3 });
await page.mouse.up();
const draggedTo = Number(await page.inputValue('#nat-bottom'));
console.log('    the lower ring dragged 30 px up: bottom', draggedTo, 'mm');
check(draggedTo > 50 && (await rings()).lo === draggedTo, `dragging the lower ring's knob did not raise the bottom: ${draggedTo}`);
// a typed size sets the top: the top ring dims and shows where the top edge lands
await page.fill('#nat-size', '0.8');
await page.dispatchEvent('#nat-size', 'input');
r = await rings();
check(r.hiDim && !r.hiKnob && r.hi !== 118 && (await page.locator('#nat-top-note').textContent()).includes('top edge'), `a typed size did not dim the top ring: ${JSON.stringify(r)}`);
await page.fill('#nat-size', '');
await page.dispatchEvent('#nat-size', 'input');
for (const [id, v] of [['#nat-bottom', '40'], ['#nat-top', '124']]) { await page.fill(id, v); await page.dispatchEvent(id, 'input'); await page.dispatchEvent(id, 'change'); }
check(!(await rings()).hiDim && (await rings()).lo === 40, 'the rings did not come back with the size on auto');

// 2. back open: the wall is opened where the goose comes through
await page.selectOption('#nat-back', 'open');
check(await page.evaluate(() => !document.getElementById('nat-push-row').classList.contains('hidden')), 'the push limit does not show with the back open');
const open = await fit();
console.log('2.', open);
check(open.includes('opened'), 'the back was not opened');
const colours = await page.evaluate(() => document.getElementById('export-info').textContent);
if (!given) check(/2 colours/.test(colours), `the model's two colours did not come through: ${colours}`);
await page.screenshot({ path: join(out, 'natural-2-back-open.png') });
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#export-fitted')]);
check(dl.suggestedFilename().endsWith('.fitted.stl'), `exported as ${dl.suggestedFilename()}`);

// 3. back covered: nothing is opened, and the push limit goes away
await page.selectOption('#nat-back', 'cover');
check(await page.evaluate(() => document.getElementById('nat-push-row').classList.contains('hidden')), 'the push limit still shows with the back covered');
const covered = await fit();
console.log('3.', covered);
check(!covered.includes('opened'), 'the covered back was opened');
await page.screenshot({ path: join(out, 'natural-3-back-covered.png') });
// 3a. where it touches: the map colours the garment, then the body under it, and goes when the tab is left
await page.check('#cloth-contact-on');
await page.waitForFunction(() => window.__goose.contact.shown, null, { timeout: 120000 });
const touch = await page.evaluate(() => window.__goose.contact);
console.log('3a.', JSON.stringify(touch));
check(touch.garmentMap && touch.garmentClose > 0 && touch.bodyClose > 0 && /cm²/.test(touch.summary), `the contact map shows nothing: ${JSON.stringify(touch)}`);
check(!(await rings()).visible, 'the rings stay over the contact map');
check((await page.locator('#cloth-contact-summary').textContent()) === touch.summary, 'the contact summary is not shown');
await page.click('#cloth-contact-view [data-v="body"]');
check((await page.evaluate(() => window.__goose.contact)).bodyMap, 'the body is not coloured');
await page.screenshot({ path: join(out, 'natural-3a-contact-body.png') });
await page.click('.tabs button[data-tab="paint"]');
check(!(await page.evaluate(() => window.__goose.contact)).shown, 'the contact map stays on the Paint tab');
await page.click('.tabs button[data-tab="clothing"]');
check((await page.evaluate(() => window.__goose.contact)).shown, 'the contact map did not come back on the Clothing tab');
await page.click('#cloth-contact-view [data-v="garment"]');
await page.uncheck('#cloth-contact-on');
check(!(await page.evaluate(() => window.__goose.contact)).shown && (await rings()).visible, 'the contact map did not go');

// 3b. a handle: grabbed on the covered garment, its row or its dot sets where that part goes, and nothing is fitted until Apply
const resultHas = async (text) => {
  try { await page.waitForFunction((t) => document.getElementById('cloth-result').textContent.includes(t) && !document.getElementById('wrap-garment').disabled, text, { timeout: 120000 }); }
  catch (e) { console.log(`waited for "${text}" | status: ${await page.locator('#status').textContent()} | result: ${await page.locator('#cloth-result').textContent()} | handles: ${await page.inputValue('#nat-handles')} | errors: ${errors.join(' ; ')}`); throw e; }
};
await page.click('#view-side');
await page.waitForTimeout(600);
await page.click('#nat-grab');
check(await page.evaluate(() => document.getElementById('nat-grab').textContent.startsWith('Click the garment')), 'Grab a part did not wait for a click');
const stage = await page.locator('#view').boundingBox();
const cx = stage.x + stage.width / 2, cy = stage.y + stage.height * 0.55;
await page.mouse.click(cx, cy);
await page.waitForSelector('.handle-row');
const placed = await page.evaluate(() => JSON.parse(document.getElementById('nat-handles').value));
console.log('3b.', JSON.stringify(placed), '|', (await status()).slice(0, 60));
check(placed.length === 1 && !placed[0].keep && placed[0].r > 5, 'the handle was not placed on the garment');
const applyOff = () => page.evaluate(() => document.getElementById('nat-apply').disabled);
const pendingNote = () => page.evaluate(() => document.querySelector('.handle-row [data-k="pending"]').textContent);
check(await applyOff(), 'Apply is live with nothing to apply');
await page.fill('.handle-row [data-k="up"]', '8');
await page.dispatchEvent('.handle-row [data-k="up"]', 'change');
// the move waits: the row says so, Apply is live, and the garment shown is not fitted again
await page.waitForTimeout(1500);
const waiting = { note: await pendingNote(), off: await applyOff(), result: await page.locator('#cloth-result').textContent(), busy: await page.evaluate(() => document.getElementById('wrap-garment').disabled) };
console.log('3b.', JSON.stringify({ note: waiting.note, applyOff: waiting.off }));
check(waiting.note.includes('8 mm up') && !waiting.off, `the move is not shown as waiting: ${JSON.stringify(waiting)}`);
check(!waiting.busy && !waiting.result.includes('slid along the body'), 'the fit ran before Apply was pressed');
check(JSON.parse(await page.inputValue('#nat-handles'))[0].up === 8, 'the row did not set the slide');
await page.click('#nat-apply');
await resultHas('1 patch slid along the body');
check(await applyOff() && (await pendingNote()) === '', 'after Apply something is still shown as waiting');
await page.check('.handle-row [data-k="keep"]');
check(!(await applyOff()) && (await pendingNote()).includes('Press Apply'), 'Keep its shape is not shown as waiting');
await page.click('#nat-apply');
await resultHas('1 patch kept in its own shape');
await page.screenshot({ path: join(out, 'natural-3b-held.png') });
await page.click('.handle-row [data-k="remove"]');
check(!(await applyOff()), 'removing a handle that moved the fabric is not shown as waiting');
await page.click('#nat-apply');
await page.waitForFunction(() => !document.querySelector('.handle-row') && !document.getElementById('cloth-result').textContent.includes('slid along') && !document.getElementById('wrap-garment').disabled, null, { timeout: 120000 });
// a new handle, dragged by its dot: it sits where it was clicked until it is moved
await page.click('#nat-grab');
await page.mouse.click(cx, cy);
await page.waitForSelector('.handle-row');
await page.mouse.move(cx, cy);
await page.mouse.down();
await page.mouse.move(cx, cy - 20, { steps: 4 });
await page.mouse.move(cx + 10, cy - 40, { steps: 4 });
// the distance shows beside the cursor while the dot is held
const tip = await page.evaluate(() => { const t = document.querySelector('.handle-tip'); return t.classList.contains('hidden') ? '' : t.textContent; });
await page.screenshot({ path: join(out, 'natural-3c-dragging.png') });
await page.mouse.up();
await page.waitForTimeout(1200);
const dragged = JSON.parse(await page.inputValue('#nat-handles'))[0];
console.log('3d.', JSON.stringify(dragged), '| tip:', tip, '| row:', await pendingNote());
check(/\d mm up/.test(tip), `the distance did not show while dragging: "${tip}"`);
check(dragged.up > 2 && dragged.around !== 0, `the drag did not slide the handle: ${JSON.stringify(dragged)}`);
check(!(await applyOff()) && (await pendingNote()).includes('mm up') && !(await page.locator('#cloth-result').textContent()).includes('slid along the body'), 'the drag was fitted before Apply, or is not shown as waiting');
// a second drag adds to the first, still without a fit
await page.mouse.move(cx + 10, cy - 40);
await page.mouse.down();
await page.mouse.move(cx + 10, cy - 55, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(400);
const again = JSON.parse(await page.inputValue('#nat-handles'))[0];
check(again.up > dragged.up + 1, `the second drag did not add to the first: ${again.up} after ${dragged.up}`);
await page.screenshot({ path: join(out, 'natural-3c-waiting.png') });
await page.click('#nat-apply');
await resultHas('1 patch slid along the body');
check(await applyOff(), 'Apply is still live after the fit');
// a second handle, on fabric the first one has slid: it starts with that slide (so it holds the fabric where it is now, and
// nothing waits for Apply), and sliding it leaves the first handle's own slide as it was
await page.click('#nat-grab');
await page.mouse.click(cx + 10, cy - 38);
await page.waitForFunction(() => document.querySelectorAll('.handle-row').length === 2);
const pair = JSON.parse(await page.inputValue('#nat-handles'));
console.log('3e.', JSON.stringify(pair[1]), '| apply off:', await applyOff());
check(pair[1].up > 0.5, `the second handle did not take up the slide of the fabric under it: ${JSON.stringify(pair[1])}`);
check(await applyOff(), 'a handle that only holds the fabric where it is shows as waiting');
await page.mouse.move(cx + 10, cy - 38);
await page.mouse.down();
await page.mouse.move(cx + 10, cy - 30, { steps: 3 });
await page.mouse.move(cx + 10, cy - 20, { steps: 3 });
await page.mouse.up();
await page.waitForTimeout(400);
const pairMoved = JSON.parse(await page.inputValue('#nat-handles'));
check(pairMoved[1].up < pair[1].up - 1 && pairMoved[0].up === again.up && pairMoved[0].around === again.around, `the second drag: ${JSON.stringify(pairMoved)}`);
await page.click('#nat-apply');
await resultHas('2 patches slid along the body');
await page.screenshot({ path: join(out, 'natural-3e-two-handles.png') });
await page.click('.handle-row:nth-child(2) [data-k="remove"]');
await page.click('#nat-apply');
await resultHas('1 patch slid along the body');
await page.check('.handle-row [data-k="keep"]');
await page.click('#nat-apply');
await resultHas('1 patch kept in its own shape');
await page.screenshot({ path: join(out, 'natural-3d-dragged.png') });

// 4. split in two with magnets
await page.selectOption('#nat-back', 'open');
await page.selectOption('#cloth-split', 'sides');
const split = await fit();
console.log('4.', split);
check(split.includes('split into 2 halves'), 'the natural fit was not split');
// the 3MF holds the halves as two objects (it used to hold them fused, with the pockets shut inside), each a closed solid;
// and the same with the cut the other way, and after the Paint tab's Refine has rebuilt the mesh
const { parse3mf } = await import('../src/threemf-parse.ts');
const { toManifold } = await import('../src/fit.ts');
const halvesIn3mf = async (what) => {
  const [d3] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#export-3mf')]);
  const objects = await parse3mf(new Uint8Array(readFileSync(await d3.path())));
  check(objects.length === 2, `${what}: the 3MF holds ${objects.length} object(s), not the two halves`);
  const vols = [];
  for (const o of objects) {
    const m = await toManifold(o.mesh); // throws if the half is not a closed solid
    const bodies = m.decompose().map((b) => b.volume()).sort((x, y) => y - x);
    check(bodies[0] > 0.95 * m.volume(), `${what}: a half is in pieces (${bodies.map((v) => v.toFixed(0)).join(', ')} mm³)`);
    vols.push(Math.round(m.volume()));
  }
  console.log(`   ${what}: 3MF objects`, JSON.stringify(objects.map((o) => o.name)), 'mm³', vols.join(' + '));
  return vols;
};
await halvesIn3mf('left and right');
check((await page.evaluate(() => document.getElementById('export-info').textContent)).includes('two objects'), 'the export note does not say the 3MF holds two objects');
await page.selectOption('#cloth-split', 'front-back');
const fb = await fit();
check(fb.includes('split into 2 halves'), 'the front and back split did not happen');
const fbVols = await halvesIn3mf('front and back');
check(Math.abs(fbVols[0] - fbVols[1]) > 1, 'front and back halves should differ');
// the cut placed by hand: its sheet stays in the view, before and after the garment is made, and the seam is marked on the garment
const cutShown = () => page.evaluate(() => window.__goose.cutShown);
const cut = () => page.evaluate(() => window.__goose.cut);
const frames = () => page.evaluate(() => window.__goose.frameCount);
check(await cutShown(), 'the cut went out of the view once the garment was made');
check((await cut()).split && (await cut()).seam, 'the seam is not marked on the garment');
console.log('   the cut:', JSON.stringify({ ...(await cut()), sites: (await cut()).sites?.length, flatSites: undefined }));
const setBox = async (id, v) => { await page.fill(id, v); await page.dispatchEvent(id, 'input'); await page.dispatchEvent(id, 'change'); };
// placing it measures nothing and cuts nothing
const measured = await frames();
await setBox('#cloth-split-move', '6');
await setBox('#cloth-split-lean', '12');
check(await cutShown(), 'the cut does not show while it is being placed');
check((await frames()) === measured, 'the model was measured again while the cut was only moved');
check(!(await result()).startsWith('Cut in'), 'the garment was cut while the cut was only being placed');
check(!(await page.isDisabled('#cloth-recut')), 'Cut again is not offered once the cut has moved');
await page.screenshot({ path: join(out, 'natural-4-cut-placed.png') });
// Cut again cuts the garment shown where the sheet is, without fitting it again
const recut = async (button = '#cloth-recut') => {
  await page.evaluate(() => { document.getElementById('cloth-result').textContent = ''; });
  await page.click(button);
  await page.waitForFunction(() => document.getElementById('cloth-result').textContent.startsWith('Cut in') || /failed/i.test(document.getElementById('status').textContent), null, { timeout: 300000 });
  check((await result()).startsWith('Cut in'), await status());
  return result();
};
const placedCut = await recut();
console.log('   cut again:', placedCut);
check(placedCut.includes('split into 2 halves'), 'the placed cut did not split the garment');
check(await cutShown(), 'the cut went out of the view after Cut again');
const placedVols = await halvesIn3mf('front and back, cut moved 6 mm back and leaned 12 degrees');
check(placedVols[0] > fbVols[0] * 1.03 && placedVols[1] < fbVols[1], `moving the cut back did not grow the front half: ${placedVols} against ${fbVols}`);
// a fit with the cut there gives the same halves
check((await fit()).includes('split into 2 halves'), 'the fit with the placed cut did not split the garment');
const refitVols = await halvesIn3mf('the same cut, fitted again');
check(refitVols.every((v, i) => Math.abs(v - placedVols[i]) < 0.02 * placedVols[i]), `Cut again and a fit do not agree: ${placedVols} against ${refitVols}`);
// STL gives a file per half
const stls = [];
const onDownload = (d) => stls.push(d.suggestedFilename());
page.on('download', onDownload);
await page.click('#export-fitted');
await page.waitForFunction(() => /half|halves|two/.test(document.getElementById('status').textContent), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);
page.off('download', onDownload);
console.log('   STL files:', stls.join(', '), '|', await status());
check(stls.length === 2 && stls[0].endsWith('.a.stl') && stls[1].endsWith('.b.stl'), `a split garment's STL export gave ${stls.join(', ') || 'nothing'}`);
// the knobs on the sheet: dragging the middle one slides the cut
await page.click('#view-side');
await page.waitForTimeout(400);
const knob = await page.evaluate(() => window.__goose.knobOnScreen('move'));
check(knob, 'the knob that slides the cut is not in the view');
await page.mouse.move(knob[0], knob[1]);
await page.mouse.down();
await page.mouse.move(knob[0] + 10, knob[1], { steps: 3 });
await page.mouse.move(knob[0] + 20, knob[1], { steps: 3 });
await page.mouse.up();
const slid = Number(await page.inputValue('#cloth-split-move'));
console.log('   the middle knob dragged 20 px: move', slid, 'mm');
check(slid !== 6, 'dragging the knob did not move the cut');
await page.click('#view-iso');
await setBox('#cloth-split-move', '0');
await setBox('#cloth-split-lean', '0');
await page.screenshot({ path: join(out, 'natural-4-front-back.png') });
await page.selectOption('#cloth-split', 'sides');
await fit();
// 4a. the cut laid flat: a magnet is taken away by a click and the garment cut with those left, another is put back by a
// click on the green, and Place them for me goes back to the app's own
await page.click('#cloth-split-view');
await page.waitForFunction(() => window.__goose.cut.flat, null, { timeout: 60000 });
const auto = await cut();
check(auto.wall > 0 && auto.room > 0 && auto.sites.length === 6 && auto.flatSites.length === 6 && !auto.byHand, `the flat view does not show the cut and its six magnets: ${JSON.stringify({ ...auto, sites: auto.sites.length, flatSites: auto.flatSites.length })}`);
const flatCount = () => page.locator('#cut-view [data-k="count"]').textContent();
const clickCut = async (u, v) => { const p = await page.evaluate(([a, b]) => window.__goose.cutOnScreen(a, b), [u, v]); await page.mouse.click(p[0], p[1]); };
await clickCut(auto.sites[0].u, auto.sites[0].v);
check((await cut()).flatSites.length === 5 && (await cut()).byHand?.length === 5 && (await flatCount()).includes('placed by hand'), `a click on a magnet did not take it away: ${await flatCount()}`);
await page.screenshot({ path: join(out, 'natural-4a-cut-flat.png') });
const byHand = await recut('#cut-view [data-k="apply"]');
console.log('4a.', byHand, '|', await flatCount());
check(byHand.includes('split into 2 halves with 5 magnet pockets') && (await cut()).sites.length === 5, 'the garment was not cut with the five magnets left');
await clickCut(auto.sites[0].u, auto.sites[0].v);
check((await cut()).flatSites.length === 6, `a click where a magnet fits did not add one: ${await flatCount()}`);
const replaced = await recut('#cut-view [data-k="auto"]');
check(replaced.includes('with 6 magnet pockets') && !(await cut()).byHand, 'Place them for me did not go back to the magnets placed automatically');
await page.click('#cut-view [data-k="close"]');
check(!(await cut()).flat, 'the flat view did not close');
// the halves pulled apart in the view: the garment itself is hidden for them, and comes back
await page.check('#cloth-split-apart');
await page.waitForTimeout(300);
await page.screenshot({ path: join(out, 'natural-4a-apart.png') });
await page.uncheck('#cloth-split-apart');
// 4b. form fit with the halves, the neck 3 mm wider, and the head's room behind the neck: all three reach the natural fit
await page.check('#cloth-form-fit');
await page.fill('#cloth-gap', '3');
await page.dispatchEvent('#cloth-gap', 'input');
const formed = await fit();
console.log('4b.', formed);
check(formed.includes('split into 2 halves') && !formed.includes('cannot slide on') && formed.includes('neck 3 mm wider all round'), 'form fit or the neck gap did not reach the natural fit');
await page.uncheck('#cloth-form-fit');
await page.selectOption('#cloth-split', 'none');
await page.selectOption('#cloth-collar', 'back');
const behind = await fit();
console.log('4c.', behind);
check(behind.includes('behind the neck'), 'the room behind the neck was not made');
await page.screenshot({ path: join(out, 'natural-4c-room-behind.png') });
// 4d. loose fabric drawn in at the front: the limit shows once it is chosen, and the fit says how far the wall came in
check(!(await page.locator('#nat-draw-max').isVisible()), 'the draw-in limit shows before drawing in is chosen');
await page.selectOption('#nat-draw', 'front');
check(await page.locator('#nat-draw-max').isVisible(), 'the draw-in limit does not show');
const drawnIn = await fit();
console.log('4d.', drawnIn);
check(/drew the front in to the body by up to [\d.]+ mm/.test(drawnIn), 'the front was not drawn in');
await page.selectOption('#nat-draw', 'none');
await page.selectOption('#cloth-collar', 'tilt');
await page.fill('#cloth-gap', '1');
await page.dispatchEvent('#cloth-gap', 'input');
await page.selectOption('#cloth-split', 'none');

// 5. a set size and a higher seat move the ghost and the fit
await page.fill('#nat-size', '0.8');
await page.dispatchEvent('#nat-size', 'input');
await page.fill('#nat-bottom', '50');
await page.dispatchEvent('#nat-bottom', 'input');
const sized = await fit();
console.log('5.', sized);
check(sized.includes('size ×0.80') && sized.includes('from z=50'), 'the size or the seat was not used');
await page.fill('#nat-size', '');
await page.fill('#nat-bottom', '40');

// 6. the wrap is still there
await page.selectOption('#cloth-fit', 'wrap');
check(await page.evaluate(() => document.getElementById('fit-natural').classList.contains('hidden') && !document.getElementById('fit-wrap').classList.contains('hidden')), 'the wrap\'s fields did not take over');
const wrapped = await fit();
console.log('6.', wrapped);
const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#export-fitted')]);
check(dl2.suggestedFilename().endsWith('.wrapped.stl'), `exported as ${dl2.suggestedFilename()}`);
await page.screenshot({ path: join(out, 'natural-6-wrap.png') });

// 7. saved with the natural fit and split in two, it comes back with both after a reload
await page.selectOption('#cloth-fit', 'natural');
await page.selectOption('#cloth-split', 'sides');
await fit();
// with a magnet taken away by hand, which is saved with it too
await page.click('#cloth-split-view');
await page.waitForFunction(() => window.__goose.cut.flat, null, { timeout: 60000 });
const last = (await cut()).sites.at(-1);
await clickCut(last.u, last.v);
await page.click('#cut-view [data-k="close"]');
const before = await fit();
check(before.includes('with 5 magnet pockets'), `the fit did not keep the magnets placed by hand: ${before}`);
await page.click('#save-library');
await page.waitForSelector('#save-name');
await page.fill('#save-name', 'Natural tube');
await page.click('#save-confirm');
await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved Natural tube'), null, { timeout: 60000 });
await page.reload();
await loaded();
await page.click('.tabs button[data-tab="library"]');
await page.click('.lib-card:has-text("Natural tube")');
await page.click('#lib-open');
await opened();
const reopened = await page.evaluate(() => ({ fit: document.getElementById('cloth-fit').value, result: document.getElementById('cloth-result').textContent }));
console.log('7.', JSON.stringify(reopened));
check(reopened.fit === 'natural' && reopened.result.includes('opened'), 'the saved natural fit did not come back');
check(await page.locator('.handle-row').count() === 1 && reopened.result.includes('slid along the body'), 'the saved handle did not come back');
check(reopened.result.replace(/Done in [\d.]+ s/, '') === before.replace(/Done in [\d.]+ s/, ''), 'the reopened fit differs from the saved one');
check(reopened.result.includes('split into 2 halves with 5 magnet pockets') && (await cut()).byHand?.length === 5, 'the saved split or its magnets placed by hand did not come back');
await halvesIn3mf('reopened from the library');

// 8. the same build as it would have been saved before the natural fit existed (no fit choice in its settings) opens with the wrap;
// a model loaded by hand afterwards goes back to the natural fit
await page.evaluate(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('gusgus-library', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const done = (t) => new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
  let t = db.transaction(['files'], 'readonly');
  const keys = t.objectStore('files').getAllKeys();
  await done(t);
  const key = keys.result.find((k) => String(k).endsWith('/state.json'));
  t = db.transaction(['files'], 'readonly');
  const got = t.objectStore('files').get(key);
  await done(t);
  const state = JSON.parse(new TextDecoder().decode(new Uint8Array(got.result)));
  if (!('cloth-fit' in state.inputs)) throw new Error('the saved build has no fit choice');
  delete state.inputs['cloth-fit'];
  t = db.transaction(['files'], 'readwrite');
  t.objectStore('files').put(new TextEncoder().encode(JSON.stringify(state)).buffer, key);
  // the fitted part saved with it came from the natural fit; a build of that time would hold its wrapped part instead
  t.objectStore('files').delete(String(key).replace('state.json', 'part.bin'));
  await done(t);
  db.close();
});
await page.reload();
await loaded();
await page.click('.tabs button[data-tab="library"]');
await page.click('.lib-card:has-text("Natural tube")');
await page.click('#lib-open');
await opened();
const legacy = await page.evaluate(() => ({ fit: document.getElementById('cloth-fit').value, wrap: !document.getElementById('fit-wrap').classList.contains('hidden') }));
console.log('8.', JSON.stringify(legacy));
check(legacy.fit === 'wrap' && legacy.wrap, 'a build from before the natural fit did not open with the wrap');
await page.click('.tabs button[data-tab="clothing"]');
await page.setInputFiles('#cloth-file', file);
await page.waitForFunction(() => document.getElementById('cloth-model').textContent.includes('ready to fit'), null, { timeout: 120000 });
check(await page.evaluate(() => document.getElementById('cloth-fit').value) === 'natural', 'a newly loaded model did not go back to the natural fit');

if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
console.log('natural fit smoke passed');
await browser.close();
await server.close();
