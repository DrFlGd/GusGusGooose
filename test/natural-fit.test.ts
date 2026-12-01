import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold } from '../src/fit.ts';
import { naturalFit, naturalGrab } from '../src/natural-fit.ts';

// the stand-in goose of clothing.test.ts: a fat body, a thin neck at its front (-y), a head with a beak
async function bird() {
  const { Manifold } = await manifold();
  const body = Manifold.sphere(30, 64).scale([1, 1.4, 1]).translate(0, 0, 40);
  const neck = Manifold.cylinder(60, 7, 7, 48, false).translate(0, -20, 60);
  const head = Manifold.sphere(13, 48).translate(0, -20, 120);
  const beak = Manifold.cylinder(22, 5, 2, 32, false).rotate([90, 0, 0]).translate(0, -22, 118);
  return Manifold.union([body, neck, head, beak]);
}

// a garment: a tube 40 mm tall with 4 mm walls and a round sleeve on each side
async function tube() {
  const { Manifold } = await manifold();
  const wall = Manifold.cylinder(40, 26, 26, 96, false).subtract(Manifold.cylinder(42, 22, 22, 96, false).translate(0, 0, -1));
  const sleeves = [1, -1].map((side) => Manifold.sphere(7, 32).translate(side * 28, 0, 24).subtract(Manifold.cylinder(42, 22, 22, 96, false).translate(0, 0, -1)));
  return Manifold.union([wall, ...sleeves]);
}

test('a garment with room for the body keeps its shape exactly, only scaled', async () => {
  const goose = await bird(), g = await tube();
  // twice the size and centred on the body: the inside (44 mm radius) clears the body (42 mm at its longest)
  const r = await naturalFit(g, goose, { size: 2.2, bottom: 20, back: 20, floor: 0 });
  assert.equal(r.solid.status(), 'NoError');
  assert.equal(r.mostNeeded, 0);
  assert.ok(Math.abs(r.solid.volume() / (g.volume() * 2.2 ** 3) - 1) < 0.01, `volume ${r.solid.volume()} against ${g.volume() * 2.2 ** 3}`);
  const bb = r.solid.boundingBox(), gb = g.boundingBox();
  for (let a = 0; a < 3; a++) assert.ok(Math.abs((bb.max[a] - bb.min[a]) - 2.2 * (gb.max[a] - gb.min[a])) < 0.2, `axis ${a}`);
});

test('covering: the wall is pushed out over the body, clear of it, in one piece, and the front keeps its shape', async () => {
  const goose = await bird(), g = await tube();
  const r = await naturalFit(g, goose, { size: 1, bottom: 30, floor: 0 });
  assert.equal(r.solid.status(), 'NoError');
  assert.equal(r.solid.decompose().length, 1);
  assert.ok(r.solid.intersect(goose).volume() < 2, `overlaps the body by ${r.solid.intersect(goose).volume()} mm³`);
  assert.deepEqual(r.span.map(Math.round), [30, 70]);
  // the body reaches 42 mm behind its centre: the garment's back has gone out past it
  assert.ok(r.solid.boundingBox().max[1] > 42, `back at ${r.solid.boundingBox().max[1]}`);
  assert.ok(r.mostNeeded > 30);
  assert.equal(r.opened, 0);
  // drop-on: part way up (the garment lifted 12 and 25 mm, which is the goose lowered by as much) it still clears the body
  for (const lift of [12, 25]) {
    const caught = r.solid.intersect(goose.translate(0, 0, -lift)).volume();
    assert.ok(caught < 2, `lifted ${lift} mm, the body catches the garment by ${caught} mm³`);
  }
});

test('opening: past the cap the wall is cut away where the body comes through, and the rest is left alone', async () => {
  const goose = await bird(), g = await tube();
  const covered = await naturalFit(g, goose, { size: 1, bottom: 30, floor: 0 });
  const r = await naturalFit(g, goose, { size: 1, bottom: 30, floor: 0, maxPush: 3 });
  assert.equal(r.solid.status(), 'NoError');
  assert.equal(r.solid.decompose().length, 1);
  assert.ok(r.opened > 100, `opened ${r.opened} mm²`);
  assert.ok(r.solid.intersect(goose).volume() < 2);
  assert.ok(r.solid.volume() < 0.9 * covered.solid.volume());
  // the garment no longer reaches the back of the body: the body comes out of it
  assert.ok(r.solid.boundingBox().max[1] < 30, `back at ${r.solid.boundingBox().max[1]}`);
  // the front is where the model put it: the tube's front wall, 26 mm ahead of the neck's centre, within the cap
  const frontY = r.solid.boundingBox().min[1];
  assert.ok(frontY < -20 - 26 + 0.5 && frontY > -20 - 26 - 3.5, `front at ${frontY}`);
});

// the height span of what the solid has beyond x = `from` (a sleeve of the tube)
function spanBeyond(solid: Awaited<ReturnType<typeof tube>>, from: number): [number, number] {
  const bb = solid.trimByPlane([1, 0, 0], from).boundingBox();
  return [bb.min[2], bb.max[2]];
}

