import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold, placementMatrix } from '../src/fit.ts';
import { besidePoint, placeAsIs, PREFITTED_SPIN } from '../src/prefitted.ts';
import { HISTORY_LIMIT, historyPath, pushVersion, type BuildMeta } from '../src/web/library-store.ts';

const goose = { min: [0, 0, 0], max: [100, 131, 183] };

test('a prefitted part stands on the plate beside the character, clear of it at any spin', () => {
  const model = { min: [-20, -10, 0], max: [20, 10, 30] };
  const pt = besidePoint(goose, model, 10);
  assert.deepEqual(pt.axis, [0, 0, 1]);
  assert.equal(pt.center[2], 0, 'on the plate');
  assert.equal(pt.center[1], 65.5, 'level with the middle of the character');
  // the far corner of the part, however it turns, stays 10 mm past the character's side
  assert.ok(Math.abs(pt.center[0] - Math.hypot(20, 10) - 110) < 1e-9);
});

test('a prefitted part is placed whole: same volume, nothing carved, turned as it came at a spin of 0', async () => {
  const { Manifold } = await manifold();
  const part = Manifold.cube([30, 10, 5], true).translate(0, 0, 2.5);
  const pt = besidePoint(goose, part.boundingBox());
  const frame = placementMatrix(pt, { sink: 0, spin: PREFITTED_SPIN, tilt: [0, 0], offset: [0, 0] });
  const r = placeAsIs(part, frame);
  assert.ok(Math.abs(r.volumeAfter - 1500) < 1e-6);
  assert.equal(r.volumeBefore, r.volumeAfter);
  assert.equal(r.bodies, 1);
  const bb = r.solid.boundingBox();
  // still 30 long in x and 10 in y: the frame only moved it
  assert.ok(Math.abs(bb.max[0] - bb.min[0] - 30) < 1e-6, `x size ${bb.max[0] - bb.min[0]}`);
  assert.ok(Math.abs(bb.max[1] - bb.min[1] - 10) < 1e-6, `y size ${bb.max[1] - bb.min[1]}`);
  assert.ok(Math.abs(bb.min[2]) < 1e-6, 'standing on the plate');
  assert.ok(bb.min[0] > goose.max[0], 'beside the character, not in it');
  // the same faces as the part itself, so paint can go back face for face after a turn
  assert.equal(r.mesh.triangles.length, part.getMesh().triVerts.length);
});

const meta = (over: Partial<BuildMeta> = {}): BuildMeta => ({
  version: 1, id: 'b1', name: 'Hat', description: '', tags: [], collection: '', kind: 'model', point: 'head', sourceName: 'hat.3mf',
  created: 1, updated: 1000, fitted: true, faces: 12, colours: [{ name: 'Red', color: '#d03b2f' }],
  files: ['state.json', 'thumb.png', 'source-hat.3mf', 'part.bin', 'part.3mf'], ...over,
});
const reader = (m: BuildMeta) => async (f: string) => (m.files.includes(f) ? new TextEncoder().encode(`${m.updated}:${f}`) : null);

test('saving over a build keeps its present save as the newest version, sharing the unchanged source', async () => {
  const prev = meta();
  const r = await pushVersion(prev, ['state.json', 'thumb.png', 'source-hat.3mf', 'part.bin', 'part.3mf'], reader(prev));
  assert.equal(r.history.length, 1);
  const v = r.history[0];
  assert.equal(v.at, 1000);
  assert.equal(v.point, 'head');
  assert.equal(v.faces, 12);
  assert.deepEqual(v.files.sort(), ['part.3mf', 'part.bin', 'state.json', 'thumb.png']);
  assert.deepEqual(Object.keys(r.files).sort(), v.files.map((f) => historyPath(1000, f)).sort());
  assert.equal(new TextDecoder().decode(r.files['history/1000/state.json']), '1000:state.json');
  assert.deepEqual(r.dropped, []);
});

test('a version keeps its own source when the next save has another, and old versions drop past the limit', async () => {
  const history = Array.from({ length: HISTORY_LIMIT }, (_, i) => ({ at: i + 1, point: 'head', fitted: false, files: ['state.json'] }));
  const prev = meta({ history });
  const r = await pushVersion(prev, ['state.json', 'source-other.stl'], reader(prev));
  assert.ok(r.history.at(-1)!.files.includes('source-hat.3mf'), 'the source it was made from is kept with it');
  assert.equal(r.history.length, HISTORY_LIMIT);
  assert.deepEqual(r.dropped, ['history/1']);
  assert.equal(r.history[0].at, 2);
});
