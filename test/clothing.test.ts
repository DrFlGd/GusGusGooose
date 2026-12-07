import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold, fromManifold } from '../src/fit.ts';
import { bodyProfile, cavityProfile, contourGarment, wrapGarment, wrapFrame, neckShear, DEFAULT_GARMENT } from '../src/clothing.ts';

// a stand-in goose: a fat body (ellipsoid), a thin neck, a head with a beak sticking forward (-y)
async function bird() {
  const { Manifold } = await manifold();
  const body = Manifold.sphere(30, 64).scale([1, 1.4, 1]).translate(0, 0, 40);
  const neck = Manifold.cylinder(60, 7, 7, 48, false).translate(0, -20, 60);
  const head = Manifold.sphere(13, 48).translate(0, -20, 120);
  const beak = Manifold.cylinder(22, 5, 2, 32, false).rotate([90, 0, 0]).translate(0, -22, 118);
  return Manifold.union([body, neck, head, beak]);
}

test('body profile measures radius per angle', async () => {
  const { Manifold } = await manifold();
  const cyl = Manifold.cylinder(20, 10, 10, 96, false).translate(3, -2, 0);
  const p = bodyProfile(cyl, 5, 5, 36, [0, 0]);
  // from (0,0), the far wall of a radius-10 circle centred at (3,-2) is between 7 and 13.6 away
  const row = Array.from(p.r[0]);
  assert.ok(Math.min(...row) > 6.3 && Math.max(...row) < 13.7, `radii ${Math.min(...row)}..${Math.max(...row)}`);
  // along +x the wall is at 3 + sqrt(100 - 4)
  assert.ok(Math.abs(row[0] - (3 + Math.sqrt(96))) < 0.05, `r(0) = ${row[0]}`);
});

test('contour shirt clears the body, has no undercuts and a collar bigger than the neck', async () => {
  const goose = await bird();
  const g = await contourGarment(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4 });
  assert.equal(g.solid.status(), 'NoError');
  assert.equal(g.solid.decompose().length, 1);
  assert.ok(g.solid.volume() > 0);
  assert.ok(g.solid.intersect(goose).volume() < 2, `overlaps the body by ${g.solid.intersect(goose).volume()} mm³`);
  // every inner ring contains the ring above it
  const cav = cavityProfile(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4 });
  for (let k = 0; k + 1 < cav.inner.z.length; k++) for (let i = 0; i < cav.inner.nTheta; i++) {
    assert.ok(cav.inner.r[k][i] >= cav.inner.r[k + 1][i] - 1e-4, `undercut at ring ${k} angle ${i}`);
  }
  // collar: at least neck radius + clearance + gap everywhere
  for (const h of cav.neckRing) assert.ok(h >= 7 + 0.4 + 1 - 0.05, `collar too tight: ${h}`);
  // drop mode: the collar and every section pass the head and beak
  const drop = cavityProfile(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, collar: 'drop' });
  for (let i = 0; i < drop.inner.nTheta; i++) assert.ok(drop.hole[i] >= drop.headProjection[i] + 0.4 - 1e-3);
  assert.ok(Math.max(...drop.hole) >= Math.max(...cav.hole) - 1e-6, 'drop collar should be at least as wide as the tilt collar');
});

test('wrapping a simple sweater keeps its features and hollows it for the body', async () => {
  const { Manifold } = await manifold();
  const goose = await bird();
  // a tapered tube with a button on the front, hem at z = 0
  let sweater = Manifold.cylinder(30, 14, 10, 64, false).subtract(Manifold.cylinder(32, 12.5, 8.5, 64, false).translate(0, 0, -1));
  sweater = sweater.add(Manifold.sphere(1.5, 16).translate(0, -12, 15));
  const g = await wrapGarment(sweater, goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4 });
  assert.equal(g.mode, 'shell');
  assert.equal(g.solid.status(), 'NoError');
  assert.ok(g.solid.intersect(goose).volume() < 2, 'wrapped sweater overlaps the body');
  const bb = g.solid.boundingBox();
  assert.ok(bb.min[2] > 24 && bb.max[2] < 66.5, `z ${bb.min[2]}..${bb.max[2]}`);
  // its wall has about the sweater's thickness (thicker low down, where the sweater's own scaled shape stands off the body)
  const wall = (2 * g.solid.volume()) / g.solid.surfaceArea();
  assert.ok(wall > 1.2 && wall < 2.6, `mean wall ${wall} mm`);
  const shell = await contourGarment(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, collar: 'tilt', collarGap: 0 });
  assert.ok(g.solid.volume() > 0.6 * shell.solid.volume() && g.solid.volume() < 2 * shell.solid.volume(), `volume ${g.solid.volume()} vs shell ${shell.solid.volume()}`);
  void fromManifold;
});

