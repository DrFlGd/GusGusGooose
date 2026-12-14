import { test } from 'node:test';
import assert from 'node:assert/strict';
import { axesFrom, fitAccessory, freeMatrix, manifold, placementMatrix, standFrame, type FitProfile, type V3 } from '../src/fit.ts';
import { applyMatrix, prepareAccessory } from '../src/prepare.ts';
import { buildFlat, DEFAULT_FLAT, svgDesign } from '../src/flat.ts';

const near = (a: ArrayLike<number>, b: ArrayLike<number>, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tol;

test('a free move and turn: nothing at zero, turns about the model\'s own middle, moves along the character\'s axes', () => {
  const pt = { center: [10, 20, 30] as V3, axis: [0.3, 0.1, 0.95] as V3 };
  const start = placementMatrix(pt, { sink: 2, spin: 30, offset: [0, 0] });
  const axes = axesFrom([0.5, -0.86, 0]);
  const centre: V3 = [1, 2, 6];
  const zero = freeMatrix(start, centre, axes, { move: [0, 0, 0], turn: [0, 0, 0] });
  zero.forEach((v, i) => assert.ok(Math.abs(v - start[i]) < 1e-9));
  // the right axis is forward × up, so the goose's right wing is on its right
  assert.ok(near(axes.right, [-0.86 / Math.hypot(0.5, 0.86), -0.5 / Math.hypot(0.5, 0.86), 0], 1e-9));
  // turned any way, the model's middle stays put
  const turned = freeMatrix(start, centre, axes, { move: [0, 0, 0], turn: [40, -25, 15] });
  assert.ok(near(applyMatrix(turned, centre), applyMatrix(start, centre), 1e-9));
  // a turn of 90° about up takes the right axis onto forward (toward the left seen from above), at the middle
  const quarter = freeMatrix(start, centre, axes, { move: [0, 0, 0], turn: [90, 0, 0] });
  const c = applyMatrix(start, centre);
  const before = applyMatrix(start, centre).map((v, i) => v + axes.right[i]) as V3;
  // find a model point that sat one mm to the right of the middle at the start, and see where it goes
  const inv = invert(start);
  const local = applyMatrix(inv, before);
  const after = applyMatrix(quarter, local);
  assert.ok(near(after, c.map((v, i) => v + axes.forward[i]), 1e-9), `went to ${after}`);
  // tip forward takes the top toward the beak
  const tipped = freeMatrix(start, centre, axes, { move: [0, 0, 0], turn: [0, 90, 0] });
  const above = applyMatrix(inv, c.map((v, i) => v + axes.up[i]));
  assert.ok(near(applyMatrix(tipped, above), c.map((v, i) => v + axes.forward[i]), 1e-9));
  // lean right takes the top toward the right
  const leant = freeMatrix(start, centre, axes, { move: [0, 0, 0], turn: [0, 0, 90] });
  assert.ok(near(applyMatrix(leant, above), c.map((v, i) => v + axes.right[i]), 1e-9));
  // a move goes along right, forward and up
  const moved = freeMatrix(start, centre, axes, { move: [3, -2, 5], turn: [0, 0, 0] });
  const want = c.map((v, i) => v + 3 * axes.right[i] - 2 * axes.forward[i] + 5 * axes.up[i]);
  assert.ok(near(applyMatrix(moved, centre), want, 1e-9));
});

test('prepare keeps the puck and the plug apart from the model, in the same frame', async () => {
  const { Manifold } = await manifold();
  const raw = Manifold.cube([20, 6, 2], false).translate(3, -5, 9);
  const p = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', puck: { diameter: 8, height: 4 } });
  assert.ok(p.mount, 'no mount');
  // the body and the mount make the whole
  const joined = p.body.add(p.mount!);
  assert.ok(Math.abs(joined.volume() - p.solid.volume()) < 1e-3, `${joined.volume()} vs ${p.solid.volume()}`);
  assert.ok(Math.abs(p.body.volume() - raw.volume()) < 1e-3, 'the body is not the model alone');
  // the puck is on the magnet: centred on the origin, its base at z = 0
  const mb = p.mount!.boundingBox();
  assert.ok(Math.abs((mb.min[0] + mb.max[0]) / 2) < 0.05 && Math.abs((mb.min[1] + mb.max[1]) / 2) < 0.05 && Math.abs(mb.min[2]) < 1e-6);
  // a plain plug is a mount too, on the magnet
  const plug = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', plug: { diameter: 2, height: 1 } });
  assert.ok(plug.mount && Math.abs(plug.body.volume() - raw.volume()) < 1e-3);
  // without a puck or plug, the body is the whole and there is no mount
  const plain = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox' });
  assert.equal(plain.mount, undefined);
  assert.equal(plain.body, plain.solid);
});

test('a crop cuts the model before anything is added, and says where its plane is in the prepared frame', async () => {
  const { Manifold } = await manifold();
  // a 10 × 10 × 30 post: cut 12 mm up and keep the top
  const raw = Manifold.cube([10, 10, 30], false).translate(5, 5, 5);
  const p = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', crop: { axis: 'z', at: 12, tilt: [0, 0], keep: 'high' } });
  assert.ok(Math.abs(p.size[2] - 18) < 0.01, `height ${p.size[2]}`);
  assert.ok(Math.abs(p.crop!.removed - 1200) < 0.5);
  assert.equal(p.crop!.length, 30);
  // the plane is at the new base, facing up (toward the part kept)
  assert.ok(Math.abs(p.crop!.point[2]) < 0.01 && near(p.crop!.normal, [0, 0, 1]));
  // keep the bottom instead: 12 mm tall, the plane at its top facing down
  const low = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', crop: { axis: 'z', at: 12, tilt: [0, 0], keep: 'low' } });
  assert.ok(Math.abs(low.size[2] - 12) < 0.01);
  assert.ok(Math.abs(low.crop!.point[2] - 12) < 0.01 && near(low.crop!.normal, [0, 0, -1]));
  // leaned 45°, the cut takes a wedge: the kept volume is the same as a level cut through the middle line's point
  const lean = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', crop: { axis: 'z', at: 15, tilt: [45, 0], keep: 'high' } });
  assert.ok(Math.abs(lean.solid.volume() - 1500) < 0.5, `${lean.solid.volume()}`);
  // a cut right along a face (the top of a stand) leaves no skin of it behind
  const stand = Manifold.union([Manifold.cube([26, 26, 3], false).translate(-13, -13, 0), Manifold.cylinder(20, 3, 3, 32, false).translate(0, 0, 2)]);
  const off = await prepareAccessory(stand, { down: '-z', scale: 1, centre: 'bbox', crop: { axis: 'z', at: 3, tilt: [0, 0], keep: 'high' } });
  assert.ok(off.size[0] < 6.01, `the stand's top is still there: ${off.size}`);
  // a crop that keeps nothing leaves the model whole and says so
  const none = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', crop: { axis: 'z', at: 40, tilt: [0, 0], keep: 'high' } });
  assert.ok(Math.abs(none.solid.volume() - 3000) < 1e-3 && none.warnings.some((w) => /keeps nothing/.test(w)));
  // with a puck under it, the crop still comes first: the puck goes under the cut face
  const puck = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', crop: { axis: 'z', at: 12, tilt: [0, 0], keep: 'high' }, puck: { diameter: 6, height: 3 } });
  assert.ok(Math.abs(puck.crop!.point[2] - 3) < 0.01, `plane at ${puck.crop!.point[2]}`);
});

test('a free fit joins the model to its plug, which stays square on the magnet', async () => {
  const { Manifold } = await manifold();
  // a flat floor for a goose with a magnet point facing up
  const goose = Manifold.cube([80, 80, 10], true).translate(0, 0, -5);
  const profile: FitProfile = { clearance: 0.2, pocketRadialClearance: 0, pocketAxialClearance: 0.1, magnetThickness: 2, points: { top: { center: [0, 0, 0], axis: [0, 0, 1], diameter: 6, depth: 2 } as never } };
  const raw = Manifold.cube([16, 4, 12], false);
  const p = await prepareAccessory(raw, { down: '-z', scale: 1, centre: 'bbox', puck: { diameter: 10, height: 4 } });
  const pt = profile.points.top;
  const pl = { point: 'top', sink: 0, spin: 0, offset: [0, 0] as [number, number] };
  const bb = p.body.boundingBox();
  const centre: V3 = [0, 1, 2].map((i) => (bb.min[i] + bb.max[i]) / 2) as V3;
  const axes = axesFrom([0, 1, 0]);
  // leaned 20° right and lifted 1 mm: still on the plug, one body, and the plug is level on the magnet
  const model = freeMatrix(placementMatrix(pt, pl), centre, axes, { move: [0, 0, 1], turn: [0, 0, 20] });
  const r = await fitAccessory(goose, p.body, profile, { ...pl, model }, p.mount);
  assert.equal(r.bodies, 1, r.warnings.join('; '));
  assert.ok(!r.warnings.some((w) => /plug/.test(w)));
  const fb = r.solid.boundingBox();
  assert.ok(Math.abs(fb.min[2] - 0.2) < 0.05, `the base is at ${fb.min[2]}`); // the plug's base, not tilted into the floor
  // moved well off the plug: two bodies and a warning that names it
  const away = freeMatrix(placementMatrix(pt, pl), centre, axes, { move: [25, 0, 0], turn: [0, 0, 0] });
  const r2 = await fitAccessory(goose, p.body, profile, { ...pl, model: away }, p.mount);
  assert.ok(r2.warnings.some((w) => /does not reach the plug/.test(w)), r2.warnings.join('; '));
  void standFrame;
});

test('a picture keeps its puck apart as well', async () => {
  const design = svgDesign([{ contours: [[0, 0, 40, 0, 40, 20, 0, 20]], fill: '#cc0000' }]);
  for (const orientation of ['flat', 'standing'] as const) {
    for (const attach of ['back', 'bottom'] as const) {
      if (orientation === 'flat' && attach === 'bottom') continue;
      const r = await buildFlat(design, { ...DEFAULT_FLAT, width: 30, mount: { kind: 'puck', orientation, attach, diameter: 10, height: 4 } });
      assert.ok(r.mount, `${orientation}/${attach}: no mount`);
      const joined = r.body.add(r.mount!);
      assert.ok(Math.abs(joined.volume() - r.solid.volume()) < 1e-2, `${orientation}/${attach}: ${joined.volume()} vs ${r.solid.volume()}`);
      const mb = r.mount!.boundingBox();
      assert.ok(Math.abs((mb.min[0] + mb.max[0]) / 2) < 0.05 && Math.abs((mb.min[1] + mb.max[1]) / 2) < 0.05, `${orientation}/${attach}: the puck is off the magnet`);
    }
  }
  const none = await buildFlat(design, { ...DEFAULT_FLAT, width: 30, mount: { kind: 'none', orientation: 'flat', diameter: 10, height: 4 } });
  assert.equal(none.mount, undefined);
  assert.equal(none.body, none.solid);
});

function invert(m: number[]): number[] {
  // a rigid transform: the transpose of the turn, and the move taken back through it
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const t = applyMatrix(r, [m[12], m[13], m[14]]);
  r[12] = -t[0]; r[13] = -t[1]; r[14] = -t[2];
  return r;
}
