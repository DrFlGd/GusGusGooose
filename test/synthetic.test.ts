// End-to-end check on a synthetic goose: a sphere with four magnet voids.
// Proves void detection and the fit pipeline before the real STL arrives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readStl, writeStl } from '../src/stl-node.ts';
import { parseStl, serializeStl } from '../src/stl.ts';
import { findVoids, suggestNames } from '../src/voids.ts';
import { DEFAULT_PROFILE, fitAccessory, frameAt, fromManifold, manifold, toManifold, type FitProfile } from '../src/fit.ts';

const R = 30; // goose body radius
const VOID_D = 6, VOID_DEPTH = 3;

async function syntheticGoose() {
  const { Manifold } = await manifold();
  let body = Manifold.sphere(R, 96);
  const axes: [number, number, number][] = [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0, -1, 0]];
  for (const axis of axes) {
    const cutter = Manifold.cylinder(VOID_DEPTH + 2, VOID_D / 2, VOID_D / 2, 48, false)
      .translate(0, 0, -VOID_DEPTH)
      .transform(frameAt([axis[0] * R, axis[1] * R, axis[2] * R], axis) as any);
    body = body.subtract(cutter);
  }
  return body;
}

test('detects the four voids with the right size and axis', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'goose-'));
  const goose = await syntheticGoose();
  const path = join(dir, 'goose.stl');
  writeStl(path, fromManifold(goose)); // round-trip through STL like the real file will
  const mesh = readStl(path);
  const voids = findVoids(mesh);
  assert.equal(voids.length, 4);
  for (const v of voids) {
    assert.ok(Math.abs(v.diameter - VOID_D) < 0.1, `diameter ${v.diameter}`);
    assert.ok(Math.abs(v.depth - VOID_DEPTH) < 0.3, `depth ${v.depth}`);
    // the mouth sits on the sphere surface and the axis points outward
    const r = Math.hypot(...v.center);
    assert.ok(Math.abs(r - R) < 0.3, `mouth radius ${r}`);
    const outward = (v.center[0] * v.axis[0] + v.center[1] * v.axis[1] + v.center[2] * v.axis[2]) / r;
    assert.ok(outward > 0.99, `axis not outward: ${outward}`);
  }
  const names = suggestNames(voids);
  assert.deepEqual(Object.keys(names).sort(), ['beak', 'head', 'left_wing', 'right_wing']);
  assert.ok(voids[names.head].axis[2] > 0.99);
  assert.ok(voids[names.beak].axis[0] > 0.99);
});

test('fits a hat on the head: carved base, pocket, one body', async () => {
  const { Manifold } = await manifold();
  const goose = await syntheticGoose();
  const voids = findVoids(fromManifold(goose));
  const names = suggestNames(voids);
  const profile: FitProfile = { ...DEFAULT_PROFILE, points: { head: voids[names.head] } };
  const hat = Manifold.cylinder(8, 10, 10, 64, false); // base on z=0, +Z up
  const result = await fitAccessory(goose, await toManifold(fromManifold(hat)), profile, {
    point: 'head', sink: 2, spin: 0, offset: [0, 0],
  });
  assert.equal(result.bodies, 1);
  assert.deepEqual(result.warnings, []);
  // the sphere cap sunk 2 mm plus a pocket should remove a modest slice
  const removed = result.volumeBefore - result.volumeAfter;
  const pocket = Math.PI * 9 * (VOID_DEPTH + DEFAULT_PROFILE.pocketAxialClearance);
  assert.ok(removed > pocket, `removed ${removed} < pocket ${pocket}`);
  assert.ok(removed < result.volumeBefore * 0.4, `removed too much: ${removed}`);

  // the fitted hat must not intersect the goose by more than a sliver
  const fitted = await toManifold(result.mesh);
  const overlap = fitted.intersect(goose).volume();
  assert.ok(overlap < 1, `overlap with goose ${overlap} mm³`);
  // and the carved face must hover just above the surface: pushing it down
  // by the clearance should start to overlap
  const pushed = fitted.translate(0, 0, -DEFAULT_PROFILE.clearance * 1.5);
  assert.ok(pushed.intersect(goose).volume() > 1, 'carved face is not close to the goose');
});