test('the axis leans to the neck, and the preview frame lands the model between hem and neck', async () => {
  const { Manifold } = await manifold();
  const goose = await bird();
  // the bird's neck is 20 mm in front (-y) of its body, 40 mm above the hem
  const s = neckShear(goose, { ...DEFAULT_GARMENT, hem: 25, neck: 65 });
  assert.ok(Math.abs(s.sy + 0.5) < 0.08 && Math.abs(s.sx) < 0.05, `shear ${JSON.stringify(s)}`);
  assert.equal(neckShear(goose, { ...DEFAULT_GARMENT, hem: 25, neck: 65, axisToNeck: 0 }).sy, 0);
  // the wrapped sweater's collar moves toward the neck (the bird's shoulders still reach above the collar height, so not all the way)
  const sweater = Manifold.cylinder(30, 14, 10, 64, false).subtract(Manifold.cylinder(32, 12.5, 8.5, 64, false).translate(0, 0, -1));
  const collarY = async (axisToNeck: number) => {
    const g = await wrapGarment(sweater, goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, axisToNeck });
    assert.ok(g.solid.intersect(goose).volume() < 2, `overlaps the body with lean ${axisToNeck}`);
    const top = g.solid.slice(64.5).toPolygons().flat();
    return top.reduce((a, p) => a + p[1], 0) / top.length;
  };
  // the front stays the front (the bird faces -y) whatever the lean
  for (const axisToNeck of [0, 0.5, 1]) {
    const deg = (cavityProfile(goose, { hem: 25, neck: 65, axisToNeck }).front * 180) / Math.PI;
    const off = ((deg + 90 + 540) % 360) - 180; // signed difference from -90
    assert.ok(Math.abs(off) < 20, `front ${deg} degrees with lean ${axisToNeck}`);
  }
  const leaned = await collarY(1), straight = await collarY(0);
  assert.ok(leaned < straight - 3, `collar centre y: leaned ${leaned}, straight ${straight}`);
  const g = await wrapGarment(sweater, goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4 });
  // cropping and the preview frame
  const cav = cavityProfile(goose, { hem: 25, neck: 65 });
  const f = wrapFrame(sweater, cav, { hem: 25, neck: 65, garmentBand: [5, 25] });
  assert.ok(f.matrix.every((v) => Number.isFinite(v)));
  assert.ok(Math.abs(f.heightScale - 2) < 1e-6, `height scale ${f.heightScale}`);
  const cropped = await wrapGarment(sweater, goose, { hem: 25, neck: 65, garmentBand: [5, 25], garmentCrop: [0, 0, 0, 10] });
  assert.ok(cropped.solid.volume() > 0 && cropped.solid.volume() < g.solid.volume());
  // a neck spread opens the collar out at the top and leaves the hem alone
  const spreadCav = cavityProfile(goose, { hem: 25, neck: 65, neckSpread: 4, neckSpreadHeight: 15 }), plainCav = cavityProfile(goose, { hem: 25, neck: 65 });
  const last = spreadCav.inner.r.length - 1;
  assert.ok(spreadCav.inner.r[last][0] - plainCav.inner.r[last][0] > 3.5, 'collar ring should be about 4 mm wider');
  assert.ok(Math.abs(spreadCav.inner.r[0][0] - plainCav.inner.r[0][0]) < 1e-6, 'hem ring should be unchanged');
  // a liner adds a smooth layer under the model: more material, still clear of the body, one piece
  const lined = await wrapGarment(sweater, goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, liner: 1.2 });
  assert.ok(lined.solid.volume() > g.solid.volume() * 1.3, `lined ${lined.solid.volume()} vs plain ${g.solid.volume()}`);
  assert.ok(lined.solid.intersect(goose).volume() < 2, 'liner overlaps the body');
  assert.equal(lined.solid.decompose().length, 1);
});

