import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { manifold, fromManifold, fromManifoldTagged, toManifold } from '../src/fit.ts';
import { parseStl } from '../src/stl.ts';
import { loadModel, loadProject, objectsOf } from '../src/load-model.ts';
import { parse3mfProject } from '../src/threemf-parse.ts';
import { zipStore } from '../src/threemf-write.ts';
import { adaptPressOn, beakFrame, fitHood, guessKind, pressOnAxes, throughHoles, wingMagnetPockets } from '../src/other-goose.ts';
import { wrapGarment } from '../src/clothing.ts';

const gooseMesh = parseStl(readFileSync('goose/goose.stl'));
const profile = JSON.parse(readFileSync('goose/profile.json', 'utf8'));

/** A press-on as the other design makes them: a plaque lying flat (front +z), a beak hole near its top and a hollow in its back. */
async function plaque() {
  const { Manifold } = await manifold();
  const slab = Manifold.cube([120, 200, 30], true);
  const hole = Manifold.cylinder(40, 12, 12, 48, true).translate([0, 70, 0]);
  // the other goose's head and neck pressed into the back
  const hollow = Manifold.sphere(1, 48).scale([25, 100, 22]).translate([0, 40, -15]);
  // icing on the front, so the front's outermost surface is small
  const icing = Manifold.cube([110, 4, 3], true).translate([0, -30, 16]);
  return slab.subtract(hole).subtract(hollow).add(icing);
}

test('the plaque is read as a press-on: front, up toward the beak hole, the hole found', async () => {
  const p = await plaque();
  assert.equal(guessKind(p), 'press-on');
  const ax = pressOnAxes(p);
  assert.deepEqual(ax.front, [0, 0, 1]);
  assert.deepEqual(ax.up, [0, 1, 0]);
  assert.ok(ax.hole && Math.abs(ax.hole.centre[1] - 70) < 0.5 && Math.abs(ax.hole.radius - 12) < 0.3, `hole ${JSON.stringify(ax.hole)}`);
  assert.deepEqual(pressOnAxes(p, true).front, [0, 0, -1], 'flip turns it round');
  const holes = throughHoles(p, 2);
  assert.equal(holes.length, 1);
});

test('a press-on is carved to the goose: no overlap, the beak through the hole, a pocket over the head magnet', async () => {
  const goose = await toManifold(gooseMesh);
  const r = await adaptPressOn(await plaque(), goose, gooseMesh, profile.points);
  assert.equal(r.solid.status(), 'NoError');
  // sized so the hole meets the beak: 163 mm over 170 mm from the bottom
  const beak = beakFrame(gooseMesh, profile.points);
  const mid = (beak.root[2] + beak.tip[2]) / 2;
  assert.ok(Math.abs(r.scale - mid / 170) < 0.01, `scale ${r.scale}`);
  // nothing of the piece inside the goose
  const overlap = r.solid.intersect(goose).volume();
  assert.ok(overlap < 1, `overlap ${overlap.toFixed(2)} mm³`);
  // it stands on the desk
  assert.ok(Math.abs(r.solid.boundingBox().min[2]) < 1, `bottom at ${r.solid.boundingBox().min[2]}`);
  assert.ok(r.notes.some((n) => n.includes('magnet pocket')), r.notes.join('; '));
  assert.ok(r.notes.some((n) => /beak tip stands .* proud/.test(n)), r.notes.join('; '));
  // the pocket is empty space just over the head magnet's mouth, with material above it
  const { Manifold } = await manifold();
  const h = profile.points.head.center as [number, number, number];
  const probe = (dz: number) => r.solid.intersect(Manifold.cube([2, 2, 1], true).translate([h[0], h[1], h[2] + dz])).volume();
  assert.ok(probe(2.5) < 0.05, 'the pocket is open over the magnet');
  assert.ok(probe(7) > 3.5, 'material over the pocket');
  // the old beak hole (24 mm across, ours is smaller) is filled round our beak: material just above and beside the beak root
  const root = beak.root, f = beak.forward;
  const at = (dx: number, dz: number) => r.solid.intersect(Manifold.cube([1, 1, 1], true).translate([root[0] + f[0] * 2 - f[1] * dx, root[1] + f[1] * 2 + f[0] * dx, root[2] + dz])).volume();
  assert.ok(at(0, 9) > 0.5 || at(9, 0) > 0.5 || at(-9, 0) > 0.5, 'the plug closes round the beak');
});

