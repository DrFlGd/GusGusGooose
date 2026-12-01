// Headless run of the face pieces in the built app: a mask over the bill (and
// one with its front cut out), a mustache and a beard, each from a stand-in
// model, fitted at its position on the bill, with screenshots. Run
// `npx vite build` first.
//
//   node scripts/face-smoke.ts [outdir]

import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fromManifold } from '../src/fit.ts';
import { serializeStl } from '../src/stl.ts';
import { standInBeard, standInMask, standInMustache } from '../test/face-standins.ts';

const out = process.argv[2] ?? 'smoke-out';
mkdirSync(out, { recursive: true });
const server = await preview({ preview: { port: 4175, strictPort: true } });
const base = server.resolvedUrls!.local[0];
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })).newPage();
const errors: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const waitText = (id: string, test: string, timeout = 180000) => page.waitForFunction(([i, t]) => document.getElementById(i)!.textContent!.includes(t), [id, test], { timeout });
const check = (ok: boolean, what: string) => { if (!ok) throw new Error(what); };

await page.goto(base);
await waitText('status', 'Goose loaded', 60000);
const positions = await page.$$eval('#point option', (os) => os.map((o) => (o as HTMLOptionElement).value));
console.log('positions:', positions.join(', '));
check(['mask', 'mustache', 'beard'].every((p) => positions.includes(p)), 'the face positions are missing');

const cases: [string, () => Promise<any>, string, Record<string, string>][] = [
  ['mask', standInMask, 'mask-covered', { 'face-bill': 'covered', 'face-gap': '2', 'dy-num': '-3' }],
  ['mask', standInMask, 'mask-through', { 'face-bill': 'through', 'face-gap': '0', 'dy-num': '-3' }],
  ['mustache', standInMustache, 'mustache', {}],
  ['beard', standInBeard, 'beard', {}],
];
for (const [position, make, name, fields] of cases) {
  await page.setInputFiles('#accessory-file', { name: `${name}.stl`, mimeType: 'application/octet-stream', buffer: Buffer.from(serializeStl(fromManifold(await make()))) });
  await waitText('status', 'Place it');
  await page.selectOption('#point', position);
  for (const [id, v] of Object.entries(fields)) {
    if (id.startsWith('face-bill')) await page.selectOption(`#${id}`, v);
    else { await page.fill(`#${id}`, v); await page.dispatchEvent(`#${id}`, 'change'); }
  }
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `face-${name}-placed.png`) });
  await page.click('#fit');
  await waitText('fit-result', 'Fitted');
  const result = await page.locator('#fit-result').textContent();
  const info = await page.locator('#face-info').textContent();
  console.log(`${name}: ${result} | ${info}`);
  check(result!.includes('1 body'), `${name} came out in pieces`);
  await page.screenshot({ path: join(out, `face-${name}-fitted.png`) });
}
console.log(errors.length ? `errors:\n${errors.join('\n')}` : 'no console errors');
await browser.close();
await new Promise<void>((r) => server.httpServer.close(() => r()));
if (errors.length) process.exit(1);