test('a pulled patch slides along the body, the fabric round it follows, and the edges stay', async () => {
  const goose = await bird(), g = await tube();
  const base = await naturalFit(g, goose, { size: 1, bottom: 30, floor: 0 });
  // the sleeve on the goose's left (the model's +x: a quarter turn from its front), 24 mm up the model
  const handle = { angle: 90, z: 54, size: 9, up: 8 };
  const r = await naturalFit(g, goose, { size: 1, bottom: 30, floor: 0, handles: [handle] });
  assert.equal(r.solid.status(), 'NoError');
  assert.equal(r.solid.decompose().length, 1);
  assert.ok(r.solid.intersect(goose).volume() < 2, `overlaps the body by ${r.solid.intersect(goose).volume()} mm³`);
  const was = spanBeyond(base.solid, 38), now = spanBeyond(r.solid, 38);
  // (higher up the body is narrower, so less of the sleeve stands beyond the plane: its middle says how far it went)
  const rise = (now[0] + now[1]) / 2 - (was[0] + was[1]) / 2;
  assert.ok(rise > 5.5 && rise < 10, `the sleeve went from ${was} to ${now}`);
  // the sleeve on the other side has not moved, and the garment still reaches from 30 to 70
  const other = [base.solid, r.solid].map((s) => { const bb = s.trimByPlane([-1, 0, 0], 38).boundingBox(); return [bb.min[2], bb.max[2]]; });
  assert.ok(Math.abs(other[0][0] - other[1][0]) < 0.3 && Math.abs(other[0][1] - other[1][1]) < 0.3, `the other sleeve moved: ${other}`);
  const bb = r.solid.boundingBox();
  assert.ok(Math.abs(bb.min[2] - 30) < 0.3 && Math.abs(bb.max[2] - 70) < 0.3, `edges at ${bb.min[2]} and ${bb.max[2]}`);
  // the handle's mark is on the sleeve where it is now
  assert.ok(r.handles?.[0] && Math.abs(r.handles[0][2] - 62) < 0.5 && r.handles[0][0] > 30, `mark at ${r.handles?.[0]}`);
  // a click on the pulled sleeve grabs the fabric that is there: the same place on the model as before the pull
  const grabbed = naturalGrab(g, goose, { size: 1, bottom: 30, floor: 0, handles: [handle] }, [34, -20, 62], true);
  assert.ok(Math.abs(grabbed.angle - 90) < 1 && Math.abs(grabbed.z - 54) < 0.5, `grabbed ${JSON.stringify(grabbed)}`);
  const plain = naturalGrab(g, goose, { size: 1, bottom: 30, floor: 0 }, [0, 10, 50]);
  assert.ok(Math.abs(plain.angle - 180) < 1 && plain.z === 50, `grabbed ${JSON.stringify(plain)}`);
});

test('a held patch keeps its own size where the wall round it is drawn out, and the goose still fits under it', async () => {
  const goose = await bird();
  const { Manifold } = await manifold();
  // the tube with two pins on its back, 10 mm apart up the wall and standing 10 mm proud
  const pin = (z: number) => Manifold.cylinder(12, 1.5, 1.5, 24, false).rotate([-90, 0, 0]).translate(0, 24, z);
  const g = Manifold.union([await tube(), pin(20), pin(30)]);
  const opts = { size: 1, bottom: 30, floor: 0 };
  // how far apart the pins' tips are: what stands beyond a plane 7 mm outside the pushed back wall
  const apart = (solid: typeof g) => {
    const tips = solid.trimByPlane([0, 0.78, 0.62], 70).decompose().map((t) => t.boundingBox());
    assert.equal(tips.length, 2, `${tips.length} pieces stand proud of the back`);
    const mid = tips.map((b) => [0, 1, 2].map((a) => (b.min[a] + b.max[a]) / 2));
    return Math.hypot(mid[0][0] - mid[1][0], mid[0][1] - mid[1][1], mid[0][2] - mid[1][2]);
  };
  const pushed = await naturalFit(g, goose, opts);
  const held = await naturalFit(g, goose, { ...opts, handles: [{ angle: 180, z: 55, size: 12, keep: true }] });
  assert.equal(held.solid.status(), 'NoError');
  assert.equal(held.solid.decompose().length, 1);
  assert.ok(held.solid.intersect(goose).volume() < 2, `overlaps the body by ${held.solid.intersect(goose).volume()} mm³`);
  for (const lift of [12, 25]) assert.ok(held.solid.intersect(goose.translate(0, 0, -lift)).volume() < 2, `lifted ${lift} mm, the body catches it`);
  assert.ok(held.notes.some((n) => n.includes('kept in its own shape')), held.notes.join('; '));
  // drawn out with the wall, the pins end up further apart than they were made; held, they stay 10 mm apart
  const stretched = apart(pushed.solid), kept = apart(held.solid);
  assert.ok(stretched > 11.2 && Math.abs(kept - 10) < 0.8, `the pins are ${kept.toFixed(1)} mm apart held and ${stretched.toFixed(1)} mm pushed`);
});
