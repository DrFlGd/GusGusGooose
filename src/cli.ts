#!/usr/bin/env node
// Headless fitting tool (Phase 1).
//
//   node src/cli.ts detect goose/goose.stl [--out goose/profile.json]
//   node src/cli.ts fit --accessory hat.stl --point head [--sink 2] [--spin 0] [--tilt-x 0] [--tilt-y 0] [--out fitted.stl]
//   node src/cli.ts hole --model goose/goose.stl --at x,y,z --name head --magnet-dia 6 --magnet-thick 3 [--embedded --skin 1] [--out goose/goose.holed.stl]
//   node src/cli.ts shirt [--hem 46] [--neck 108] [--thickness 1.6] [--clearance 0.4] [--collar tilt|drop] [--collar-gap 1]
//                         [--neckline v|scoop|crew --neckline-depth 14 --neckline-width 45] [--collar-height 0] [--fabric plain|ribbed|puffer --fabric-depth 0.4 --fabric-pitch 48]
//                         [--buttons 0 --button-dia 3 --placket] [--hem-band 0] [--stripes 0] [--out shirt.stl]
//   node src/cli.ts natural --garment hoodie.3mf [--size 0.9] [--bottom 40 --top 124] [--turn 0] [--back 0 --left 0] [--max-push 4] [--draw-in 25 --draw-where front|all --draw-ease 1] [--min-wall 1.2] [--clearance 0.4] [--plain from,to,factor] [--band 10,60] [--crop left,right,front,back] [--shift 2,-1] [--smooth-model 3] [--collar tilt|drop|back] [--collar-gap 3] [--neck-spread 4,20] [--neck-height 20] [--form-fit] [--leg-holes] [--straps auto|off] [--split sides|front-back] [--split-move 6 --split-turn 10 --split-lean 12 --split-pads --split-sites "u,v;u,v" --split-dome pointed|rounded|flat --split-dome-rise 1] [--handles "angle,height,size,up,around,keep;…"] [--blur 5] [--out hoodie.natural.stl]
//   node src/cli.ts wrap --garment sweater.3mf [--mode auto|shell|solid] [--keep-top 30] [--floor auto|0] [--turn 15] [--shift 2,-1] [--band 10,60] [--crop left,right,front,back] [--liner 1.2] [--smooth-model 3] [--no-repair --voxel 0.6] [--neck-spread 4 --neck-spread-height 15] [--axis-to-neck 1] [--split sides|front-back --form-fit --split-magnets 3 --split-magnet-dia 3 --split-magnet-thick 1 --split-move 0 --split-turn 0 --split-lean 0 --split-pads --split-sites "u,v;u,v" --split-dome pointed|rounded|flat --split-dome-rise 1] [--hem 46 --neck 108 ...] [--out sweater.fitted.stl]
//
// `detect` finds the magnet voids in the goose and writes the fit profile.
// `fit` uses that profile to carve and pocket an accessory.
// `hole` cuts a magnet pocket at a picked spot (open or embedded) and adds
// the point to the profile.
// `shirt` builds a garment shell that follows the body between hem and neck.
// `wrap` stretches a downloaded garment over the body and hollows it.
// `natural` (prototype) keeps a downloaded garment's shape: scaled, stood on
// the body, hollowed, and pushed out or opened only where the goose needs room.
// With --leg-holes it closes under the belly with a hole round each leg (split
// it front and back to wear it); a model with straps is sized by its body and
// its straps laid on the body (--straps off leaves them as they are).

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { readStl, writeStl } from './stl-node.ts';
import { findVoids, suggestNames } from './voids.ts';
import { addMagnetHole } from './hole.ts';
import { fromManifold } from './fit.ts';
import { DEFAULT_PROFILE, fitAccessory, toManifold, type FitProfile } from './fit.ts';
import { contourGarment, wrapGarment, DEFAULT_GARMENT, type GarmentOptions } from './clothing.ts';
import { naturalFit } from './natural-fit.ts';
import type { Manifold as ManifoldT } from 'manifold-3d';
import { loadModel } from './load-model.ts';
import { prepareAccessory, type Side } from './prepare.ts';

const GOOSE = 'goose/goose.stl';
const PROFILE = 'goose/profile.json';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

