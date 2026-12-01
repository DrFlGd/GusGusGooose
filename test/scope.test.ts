import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifold, scoped, scopedNow, release, isFreed, handleCounts, handlesIn } from '../src/fit.ts';

// The engine's solids live in its own memory, which is only given back when a solid is deleted. A large model fitted a
// few times filled it ("memory access out of bounds"); scopes delete what a piece of work made on its way.

test('a scope frees what the work made on the way and keeps what its result holds', async () => {
  const { Manifold } = await manifold();
  const input = Manifold.cube([10, 10, 10]);
  let middle: ReturnType<typeof Manifold.cube> | undefined;
  const before = handleCounts();
  const out = await scoped(async () => {
    middle = input.translate(1, 0, 0);
    const cut = middle.subtract(Manifold.sphere(3).translate(5, 5, 5));
    return { solid: cut, parts: [cut.translate(0, 0, 20)], count: 3 };
  });
  const after = handleCounts();
  assert.ok(after.made - before.made >= 5, `only ${after.made - before.made} solids were seen being made`);
  assert.equal(after.freed - before.freed, after.made - before.made - 2, 'everything but the two solids of the result is freed');
  assert.ok(isFreed(middle), 'a step on the way is freed');
  assert.ok(!isFreed(input), 'what was passed in is not the scope\'s to free');
  assert.ok(!isFreed(out.solid) && !isFreed(out.parts[0]));
  assert.ok(Math.abs(input.volume() - 1000) < 1e-6);
  assert.ok(out.solid.volume() < 1000 && out.parts[0].boundingBox().min[2] > 19);
  release(out.solid, out.parts[0], input);
  assert.ok(isFreed(out.solid) && isFreed(input));
  release(out.solid); // twice is harmless
});

test('work inside other work hands its result to the outer work; a failure frees everything', async () => {
  const { Manifold } = await manifold();
  let inner: ReturnType<typeof Manifold.cube> | undefined, kept: ReturnType<typeof Manifold.cube> | undefined;
  const out = await scoped(async () => {
    inner = await scoped(async () => Manifold.cube([2, 2, 2]).translate(1, 1, 1));
    assert.ok(!isFreed(inner), 'the inner result is alive for the outer work');
    kept = scopedNow(() => Manifold.cube([3, 3, 3]).scale(2));
    return kept.add(inner);
  });
  assert.ok(isFreed(inner) && isFreed(kept), 'what the outer result does not hold is freed with the outer work');
  assert.ok(Math.abs(out.volume() - (216 + 8 - 8)) < 1e-6);
  let lost: ReturnType<typeof Manifold.cube> | undefined;
  await assert.rejects(scoped(async () => { lost = Manifold.cube([1, 1, 1]); throw new Error('no'); }), /no/);
  assert.ok(isFreed(lost));
  assert.equal(handlesIn({ a: [out], b: new Map([['x', out]]), c: new Float32Array(3) }).size, 1);
});

test('two pieces of work started together take turns, so neither frees the other\'s result', async () => {
  const { Manifold } = await manifold();
  const job = (size: number) => scoped(async () => {
    let s = Manifold.cube([size, size, size]);
    for (let i = 0; i < 4; i++) { await manifold(); s = s.translate(1, 0, 0); }
    return s;
  });
  const [a, b, c] = await Promise.all([job(2), job(3), job(4)]);
  for (const [s, v] of [[a, 8], [b, 27], [c, 64]] as const) {
    assert.ok(!isFreed(s));
    assert.ok(Math.abs(s.volume() - v) < 1e-6);
  }
});
