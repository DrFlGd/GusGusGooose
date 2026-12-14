import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold } from '../src/fit.ts';
import { naturalFit, naturalGrab } from '../src/natural-fit.ts';
import { floorHeight, trimGarment } from '../src/clothing.ts';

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

test('each handle goes where it was sent whatever the others do, and one that is not slid holds its part', async () => {
  const goose = await bird(), g = await tube();
  const opts = { size: 1, bottom: 30, floor: 0 };
  // where a mark is on the fabric: degrees round the axis (through the neck, at y = -20) from the front, and its height
  const where = (m: [number, number, number] | null | undefined) => [((Math.atan2(m![1] + 20, m![0]) * 180) / Math.PI + 90 + 360) % 360, m![2]];
  // two handles 30 degrees apart on the back (14 mm of fabric): each is well inside the ring of the other's pull
  const a = { angle: 150, z: 50, size: 6, up: 6 }, b = { angle: 180, z: 50, size: 6, up: -4, around: 4 };
  const alone = await naturalFit(g, goose, { ...opts, handles: [a] });
  const both = await naturalFit(g, goose, { ...opts, handles: [a, b] });
  assert.equal(both.solid.status(), 'NoError');
  assert.equal(both.solid.decompose().length, 1);
  const [wa, wb] = both.handles!.map(where);
  assert.ok(Math.abs(wa[0] - 150) < 0.5 && Math.abs(wa[1] - 56) < 0.2, `the first handle is at ${wa}`);
  // 4 mm round a wall of 26 mm radius is 8.8 degrees
  assert.ok(Math.abs(wb[0] - 188.8) < 0.5 && Math.abs(wb[1] - 46) < 0.2, `the second handle is at ${wb}`);
  // the first handle is where it was before the second was added
  const was = where(alone.handles![0]);
  assert.ok(Math.abs(was[0] - wa[0]) < 0.5 && Math.abs(was[1] - wa[1]) < 0.2, `the first handle went from ${was} to ${wa}`);

  // the first pull alone takes the fabric at the second handle's place along with it
  const dragged = naturalGrab(g, goose, { ...opts, handles: [a] }, [26 * Math.cos(Math.PI / 2), -20 + 26, 51.5], true);
  assert.ok(Math.abs(dragged.angle - 180) < 2 && dragged.up > 1, `the fabric there: ${JSON.stringify(dragged)}`);
  // a handle put on it without a slide holds it where it was
  const pinned = await naturalFit(g, goose, { ...opts, handles: [a, { angle: 180, z: 50, size: 6 }] });
  const [pa, pb] = pinned.handles!.map(where);
  assert.ok(Math.abs(pa[1] - 56) < 0.2 && Math.abs(pb[0] - 180) < 0.5 && Math.abs(pb[1] - 50) < 0.2, `pulled to ${pa}, held at ${pb}`);
  assert.ok(pinned.notes.some((n) => /1 patch slid along the body, 1 held where it was/.test(n)), pinned.notes.join('; '));
  // a handle that takes hold of fabric the others have slid starts with that slide, so it stays where it is
  const held = await naturalFit(g, goose, { ...opts, handles: [a, { angle: dragged.angle, z: dragged.z, size: 6, up: dragged.up, around: dragged.around }] });
  const hb = where(held.handles![1]);
  assert.ok(Math.abs(hb[1] - 51.5) < 0.3 && Math.abs(hb[0] - 180) < 1, `it is at ${hb}`);

  // two handles on one spot sent different ways have no answer: both still pull, as they did
  const clash = await naturalFit(g, goose, { ...opts, handles: [a, { ...a, up: -3 }] });
  assert.equal(clash.solid.status(), 'NoError');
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

// a plain collar: a ring 16 mm tall, 9 mm inside (the neck is 7) and 3 mm thick, standing round the neck under the head
async function collar() {
  const { Manifold } = await manifold();
  return Manifold.cylinder(16, 12, 12, 96, false).subtract(Manifold.cylinder(18, 9, 9, 96, false).translate(0, 0, -1));
}
// how much of a solid lies within `r` of the neck's axis
async function withinNeck(solid: Awaited<ReturnType<typeof collar>>, r: number) {
  const { Manifold } = await manifold();
  return solid.intersect(Manifold.cylinder(300, r, r, 96, false).translate(0, -20, 0)).volume();
}
const ON_NECK = { size: 1, bottom: 80, top: 200, floor: 0, maxPush: Infinity };

test('the gap at the neck widens the collar all round; the spread opens only its top', async () => {
  const goose = await bird(), g = await collar();
  const plain = await naturalFit(g, goose, ON_NECK);
  assert.equal(plain.mostNeeded, 0);
  // 9 mm inside: a third of the wall is within 10 mm of the axis
  assert.ok(await withinNeck(plain.solid, 10) > 250);
  const wide = await naturalFit(g, goose, { ...ON_NECK, collarGap: 3, neckSpreadHeight: 16 });
  assert.equal(wide.solid.status(), 'NoError');
  // the neck (7) and its clearance (0.4) and the gap (3): nothing is left inside 10.3 mm, at any height
  assert.ok(await withinNeck(wide.solid, 10.3) < 1, `${await withinNeck(wide.solid, 10.3)} mm³ left inside the gap`);
  assert.ok(wide.notes.some((n) => /3 mm wider all round/.test(n)), wide.notes.join(' | '));
  // the spread: wider at the top edge than at the bottom, which stays as it was
  const spread = await naturalFit(g, goose, { ...ON_NECK, neckSpread: 4, neckSpreadHeight: 8 });
  const { Manifold } = await manifold();
  const band = (s: typeof spread.solid, z: number) => s.intersect(Manifold.cube([100, 100, 2], true).translate(0, -20, z));
  assert.ok(await withinNeck(band(plain.solid, 94.5), 10.2) > 100);
  assert.ok(await withinNeck(band(spread.solid, 94.5), 10.2) < 1, `the top edge is opened out (${await withinNeck(band(spread.solid, 94.5), 10.2)} mm³ left)`);
  const [low, lowPlain] = [await withinNeck(band(spread.solid, 81.5), 11), await withinNeck(band(plain.solid, 81.5), 11)];
  assert.ok(Math.abs(low - lowPlain) < 0.1 * lowPlain, `the bottom edge is as it was (${low} against ${lowPlain} mm³)`);
});

test('the head\'s room behind the neck: the front stays where the model put it, and the collar still goes on over the head', async () => {
  const goose = await bird(), g = await collar();
  const plain = await naturalFit(g, goose, ON_NECK);
  const drop = await naturalFit(g, goose, { ...ON_NECK, collar: 'drop' });
  const back = await naturalFit(g, goose, { ...ON_NECK, collar: 'back' });
  assert.equal(back.solid.status(), 'NoError');
  assert.equal(back.solid.decompose().length, 1);
  const front = (r: typeof plain) => r.solid.boundingBox().min[1], rear = (r: typeof plain) => r.solid.boundingBox().max[1];
  // dropping straight on pushes the front out to the beak's tip; with the room behind, the front is the model's own
  assert.ok(front(drop) < front(plain) - 10, `drop-on front at ${front(drop)}`);
  assert.ok(Math.abs(front(back) - front(plain)) < 0.3, `front at ${front(back)} against ${front(plain)}`);
  assert.ok(rear(back) > rear(plain) + 10, `back at ${rear(back)}`);
  // the way on: held forward by `forward` it comes down over the head to `lift` above its seat, slides back there, and drops
  assert.ok(back.passage && back.passage.forward > 10 && back.passage.lift > 5);
  const { forward, lift, front: way } = back.passage!;
  const caught = (t: number, up: number) => back.solid.translate(t * Math.cos(way), t * Math.sin(way), up).intersect(goose).volume();
  for (let up = lift; up <= 70; up += 5) assert.ok(caught(forward, up) < 1, `held forward, ${up} mm up: caught by ${caught(forward, up)} mm³`);
  for (let t = 0; t <= forward; t += forward / 6) assert.ok(caught(t, lift) < 1, `sliding back, ${t.toFixed(1)} mm forward: caught by ${caught(t, lift)} mm³`);
  for (let up = 0; up <= lift; up += lift / 6) assert.ok(caught(0, up) < 1, `dropping, ${up.toFixed(1)} mm up: caught by ${caught(0, up)} mm³`);
  // the plain collar does not pass the head at all
  assert.ok(plain.solid.translate(0, 0, 30).intersect(goose).volume() > 50);
});

test('form fit follows the body under its widest part, clear of it, and splits into halves', async () => {
  const goose = await bird(), { Manifold } = await manifold();
  // a tube round the lower half of the body, which narrows below z = 40
  const g = Manifold.cylinder(40, 26, 26, 96, false).subtract(Manifold.cylinder(42, 22, 22, 96, false).translate(0, 0, -1));
  const o = { size: 1, bottom: 12, floor: 0, maxPush: Infinity };
  const drop = await naturalFit(g, goose, o);
  const form = await naturalFit(g, goose, { ...o, formFit: true });
  assert.equal(form.solid.status(), 'NoError');
  assert.ok(form.solid.intersect(goose).volume() < 2);
  assert.ok(form.notes.some((n) => /cannot slide on/.test(n)));
  // near the bottom edge the drop-on wall stands out as far as the body's widest; the form fit stays in with the body
  const low = (r: typeof drop) => r.solid.intersect(Manifold.cube([200, 200, 6], true).translate(0, 0, 16)).boundingBox();
  assert.ok(low(form).max[1] < low(drop).max[1] - 4, `back at ${low(form).max[1]} against ${low(drop).max[1]}`);
  assert.ok(low(form).max[0] < low(drop).max[0] - 2.5, `side at ${low(form).max[0]} against ${low(drop).max[0]}`);
  // it cannot come off upward in one piece, which is the point
  assert.ok(form.solid.translate(0, 0, 20).intersect(goose).volume() > 50);
  const halves = await naturalFit(g, goose, { ...o, formFit: true, split: 'sides' });
  assert.equal(halves.parts?.length, 2);
  for (const h of halves.parts!) assert.ok(h.intersect(goose).volume() < 2);
  assert.ok(!halves.notes.some((n) => /cannot slide on/.test(n)));
});

test('a closed bottom is cut off whole, whatever its thickness, so form fit leaves no bridge under the body', async () => {
  const { Manifold } = await manifold();
  const goose = await bird(), g = await tube();
  const pot = (t: number) => Manifold.union([g, Manifold.cylinder(t, 24, 24, 96, false)]);
  // how much of its hull the lowest section fills: a ring fills little, a floor (even a film of one) nearly all
  const fill = (solid: Awaited<ReturnType<typeof tube>>) => { const cs = solid.slice(solid.boundingBox().min[2] + 0.02); return cs.area() / cs.hull().area(); };
  for (const t of [0.3, 0.8, 1, 1.25, 1.3, 2, 2.4]) {
    assert.ok(Math.abs(floorHeight(pot(t)) - t) < 0.02, `a ${t} mm floor is found as ${floorHeight(pot(t))}`);
    const cut = trimGarment(pot(t), {}).garment;
    assert.ok(fill(cut) < 0.4, `a ${t} mm floor leaves the bottom ${(100 * fill(cut)).toFixed(0)}% closed`);
    assert.ok(Math.abs(cut.boundingBox().min[2] - t) < 0.15, `cut at ${cut.boundingBox().min[2]}`);
  }
  assert.equal(floorHeight(g), 0);
  // form fit carves only the body's own outline at each height: a film of floor would stay as a bridge across the bottom
  const r = await naturalFit(pot(1.25), goose, { size: 1, bottom: 30, formFit: true, split: 'sides' });
  assert.ok(r.notes.some((n) => /removed a 1\.[23] mm closed bottom/.test(n)), r.notes.join('; '));
  assert.ok(fill(r.solid) < 0.4, `the fitted bottom is ${(100 * fill(r.solid)).toFixed(0)}% closed`);
});

test('a closed bottom whose top is not flat leaves no film across the bottom', async () => {
  const { Manifold } = await manifold();
  const goose = await bird();
  // a thick-walled pot with a round bore whose bottom is a shallow cone: the floor is 2 mm at its middle and 2.8 mm at
  // the bore's wall, so cutting it off where it stops being whole leaves a ring of it inside the hem
  const bore = Manifold.union([Manifold.cylinder(60, 20, 20, 96, false).translate(0, 0, 2.8), Manifold.cylinder(0.8, 0.5, 20, 96, false).translate(0, 0, 2)]);
  const pot = Manifold.cylinder(34, 30, 30, 96, false).subtract(bore);
  // how far in from the bore's wall the material reaches at a height above the fitted bottom
  const ledge = (solid: typeof pot, h: number) => {
    const b = solid.boundingBox(), holes = (solid.slice(b.min[2] + h).toPolygons() as [number, number][][]).map((l) => { let a = 0; for (let i = 0; i < l.length; i++) { const [x, y] = l[i], [x2, y2] = l[(i + 1) % l.length]; a += x * y2 - x2 * y; } return a / 2; }).filter((a) => a < 0);
    return holes.length ? 20 - Math.sqrt(Math.max(...holes.map((a) => -a)) / Math.PI) : 20;
  };
  for (const formFit of [true, false]) {
    // round the neck, where the bird is far smaller than the bore: nothing but the floor's ring is in the body's way
    const r = await naturalFit(pot, goose, { size: 1, bottom: 75, formFit, split: 'sides', splitMagnets: 0 });
    assert.ok(r.notes.some((n) => /removed a 2\.\d mm closed bottom/.test(n)), r.notes.join('; '));
    assert.ok(r.notes.some((n) => /carved away what was left of the model's inner floor/.test(n)), r.notes.join('; '));
    for (const h of [0.1, 0.3, 0.6]) assert.ok(ledge(r.recut.whole, h) < 1.6, `${formFit ? 'form fit' : 'plain'}: ${ledge(r.recut.whole, h).toFixed(1)} mm of floor is left ${h} mm up`);
    // the wall itself is not carved: it is as thick as it was, a little above the bottom
    const wallOnly = Math.PI * (30 * 30 - 20 * 20) * (34 - 2.1); // from where the bottom was cut off
    assert.ok(r.recut.whole.volume() > 0.97 * wallOnly && r.recut.whole.volume() < wallOnly + 60, `${r.recut.whole.volume()} mm³ against a wall of ${wallOnly}`);
  }
  // a plain tube has no floor: nothing of it is carved for one
  const plain = await naturalFit(await tube(), goose, { size: 1, bottom: 30, formFit: true, split: 'sides' });
  assert.ok(!plain.notes.some((n) => /inner floor/.test(n)), plain.notes.join('; '));
});

test('loose fabric is drawn in to the body only when asked: at the front, or all round, never into the goose', async () => {
  const goose = await bird(), g = await tube();
  // a collar far too wide for the neck: inside 17.6 mm from the neck's axis, the neck 7 mm, from z=73 to 105 (under the head)
  const o = { size: 0.8, bottom: 73, floor: 0 };
  const plain = await naturalFit(g, goose, o);
  assert.equal(plain.drawn, 0);
  const pb = plain.solid.boundingBox();
  assert.ok(Math.abs(pb.min[1] + 40.8) < 0.3 && Math.abs(pb.max[1] - 0.8) < 0.3, `left alone it stands from y=${pb.min[1]} to ${pb.max[1]}`);
  // the front comes in to 1 mm off the neck's seat (7 + 0.4 clearance): 9.2 mm; the back stays where it was
  const front = await naturalFit(g, goose, { ...o, drawIn: 30 });
  assert.equal(front.solid.status(), 'NoError');
  assert.equal(front.solid.decompose().length, 1);
  assert.ok(Math.abs(front.drawn - 9.2) < 0.8, `drew in ${front.drawn} mm`);
  const fb = front.solid.boundingBox();
  assert.ok(Math.abs(fb.min[1] - (pb.min[1] + 9.2)) < 1, `the front went from y=${pb.min[1]} to ${fb.min[1]}`);
  assert.ok(Math.abs(fb.max[1] - pb.max[1]) < 0.3, `the back moved from y=${pb.max[1]} to ${fb.max[1]}`);
  assert.ok(front.solid.intersect(goose).volume() < 1, `overlaps the body by ${front.solid.intersect(goose).volume()} mm³`);
  assert.ok(front.notes.some((n) => n.includes('drew the front in')), front.notes.join('; '));
  // it is moved, not squeezed: the wall keeps its volume to within the fabric gathered at a smaller radius
  assert.ok(front.solid.volume() > 0.6 * plain.solid.volume() && front.solid.volume() < plain.solid.volume(), `volume ${front.solid.volume()} against ${plain.solid.volume()}`);
  // a smaller limit is kept
  const little = await naturalFit(g, goose, { ...o, drawIn: 4 });
  assert.ok(Math.abs(little.drawn - 4) < 0.3 && Math.abs(little.solid.boundingBox().min[1] - (pb.min[1] + 4)) < 0.6, `asked for 4 mm, drew ${little.drawn}`);
  // all round: the back comes in as well, and the sleeves with the wall
  const all = await naturalFit(g, goose, { ...o, drawIn: 30, drawWhere: 'all' });
  const ab = all.solid.boundingBox();
  assert.equal(all.solid.status(), 'NoError');
  assert.ok(Math.abs(ab.max[1] - (pb.max[1] - 9.2)) < 1 && Math.abs(ab.min[1] - (pb.min[1] + 9.2)) < 1, `all round it stands from y=${ab.min[1]} to ${ab.max[1]}`);
  assert.ok(Math.abs((ab.max[0] - ab.min[0]) - (pb.max[0] - pb.min[0] - 18.4)) < 2, `across it went from ${pb.max[0] - pb.min[0]} to ${ab.max[0] - ab.min[0]}`);
  assert.ok(all.solid.intersect(goose).volume() < 1);
  // a collar that closes on the neck no longer passes the head, and the notes say so; split in two they do not
  assert.ok(all.notes.some((n) => n.includes('check that the head still goes through')), all.notes.join('; '));
  const halves = await naturalFit(g, goose, { ...o, drawIn: 30, drawWhere: 'all', split: 'sides' });
  assert.ok(!halves.notes.some((n) => n.includes('check that the head')), halves.notes.join('; '));
  // with the collar that drops on over the head, the wall is only drawn in as far as the head and beak still pass
  const drop = await naturalFit(g, goose, { ...o, drawIn: 30, drawWhere: 'all', collar: 'drop' });
  assert.ok(drop.drawn < all.drawn - 2, `drew in ${drop.drawn} mm with the head to pass, ${all.drawn} without`);
  for (const lift of [10, 20, 30, 45]) assert.ok(drop.solid.intersect(goose.translate(0, 0, -lift)).volume() < 2, `lifted ${lift} mm it catches`);
});

test('with form fit the hem is drawn in with the front above it, though no body lies in front of it at its own height', async () => {
  const goose = await bird(), g = await tube();
  // from z=4 to 56: the body starts at z=10 and its underside is behind the neck's axis up to z=13, so over the hem's
  // first 9 mm form fit's seat is empty toward the front
  const o = { size: 1.3, bottom: 4, floor: 0, formFit: true, split: 'sides' as const, splitMagnets: 0 };
  const loose = await naturalFit(g, goose, o), drawn = await naturalFit(g, goose, { ...o, drawIn: 30 });
  assert.equal(drawn.solid.status(), 'NoError');
  assert.ok(drawn.drawn > 3, `drew in ${drawn.drawn} mm`);
  // how far the front (-y) came in, just above the hem and at the chest
  const frontAt = (r: typeof loose, z: number) => r.solid.slice(z).bounds().min[1];
  const hem = frontAt(drawn, 6) - frontAt(loose, 6), chest = frontAt(drawn, 42) - frontAt(loose, 42);
  assert.ok(chest > 3, `the front came in ${chest} mm at the chest`);
  assert.ok(hem > chest - 1.5, `the hem came in ${hem} mm under a front that came in ${chest} mm: it stands out`);
  assert.ok(drawn.solid.intersect(goose).volume() < 1);
});

// the real goose, for what stands under its body (legs) and its shoulders
async function realGoose() {
  const { readStl } = await import('../src/stl-node.ts');
  const { toManifold } = await import('../src/fit.ts');
  return toManifold(readStl(fileURLToPath(new URL('../goose/goose.stl', import.meta.url))));
}

// shorts, front at -y: a waist tube, a seat closing it and two solid legs, as a downloaded model often comes
async function shorts() {
  const { Manifold } = await manifold();
  const ring = (h: number, ro: number, ri: number) => Manifold.cylinder(h, ro, ro, 96, false).subtract(Manifold.cylinder(h + 2, ri, ri, 96, false).translate(0, 0, -1));
  const waist = ring(16, 24, 22).translate(0, 0, 10);
  const seat = Manifold.cylinder(4, 24, 24, 96, false).translate(0, 0, 6.5);
  const legs = [-1, 1].map((sx) => Manifold.cylinder(7, 9, 9, 48, false).translate(sx * 12, 0, 0));
  return Manifold.union([waist, seat, ...legs]);
}

test('leg holes: the model\'s legs are lined up with the goose\'s, the legs go through holes and the belly is covered', async () => {
  const goose = await realGoose(), g = await shorts();
  const r = await naturalFit(g, goose, { legHoles: true, floor: 0 });
  assert.equal(r.solid.status(), 'NoError');
  assert.ok(r.legs, r.notes.join('; '));
  assert.equal(r.legs!.aligned, true, r.notes.join('; '));
  assert.equal(r.legs!.centres.length, 2);
  // nothing of the goose inside the garment
  assert.ok(r.solid.intersect(goose).volume() < 1, `overlap ${r.solid.intersect(goose).volume()}`);
  // under the belly the garment closes: its section a millimetre under the floor's top covers most of the belly's outline
  const under = r.solid.slice(r.legs!.floor - 0.6).area(), belly = goose.slice(r.legs!.floor + 1.5).area();
  assert.ok(under > 0.5 * belly, `under ${under.toFixed(0)} vs belly ${belly.toFixed(0)}`);
  // split front and back, the cut goes through both legs
  const sp = await naturalFit(g, goose, { legHoles: true, floor: 0, split: 'front-back', splitMagnets: 0 });
  assert.equal(sp.parts?.length, 2);
  assert.ok(sp.notes.some((n) => n.includes('through both leg holes')), sp.notes.join('; '));
});

// a pinafore, front at -y: a tube with two strap loops from its front over to its back
async function pinafore() {
  const { Manifold } = await manifold();
  const R = 30, r = 27.6, H = 50;
  const tube = Manifold.cylinder(H, R, R, 128, false).subtract(Manifold.cylinder(H + 2, r, r, 128, false).translate(0, 0, -1));
  const strap = (x: number) => {
    const ro = Math.sqrt(R * R - x * x) - 0.2, ri = ro - 2.4;
    const ring = Manifold.cylinder(7, ro, ro, 96, true).subtract(Manifold.cylinder(9, ri, ri, 96, true)).rotate([0, 90, 0]);
    return ring.trimByPlane([0, 0, 1], -1).scale([1, 1, 0.7]).translate(x, 0, H);
  };
  return Manifold.union([tube, strap(-14), strap(14)]);
}

test('straps: found, the outfit sized by its body, and the straps drawn in when it is split', async () => {
  const goose = await realGoose(), g = await pinafore();
  const r = await naturalFit(g, goose, { floor: 0, split: 'front-back', splitMagnets: 0 });
  assert.ok(r.straps, r.notes.join('; '));
  assert.equal(r.straps!.count, 2);
  // the body's top lands where the goose narrows into its neck, not the straps' tops up the neck
  assert.ok(r.straps!.from > 88 && r.straps!.from < 108, `straps from ${r.straps!.from}`);
  assert.ok(r.drawn > 1, r.notes.join('; '));
  const off = await naturalFit(g, goose, { floor: 0, straps: 'off' });
  assert.equal(off.straps, undefined);
});