async function detect() {
  const path = process.argv[3] ?? GOOSE;
  const out = arg('out', PROFILE)!;
  const mesh = readStl(path);
  const voids = findVoids(mesh);
  const names = suggestNames(voids);
  console.log(`${mesh.triangles.length / 3} triangles, ${voids.length} magnet voids found`);
  const points: FitProfile['points'] = {};
  const byIndex = new Map(Object.entries(names).map(([n, i]) => [i, n]));
  voids.forEach((v, i) => {
    const name = byIndex.get(i) ?? `void_${i + 1}`;
    points[name] = v;
    const f = (n: number) => n.toFixed(2);
    console.log(`  ${name.padEnd(10)} centre (${v.center.map(f).join(', ')})  axis (${v.axis.map(f).join(', ')})  dia ${f(v.diameter)}  depth ${f(v.depth)}`);
  });
  const existing: Partial<FitProfile> = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {};
  const profile: FitProfile = { ...DEFAULT_PROFILE, ...existing, points };
  writeFileSync(out, JSON.stringify(profile, null, 2));
  console.log(`profile written to ${out} (names are guesses; edit them there)`);
}

async function fit() {
  const accessoryPath = arg('accessory');
  const point = arg('point');
  if (!accessoryPath || !point) throw new Error('usage: fit --accessory file.stl --point head [--sink 2] [--spin 0] [--tilt-x 0] [--tilt-y 0] [--dx 0] [--dy 0] [--magnet-dia 6] [--magnet-thick 3] [--pocket-radial 0] [--pocket-axial 0.1] [--ribs 3 --rib-crush 0.15] [--dome pointed|rounded|flat] [--dome-rise 3] [--dome-angle 45] [--no-pocket] [--out fitted.stl]');
  const num = (name: string) => (arg(name) === undefined ? undefined : Number(arg(name)));
  const profile: FitProfile = JSON.parse(readFileSync(arg('profile', PROFILE)!, 'utf8'));
  const goose = await toManifold(readStl(arg('goose', GOOSE)!));
  const accessory = await toManifold(readStl(accessoryPath));
  const result = await fitAccessory(goose, accessory, profile, {
    point,
    sink: Number(arg('sink', '2')),
    spin: Number(arg('spin', '0')),
    tilt: [Number(arg('tilt-x', '0')), Number(arg('tilt-y', '0'))],
    offset: [Number(arg('dx', '0')), Number(arg('dy', '0'))],
    pocket: {
      diameter: num('magnet-dia'),
      thickness: num('magnet-thick'),
      radialClearance: num('pocket-radial'),
      axialClearance: num('pocket-axial'),
      none: process.argv.includes('--no-pocket'),
      ribs: num('ribs'),
      ribCrush: num('rib-crush'),
      dome: process.argv.includes('--no-dome') || arg('dome') === 'flat' ? false : arg('dome') === 'rounded' ? 'rounded' : 'pointed',
      domeRise: num('dome-rise'),
      domeAngle: num('dome-angle'),
    },
  });
  const out = arg('out', accessoryPath.replace(/\.stl$/i, '') + `.${point}.fitted.stl`)!;
  writeStl(out, result.mesh);
  console.log(`fitted ${accessoryPath} at ${point}: volume ${result.volumeBefore.toFixed(0)} → ${result.volumeAfter.toFixed(0)} mm³, ${result.bodies} body`);
  if (result.roof) console.log(`  pocket dome: ${result.roof.height ? `${result.roof.height.toFixed(1)} mm past the pocket's end${result.roof.full ? '' : `, cut flat leaving a ${result.roof.flat.toFixed(1)} mm flat top (the part is thin behind the magnet)`}` : 'flat (no room for a point)'}`);
  for (const w of result.warnings) console.log(`  warning: ${w}`);
  console.log(`written to ${out}`);
}

async function hole() {
  const modelPath = arg('model', GOOSE)!;
  const at = arg('at')?.split(',').map(Number);
  const name = arg('name');
  const dia = arg('magnet-dia'), thick = arg('magnet-thick');
  if (!at || at.length !== 3 || !name || !dia || !thick) {
    throw new Error('usage: hole --model goose/goose.stl --at x,y,z --name head --magnet-dia 6 --magnet-thick 3 [--embedded] [--skin 1] [--dome pointed|rounded --dome-rise 3] [--pocket-radial 0] [--pocket-axial 0.1] [--axis x,y,z] [--profile goose/profile.json] [--out model.holed.stl]');
  }
  const profilePath = arg('profile', PROFILE)!;
  const mesh = readStl(modelPath);
  const model = await toManifold(mesh);
  const embedded = process.argv.includes('--embedded');
  const result = await addMagnetHole(model, mesh, {
    point: at as [number, number, number],
    axis: arg('axis')?.split(',').map(Number) as [number, number, number] | undefined,
    diameter: Number(dia),
    thickness: Number(thick),
    radialClearance: arg('pocket-radial') ? Number(arg('pocket-radial')) : undefined,
    axialClearance: arg('pocket-axial') ? Number(arg('pocket-axial')) : undefined,
    mode: embedded ? 'embedded' : 'open',
    skin: arg('skin') ? Number(arg('skin')) : undefined,
    dome: arg('dome') === 'rounded' ? 'rounded' : arg('dome') === 'pointed' ? 'pointed' : false,
    domeRise: arg('dome-rise') ? Number(arg('dome-rise')) : undefined,
  });
  const out = arg('out', modelPath.replace(/\.stl$/i, '') + '.holed.stl')!;
  writeStl(out, fromManifold(result.model));
  const existing: Partial<FitProfile> = existsSync(profilePath) ? JSON.parse(readFileSync(profilePath, 'utf8')) : {};
  const profile: FitProfile = { ...DEFAULT_PROFILE, ...existing, points: { ...(existing.points ?? {}), [name]: result.point } };
  writeFileSync(profilePath, JSON.stringify(profile, null, 2));
  const f = (n: number) => n.toFixed(2);
  console.log(`${result.point.mode} hole "${name}" at (${result.point.center.map(f).join(', ')}) axis (${result.point.axis.map(f).join(', ')}), ${f(result.point.diameter)} dia x ${f(result.point.depth)} deep`);
  if (result.pauseZ !== undefined) console.log(`  pause the print at Z = ${f(result.pauseZ)} mm to insert the magnet`);
  if (result.roof) console.log(`  dome: ${result.roof.height ? `${f(result.roof.height)} mm past the hole's end${result.roof.full ? '' : ' (cut flat, the model being thin there)'}` : 'flat (the hole does not face down, or no room)'}`);
  console.log(`model written to ${out}, point added to ${profilePath}`);
}

function garmentArgs(): Partial<GarmentOptions> {
  const num = (name: string) => (arg(name) !== undefined ? Number(arg(name)) : undefined);
  const flag = (name: string) => process.argv.includes(`--${name}`) ? true : undefined;
  const o: Partial<GarmentOptions> = {
    hem: num('hem'), neck: num('neck'), thickness: num('thickness'), clearance: num('clearance'),
    collar: arg('collar') as GarmentOptions['collar'], collarGap: num('collar-gap'), smooth: num('smooth'), dz: num('dz'),
    neckline: arg('neckline') as GarmentOptions['neckline'], necklineDepth: num('neckline-depth'), necklineWidth: num('neckline-width'),
    collarHeight: num('collar-height'), front: num('front'), frontOffset: num('front-offset'), axisToNeck: num('axis-to-neck'),
    fabric: arg('fabric') as GarmentOptions['fabric'], fabricDepth: num('fabric-depth'), fabricPitch: num('fabric-pitch'),
    buttons: num('buttons'), buttonDiameter: num('button-dia'), placket: flag('placket'), hemBand: num('hem-band'), stripes: num('stripes'),
    neckSpread: num('neck-spread'), neckSpreadHeight: num('neck-spread-height'),
    formFit: flag('form-fit'), split: arg('split') as GarmentOptions['split'], splitMagnets: num('split-magnets'),
    splitMagnetDiameter: num('split-magnet-dia'), splitMagnetThickness: num('split-magnet-thick'),
    splitMove: num('split-move'), splitTurn: num('split-turn'), splitLean: num('split-lean'),
    splitPads: process.argv.includes('--split-pads'), splitSites: arg('split-sites')?.split(';').map((p) => p.split(',').map(Number) as [number, number]), splitDome: process.argv.includes('--no-split-dome') || arg('split-dome') === 'flat' ? false : arg('split-dome') === 'rounded' ? 'rounded' : 'pointed', splitDomeRise: arg('split-dome-rise') ? Number(arg('split-dome-rise')) : undefined,
  };
  for (const k of Object.keys(o) as (keyof GarmentOptions)[]) if (o[k] === undefined) delete o[k];
  return o;
}

/** The halves of a split garment next to the whole, as <out>.a.stl and <out>.b.stl. */
function writeParts(out: string, parts?: ManifoldT[]) {
  if (!parts || parts.length < 2) return;
  parts.forEach((p, i) => {
    const path = out.replace(/\.stl$/i, '') + `.${'ab'[i] ?? i}.stl`;
    writeStl(path, fromManifold(p));
    console.log(`half ${i + 1} written to ${path}`);
  });
}

async function shirt() {
  const goose = await toManifold(readStl(arg('goose', GOOSE)!));
  const o = { ...DEFAULT_GARMENT, ...garmentArgs() };
  const t0 = performance.now();
  const g = await contourGarment(goose, o);
  const out = arg('out', `shirt.${o.hem}-${o.neck}.stl`)!;
  writeStl(out, g.mesh);
  writeParts(out, g.parts);
  const bb = g.solid.boundingBox();
  console.log(`shirt from z=${o.hem} to ${o.neck}, ${o.thickness} mm walls, ${o.clearance} mm clearance, collar ${o.collar}: ${g.solid.volume().toFixed(0)} mm³, ${bb.max.map((v, i) => (v - bb.min[i]).toFixed(1)).join(' x ')} mm in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  for (const w of g.warnings) console.log(`  ${w}`);
  console.log(`written to ${out}`);
}

async function wrap() {
  const garmentPath = arg('garment');
  if (!garmentPath) throw new Error('--garment <file> is required');
  const goose = await toManifold(readStl(arg('goose', GOOSE)!));
  const loaded = await loadModel(garmentPath, readFileSync(garmentPath), { repair: !process.argv.includes('--no-repair'), voxel: arg('voxel') === undefined ? undefined : Number(arg('voxel')) });
  if (loaded.repaired) console.log(`  ${loaded.repaired.parts} part(s) were not valid solids and were rebuilt on a ${loaded.repaired.voxel.toFixed(2)} mm voxel grid`);
  const raw = loaded.solid;
  const prepared = await prepareAccessory(raw, { down: (arg('down', '-z') as Side), scale: Number(arg('scale', '1')), centre: 'bbox' });
  const pair = (name: string) => { const v = arg(name); return v === undefined ? undefined : v.split(',').map(Number) as [number, number]; };
  const o = {
    ...DEFAULT_GARMENT, ...garmentArgs(), mode: (arg('mode', 'auto') as 'auto' | 'shell' | 'solid'), keepTop: Number(arg('keep-top', '0')),
    floor: arg('floor') === undefined ? 'auto' as const : Number(arg('floor')),
    garmentTurn: Number(arg('turn', '0')), garmentShift: pair('shift'), garmentBand: pair('band'), liner: Number(arg('liner', '0')), smoothModel: Number(arg('smooth-model', '0')),
    garmentCrop: arg('crop') === undefined ? undefined : arg('crop')!.split(',').map(Number) as [number, number, number, number],
  };
  const t0 = performance.now();
  const g = await wrapGarment(prepared.solid, goose, o);
  const out = arg('out', garmentPath.replace(/\.(stl|obj|3mf)$/i, '') + '.fitted.stl')!;
  writeStl(out, g.mesh);
  writeParts(out, g.parts);
  console.log(`wrapped ${garmentPath} (${g.mode}) onto the goose from z=${o.hem} to ${o.neck}: ${raw.volume().toFixed(0)} → ${g.solid.volume().toFixed(0)} mm³ in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  for (const w of g.warnings) console.log(`  ${w}`);
  console.log(`written to ${out}`);
}

async function natural() {
  const garmentPath = arg('garment');
  if (!garmentPath) throw new Error('--garment <file> is required');
  const goose = await toManifold(readStl(arg('goose', GOOSE)!));
  const loaded = await loadModel(garmentPath, readFileSync(garmentPath), { repair: !process.argv.includes('--no-repair'), voxel: arg('voxel') === undefined ? undefined : Number(arg('voxel')) });
  const prepared = await prepareAccessory(loaded.solid, { down: (arg('down', '-z') as Side), scale: 1, centre: 'bbox' });
  const num = (name: string) => (arg(name) === undefined ? undefined : Number(arg(name)));
  const plain = arg('plain')?.split(',').map(Number);
  const t0 = performance.now();
  const r = await naturalFit(prepared.solid, goose, {
    size: num('size'), bottom: num('bottom'), top: num('top'), turn: num('turn'), back: num('back'), left: num('left'), minWall: num('min-wall'), clearance: num('clearance'),
    maxPush: num('max-push'), drawIn: num('draw-in'), drawWhere: arg('draw-where') === 'all' ? 'all' : 'front', drawEase: num('draw-ease'), blur: num('blur'), plain: plain ? { from: plain[0], to: plain[1], factor: plain[2] } : undefined,
    garmentBand: arg('band')?.split(',').map(Number) as [number, number] | undefined, floor: arg('floor') === undefined ? 'auto' : Number(arg('floor')),
    garmentCrop: arg('crop')?.split(',').map(Number) as [number, number, number, number] | undefined, garmentShift: arg('shift')?.split(',').map(Number) as [number, number] | undefined,
    smoothModel: num('smooth-model'), collar: arg('collar') as 'tilt' | 'drop' | 'back' | undefined, split: arg('split') as GarmentOptions['split'],
    collarGap: num('collar-gap'), neckSpread: arg('neck-spread') ? Number(arg('neck-spread')!.split(',')[0]) : undefined, neckSpreadHeight: arg('neck-spread')?.split(',')[1] ? Number(arg('neck-spread')!.split(',')[1]) : num('neck-height'), formFit: process.argv.includes('--form-fit'),
    legHoles: process.argv.includes('--leg-holes'), straps: arg('straps') === 'off' ? 'off' : 'auto',
    splitMagnets: num('split-magnets'), splitMagnetDiameter: num('split-magnet-dia'), splitMagnetThickness: num('split-magnet-thick'),
    splitMove: num('split-move'), splitTurn: num('split-turn'), splitLean: num('split-lean'),
    splitPads: process.argv.includes('--split-pads'), splitSites: arg('split-sites')?.split(';').map((p) => p.split(',').map(Number) as [number, number]), splitDome: process.argv.includes('--no-split-dome') || arg('split-dome') === 'flat' ? false : arg('split-dome') === 'rounded' ? 'rounded' : 'pointed', splitDomeRise: arg('split-dome-rise') ? Number(arg('split-dome-rise')) : undefined,
    // --handles angle,height,size,up,around,keep;… (angle in degrees from the front, 180 = the back; keep is 1 or 0)
    handles: arg('handles')?.split(';').map((h) => h.split(',').map(Number)).map(([angle, z, size, up, around, keep]) => ({ angle, z, size, up: up || 0, around: around || 0, keep: !!keep })),
  });
  const out = arg('out', garmentPath.replace(/\.(stl|obj|3mf)$/i, '') + '.natural.stl')!;
  writeStl(out, r.mesh);
  writeParts(out, r.parts);
  console.log(`fitted ${garmentPath} to the goose keeping its shape: ${r.solid.volume().toFixed(0)} mm³ in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  for (const n of r.notes) console.log(`  ${n}`);
  if (r.recut.sites?.length) console.log(`  magnets on the cut at ${r.recut.sites.map((m) => `${m.u.toFixed(1)},${m.v.toFixed(1)}${m.pad ? ' (pad)' : ''}`).join(' ; ')}`);
  if (r.handles) console.log(`  handles at ${r.handles.map((h) => (h ? h.map((v) => v.toFixed(1)).join(',') : 'off the model')).join(' ; ')}`);
  console.log(`written to ${out}`);
}

const cmd = process.argv[2];
const run = cmd === 'natural' ? natural : cmd === 'detect' ? detect : cmd === 'fit' ? fit : cmd === 'hole' ? hole : cmd === 'shirt' ? shirt : cmd === 'wrap' ? wrap : null;
if (!run) {
  console.error('commands: detect, fit, hole, shirt, wrap, natural');
  process.exit(2);
}
run().catch((e) => { console.error(e.message ?? e); process.exit(1); });