test('a split form-fit shirt comes as two halves with magnet pockets', async () => {
  const goose = await bird();
  // its wall is 1.5 mm, too thin for a 3 mm disc: the magnets sit in pads here
  const g = await contourGarment(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, formFit: true, split: 'sides', splitMagnets: 2, splitPads: true });
  assert.ok(g.parts && g.parts.length === 2, `parts: ${g.parts?.length}`);
  for (const p of g.parts!) assert.equal(p.status(), 'NoError');
  // the halves together are the whole, and no half crosses the cut plane (x = 0 for this bird, whose front is -y)
  const whole = g.parts![0].add(g.parts![1]);
  assert.ok(Math.abs(whole.volume() - g.solid.volume()) < 1, `halves ${whole.volume()} vs whole ${g.solid.volume()}`);
  const [a, b] = g.parts!.map((p) => p.boundingBox());
  assert.ok((a.max[0] < 0.5 && b.min[0] > -0.5) || (b.max[0] < 0.5 && a.min[0] > -0.5), `halves overlap in x: ${a.min[0]}..${a.max[0]} and ${b.min[0]}..${b.max[0]}`);
  assert.ok(g.warnings.some((w) => w.includes('4 magnet pockets')), g.warnings.join('; '));
  // form fit follows the body in: below the bird's widest point the cavity is narrower than the drop-on shape
  const snug = cavityProfile(goose, { hem: 25, neck: 65, formFit: true }), loose = cavityProfile(goose, { hem: 25, neck: 65 });
  const mean = (row: Float32Array) => Array.from(row).reduce((a, v) => a + v, 0) / row.length;
  assert.ok(mean(snug.inner.r[0]) < mean(loose.inner.r[0]) - 2, `hem ring: form fit ${mean(snug.inner.r[0])} vs drop-on ${mean(loose.inner.r[0])}`);
  assert.ok(g.solid.intersect(goose).volume() < 2, 'form fit overlaps the body');
});

