import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold } from '../src/fit.ts';
import { naturalFit } from '../src/natural-fit.ts';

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