test('shapes are told apart: a tube outfit, a C-shaped shirt front, a hat, a small piece', async () => {
  const { Manifold } = await manifold();
  const tube = Manifold.cylinder(70, 40, 36, 64).subtract(Manifold.cylinder(72, 37, 33, 64).translate([0, 0, -1]));
  assert.equal(guessKind(tube), 'slip-over');
  const front = tube.subtract(Manifold.cube([60, 50, 80]).translate([-30, 10, -5]));
  assert.equal(guessKind(front), 'clip-on');
  const hat = Manifold.sphere(30, 64).subtract(Manifold.sphere(28, 64)).trimByPlane([0, 0, 1], 0).add(Manifold.cylinder(2, 45, 45, 64).subtract(Manifold.cylinder(2, 28, 28, 64)));
  assert.equal(guessKind(hat), 'hat');
  assert.equal(guessKind(Manifold.cube([5, 5, 20])), 'skip');
  // an umbrella's canopy is a dome like a hat, but far wider than a head
  const canopy = Manifold.sphere(50, 64).subtract(Manifold.sphere(48, 64)).trimByPlane([0, 0, 1], 25);
  assert.equal(guessKind(canopy), 'skip');
  assert.equal(guessKind(hoodie(Manifold)), 'hood');
});

/** A hood-up hoodie as the other design makes them: a body tube, a tall hood over it closed on top, the face's opening at -y. */
function hoodie(Manifold: any) {
  const body = Manifold.cylinder(60, 40, 40, 64).subtract(Manifold.cylinder(62, 37, 37, 64).translate([0, 0, -1]));
  const hoodOut = Manifold.cylinder(100, 22, 22, 48).add(Manifold.sphere(22, 48).translate([0, 0, 100])).translate([0, 0, 55]);
  const hoodIn = Manifold.cylinder(102, 19, 19, 48).add(Manifold.sphere(19, 48).translate([0, 0, 102])).translate([0, 0, 53]);
  const face = Manifold.cube([24, 30, 90]).translate([-12, -32, 80]);
  return body.add(hoodOut).subtract(hoodIn).subtract(face).subtract(Manifold.cylinder(10, 37, 37, 64).translate([0, 0, 55]));
}

test('a hooded outfit goes over our head: the ceiling just over it, nothing inside the goose', async () => {
  const { Manifold } = await manifold();
  const goose = await toManifold(gooseMesh);
  const r = await fitHood(hoodie(Manifold), goose, gooseMesh, profile.points, { scale: 1 });
  assert.equal(r.solid.status(), 'NoError');
  assert.ok(r.solid.intersect(goose).volume() < 1, 'clear of the goose');
  const top = goose.boundingBox().max[2];
  const bb = r.solid.boundingBox();
  assert.ok(bb.max[2] > top + 2 && bb.max[2] < top + 8, `hood top ${bb.max[2].toFixed(1)} over a head at ${top.toFixed(1)}`);
  // the neck and head are inside it: straight down from the hood's top, the goose comes before the desk
  const h = profile.points.head.center as [number, number, number];
  assert.ok(r.solid.intersect(Manifold.cube([2, 2, 4], true).translate([h[0], h[1], top + 3])).volume() > 1, 'the hood is over the head');
});

test('an outfit keeps its proportions: scaled height, collar at the neck, clear of the goose; a clip-on gets wing magnet pockets', async () => {
  const { Manifold } = await manifold();
  const goose = await toManifold(gooseMesh);
  // a shirt front open at the back, 70 tall, walls 3 mm, made for a bigger goose
  const tube = Manifold.cylinder(70, 52, 48, 96).subtract(Manifold.cylinder(72, 49, 45, 96).translate([0, 0, -1]));
  const shirt = tube.subtract(Manifold.cube([70, 60, 80]).translate([-35, 20, -5]));
  const g = await wrapGarment(shirt, goose, { proportional: 0.9, floor: 0, formFit: true, garmentTurn: 0 });
  const bb = g.solid.boundingBox();
  assert.ok(Math.abs(bb.max[2] - bb.min[2] - 63) < 4, `height ${(bb.max[2] - bb.min[2]).toFixed(1)}`);
  assert.ok(Math.abs(bb.max[2] - 108) < 3, `top ${bb.max[2].toFixed(1)}`);
  assert.ok(g.solid.intersect(goose).volume() < 1, 'clear of the goose');
  const mp = await wingMagnetPockets(g.solid, profile.points, { goose, magnet: { diameter: 10, thickness: 2 } });
  assert.equal(mp.solid.status(), 'NoError');
  assert.ok(mp.placed.length >= 1, `pockets ${mp.placed} missed ${mp.missed}`);
  assert.ok(mp.solid.intersect(goose).volume() < 1, 'bosses clear of the goose');
});