test('a split garment is two bodies, and its mesh divides at the cut into the halves, each an object of its own in the 3MF', async () => {
  const goose = await bird();
  const { toManifold } = await import('../src/fit.ts');
  const { naturalFit } = await import('../src/natural-fit.ts');
  const { write3mfParts } = await import('../src/threemf-write.ts');
  const { parse3mf } = await import('../src/threemf-parse.ts');
  const { halvesOfMesh } = await import('../src/clothing.ts');
  const { Manifold } = await manifold();
  const tube = Manifold.cylinder(40, 26, 26, 96, false).subtract(Manifold.cylinder(42, 22, 22, 96, false).translate(0, 0, -1));
  const made = [
    ['shirt, sides', await contourGarment(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, split: 'sides' })],
    ['shirt, front and back', await contourGarment(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, split: 'front-back' })],
    ['natural, sides', await naturalFit(tube, goose, { size: 1, bottom: 30, floor: 0, split: 'sides' })],
    ['natural, front and back', await naturalFit(tube, goose, { size: 1, bottom: 30, floor: 0, split: 'front-back' })],
    ['natural, front and back, back open', await naturalFit(tube, goose, { size: 1, bottom: 30, floor: 0, split: 'front-back', maxPush: 3 })],
    ['natural, the cut moved, turned and leaned', await naturalFit(tube, goose, { size: 1, bottom: 30, floor: 0, split: 'front-back', splitMove: 5, splitTurn: 20, splitLean: 15 })],
    ['shirt, the cut leaned', await contourGarment(goose, { hem: 25, neck: 65, thickness: 1.5, clearance: 0.4, split: 'sides', splitLean: -12, splitMove: -3 })],
  ] as const;
  for (const [what, g] of made) {
    assert.equal(g.parts?.length, 2, what);
    assert.ok(g.splitPlane, `${what}: no cut plane`);
    // the mesh is not the uncut solid with the pockets shut inside it: it holds the halves as bodies of their own,
    // and stays that way when it is made a solid again (as the Paint tab's Refine does)
    const bodies = g.parts!.reduce((n, p) => n + p.decompose().length, 0);
    const again = await toManifold(g.mesh);
    assert.equal(again.decompose().length, bodies, `${what}: the mesh is not the halves side by side`);
    assert.ok(Math.abs(again.volume() - g.solid.volume()) < 0.01 * g.solid.volume(), `${what}: ${again.volume()} mm³ against ${g.solid.volume()}`);
    // the mesh (what is painted and exported) divides into the same two halves, each a closed solid
    const paint = Uint8Array.from({ length: g.mesh.triangles.length / 3 }, (_, t) => t % 3);
    const halves = halvesOfMesh(g.mesh, g.splitPlane!, paint, Array.from(paint, (m) => `c${m}`));
    assert.equal(halves.length, 2);
    for (let h = 0; h < 2; h++) {
      const solid = await toManifold(halves[h].mesh);
      assert.equal(solid.status(), 'NoError', `${what}: half ${h} is not a closed solid`);
      assert.ok(Math.abs(solid.volume() - g.parts![h].volume()) < 0.01 * g.parts![h].volume(), `${what}: half ${h} is ${solid.volume()} mm³ against ${g.parts![h].volume()}`);
      assert.equal(halves[h].faceMaterial!.length, halves[h].mesh.triangles.length / 3);
      assert.ok(halves[h].perFace!.every((c, t) => c === `c${halves[h].faceMaterial![t]}`), `${what}: the paint did not stay with its faces`);
    }
    assert.equal(halves[0].mesh.triangles.length + halves[1].mesh.triangles.length, g.mesh.triangles.length);
    // in the 3MF: two objects, each in the build on its own
    const bytes = write3mfParts(halves.map((h, i) => ({ name: `half ${'AB'[i]}`, material: 0, mesh: h.mesh, faceMaterial: h.faceMaterial })), [{ name: 'a', color: '#ff0000' }, { name: 'b', color: '#00ff00' }, { name: 'c', color: '#0000ff' }], 'garment', true);
    const back = await parse3mf(bytes);
    assert.equal(back.length, 2, `${what}: ${back.length} objects in the 3MF`);
    assert.deepEqual(back.map((p) => p.mesh.triangles.length), halves.map((h) => h.mesh.triangles.length));
  }
});

