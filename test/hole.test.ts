// The magnet-hole tool: asked for a dome, an open hole on a face that prints
// facing down gets one, so it needs no support inside; one on a face that
// prints facing up, or an embedded cavity, keeps its flat end. Without the
// ask (the holes are cut in the characters themselves) the end is flat.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMagnetHole } from '../src/hole.ts';
import { fromManifold, manifold } from '../src/fit.ts';

async function block() {
  const { Manifold } = await manifold();
  const m = Manifold.cube([30, 30, 20], true).translate([0, 0, 10]);
  return { m, mesh: fromManifold(m) };
}

test('an open hole under a part gets a dome when asked; one on top, an embedded one, or one not asked does not', async () => {
  const { Manifold } = await manifold();
  const { m, mesh } = await block();
  const spec = { diameter: 6, thickness: 3, mode: 'open' as const, dome: 'pointed' as const };
  const under = await addMagnetHole(m, mesh, { ...spec, point: [0, 0, -1] });
  assert.deepEqual(under.point.axis.map((v) => Math.round(v)), [0, 0, -1]);
  assert.ok(under.roof?.full && Math.abs(under.roof.height - 3) < 0.01, JSON.stringify(under.roof));
  // empty up the middle to near the roof's point, plastic just past it
  const ball = (z: number) => under.model.intersect(Manifold.sphere(0.3, 16).translate([0, 0, z])).volume();
  assert.ok(ball(3.1 + 2.2) < 1e-4, 'the roof is open');
  assert.ok(ball(3.1 + 3 + 1) > 0.05, 'plastic over the point');
  const cone = (Math.PI * 9 * 3) / 3, cyl = Math.PI * 9 * 3.1;
  assert.ok(Math.abs(m.volume() - under.model.volume() - cyl - cone) < 0.1 * cone, `took ${m.volume() - under.model.volume()} mm³`);

  const top = await addMagnetHole(m, mesh, { ...spec, point: [0, 0, 21] });
  assert.equal(top.roof?.height, 0, 'a hole opening upward has no ceiling to roof');
  assert.ok(Math.abs(m.volume() - top.model.volume() - cyl) < 1);
  const flat = await addMagnetHole(m, mesh, { diameter: 6, thickness: 3, mode: 'open', point: [0, 0, -1] });
  assert.equal(flat.roof, undefined);
  assert.ok(Math.abs(m.volume() - flat.model.volume() - cyl) < 1);
  const embedded = await addMagnetHole(m, mesh, { ...spec, mode: 'embedded', point: [0, 0, -1] });
  assert.equal(embedded.roof, undefined);

  // a rounded dome 2 mm over the magnet (1.9 past the hole's end, which has 0.1 mm of play): a half ellipsoid
  const round = await addMagnetHole(m, mesh, { ...spec, dome: 'rounded', domeRise: 2, point: [0, 0, -1] });
  assert.ok(round.roof?.full && Math.abs(round.roof.height - 1.9) < 0.01, JSON.stringify(round.roof));
  const half = (2 / 3) * Math.PI * 9 * 1.9;
  assert.ok(Math.abs(m.volume() - round.model.volume() - cyl - half) < 0.1 * half, `took ${m.volume() - round.model.volume()} mm³, ${cyl + half} expected`);
  assert.ok(round.model.intersect(Manifold.sphere(0.3, 16).translate([0, 0, 3.1 + 1.9 + 0.5])).volume() > 0.05, 'plastic over the peak');

  // a thin plate: the roof is cut flat lower down, keeping 0.8 mm over it
  const plate = Manifold.cube([30, 30, 5.5], true).translate([0, 0, 2.75]);
  const thin = await addMagnetHole(plate, fromManifold(plate), { ...spec, point: [0, 0, -1] });
  assert.ok(thin.roof && !thin.roof.full && thin.roof.height > 0.5 && thin.roof.height < 5.5 - 3.1 - 0.8 + 0.01, JSON.stringify(thin.roof));
  const lid = Manifold.cube([8, 8, 0.75], true).translate([0, 0, 5.5 - 0.375]);
  assert.ok(Math.abs(thin.model.intersect(lid).volume() - lid.volume()) < 0.01, 'the plate over the roof is whole');
});