test('per-accessory pocket overrides change the pocket size', async () => {
  const { Manifold } = await manifold();
  const goose = await syntheticGoose();
  const voids = findVoids(fromManifold(goose));
  const names = suggestNames(voids);
  const profile: FitProfile = { ...DEFAULT_PROFILE, points: { head: voids[names.head] } };
  const hat = await toManifold(fromManifold(Manifold.cylinder(8, 10, 10, 64, false)));
  // (flat-ended pockets, so the volumes are plain cylinders)
  const base = { point: 'head', sink: 2, spin: 0, offset: [0, 0] as [number, number], pocket: { dome: false } };
  const stock = await fitAccessory(goose, hat, profile, base);
  const bigger = await fitAccessory(goose, hat, profile, { ...base, pocket: { diameter: 8, thickness: 4, dome: false } });
  const none = await fitAccessory(goose, hat, profile, { ...base, pocket: { none: true } });
  // bigger magnet removes about the difference between the two cylinders
  const extra = Math.PI * (16 * 4.1 - 9 * 3.1);
  const got = stock.volumeAfter - bigger.volumeAfter;
  assert.ok(Math.abs(got - extra) < extra * 0.1, `extra pocket volume ${got}, expected ${extra}`);
  // the stock pocket is the magnet cylinder measured from the mating face
  // (a little less on a sphere, where the face curves away at the rim)
  const pocketOnly = none.volumeAfter - stock.volumeAfter;
  const magnet = Math.PI * 9 * 3.1;
  assert.ok(Math.abs(pocketOnly - magnet) < 6, `stock pocket volume ${pocketOnly}, expected about ${magnet}`);
});

test('crush ribs leave ridges in a loose pocket that reach inside the magnet', async () => {
  const { Manifold } = await manifold();
  const goose = await syntheticGoose();
  const voids = findVoids(fromManifold(goose));
  const names = suggestNames(voids);
  const profile: FitProfile = { ...DEFAULT_PROFILE, points: { head: voids[names.head] } };
  const hat = await toManifold(fromManifold(Manifold.cylinder(8, 10, 10, 64, false)));
  const base = { point: 'head', sink: 2, spin: 0, offset: [0, 0] as [number, number] };
  const loose = await fitAccessory(goose, hat, profile, { ...base, pocket: { diameter: 6, thickness: 3, radialClearance: 0.25 } });
  const ribbed = await fitAccessory(goose, hat, profile, { ...base, pocket: { diameter: 6, thickness: 3, radialClearance: 0.25, ribs: 3, ribCrush: 0.15 } });
  const left = ribbed.volumeAfter - loose.volumeAfter;
  assert.ok(left > 1 && left < 20, `ribs add ${left} mm³`);
  // a disc the magnet's size minus the crush passes the ribs; the magnet's own size does not
  const pt = profile.points.head;
  const disc = (r: number) => Manifold.cylinder(1, r, r, 64, false).translate(0, 0, 1.5).transform(frameAt([pt.center[0], pt.center[1], pt.center[2] + profile.clearance], pt.axis) as any);
  assert.equal(ribbed.solid.intersect(disc(3 - 0.15 - 0.03)).volume().toFixed(2), '0.00', 'clear inside the rib tips');
  assert.ok(ribbed.solid.intersect(disc(3)).volume() > 0.05, 'the ribs reach inside the magnet radius');
  assert.equal(loose.solid.intersect(disc(3 + 0.2)).volume().toFixed(2), '0.00', 'the loose pocket itself is clear');
});