test('the cut of a split garment can be moved, turned and leaned', async () => {
  const { naturalFit } = await import('../src/natural-fit.ts');
  const { splitCut } = await import('../src/clothing.ts');
  const { Manifold } = await manifold();
  const goose = await bird();
  const near = (a: number[], b: number[], what: string) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-9), `${what}: ${a} against ${b}`);
  // a garment about an upright axis at (0, -20), the goose facing -y, from 30 to 70 mm
  const cav = { centre: [0, -20] as [number, number], front: -Math.PI / 2, shear: { sx: 0, sy: 0, z0: 30 } };
  const o = { split: 'front-back' as const, hem: 30, neck: 70 };
  // plain: through the axis, its normal toward the front (half 0 is the front half)
  const plain = splitCut(cav, o);
  near(plain.normal, [0, -1, 0], 'plain normal');
  near([plain.offset, ...plain.pivot], [20, 0, -20, 50], 'plain place');
  // moved 5 mm: toward the back (+y), the same way up
  const moved = splitCut(cav, { ...o, splitMove: 5 });
  near(moved.normal, [0, -1, 0], 'moved normal');
  near([moved.offset, ...moved.pivot], [15, 0, -15, 50], 'moved place');
  // leaned 15 degrees: its top toward the back, about the axis at mid height
  const leaned = splitCut(cav, { ...o, splitLean: 15 });
  const c = Math.cos(Math.PI / 12), sn = Math.sin(Math.PI / 12);
  near(leaned.normal, [0, -c, sn], 'leaned normal');
  near(leaned.up, [0, sn, c], 'leaned up');
  assert.ok(Math.abs(leaned.normal[1] * -20 + leaned.normal[2] * 50 - leaned.offset) < 1e-9, 'the leaned cut left the axis at mid height');
  // turned a quarter: front and back halves become left and right ones (the normal toward the goose's right, as 'sides' has it)
  near(splitCut(cav, { ...o, splitTurn: -90 }).normal, splitCut(cav, { ...o, split: 'sides' }).normal, 'turned normal');
  near(splitCut(cav, { ...o, split: 'sides' }).normal, [-1, 0, 0], 'sides normal');
  // 'sides' moves toward the goose's left (+x) and leans its top that way
  near([splitCut(cav, { ...o, split: 'sides', splitMove: 4 }).pivot[0], splitCut(cav, { ...o, split: 'sides', splitLean: 10 }).up[0]], [4, Math.sin(Math.PI / 18)], 'sides moved and leaned');

  // on a garment: each half lies wholly on its own side of the cut, with its magnet pockets, wherever the cut is put
  const tube = Manifold.cylinder(40, 26, 26, 96, false).subtract(Manifold.cylinder(42, 22, 22, 96, false).translate(0, 0, -1));
  // carved for the body, its wall is too thin for a magnet in places: pads keep the count the same wherever the cut goes
  const fit = (extra: object) => naturalFit(tube, goose, { size: 1, bottom: 30, floor: 0, split: 'front-back', splitPads: true, ...extra });
  const straight = await fit({});
  for (const extra of [{ splitMove: 6 }, { splitLean: 20 }, { splitTurn: 30, splitMove: -4, splitLean: -10 }]) {
    const r = await fit(extra), what = JSON.stringify(extra);
    assert.equal(r.parts?.length, 2, what);
    assert.ok(r.notes.some((n) => /split into 2 halves with 6 magnet pockets/.test(n)), `${what}: ${r.notes.join('; ')}`);
    const { normal, offset } = r.splitPlane!;
    r.parts!.forEach((part, h) => {
      assert.equal(part.status(), 'NoError');
      const P = part.getMesh().vertProperties, np = part.getMesh().numProp;
      let worst = Infinity;
      for (let i = 0; i < P.length; i += np) worst = Math.min(worst, (h ? -1 : 1) * (normal[0] * P[i] + normal[1] * P[i + 1] + normal[2] * P[i + 2] - offset));
      assert.ok(worst > -1e-3, `${what}: half ${h} crosses the cut by ${-worst} mm`);
    });
    assert.ok(Math.abs(r.parts![0].volume() + r.parts![1].volume() - r.solid.volume()) < 0.01 * r.solid.volume(), what);
    // the pockets are in the seams: each half has lost what the magnets take, on its cut face
    if ('splitMove' in extra && extra.splitMove === 6 && !('splitTurn' in extra)) assert.ok(r.parts![0].volume() > straight.parts![0].volume() * 1.05, `moved toward the back, the front half is ${r.parts![0].volume()} against ${straight.parts![0].volume()}`);
  }
  assert.ok(Math.abs((await fit({ splitLean: 20 })).splitPlane!.normal[2] - Math.sin(Math.PI / 9)) < 1e-6);
});

