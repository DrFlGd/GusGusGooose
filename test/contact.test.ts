import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactColour, contactLevels, pointTriangle2, spreadNear, surfaceDistance, surfaceDistances, touchingArea, triangleGrid } from '../src/contact.ts';
import { manifold, fromManifold } from '../src/fit.ts';

/** A flat square of side `s` in z = `z`, cut into n × n cells of two triangles each. */
function plate(s: number, n: number, z = 0) {
  const pos: number[] = [], tri: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push(-s / 2 + (s * i) / n, -s / 2 + (s * j) / n, z);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + 1, c = a + n + 2, d = a + n + 1;
    tri.push(a, b, c, a, c, d);
  }
  return { positions: Float32Array.from(pos), triangles: Uint32Array.from(tri) };
}

/** The distance by brute force, over every triangle. */
function brute(m: { positions: Float32Array; triangles: Uint32Array }, x: number, y: number, z: number) {
  const P = m.positions, T = m.triangles;
  let best = Infinity;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
    best = Math.min(best, pointTriangle2(x, y, z, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]));
  }
  return Math.sqrt(best);
}

test('the distance to a plate: straight above it, past its edge, and nothing past the limit', () => {
  const g = triangleGrid(plate(20, 10), 2);
  assert.ok(Math.abs(surfaceDistance(g, 1.3, -2.7, 0.6, 3) - 0.6) < 1e-6);
  assert.ok(Math.abs(surfaceDistance(g, 3, 4, -1.2, 3) - 1.2) < 1e-6);
  // 1 mm beyond the edge and 1 mm up: √2 to the edge
  assert.ok(Math.abs(surfaceDistance(g, 11, 0, 1, 3) - Math.SQRT2) < 1e-5);
  assert.equal(surfaceDistance(g, 0, 0, 3.5, 3), Infinity);
  assert.equal(surfaceDistance(g, 100, 0, 0, 3), Infinity);
});

test('the grid agrees with a brute-force search on a sphere, inside and out', async () => {
  const { Manifold } = await manifold();
  const sphere = Manifold.sphere(20, 64);
  const mesh = fromManifold(sphere);
  sphere.delete();
  const g = triangleGrid(mesh, 2);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let n = 0; n < 300; n++) {
    // points in a shell 3 mm either side of the surface
    const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = 17 + rnd() * 6, s = Math.sqrt(1 - u * u);
    const x = r * s * Math.cos(th), y = r * s * Math.sin(th), z = r * u;
    const want = brute(mesh, x, y, z), got = surfaceDistance(g, x, y, z, 2.5);
    if (want < 2.5) assert.ok(Math.abs(got - want) < 1e-5, `at r=${r.toFixed(2)}: ${got} against ${want}`);
    else assert.equal(got, Infinity);
  }
});

test('a shirt-like tube round a cylinder: it touches where it is within the clearance, and the touched area is measured', async () => {
  const { Manifold } = await manifold();
  // a body of radius 20 and a tube whose inside is 0.4 mm off it on one half and 4.5 mm off it on the other
  const body = Manifold.cylinder(60, 20, 20, 96);
  const near = Manifold.cylinder(40, 22, 22, 96).subtract(Manifold.cylinder(42, 20.4, 20.4, 96).translate(0, 0, -1)).translate(0, 0, 10);
  const half = Manifold.cube([60, 60, 60], false).translate(0, -30, 0); // x > 0
  const nearHalf = near.intersect(half);
  const far = Manifold.cylinder(40, 26.5, 26.5, 96).subtract(Manifold.cylinder(42, 24.5, 24.5, 96).translate(0, 0, -1)).translate(0, 0, 10).subtract(half);
  const tube = fromManifold(nearHalf.add(far)), goose = fromManifold(body);
  for (const m of [body, near, half, nearHalf, far]) m.delete();
  const levels = contactLevels(0.4);
  assert.equal(levels.touch, 1.15);
  const d = surfaceDistances(tube.positions, triangleGrid(goose, 2), levels.close + 0.5);
  // the inside of the near half touches; the far half's inside is 4.5 mm off, past the limit
  let touching = 0;
  for (let v = 0; v < d.length; v++) {
    const x = tube.positions[v * 3], y = tube.positions[v * 3 + 1], r = Math.hypot(x, y);
    if (x > 0.5 && Math.abs(r - 20.4) < 0.05) { assert.ok(d[v] <= levels.touch, `inside vertex at ${d[v]}`); touching++; }
    if (x < -0.5 && r > 24.4 && r < 24.6) assert.equal(d[v], Infinity);
  }
  assert.ok(touching > 50);
  // about half the inside of a 40 mm tall tube of radius 20.4 (polygonal), sorted into the side it is on
  const { area, bins } = touchingArea(tube, d, levels.touch, (x) => (x > -1 ? 0 : 1), 2);
  const want = Math.PI * 20.4 * 40;
  // (a little more: the strips of the ends and cut sides next to the inside count with the corners they share with it)
  assert.ok(area > want * 0.95 && area < want * 1.1, `touching ${area.toFixed(0)} mm², about ${want.toFixed(0)} expected`);
  assert.ok(bins[1] === 0 && Math.abs(bins[0] - area) < 1e-6);
});

test('the colour ramp: red touching, orange to yellow close, the base past it', () => {
  const L = contactLevels(0.4), base: [number, number, number] = [0.2, 0.4, 0.9];
  assert.deepEqual(contactColour(1, L, base), [0.86, 0.08, 0.06]);
  const close = contactColour(L.touch + 0.05, L, base);
  assert.ok(close[0] > 0.95 && close[1] > 0.45 && close[1] < 0.6, `just past touching: ${close}`);
  assert.deepEqual(contactColour(L.close + 0.01, L, base), base);
  assert.deepEqual(contactColour(Infinity, L, base), base);
});

test('distances carried through a wall: the outside shows what the inside touches, and nothing farther off', () => {
  // an inside point touching, one beside it 2 mm out (the outside), and one 10 mm off
  const pts = Float32Array.from([0, 0, 0, 0, 0, 2, 10, 0, 0]);
  const d = spreadNear(pts, Float32Array.from([0.4, Infinity, Infinity]), 3);
  assert.equal(d[0], Float32Array.from([0.4])[0]);
  assert.equal(d[1], d[0]);
  assert.equal(d[2], Infinity);
});