test('a pocket gets a pointed roof that prints without support, as tall as the part allows', async () => {
  const { Manifold } = await manifold();
  const goose = await syntheticGoose();
  const voids = findVoids(fromManifold(goose));
  const names = suggestNames(voids);
  const profile: FitProfile = { ...DEFAULT_PROFILE, points: { head: voids[names.head] } };
  const pt = profile.points.head;
  const base = { point: 'head', sink: 2, spin: 0, offset: [0, 0] as [number, number] };
  // along the magnet's axis from the pocket's mouth (one clearance above the void's)
  const frame = frameAt([pt.center[0], pt.center[1], pt.center[2] + profile.clearance], pt.axis) as any;
  const floor = pt.depth + DEFAULT_PROFILE.pocketAxialClearance;
  const ball = (z: number, r: number) => Manifold.sphere(r, 16).translate(0, 0, z).transform(frame);

  // a tall part: the roof comes to its point, 45 degrees, as tall as the pocket's radius
  const tall = await fitAccessory(goose, await toManifold(fromManifold(Manifold.cylinder(16, 10, 10, 64, false))), profile, base);
  const flat = await fitAccessory(goose, await toManifold(fromManifold(Manifold.cylinder(16, 10, 10, 64, false))), profile, { ...base, pocket: { dome: false } });
  assert.ok(tall.roof?.full, `roof ${JSON.stringify(tall.roof)}`);
  assert.ok(Math.abs(tall.roof!.height - pt.diameter / 2) < 0.01, `roof ${tall.roof!.height} mm tall`);
  assert.deepEqual(tall.warnings, []);
  // the roof is empty up to near its point, and plastic over it
  assert.ok(tall.solid.intersect(ball(floor + 1.5, 0.5)).volume() < 0.001, 'the roof is open inside');
  assert.ok(tall.solid.intersect(ball(floor + VOID_D / 2 + 1.2, 0.3)).volume() > 0.1, 'plastic over the point');
  // it takes the cone's volume (its foot a hair inside the wall) and nothing else; the magnet still stops at the flat end's place (the cone's foot is the pocket's edge)
  const cone = (Math.PI * 9 * 3) / 3;
  assert.ok(Math.abs(flat.volumeAfter - tall.volumeAfter - cone) < cone * 0.1, `roof took ${flat.volumeAfter - tall.volumeAfter} mm³, cone ${cone}`);
  const magnet = Manifold.cylinder(0.29, 3, 3, 64, false).translate(0, 0, floor - 0.3).transform(frame);
  assert.ok(tall.solid.intersect(magnet).volume() < 0.01, `the magnet seats as deep as before (${tall.solid.intersect(magnet).volume()} mm³ in the way; void ${pt.depth} deep, ${pt.diameter} across)`);
  assert.ok(tall.solid.intersect(Manifold.cylinder(0.3, 3, 3, 64, false).translate(0, 0, floor + 0.3).transform(frame)).volume() > 0.05, 'and no deeper: the roof narrows past the floor');

  // saved as an STL and read back it is still one solid (no slivers where the roof meets the pocket)
  for (const r of [tall]) assert.equal((await toManifold(parseStl(serializeStl(r.mesh)))).decompose().filter((p) => Math.abs(p.volume()) > 0).length, 1, 'one body after an STL round trip');

  // the rise sets how far the peak stands over the magnet's top (0.1 mm of play below the pocket's end); rounded is a half ellipsoid
  const low = await fitAccessory(goose, await toManifold(fromManifold(Manifold.cylinder(16, 10, 10, 64, false))), profile, { ...base, pocket: { domeRise: 1.6 } });
  assert.ok(low.roof?.full && Math.abs(low.roof.height - 1.5) < 0.01, `roof ${JSON.stringify(low.roof)}`);
  assert.ok(Math.abs(flat.volumeAfter - low.volumeAfter - (Math.PI * 9 * 1.5) / 3) < 0.15 * (Math.PI * 9 * 1.5) / 3, `a 1.5 mm cone took ${flat.volumeAfter - low.volumeAfter} mm³`);
  const round = await fitAccessory(goose, await toManifold(fromManifold(Manifold.cylinder(16, 10, 10, 64, false))), profile, { ...base, pocket: { dome: 'rounded' } });
  assert.ok(round.roof?.full && Math.abs(round.roof.height - pt.diameter / 2) < 0.01, `roof ${JSON.stringify(round.roof)}`);
  const halfBall = (2 / 3) * Math.PI * 27;
  assert.ok(Math.abs(flat.volumeAfter - round.volumeAfter - halfBall) < 0.1 * halfBall, `a rounded dome took ${flat.volumeAfter - round.volumeAfter} mm³, a half ball is ${halfBall}`);
  assert.ok(round.solid.intersect(ball(floor + 2.4, 0.4)).volume() < 0.001, 'the rounded dome is open near its top');

  // a short part: the roof is cut flat lower down, keeping 0.8 mm of plastic over it
  const short = await fitAccessory(goose, await toManifold(fromManifold(Manifold.cylinder(8, 10, 10, 64, false))), profile, base);
  assert.ok(short.roof && !short.roof.full && short.roof.height > 0.5 && short.roof.height < VOID_D / 2, `roof ${JSON.stringify(short.roof)}`);
  const top = short.solid.boundingBox().max[2];
  const lid = Manifold.cylinder(0.75, 4, 4, 64, false).translate(pt.center[0], pt.center[1], top - 0.75);
  assert.ok(Math.abs(short.solid.intersect(lid).volume() - lid.volume()) < 0.01, 'the 0.8 mm over the roof is whole');
  assert.deepEqual(short.warnings, []);
});