/** A Bambu-style 3MF: a 20 mm cube in slot 1 with a colouring modifier (slot 2) over its top half, a settings-only modifier (no slot), and a second object. */
function modifier3mf(): Uint8Array {
  const box = (x0: number, y0: number, z0: number, s: number) => {
    const v = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((c, i) => [x0, y0, z0][i % 3] + c * s);
    const t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    let s2 = '<mesh><vertices>';
    for (let i = 0; i < v.length; i += 3) s2 += `<vertex x="${v[i]}" y="${v[i + 1]}" z="${v[i + 2]}"/>`;
    return s2 + '</vertices><triangles>' + t.map((tri) => `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"/>`).join('') + '</triangles></mesh>';
  };
  const model = `<?xml version="1.0"?><model unit="millimeter"><resources>
    <object id="1" type="model">${box(0, 0, 0, 20)}</object>
    <object id="2" type="model">${box(-5, -5, 12, 30)}</object>
    <object id="3" type="model">${box(-5, -5, -5, 8)}</object>
    <object id="4" type="model"><components><component objectid="1"/><component objectid="2"/><component objectid="3"/></components></object>
    <object id="5" type="model">${box(0, 0, 0, 5)}</object>
    <object id="6" type="model"><components><component objectid="5"/></components></object>
  </resources><build><item objectid="4" transform="1 0 0 0 0 1 0 -1 0 100 100 0"/><item objectid="6" transform="1 0 0 0 1 0 0 0 1 50 0 0"/></build></model>`;
  const settings = `<config>
    <object id="4"><metadata key="name" value="Box"/><metadata key="extruder" value="1"/>
      <part id="1" subtype="normal_part"><metadata key="name" value="body"/></part>
      <part id="2" subtype="modifier_part"><metadata key="name" value="logo"/><metadata key="extruder" value="2"/></part>
      <part id="3" subtype="modifier_part"><metadata key="name" value="infill"/></part>
    </object>
    <object id="6"><metadata key="name" value="Pin"/><metadata key="extruder" value="1"/><part id="5" subtype="normal_part"><metadata key="name" value="pin"/></part></object>
  </config>`;
  const enc = new TextEncoder();
  return zipStore([['3D/3dmodel.model', enc.encode(model)], ['Metadata/model_settings.config', enc.encode(settings)], ['Metadata/project_settings.config', enc.encode('{"filament_colour":["#FFFFFF","#000000"]}')]]);
}

test('objects are listed and loaded one at a time in their own frame, with modifier colours', async () => {
  const project = await parse3mfProject(modifier3mf());
  const objs = objectsOf(project);
  assert.deepEqual(objs.map((o) => o.name), ['Box', 'Pin']);
  assert.deepEqual(objs[0].size.map((v) => Math.round(v)), [20, 20, 20]);
  assert.deepEqual(objs[0].colours, ['#ffffff', '#000000']);
  const m = await loadProject(project, { objects: ['4'], objectFrame: true });
  assert.equal(m.parts, 1);
  const bb = m.solid.boundingBox();
  // own frame: not turned on its side or moved to (100, 100) as on the plate
  assert.deepEqual([...bb.min, ...bb.max].map((v) => Math.round(v)), [0, 0, 0, 20, 20, 20]);
  const t = fromManifoldTagged(m.solid, m.firstID!, m.materials!.length, m.fallback);
  // the top and the upper halves of the sides are in the modifier's slot; the settings-only modifier changes nothing
  const P = t.mesh.positions, T = t.mesh.triangles;
  let black = 0, blackLow = 0;
  for (let f = 0; f < t.faceMaterial.length; f++) {
    if (t.faceMaterial[f] !== 1) continue;
    black++;
    const z = (P[T[f * 3] * 3 + 2] + P[T[f * 3 + 1] * 3 + 2] + P[T[f * 3 + 2] * 3 + 2]) / 3;
    if (z < 12) blackLow++;
  }
  assert.ok(black >= 2, `faces in the modifier's colour: ${black}`);
  assert.equal(blackLow, 0, 'nothing below the modifier is coloured');
  // the whole file still loads as before, on the plate
  const all = await loadModel('box.3mf', modifier3mf());
  assert.equal(all.parts, 2);
});
