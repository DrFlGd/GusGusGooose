import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faceAdjacency, faceNormals, floodRegion } from '../src/paint-fill.ts';
import type { IndexedMesh } from '../src/stl.ts';

/** A closed UV sphere: `seg` around, `rings` from pole to pole (coarse ones bend tens of degrees at every edge). */
function sphere(r: number, seg: number, rings: number): IndexedMesh {
  const pos: number[] = [0, 0, r];
  for (let i = 1; i < rings; i++) {
    const t = (Math.PI * i) / rings;
    for (let j = 0; j < seg; j++) { const p = (2 * Math.PI * j) / seg; pos.push(r * Math.sin(t) * Math.cos(p), r * Math.sin(t) * Math.sin(p), r * Math.cos(t)); }
  }
  pos.push(0, 0, -r);
  const tri: number[] = [];
  const v = (i: number, j: number) => 1 + (i - 1) * seg + (j % seg);
  const south = pos.length / 3 - 1;
  for (let j = 0; j < seg; j++) tri.push(0, v(1, j), v(1, j + 1));
  for (let i = 1; i < rings - 1; i++) for (let j = 0; j < seg; j++) tri.push(v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j), v(i + 1, j + 1), v(i, j + 1));
  for (let j = 0; j < seg; j++) tri.push(south, v(rings - 1, j + 1), v(rings - 1, j));
  return { positions: Float32Array.from(pos), triangles: Uint32Array.from(tri) };
}

/** A closed box made of a fine grid on every side (n × n squares a side). */
function box(size: number, n: number): IndexedMesh {
  const pos: number[] = [], tri: number[] = [], index = new Map<string, number>();
  const vert = (p: number[]) => { const k = p.map((x) => x.toFixed(5)).join(); let i = index.get(k); if (i === undefined) { i = pos.length / 3; index.set(k, i); pos.push(...p); } return i; };
  for (const axis of [0, 1, 2]) for (const sign of [-1, 1]) {
    const u = (axis + 1) % 3, w = (axis + 2) % 3;
    const at = (a: number, b: number) => { const p = [0, 0, 0]; p[axis] = (sign * size) / 2; p[u] = -size / 2 + (size * a) / n; p[w] = -size / 2 + (size * b) / n; return vert(p); };
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      const q = [at(a, b), at(a + 1, b), at(a + 1, b + 1), at(a, b + 1)];
      if (sign > 0) tri.push(q[0], q[1], q[2], q[0], q[2], q[3]); else tri.push(q[0], q[2], q[1], q[0], q[3], q[2]);
    }
  }
  return { positions: Float32Array.from(pos), triangles: Uint32Array.from(tri) };
}

const fill = (mesh: IndexedMesh, seed: number, o: Parameters<typeof floodRegion>[4], material?: Uint8Array) =>
  floodRegion(faceAdjacency(mesh), faceNormals(mesh), material ?? new Uint8Array(mesh.triangles.length / 3), seed, o);

test('a coarse round surface: the plain fill stops at every edge, the smart one goes round it', () => {
  const mesh = sphere(10, 8, 6); // edges bending 12 to 44°
  const n = mesh.triangles.length / 3;
  assert.ok(fill(mesh, 20, 30).length < n / 4, "the plain fill stops early");
  assert.equal(fill(mesh, 20, { maxAngleDeg: 30, smart: true, mesh }).length, n, "the smart fill covers the ball");
});

test('the smart fill still stops at the creases of a box', () => {
  const mesh = box(20, 4);
  const side = 4 * 4 * 2;
  assert.equal(fill(mesh, 0, { maxAngleDeg: 40, smart: true, mesh }).length, side);
  assert.equal(fill(mesh, 0, 40).length, side);
});

test('a face with no area does not stop the fill', () => {
  // a square in four triangles, one of them flat to nothing (its corner 4 on the diagonal 1–3) between the others
  const mesh: IndexedMesh = {
    positions: Float32Array.from([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 5, 5, 0]),
    triangles: Uint32Array.from([0, 1, 3, 1, 4, 3, 1, 2, 4, 4, 2, 3]),
  };
  assert.equal(fill(mesh, 0, { maxAngleDeg: 10, mesh }).length, 4);
});

test('small patches of the same colour inside a fill are taken in', () => {
  const mesh = box(20, 8);
  const n = mesh.triangles.length / 3;
  const material = new Uint8Array(n);
  // the top side, with one face of it standing proud of the rest (its normal tipped by a crease around it): fake it
  // by marking the faces of the top, then a speck: one face cut off from the rest by colour and creases alike
  const adj = faceAdjacency(mesh), normals = faceNormals(mesh);
  const top = [...Array(n).keys()].filter((f) => normals[f * 3 + 2] > 0.9);
  const speck = top[20];
  // tip the speck's normal so every edge round it is a crease
  normals[speck * 3] = 1; normals[speck * 3 + 2] = 0;
  const plain = floodRegion(adj, normals, material, top[0], { maxAngleDeg: 40, mesh });
  const specks = floodRegion(adj, normals, material, top[0], { maxAngleDeg: 40, mesh, specks: true });
  assert.ok(!plain.includes(speck));
  assert.ok(specks.includes(speck));
  assert.equal(specks.length, plain.length + 1);
});