test('a garment is cut in two whatever its magnets: none asked for, or a wall too thin to hold one', async () => {
  const { naturalFit } = await import('../src/natural-fit.ts');
  const { Manifold } = await manifold();
  const goose = await bird();
  // a tube with a 2 mm wall, and one with a 6 mm band round its lowest 12 mm; worn round the neck, where nothing of
  // the bird reaches them, so they are cut as they are
  const thin = Manifold.cylinder(30, 24, 24, 96, false).subtract(Manifold.cylinder(32, 22, 22, 96, false).translate(0, 0, -1));
  const banded = Manifold.union([thin, Manifold.cylinder(12, 28, 28, 96, false).subtract(Manifold.cylinder(14, 22, 22, 96, false).translate(0, 0, -1))]);
  const fit = (g: typeof thin, extra: object) => naturalFit(g, goose, { size: 1, bottom: 75, floor: 0, split: 'sides', ...extra });
  const halves = (r: Awaited<ReturnType<typeof fit>>, what: string) => {
    assert.equal(r.parts?.length, 2, `${what}: ${r.notes.join('; ')}`);
    assert.ok(r.splitPlane, `${what}: no cut plane`);
    assert.ok(r.parts!.every((p) => p.status() === 'NoError' && p.volume() > 100), what);
  };
  // no magnets asked for: still two halves, and nothing taken out of them
  const none = await fit(banded, { splitMagnets: 0 });
  halves(none, 'no magnets');
  assert.ok(none.notes.some((n) => /split into 2 halves with no magnet pockets$/.test(n)), none.notes.join('; '));
  assert.equal(none.recut.sites?.length, 0);
  assert.ok(Math.abs(none.parts![0].volume() + none.parts![1].volume() - none.recut.whole.volume()) < 1);
  // a wall too thin everywhere: two halves, no magnets, and the note says why
  const bare = await fit(thin, { splitMagnets: 3 });
  halves(bare, 'thin wall');
  assert.equal(bare.recut.sites?.length, 0);
  assert.ok(bare.notes.some((n) => /no magnet pockets: the wall at the cut is nowhere the 4\.2 mm a 3 mm disc needs/.test(n)), bare.notes.join('; '));
  // pads put them in all the same
  const padded = await fit(thin, { splitMagnets: 3, splitPads: true });
  halves(padded, 'thin wall with pads');
  assert.equal(padded.recut.sites?.length, 6);
  assert.ok(padded.recut.sites!.every((m) => m.pad), 'every magnet of a thin wall sits in a pad');
  assert.ok(padded.solid.volume() > bare.solid.volume() + 20, 'the pads add material');
  // thick only in its band: the magnets go there and nowhere else, fewer than asked for, and each has wall round it
  const some = await fit(banded, { splitMagnets: 4 });
  halves(some, 'banded');
  const sites = some.recut.sites!;
  assert.ok(sites.length >= 2 && sites.length < 8, `${sites.length} magnets`);
  assert.ok(some.notes.some((n) => /8 wanted; the wall is thick enough in fewer places/.test(n)), some.notes.join('; '));
  const { cutPoint, insideLoops } = await import('../src/clothing.ts');
  for (const m of sites) {
    assert.ok(!m.pad);
    assert.ok(cutPoint(some.recut.cut!, m.u, m.v)[2] < 75 + 12, `a magnet at height ${cutPoint(some.recut.cut!, m.u, m.v)[2]} is above the band`);
    assert.ok(insideLoops(some.recut.section!.room, m.u, m.v));
    // the disc and 0.5 mm round it are inside the wall
    for (let a = 0; a < 12; a++) assert.ok(insideLoops(some.recut.section!.outline, m.u + 2 * Math.cos((a * Math.PI) / 6), m.v + 2 * Math.sin((a * Math.PI) / 6)), 'a magnet is nearer the wall\'s face than 0.5 mm');
  }
  // each pocket is cut into both halves: 2 x 1.2 mm deep, 3.3 mm across, and a pointed roof past each end (a 45-degree
  // cone as tall as the pocket's radius) where the wall holds it, which in this band it does everywhere
  const pocket = Math.PI * 1.65 * 1.65 * 2.4, cone = (Math.PI * 1.65 * 1.65 * 1.65) / 3;
  const took = some.recut.whole.volume() - some.solid.volume(), want = sites.length * (pocket + 2 * cone);
  assert.ok(Math.abs(took - want) < 0.05 * want, `pockets took ${took} mm³ for ${sites.length}, ${want} expected`);
  assert.ok(some.notes.some((n) => n.includes(`pointed roofs on ${2 * sites.length} of the ${2 * sites.length} pocket ends`)), some.notes.join('; '));
  // without the roofs, the pockets are flat-ended cylinders
  const flat = await fit(banded, { splitMagnets: 4, splitDome: false });
  const tookFlat = flat.recut.whole.volume() - flat.solid.volume();
  assert.ok(Math.abs(tookFlat - flat.recut.sites!.length * pocket) < 0.05 * flat.recut.sites!.length * pocket, `flat pockets took ${tookFlat} mm³ for ${flat.recut.sites!.length}`);
  assert.ok(!flat.notes.some((n) => n.includes('pointed roofs')), flat.notes.join('; '));
});

