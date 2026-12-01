import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold } from '../src/fit.ts';
import { applyMatrix, invertSimilarity, prepareAccessory, type Side } from '../src/prepare.ts';

// a lopsided block, so every turn and move shows; its corners must land on corners of the prepared model
test('prepare says where every point of the loaded model went, through turns, scale, plug and puck', async () => {
  const { Manifold } = await manifold();
  const raw = Manifold.cube([12, 7, 4], false).translate(3, -5, 9);
  const corners = [[3, -5, 9], [15, -5, 9], [3, 2, 9], [15, 2, 13], [3, 2, 13]];
  const cases: { down: Side; scale: number; plug?: { diameter: number; height: number }; puck?: { diameter: number; height: number; attach?: 'under' | 'behind' } }[] = [
    { down: '-z', scale: 1 },
    { down: '+x', scale: 2 },
    { down: '-y', scale: 0.5, puck: { diameter: 1, height: 3 } },
    { down: '+z', scale: 1, puck: { diameter: 2, height: 3, attach: 'behind' } },
    { down: '+y', scale: 1.5, plug: { diameter: 2, height: 2 } },
  ];
  for (const c of cases) {
    const p = await prepareAccessory(raw, { centre: 'bbox', ...c });
    const pos = p.solid.getMesh().vertProperties;
    for (const k of corners) {
      const q = applyMatrix(p.transform, k);
      let best = Infinity;
      for (let i = 0; i < pos.length; i += 3) best = Math.min(best, Math.hypot(pos[i] - q[0], pos[i + 1] - q[1], pos[i + 2] - q[2]));
      assert.ok(best < 1e-4, `${JSON.stringify(c)}: corner ${k} went to ${q.map((v) => v.toFixed(3))}, ${best.toFixed(4)} from the model`);
      const back = applyMatrix(invertSimilarity(p.transform), q);
      assert.ok(Math.hypot(back[0] - k[0], back[1] - k[1], back[2] - k[2]) < 1e-9, 'the inverse does not bring it back');
    }
  }
});
