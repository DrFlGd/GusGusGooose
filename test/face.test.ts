// Face pieces on the goose's bill: the bill read from its colours, a mask
// over the bill at the chosen gap, and that masks, mustaches and beards come
// off the way they go on without hitting the goose, with a pocket at the magnet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStl } from '../src/stl-node.ts';
import { expandRuns } from '../src/goose-colors.ts';
import { fromManifold, manifold, toManifold, type FitProfile, type V3 } from '../src/fit.ts';
import { approach, billOf, faceMatrix, fitFace, lineHits, sweep, type FacePlacement } from '../src/face.ts';
import { standInBeard, standInMask, standInMustache } from './face-standins.ts';

const mesh = readStl('goose/goose.stl');
const colours = expandRuns(JSON.parse(readFileSync('goose/goose-colors.json', 'utf8')), mesh.triangles.length / 3);
const profile: FitProfile = JSON.parse(readFileSync('goose/profile.json', 'utf8'));
const bill = billOf(mesh, colours, profile.points.beak)!;

test('the bill: about 17 mm long, pointing the way the goose faces and a little down, its magnet underneath', () => {
  assert.ok(bill, 'found');
  assert.ok(bill.length > 14 && bill.length < 20, `length ${bill.length}`);
  const h = profile.points.head.center, b = profile.points.beak.center;
  const towards = [b[0] - h[0], b[1] - h[1]];
  assert.ok(bill.forward[0] * towards[0] + bill.forward[1] * towards[1] > 0, 'points away from the head');
  assert.ok(bill.forward[2] < 0 && bill.forward[2] > -0.5, `slope ${bill.forward[2]}`);
  assert.ok(Math.abs(bill.level[2]) < 1e-9 && bill.up[2] > 0.9);
  const along = (profile.points.beak.center as V3).map((v, i) => v - bill.base[i]).reduce((s, v, i) => s + v * bill.forward[i], 0);
  assert.ok(along > 2 && along < bill.length - 2, `magnet ${along} mm along`);
});

test('a covered mask stands upright with its inside the gap in front of the tip', async () => {
  const mask = fromManifold(await standInMask());
  for (const gap of [0.5, 3]) {
    const { matrix } = faceMatrix(bill, profile.points.beak, mask, { kind: 'mask', bill: 'covered', gap, sink: 0, spin: 0, offset: [0, 0] });
    const P = new Float32Array(mask.positions.length);
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) P[i + k] = matrix[k] * mask.positions[i] + matrix[4 + k] * mask.positions[i + 1] + matrix[8 + k] * mask.positions[i + 2] + matrix[12 + k];
    // the nearest surface on rays through a 3 mm disc round the tip is the gap away; straight ahead it is no nearer
    const ts = [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].map(([x, z]) => {
      const o: V3 = [bill.tip[0] + bill.level[1] * x, bill.tip[1] - bill.level[0] * x, bill.tip[2] + z];
      return lineHits(P, mask.triangles, o, bill.forward).find((h) => h.entering && h.t > -5)?.t ?? Infinity;
    });
    assert.ok(ts[0] >= gap - 0.05 && ts[0] < gap + 3, `gap ${gap}: ${ts[0]} straight ahead`);
    assert.ok(Math.min(...ts) >= gap - 0.05, `gap ${gap}: ${ts}`);
    assert.ok(Math.abs(matrix[6] - 1) < 1e-9, 'its top is straight up');
  }
});

for (const [name, make, pl] of [
  ['covered mask', standInMask, { kind: 'mask', bill: 'covered', gap: 2, sink: 0, spin: 0, offset: [0, -3] }],
  ['mask with its front cut out', standInMask, { kind: 'mask', bill: 'through', gap: 0, sink: 0, spin: 0, offset: [0, -3] }],
  ['mustache', standInMustache, { kind: 'mustache', sink: 0.5, spin: 0, offset: [0, 0] }],
  ['beard', standInBeard, { kind: 'beard', sink: 1, spin: 0, offset: [0, 0] }],
] as [string, () => Promise<any>, FacePlacement][]) {
  test(`a ${name}: one body, clear of the goose along the way it goes on, the pocket open at the magnet`, async () => {
    const { Manifold } = await manifold();
    const goose = await toManifold(mesh);
    const acc = await make();
    const r = await fitFace(goose, acc, fromManifold(acc), profile, bill, pl);
    assert.equal(r.bodies, 1, r.warnings.join('; '));
    assert.ok(r.solid.intersect(goose).volume() < 0.01, 'overlaps the goose');
    // taken off the way it went on, it passes nothing: the goose swept back along that path misses it
    const off = approach(bill, profile.points.beak, pl.kind).map((v) => -v) as V3;
    const bb = r.solid.boundingBox();
    const crop = goose.intersect(Manifold.cube([bb.max[0] - bb.min[0] + 40, bb.max[1] - bb.min[1] + 40, bb.max[2] - bb.min[2] + 40], false).translate(bb.min[0] - 20, bb.min[1] - 20, bb.min[2] - 20));
    const path = sweep(crop, off.map((v) => -v) as V3, 30, 0.5);
    assert.ok(r.solid.intersect(path).volume() < 0.5, `${r.solid.intersect(path).volume()} mm³ in the way`);
    // the pocket: empty at the magnet, with material round it
    const pt = profile.points.beak, a = pt.axis;
    const at = (d: number): V3 => [pt.center[0] + a[0] * d, pt.center[1] + a[1] * d, pt.center[2] + a[2] * d];
    const probe = (p: V3, r0: number) => r.solid.intersect(Manifold.sphere(r0, 16).translate(p)).volume();
    assert.ok(probe(at(2.5), 1.5) < 0.01, 'the pocket is not open');
    // past the floor (and past the pointed roof on it, when there is one) there is plastic
    assert.ok(probe(at(4.2 + 0.2 + 0.1 + (r.roof?.height ?? 0) + 0.7), 0.4) > 0.1, 'no floor under the pocket');
  });
}