test('magnets placed by hand go where they are put, and the garment can be cut again without fitting it again', async () => {
  const { naturalFit } = await import('../src/natural-fit.ts');
  const { splitGarment, cutSection, splitCut, planSites, insideLoops, DEFAULT_GARMENT } = await import('../src/clothing.ts');
  const { Manifold } = await manifold();
  const goose = await bird();
  // a tube with a 6 mm wall round the neck, where nothing of the bird reaches it
  const tube = Manifold.cylinder(30, 28, 28, 96, false).subtract(Manifold.cylinder(32, 22, 22, 96, false).translate(0, 0, -1));
  const r = await naturalFit(tube, goose, { size: 1, bottom: 75, floor: 0, split: 'sides', splitMagnets: 2 });
  const kit = r.recut;
  assert.equal(kit.sites?.length, 4);
  // the uncut garment is kept, with the frame of its cut: cutting it again gives the same halves
  const o = { ...DEFAULT_GARMENT, hem: kit.hem, neck: kit.neck, split: 'sides' as const, splitMagnets: 2 };
  const again = await splitGarment(kit.whole, kit.frame, o, []);
  assert.equal(again.parts.length, 2);
  assert.ok(Math.abs(again.parts[0].volume() - r.parts![0].volume()) < 0.5 && Math.abs(again.parts[1].volume() - r.parts![1].volume()) < 0.5);
  assert.deepEqual(again.sites, kit.sites);
  // by hand: one where the first was, one 5 mm down from the second, one in thin air (left out)
  const [a, b] = kit.sites!;
  const notes: string[] = [];
  const hand = await splitGarment(kit.whole, kit.frame, { ...o, splitSites: [[a.u, a.v], [b.u, b.v - 5], [0, 0]] }, notes);
  assert.equal(hand.parts.length, 2);
  assert.deepEqual(hand.sites, [{ u: a.u, v: a.v }, { u: b.u, v: b.v - 5 }]);
  assert.ok(notes.some((n) => /2 magnet pockets.*1 placed by hand was left out/.test(n)), notes.join('; '));
  // no magnets by hand is no magnets, not the automatic ones
  const bare = await splitGarment(kit.whole, kit.frame, { ...o, splitSites: [] }, []);
  assert.equal(bare.sites?.length, 0);
  assert.equal(bare.parts.length, 2);
  // a cut that misses the garment says so and leaves it whole
  const missed: string[] = [];
  const off = await splitGarment(kit.whole, kit.frame, { ...o, splitMove: 60 }, missed);
  assert.equal(off.parts.length, 1);
  assert.equal(off.plane, undefined);
  assert.ok(missed.some((n) => /NOT split/.test(n)), missed.join('; '));
  // the section alone, for showing a cut: the wall on both sides of the axis, and room inside it
  const section = await cutSection(kit.whole, splitCut(kit.frame, o), 3, 1);
  assert.ok(section.outline.length >= 2 && section.room.length >= 2);
  const span = (loops: [number, number][][]) => { let lo = Infinity, hi = -Infinity; for (const l of loops) for (const [u] of l) { lo = Math.min(lo, u); hi = Math.max(hi, u); } return [lo, hi]; };
  const [wLo, wHi] = span(section.outline), [rLo, rHi] = span(section.room);
  assert.ok(Math.abs(wHi - 28) < 0.3 && Math.abs(wLo + 28) < 0.3, `the wall runs from ${wLo} to ${wHi}`);
  assert.ok(Math.abs(rHi - (28 - 2.1)) < 0.2 && Math.abs(rLo + (28 - 2.1)) < 0.2, `the room runs from ${rLo} to ${rHi}`);
  // the count is a target: more magnets than the seam has room for gives as many as fit, 5 mm apart or more
  const many = planSites(section, 40, 3);
  assert.ok(many.length >= 8 && many.length < 16, `${many.length} magnets`);
  for (const [i, m] of many.entries()) {
    assert.ok(insideLoops(section.room, m.u, m.v));
    for (const n of many.slice(i + 1)) assert.ok(Math.hypot(m.u - n.u, m.v - n.v) >= 5 - 1e-6, 'two magnets nearer than 5 mm');
  }
  assert.equal(planSites(section, 0, 3).length, 0);
  assert.equal(planSites({ outline: section.outline, room: [] }, 3, 3).length, 0);
});
