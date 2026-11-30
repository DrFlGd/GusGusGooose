// Items made for another desk goose design (a slightly bigger goose sold
// with its own outfits) adapted to ours. Five kinds:
//
// - press-on: a plaque that covers the front of the goose (a snack cake, a
//   snowman) with the other goose's front half hollowed out of its back and
//   a hole for the beak. The old hollow is filled, the piece is scaled so
//   its beak hole lands on our beak, and our goose is carved out of the back
//   along the direction it is pushed on (so nothing hooks). The old beak
//   hole is filled first, so the carve cuts one the shape of our beak. A
//   magnet pocket over the head magnet holds it.
// - hat: goes through the usual accessory pipeline on the head point, its
//   front (-y, as the other design models everything) turned to the beak.
// - slip-over: an outfit that drops on over the head (a robe); the garment
//   wrap re-seats it on our body at its own proportions.
// - hood: a hooded outfit (a hood-up hoodie) from the body up over the neck
//   and head, the face looking out of the hood. Scaled, its hood's ceiling
//   set just over our head, each height moved onto our neck's line (ours
//   leans forward more), and pushed out wherever it would touch the goose.
// - clip-on: a shirt front that wraps part way round the body (a jersey);
//   the same wrap, hugging the body, with pockets for the wing magnets when
//   the shirt reaches them.
//
// Pure (Manifold only): shared by the app, the CLI and the tests.

import type { Manifold as ManifoldT, CrossSection as CrossSectionT } from 'manifold-3d';
import type { IndexedMesh } from './stl.ts';
import { fromManifold, fromManifoldTagged, manifold, toManifold, toManifoldTagged, type V3 } from './fit.ts';
import { radialExtents } from './clothing.ts';
import type { MagnetVoid } from './voids.ts';

export type ItemKind = 'press-on' | 'hat' | 'slip-over' | 'hood' | 'clip-on';
export const ITEM_KINDS: { id: ItemKind | 'skip'; label: string }[] = [
  { id: 'press-on', label: 'Face press-on' },
  { id: 'hat', label: 'Hat' },
  { id: 'slip-over', label: 'Slip-over outfit' },
  { id: 'hood', label: 'Hooded outfit' },
  { id: 'clip-on', label: 'Clip-on shirt' },
  { id: 'skip', label: 'Leave out' },
];

/**
 * How much smaller our goose is than the one these items were made for: its
 * beak sits 177 to 183 mm above the bottom of the press-ons, ours 163 mm
 * above the desk. Hats and outfits start at this scale.
 */
export const OTHER_GOOSE_SCALE = 0.9;

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => mul(a, 1 / (Math.hypot(...a) || 1));

/**
 * A guess at what an object is, from its shape; the user can change it.
 * Small loose pieces (buttons, a cigar) are left out.
 */
export function guessKind(solid: ManifoldT): ItemKind | 'skip' {
  const bb = solid.boundingBox();
  const size = [0, 1, 2].map((k) => bb.max[k] - bb.min[k]);
  const sorted = [...size].sort((x, y) => x - y);
  const big = sorted[2], small = sorted[0];
  if (big < 35) return 'skip';
  // a plaque: broad and much thinner than it is tall, with the beak hole through it
  const thin = size.indexOf(small);
  if (small < 0.4 * big && sorted[1] > 0.45 * big && throughHoles(solid, thin).length) return 'press-on';
  // the rest are shells round the body or head: most of their hull is empty
  if (size[2] < 0.3 * big) return 'skip'; // laid flat: loose pieces on a plate
  const hullVol = solid.hull().volume();
  if (!hullVol) return 'skip';
  const across = Math.max(size[0], size[1]);
  // a head-sized piece hollowed out underneath: a hat, or hair that sits like one. The crown (well up it) is what must
  // be head-sized, so a wide brim is fine; an umbrella's canopy is wide all the way up
  const crown = (() => { const b = solid.slice(bb.min[2] + 0.6 * size[2]).bounds(); return Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]); })();
  const headSized = crown <= 70;
  if (solid.volume() > 0.5 * hullVol) return headSized && hollowUnder(solid) ? 'hat' : 'skip';
  // a tall shell up over the neck and head: a hooded outfit (the face looks out of the hood)
  if (size[2] > 1.6 * across && Math.min(size[0], size[1]) > 50 && solid.volume() < 0.35 * hullVol) return 'hood';
  const h = size[2];
  const at = (f: number) => {
    const cs = solid.slice(bb.min[2] + f * h);
    const hull = cs.hull().area();
    return { fill: hull ? cs.area() / hull : 0, hull, pieces: cs.toPolygons().length, cs };
  };
  const mid = at(0.5), low = at(0.15);
  const footprint = size[0] * size[1];
  const ring = (s: { cs: CrossSectionT }) => (s.cs.toPolygons() as [number, number][][]).some((p) => signedArea(p) < 0);
  const open = throughHoles(solid, 2).some((x) => x.area > 0.05 * footprint);
  // open right through from bottom to top, round the body: an outfit
  if (open && ring(mid)) return 'slip-over';
  // closed on top and open underneath: a hat
  // (a hat's flaps or a brim can break the ring low down; somewhere above the middle it goes all the way round the head)
  // (an umbrella's canopy is a dome too, but far wider than a head)
  if (!open && [0.15, 0.5, 0.6, 0.7, 0.8].some((f) => ring(at(f)))) return headSized ? 'hat' : 'skip';
  // a sheet curving round the front: one piece across most of the width, its middle empty
  if (mid.fill < 0.6 && mid.pieces <= 2 && mid.hull > 0.3 * footprint) return 'clip-on';
  return 'skip';
}

/** Whether the piece is hollow underneath: rays up from below the middle travel a quarter of its height or more before they meet it. */
function hollowUnder(solid: ManifoldT): boolean {
  const bb = solid.boundingBox();
  const mesh = fromManifold(solid);
  const h = bb.max[2] - bb.min[2];
  let deep = 0, n = 0;
  for (const fx of [-0.15, 0, 0.15]) for (const fy of [-0.15, 0, 0.15]) {
    const x = (bb.min[0] + bb.max[0]) / 2 + fx * (bb.max[0] - bb.min[0]), y = (bb.min[1] + bb.max[1]) / 2 + fy * (bb.max[1] - bb.min[1]);
    const t = rayHit(mesh, [x, y, bb.min[2] - 1], [0, 0, 1], h + 2);
    n++;
    if (t === null || t - 1 > 0.25 * h) deep++;
  }
  return deep >= n * 0.6;
}

function signedArea(p: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; }
  return a / 2;
}

/** Holes right through the solid along an axis (0 x, 1 y, 2 z): their centres (in the other two axes, in order) and areas, biggest first. */
export function throughHoles(solid: ManifoldT, axis: number): { centre: [number, number]; area: number; radius: number }[] {
  // bring the axis to z, project
  const rot: Record<number, [number, number, number]> = { 0: [0, -90, 0], 1: [90, 0, 0], 2: [0, 0, 0] };
  const turned = solid.rotate(rot[axis]);
  const out: { centre: [number, number]; area: number; radius: number }[] = [];
  for (const p of turned.project().toPolygons() as [number, number][][]) {
    const a = signedArea(p);
    if (a > -10) continue;
    // area centroid (a vertex mean leans toward wherever the outline has more points)
    let cx = 0, cy = 0;
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length], w = p[i][0] * q[1] - q[0] * p[i][1];
      cx += (p[i][0] + q[0]) * w; cy += (p[i][1] + q[1]) * w;
    }
    cx /= 6 * a; cy /= 6 * a;
    // undo the rotation for the centre's two coordinates
    const centre: [number, number] = axis === 0 ? [cy, -cx] : axis === 1 ? [cx, -cy] : [cx, cy];
    out.push({ centre, area: -a, radius: Math.sqrt(-a / Math.PI) });
  }
  return out.sort((a, b) => b.area - a.area);
}

// ---------- a depth map seen from the front ----------

/** A frame looking at the goose from the front: world = o + a·l + b·u + c·f (f toward the viewer). */
export interface ViewFrame { o: V3; l: V3; u: V3; f: V3 }

export interface DepthMap {
  a0: number; b0: number; cell: number; na: number; nb: number;
  /** the largest c of the surface in each cell (row-major, b rows); -Infinity where nothing is */
  c: Float32Array;
}

const toFrame = (fr: ViewFrame, p: V3): V3 => { const d = sub(p, fr.o); return [dot(d, fr.l), dot(d, fr.u), dot(d, fr.f)]; };

/** Rasterises a mesh's front-most surface (largest c) over a grid of cells in the frame. */
export function depthMap(mesh: IndexedMesh, fr: ViewFrame, bounds: [number, number, number, number], cell: number): DepthMap {
  const [a0, a1, b0, b1] = bounds;
  const na = Math.max(1, Math.ceil((a1 - a0) / cell)), nb = Math.max(1, Math.ceil((b1 - b0) / cell));
  const c = new Float32Array(na * nb).fill(-Infinity);
  const P = mesh.positions, T = mesh.triangles;
  const nv = P.length / 3;
  const pa = new Float32Array(nv), pb = new Float32Array(nv), pc = new Float32Array(nv);
  for (let v = 0; v < nv; v++) {
    const q = toFrame(fr, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    pa[v] = (q[0] - a0) / cell; pb[v] = (q[1] - b0) / cell; pc[v] = q[2];
    const i = Math.floor(pa[v]), j = Math.floor(pb[v]);
    if (i >= 0 && j >= 0 && i < na && j < nb && q[2] > c[j * na + i]) c[j * na + i] = q[2];
  }
  for (let t = 0; t < T.length; t += 3) {
    const x = T[t], y = T[t + 1], z = T[t + 2];
    const i0 = Math.max(0, Math.floor(Math.min(pa[x], pa[y], pa[z]))), i1 = Math.min(na - 1, Math.floor(Math.max(pa[x], pa[y], pa[z])));
    const j0 = Math.max(0, Math.floor(Math.min(pb[x], pb[y], pb[z]))), j1 = Math.min(nb - 1, Math.floor(Math.max(pb[x], pb[y], pb[z])));
    if (i0 > i1 || j0 > j1) continue;
    const area = (pa[y] - pa[x]) * (pb[z] - pb[x]) - (pb[y] - pb[x]) * (pa[z] - pa[x]);
    if (Math.abs(area) < 1e-12) continue;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = i + 0.5, py = j + 0.5;
      const w0 = ((pa[y] - px) * (pb[z] - py) - (pb[y] - py) * (pa[z] - px)) / area;
      const w1 = ((pa[z] - px) * (pb[x] - py) - (pb[z] - py) * (pa[x] - px)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
      const cc = w0 * pc[x] + w1 * pc[y] + w2 * pc[z];
      if (cc > c[j * na + i]) c[j * na + i] = cc;
    }
  }
  return { a0, b0, cell, na, nb, c };
}

/** Each cell takes the largest value within `radius` mm (a disc): the surface grown sideways by a clearance. */
export function dilate(m: DepthMap, radius: number): DepthMap {
  const r = Math.ceil(radius / m.cell);
  if (r <= 0) return m;
  const offs: [number, number][] = [];
  for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (di * di + dj * dj <= r * r + 0.5) offs.push([di, dj]);
  const out = new Float32Array(m.c.length).fill(-Infinity);
  for (let j = 0; j < m.nb; j++) for (let i = 0; i < m.na; i++) {
    let best = -Infinity;
    for (const [di, dj] of offs) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= m.na || jj >= m.nb) continue;
      const v = m.c[jj * m.na + ii];
      if (v > best) best = v;
    }
    out[j * m.na + i] = best;
  }
  return { ...m, c: out };
}

/**
 * A closed solid over the map's grid in the frame, from `bottom` up to each
 * cell's value (cells with none stand at `empty`). Vertex heights take the
 * largest (`grow`) or smallest (`shrink`) of the cells round them.
 */
export async function columnSolid(m: DepthMap, fr: ViewFrame, bottom: number, empty: number, mode: 'grow' | 'shrink'): Promise<ManifoldT> {
  const { na, nb, cell, a0, b0 } = m;
  const val = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= na || j >= nb) return empty;
    const v = m.c[j * na + i];
    return v === -Infinity ? empty : v;
  };
  const W = na + 1, H = nb + 1;
  const top = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const vs = [val(i - 1, j - 1), val(i, j - 1), val(i - 1, j), val(i, j)];
    // the outer edge of the grid stands at `empty` so the walls are plain
    top[j * W + i] = i === 0 || j === 0 || i === na || j === nb ? empty : mode === 'grow' ? Math.max(...vs) : Math.min(...vs);
  }
  const positions = new Float32Array(W * H * 2 * 3);
  const put = (k: number, a: number, b: number, c: number) => {
    const p = add(add(fr.o, mul(fr.l, a)), add(mul(fr.u, b), mul(fr.f, c)));
    positions[k * 3] = p[0]; positions[k * 3 + 1] = p[1]; positions[k * 3 + 2] = p[2];
  };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    put(j * W + i, a0 + i * cell, b0 + j * cell, top[j * W + i]);
    put(W * H + j * W + i, a0 + i * cell, b0 + j * cell, bottom);
  }
  const tris: number[] = [];
  const T = (i: number, j: number) => j * W + i, B = (i: number, j: number) => W * H + j * W + i;
  // (l, u, f) is right-handed, so counter-clockwise in (a, b) faces +c
  for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) {
    tris.push(T(i, j), T(i + 1, j), T(i + 1, j + 1), T(i, j), T(i + 1, j + 1), T(i, j + 1));
    tris.push(B(i, j), B(i + 1, j + 1), B(i + 1, j), B(i, j), B(i, j + 1), B(i + 1, j + 1));
  }
  for (let i = 0; i < na; i++) {
    tris.push(B(i, 0), B(i + 1, 0), T(i + 1, 0), B(i, 0), T(i + 1, 0), T(i, 0));
    tris.push(B(i, nb), T(i + 1, nb), B(i + 1, nb), B(i, nb), T(i, nb), T(i + 1, nb));
  }
  for (let j = 0; j < nb; j++) {
    tris.push(B(0, j), T(0, j + 1), B(0, j + 1), B(0, j), T(0, j), T(0, j + 1));
    tris.push(B(na, j), B(na, j + 1), T(na, j + 1), B(na, j), T(na, j + 1), T(na, j));
  }
  const triangles = Uint32Array.from(tris);
  const solid = await toManifold({ positions, triangles });
  if (solid.volume() >= 0) return solid;
  for (let i = 0; i < triangles.length; i += 3) { const x = triangles[i + 1]; triangles[i + 1] = triangles[i + 2]; triangles[i + 2] = x; }
  return toManifold({ positions, triangles });
}

// ---------- the goose's beak and head ----------

export interface BeakFrame {
  /** where the beak joins the head (the beak magnet's face) */
  root: V3;
  /** the tip */
  tip: V3;
  /** horizontal, the way the beak points */
  forward: V3;
}

/** The beak from the goose mesh and its magnet points: root at the beak magnet's face, tip the farthest point from the head's axis. */
export function beakFrame(goose: IndexedMesh, points: Record<string, MagnetVoid>): BeakFrame {
  const head = points.head, beak = points.beak;
  if (!head || !beak) throw new Error('the goose profile has no head or beak point');
  const root = beak.faceCenter ?? beak.center;
  const P = goose.positions;
  let best = -1, tip: V3 = root;
  const zMin = root[2] - 25;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i + 2] < zMin) continue;
    const d = Math.hypot(P[i] - head.center[0], P[i + 1] - head.center[1]);
    if (d > best) { best = d; tip = [P[i], P[i + 1], P[i + 2]]; }
  }
  const forward = norm([tip[0] - head.center[0], tip[1] - head.center[1], 0]);
  return { root, tip, forward };
}

// ---------- press-ons ----------

export interface PressOnOptions {
  /** scale of the piece; default: its beak hole at our beak's height above the desk */
  scale?: number;
  /** flip which side is the front (the guess is: the back is the flatter side) */
  flip?: boolean;
  /** turn the piece in its own plane, degrees, after the automatic upright (the beak hole up) */
  spin?: number;
  /** move the piece, mm: sideways (+ to the goose's left as you face it), up, and toward the viewer */
  shift?: [number, number, number];
  /** gap between the goose and the carved back, mm */
  clearance?: number;
  /** fill the hollow the other goose left in the back before carving ours (default true) */
  fillOld?: boolean;
  /** cell size of the carve, mm */
  cell?: number;
  /** a magnet pocket over the head magnet: diameter and thickness, mm; null for none */
  magnet?: { diameter: number; thickness: number } | null;
}

export const DEFAULT_PRESS_ON: Required<Omit<PressOnOptions, 'scale'>> = {
  flip: false, spin: 0, shift: [0, 0, 0], clearance: 0.4, fillOld: true, cell: 0.5, magnet: { diameter: 10, thickness: 4 },
};

export interface PressOnResult {
  solid: ManifoldT;
  scale: number;
  /** column-major 4x4: the piece's own frame to the goose's (before the carve) */
  matrix: number[];
  warnings: string[];
  notes: string[];
}

/** The piece's own axes: thickness (front outward), up (toward the beak hole) and the hole itself, in the object's frame. */
export function pressOnAxes(piece: ManifoldT, flip = false): { front: V3; up: V3; hole?: { centre: V3; radius: number }; back: number; frontMost: number; thin: number } {
  const bb = piece.boundingBox();
  const size = [0, 1, 2].map((k) => bb.max[k] - bb.min[k]);
  const thin = size.indexOf(Math.min(...size));
  const ax = (k: number, s = 1): V3 => { const v: V3 = [0, 0, 0]; v[k] = s; return v; };
  // the back is the side that is flat where it is outermost: the plane the piece was cut on round the other goose's
  // hollow. The front's outermost bits are icing, buttons or the tops of domes, which are small.
  const mesh = fromManifold(piece);
  const P = mesh.positions, T = mesh.triangles;
  let plus = 0, minus = 0;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
    const n = cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
    const len = Math.hypot(...n);
    if (!len) continue;
    const at = (P[a + thin] + P[b + thin] + P[c + thin]) / 3;
    if (n[thin] / len > 0.97 && at > bb.max[thin] - 0.5) plus += len / 2;
    else if (n[thin] / len < -0.97 && at < bb.min[thin] + 0.5) minus += len / 2;
  }
  let sign = plus > minus ? -1 : 1; // front faces away from the flat back
  if (flip) sign = -sign;
  const front = ax(thin, sign);
  const others = [0, 1, 2].filter((k) => k !== thin);
  const holes = throughHoles(piece, thin);
  let up: V3;
  let hole: { centre: V3; radius: number } | undefined;
  const centre = [0, 1, 2].map((k) => (bb.min[k] + bb.max[k]) / 2);
  if (holes.length) {
    const h = holes[0];
    const c: V3 = [0, 0, 0];
    c[others[0]] = h.centre[0]; c[others[1]] = h.centre[1]; c[thin] = centre[thin];
    hole = { centre: c, radius: h.radius };
    // up: the in-plane axis pointing from the middle toward the hole
    const d = others.map((k) => c[k] - centre[k]);
    const k = Math.abs(d[0]) / size[others[0]] > Math.abs(d[1]) / size[others[1]] ? 0 : 1;
    up = ax(others[k], Math.sign(d[k]) || 1);
  } else {
    // no hole: the longer side is up
    up = ax(size[others[0]] >= size[others[1]] ? others[0] : others[1], 1);
  }
  const back = sign > 0 ? bb.min[thin] : -bb.max[thin];
  const frontMost = sign > 0 ? bb.max[thin] : -bb.min[thin];
  return { front, up, hole, back, frontMost, thin };
}

/** Column-major 4x4 for p ↦ t + s·R·p, R mapping (x, y, z) of the piece to the given world axes. */
function affine(r: [V3, V3, V3], s: number, t: V3): number[] {
  return [r[0][0] * s, r[0][1] * s, r[0][2] * s, 0, r[1][0] * s, r[1][1] * s, r[1][2] * s, 0, r[2][0] * s, r[2][1] * s, r[2][2] * s, 0, t[0], t[1], t[2], 1];
}
const apply = (m: number[], p: V3): V3 => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
/** Manifold's transform takes a column-major 4x4 */
const m43 = (m: number[]) => m as unknown as Parameters<ManifoldT['transform']>[0];

/**
 * The empty cells of `m` connected to the cell at (a, b), when they are
 * enclosed by material (a hole, not the space round the outline), with the
 * depth of the front round them.
 */
function enclosedAt(m: DepthMap, a: number, b: number): { cells: number[]; rim: number } | null {
  const i0 = Math.floor((a - m.a0) / m.cell), j0 = Math.floor((b - m.b0) / m.cell);
  if (i0 < 0 || j0 < 0 || i0 >= m.na || j0 >= m.nb || m.c[j0 * m.na + i0] > -Infinity) return null;
  const seen = new Uint8Array(m.c.length), cells: number[] = [], stack = [j0 * m.na + i0];
  seen[stack[0]] = 1;
  const rims: number[] = [];
  while (stack.length) {
    const k = stack.pop()!;
    cells.push(k);
    const i = k % m.na, j = (k - i) / m.na;
    if (i === 0 || j === 0 || i === m.na - 1 || j === m.nb - 1) return null; // reaches the edge: not a hole
    for (const n of [k - 1, k + 1, k - m.na, k + m.na]) {
      if (seen[n]) continue;
      seen[n] = 1;
      if (m.c[n] === -Infinity) stack.push(n);
      else rims.push(m.c[n]);
    }
  }
  if (!rims.length) return null;
  // the hole's own edge is often rounded over: the front round it, not the mean down that bevel
  rims.sort((x, y) => x - y);
  return { cells, rim: rims[Math.floor(rims.length * 0.9)] };
}

/**
 * Fits a press-on (in its own frame, as designed for the other goose) to our
 * goose: see the top of this file.
 */
export async function adaptPressOn(piece: ManifoldT, goose: ManifoldT, gooseMesh: IndexedMesh, points: Record<string, MagnetVoid>, opts: PressOnOptions = {}): Promise<PressOnResult> {
  const o = { ...DEFAULT_PRESS_ON, ...opts };
  const { Manifold } = await manifold();
  const warnings: string[] = [], notes: string[] = [];
  const beak = beakFrame(gooseMesh, points);
  // slicer exports of smooth shapes run to millions of triangles; a 0.02 mm tolerance takes most of them away unseen
  if (piece.numTri() > 400_000) {
    const before = piece.numTri();
    piece = piece.simplify(0.02);
    notes.push(`simplified from ${before.toLocaleString('en-US')} to ${piece.numTri().toLocaleString('en-US')} triangles (0.02 mm)`);
  }
  const ax = pressOnAxes(piece, o.flip);
  // in-plane spin about the front axis
  let up = ax.up;
  if (o.spin) {
    const a = (o.spin * Math.PI) / 180, side = cross(ax.front, up);
    up = norm(add(mul(up, Math.cos(a)), mul(side, Math.sin(a))));
  }
  const side = cross(up, ax.front); // piece right-hand: (side, up, front)
  // world axes: up → z, front → the beak's forward, side → up × forward
  const W_up: V3 = [0, 0, 1], W_f = beak.forward, W_side = cross(W_up, W_f);
  // R maps piece basis vectors to world: R = Σ world_k ⊗ piece_k
  const R = (p: V3): V3 => add(add(mul(W_side, dot(p, side)), mul(W_up, dot(p, up))), mul(W_f, dot(p, ax.front)));
  const cols: [V3, V3, V3] = [R([1, 0, 0]), R([0, 1, 0]), R([0, 0, 1])];

  // the piece's lowest point and its hole, along its up axis
  const bb = piece.boundingBox();
  const mesh = fromManifold(piece);
  let low = Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) low = Math.min(low, dot([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]], up));
  const holeC: V3 = ax.hole ? ax.hole.centre : [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
  if (!ax.hole) warnings.push('no hole right through the piece was found; the beak hole is cut where the middle of it lands');
  // where the beak passes: halfway from root to tip
  const mid = mul(add(beak.root, beak.tip), 0.5);
  const holeUp = dot(holeC, up) - low;
  const scale = o.scale ?? (holeUp > 1 ? mid[2] / holeUp : 1);
  // how far behind its front the other goose's face was: the deepest backward-facing surface just round the hole
  // (the roof of the hollow its head sat in, where its beak came through)
  let ceiling = ax.back;
  if (ax.hole) {
    const r0 = ax.hole.radius + 0.5, r1 = ax.hole.radius + 6;
    const P = mesh.positions, Tr = mesh.triangles;
    let best = -Infinity;
    for (let t = 0; t < Tr.length; t += 3) {
      const A = Tr[t] * 3, B = Tr[t + 1] * 3, C = Tr[t + 2] * 3;
      const c: V3 = [(P[A] + P[B] + P[C]) / 3, (P[A + 1] + P[B + 1] + P[C + 1]) / 3, (P[A + 2] + P[B + 2] + P[C + 2]) / 3];
      const d = sub(c, holeC);
      const inPlane = Math.hypot(dot(d, up), dot(d, side));
      if (inPlane < r0 || inPlane > r1) continue;
      const n = norm(cross([P[B] - P[A], P[B + 1] - P[A + 1], P[B + 2] - P[A + 2]], [P[C] - P[A], P[C + 1] - P[A + 1], P[C + 2] - P[A + 2]]));
      if (dot(n, ax.front) > -0.5) continue;
      best = Math.max(best, dot(c, ax.front));
    }
    if (best > -Infinity) ceiling = best;
  }
  // place: the hole's axis through the middle of our beak; the old face depth at our beak's root
  const fr: ViewFrame = { o: beak.tip, l: W_side, u: W_up, f: W_f };
  const rootC = toFrame(fr, beak.root);
  const midF = toFrame(fr, mid);
  const hw = mul(R(holeC), scale); // the hole's centre after turning and scaling, before moving
  const hwF = toFrame({ ...fr, o: [0, 0, 0] }, hw);
  // translation in frame coords: a and b put the hole on the beak's middle; c puts the old face (ceiling) at our root
  const ceilingF = (ceiling - dot(holeC, ax.front)) * scale + hwF[2];
  const tF: V3 = [midF[0] - hwF[0] + o.shift[0], midF[1] - hwF[1] + o.shift[1], rootC[2] - ceilingF + o.shift[2]];
  const t = add(add(fr.o, mul(fr.l, tF[0])), add(mul(fr.u, tF[1]), mul(fr.f, tF[2])));
  const matrix = affine(cols, scale, t);
  let placed = piece.transform(m43(matrix));
  notes.push(`scaled ×${scale.toFixed(3)} so the beak hole meets the beak`);

  // everything below in the front-view frame
  const pmesh = fromManifold(placed);
  let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity, cmin = Infinity, cmax = -Infinity;
  for (let i = 0; i < pmesh.positions.length; i += 3) {
    const q = toFrame(fr, [pmesh.positions[i], pmesh.positions[i + 1], pmesh.positions[i + 2]]);
    amin = Math.min(amin, q[0]); amax = Math.max(amax, q[0]); bmin = Math.min(bmin, q[1]); bmax = Math.max(bmax, q[1]); cmin = Math.min(cmin, q[2]); cmax = Math.max(cmax, q[2]);
  }
  const pad = 4;
  const bounds: [number, number, number, number] = [amin - pad, amax + pad, bmin - pad, bmax + pad];
  const cell = o.cell;

  // 1. fill the other goose's hollow: up to just under the front surface, never past the outline
  const front = depthMap(pmesh, fr, bounds, cell);
  if (o.fillOld) {
    // only cells whose neighbours all have material, so the fill stays inside the outline and off the hole's wall
    const shrunk = new Float32Array(front.c.length).fill(-Infinity);
    for (let j = 1; j < front.nb - 1; j++) for (let i = 1; i < front.na - 1; i++) {
      let m = Infinity;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) m = Math.min(m, front.c[(j + dj) * front.na + i + di]);
      if (m > -Infinity) shrunk[j * front.na + i] = m - 0.6;
    }
    // the old beak hole too, flush with the front round it: our beak cuts its own hole when the goose is carved
    // out below, so the piece closes round our smaller beak instead of leaving a gap to the face
    const hole = enclosedAt(front, midF[0], midF[1]);
    if (hole) {
      // two cells into the wall round it as well, so the plug joins the wall rather than floating in the hole
      const inHole = new Uint8Array(front.c.length);
      for (const k of hole.cells) inHole[k] = 1;
      for (const k of hole.cells) {
        const i = k % front.na, j = (k - i) / front.na;
        for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
          const n = (j + dj) * front.na + i + di;
          const v = inHole[n] ? hole.rim : Math.min(front.c[n], hole.rim);
          shrunk[n] = Math.max(shrunk[n], v - 0.6);
        }
      }
    }
    const back = cmin; // the back plane of the placed piece
    let fill = await columnSolid({ ...front, c: shrunk }, fr, back - 3, back - 2, 'shrink');
    fill = fill.trimByPlane(fr.f, dot(fr.f, fr.o) + back + 0.01);
    if (!fill.isEmpty()) placed = Manifold.union([placed, fill]);
  }

  // 2. the head magnet: a pocket in the material over it, with a bridge back to it if the piece stops short
  const head = points.head;
  const gooseMap = dilate(depthMap(gooseMesh, fr, bounds, cell), o.clearance);
  // the goose's outline seen from the front: the top of the goose in each column of cells
  const topAt = (a: number) => {
    const i = Math.floor((a - gooseMap.a0) / cell);
    if (i < 0 || i >= gooseMap.na) return -Infinity;
    for (let j = gooseMap.nb - 1; j >= 0; j--) if (gooseMap.c[j * gooseMap.na + i] > -Infinity) return gooseMap.b0 + (j + 1) * cell;
    return -Infinity;
  };
  let pocket: ManifoldT | null = null;
  if (o.magnet && head) {
    const m = toFrame(fr, head.center);
    const r = o.magnet.diameter / 2 + 0.15;
    let under = -Infinity;
    for (let a = m[0] - r; a <= m[0] + r; a += cell / 2) under = Math.max(under, topAt(a));
    under += o.clearance;
    const ceilingTop = under + o.magnet.thickness + 0.2;
    const pieceTop = bmax;
    const short = ceilingTop + 1.2 - pieceTop;
    // a block over the head carries the magnet where the piece does not: a bridge back from the piece when the
    // magnet is behind it, a cap standing proud of its top when the piece is not tall enough to cover it
    if (m[2] - r - 3 < cmin || short > 0) {
      const back = Math.min(m[2] - r - 3, cmin + 1);
      const len = Math.max(cmin + 2, m[2] + r + 3) - back;
      const w = 2 * r + 6, h = ceilingTop + 1.6 - under + 2;
      const bridge = Manifold.cube([w, h, len]).translate([m[0] - w / 2, under - 2, back]);
      const toWorld = [fr.l[0], fr.l[1], fr.l[2], 0, fr.u[0], fr.u[1], fr.u[2], 0, fr.f[0], fr.f[1], fr.f[2], 0, fr.o[0], fr.o[1], fr.o[2], 1];
      placed = Manifold.union([placed, bridge.transform(m43(toWorld))]);
      if (short > 0) notes.push(`the piece's top is ${short.toFixed(1)} mm too low to cover the head magnet, so a cap for it stands ${(short + 0.4).toFixed(1)} mm above the top at the back`);
      else notes.push(`a ${(cmin - back).toFixed(0)} mm bridge over the head carries the magnet`);
    }
    {
      const cyl = Manifold.cylinder(ceilingTop - under + 3, r, r, 48).translate([0, 0, under - 3]);
      // the cylinder is along z = the frame's u: a, c horizontal → world
      const toWorld = [fr.l[0], fr.l[1], fr.l[2], 0, fr.f[0], fr.f[1], fr.f[2], 0, fr.u[0], fr.u[1], fr.u[2], 0, fr.o[0], fr.o[1], fr.o[2], 1];
      pocket = cyl.translate([m[0], m[2], 0]).transform(m43(toWorld));
      notes.push(`a ${o.magnet.diameter} × ${o.magnet.thickness} mm magnet pocket over the head magnet, open underneath`);
    }
  }

  // 3. carve our goose out along the way the piece is pushed on: everything behind the goose's front in each column
  const carve = await columnSolid({ ...gooseMap, c: Float32Array.from(gooseMap.c, (v) => (v === -Infinity ? v : v + o.clearance)) }, fr, cmin - 20, cmin - 10, 'grow');
  let solid = placed.subtract(carve);
  if (pocket) solid = solid.subtract(pocket);
  // keep the main body; crumbs the carve leaves behind go
  const bodies = solid.decompose().sort((a, b) => b.volume() - a.volume());
  const main = bodies[0];
  const kept = bodies.filter((b) => b === main || b.volume() > 0.02 * main.volume());
  if (kept.length < bodies.length) notes.push(`${bodies.length - kept.length} crumb(s) under 2% of the piece left out`);
  solid = kept.length > 1 ? Manifold.union(kept) : main;
  // how far the beak comes through: its tip against the piece's front round the hole
  const tipF = toFrame(fr, beak.tip);
  let rim = -Infinity;
  const ti = Math.floor((tipF[0] - front.a0) / cell), tj = Math.floor((tipF[1] - front.b0) / cell), rr = Math.ceil(12 / cell);
  for (let j = tj - rr; j <= tj + rr; j++) for (let i = ti - rr; i <= ti + rr; i++) if (i >= 0 && j >= 0 && i < front.na && j < front.nb) rim = Math.max(rim, front.c[j * front.na + i]);
  if (rim > -Infinity) {
    const out = tipF[2] - rim;
    notes.push(out >= 0 ? `the beak tip stands ${out.toFixed(1)} mm proud of the piece round it` : `the beak tip stops ${(-out).toFixed(1)} mm short of the front round it`);
  }
  return { solid, scale, matrix, warnings, notes };
}

// ---------- outfits ----------

/**
 * Pockets for the goose's side (wing) magnets in a clip-on garment, where it
 * covers them: a pocket for the magnet, open on the inside, square to the
 * seat. Where the garment stands off the body there, a boss reaches in from
 * its wall to just short of the goose (carved to the goose's shape when the
 * goose is given), with the pocket in its end; where the wall is too thin
 * for the pocket a low rounded pad is added outside.
 */
export async function wingMagnetPockets(garment: ManifoldT, points: Record<string, MagnetVoid>, opts: { reach?: number; magnet?: { diameter: number; thickness: number }; goose?: ManifoldT; clearance?: number } = {}): Promise<{ solid: ManifoldT; placed: string[]; missed: string[]; padded: string[]; bossed: string[] }> {
  const { Manifold } = await manifold();
  const placed: string[] = [], missed: string[] = [], padded: string[] = [], bossed: string[] = [];
  let solid = garment;
  const reach = opts.reach ?? 12, clear = opts.clearance ?? 0.4;
  const mesh = fromManifold(garment);
  for (const name of ['left_wing', 'right_wing']) {
    const p = points[name];
    if (!p) continue;
    const face = p.faceCenter ?? p.center;
    const surface = p.center; // embedded seats: the skin's outer point over the magnet
    const n = norm(p.axis);
    const skin = Math.max(0, dot(sub(surface, face), n));
    // the garment's inner surface straight out from the seat
    const hit = rayHit(mesh, face, n, 40);
    if (hit === null || hit - skin > reach) { missed.push(name); continue; }
    const side = norm(p.sideAxis ?? cross(n, [0, 0, 1]));
    const up = cross(n, side);
    // a disc magnet of the given size, or one the size of the seat's own
    const disc = opts.magnet;
    const size = disc ? [disc.diameter, disc.diameter] : p.shape === 'box' && p.size ? p.size : [p.diameter, p.diameter];
    const depth = (disc ? disc.thickness : p.depth) + 0.2;
    const boxy = !disc && p.shape === 'box';
    const frame = (o: V3) => [side[0], side[1], side[2], 0, up[0], up[1], up[2], 0, n[0], n[1], n[2], 0, o[0], o[1], o[2], 1];
    const R = Math.hypot(size[0], size[1]) / 2 + 2;
    let mouth = add(face, mul(n, hit)); // where the pocket opens
    if (hit - skin > clear + 1) {
      // a boss from the wall in to the goose
      const start = skin + clear, len = hit - start + 1;
      let boss = Manifold.cylinder(len, R, R, 48).transform(m43(frame(add(face, mul(n, start)))));
      if (opts.goose) boss = boss.subtract(opts.goose);
      solid = solid.add(boss);
      mouth = add(face, mul(n, start));
      bossed.push(name);
    } else {
      const wall = rayHit(mesh, add(mouth, mul(n, 0.05)), n, 30) ?? 0;
      if (wall < depth + 0.8) {
        const h = depth + 0.8;
        const pad = Manifold.sphere(1, 64).scale([R + 1, R + 1, h]).trimByPlane([0, 0, 1], 0);
        solid = solid.add(pad.transform(m43(frame(mouth))));
        padded.push(name);
      }
    }
    const box = boxy
      ? Manifold.cube([size[0] + 0.3, size[1] + 0.3, depth + 3], true).translate([0, 0, (depth + 3) / 2 - 3])
      : Manifold.cylinder(depth + 3, size[0] / 2 + 0.15, size[0] / 2 + 0.15, 48).translate([0, 0, -3]);
    solid = solid.subtract(box.transform(m43(frame(mouth))));
    placed.push(name);
  }
  return { solid, placed, missed, padded, bossed };
}

/** Distance along a ray to the first surface of a mesh, or null. */
function rayHit(mesh: IndexedMesh, o: V3, d: V3, max: number): number | null {
  const all = rayAll(mesh, o, d, max);
  return all.length ? all[0] : null;
}
function rayAll(mesh: IndexedMesh, o: V3, d: V3, max: number): number[] {
  const P = mesh.positions, T = mesh.triangles;
  const out: number[] = [];
  for (let t = 0; t < T.length; t += 3) {
    const a: V3 = [P[T[t] * 3], P[T[t] * 3 + 1], P[T[t] * 3 + 2]];
    const b: V3 = [P[T[t + 1] * 3], P[T[t + 1] * 3 + 1], P[T[t + 1] * 3 + 2]];
    const c: V3 = [P[T[t + 2] * 3], P[T[t + 2] * 3 + 1], P[T[t + 2] * 3 + 2]];
    const e1 = sub(b, a), e2 = sub(c, a);
    const h = cross(d, e2);
    const det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(o, a);
    const u = dot(s, h) / det;
    if (u < 0 || u > 1) continue;
    const q = cross(s, e1);
    const v = dot(d, q) / det;
    if (v < 0 || u + v > 1) continue;
    const dist = dot(e2, q) / det;
    if (dist > 1e-6 && dist < max) out.push(dist);
  }
  return out.sort((a, b) => a - b);
}

// ---------- hooded outfits ----------

export interface HoodOptions {
  /** scale from the other goose to ours */
  scale?: number;
  /** room left between the goose and the inside, mm */
  clearance?: number;
  /** degrees about the vertical, on top of facing the hood's front (-y) to the beak */
  turn?: number;
  /** extra height, mm, on top of the hood's ceiling resting just over the head */
  lift?: number;
  /** material runs to keep (see toManifoldTagged) */
  tags?: { firstID: number; count: number; fallback?: number };
}

const centroid = (polys: [number, number][][]): [number, number, number] => {
  let sx = 0, sy = 0, sa = 0;
  for (const p of polys) for (let i = 0; i < p.length; i++) {
    const [ax, ay] = p[i], [bx, by] = p[(i + 1) % p.length], c = ax * by - bx * ay;
    sa += c; sx += (ax + bx) * c; sy += (ay + by) * c;
  }
  return Math.abs(sa) > 1e-9 ? [sx / (3 * sa), sy / (3 * sa), sa / 2] : [0, 0, 0];
};

/** A running mean over `w` entries each side, skipping entries that are not numbers. */
function smoothSeries(v: number[], w: number): number[] {
  return v.map((_, i) => {
    let s = 0, n = 0;
    for (let k = i - w; k <= i + w; k++) if (k >= 0 && k < v.length && Number.isFinite(v[k])) { s += v[k]; n++; }
    return n ? s / n : NaN;
  });
}

/**
 * Fits a hooded outfit made for the other goose (front at -y, upright) to
 * ours: see the top of this file.
 */
export async function fitHood(garment: ManifoldT, goose: ManifoldT, gooseMesh: IndexedMesh, points: Record<string, MagnetVoid>, opts: HoodOptions = {}): Promise<{ solid: ManifoldT; mesh: IndexedMesh; faceMaterial?: Uint8Array; warnings: string[]; notes: string[] }> {
  const scale = opts.scale ?? OTHER_GOOSE_SCALE, clearance = opts.clearance ?? 1;
  const { Manifold } = await manifold();
  const warnings: string[] = [], notes: string[] = [];
  const beak = beakFrame(gooseMesh, points);
  const f = beak.forward;
  // turn its front (-y) to the beak, and scale
  const phi = Math.atan2(f[1], f[0]) + Math.PI / 2 + ((opts.turn ?? 0) * Math.PI) / 180;
  const c = Math.cos(phi) * scale, sn = Math.sin(phi) * scale;
  let g = garment.transform([c, sn, 0, 0, -sn, c, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1] as never);
  // the hood's ceiling: straight up from the middle of the hood, its inside
  let bb = g.boundingBox();
  const zAt = (t: number) => bb.min[2] + t * (bb.max[2] - bb.min[2]);
  const mesh0 = fromManifold(g);
  let ceiling = bb.max[2] - 2;
  {
    const z = zAt(0.85);
    const [hx, hy] = centroid(g.slice(z).hull().toPolygons() as [number, number][][]);
    const t = rayHit(mesh0, [hx, hy, z], [0, 0, 1], bb.max[2] - z + 1);
    if (t !== null) ceiling = z + t;
  }
  const gb = goose.boundingBox();
  const headTop = gb.max[2];
  const dz = headTop + clearance + 1 + (opts.lift ?? 0) - ceiling;
  g = g.translate([0, 0, dz]);
  bb = g.boundingBox();
  notes.push(`scaled ×${scale.toFixed(2)}, the hood's ceiling ${(clearance + 1 + (opts.lift ?? 0)).toFixed(1)} mm over the head, the hem ${bb.min[2].toFixed(0)} mm above the desk`);

  // each height's middle: the goose's (its beak left out) and the garment's (the hull of its section, so an open front counts)
  const step = 2;
  const zs: number[] = [];
  for (let z = bb.min[2] + step / 2; z < bb.max[2]; z += step) zs.push(z);
  const noBeak = goose.trimByPlane([-f[0], -f[1], 0], -(f[0] * beak.root[0] + f[1] * beak.root[1]) - 1);
  const ox: number[] = [], oy: number[] = [], gx: number[] = [], gy: number[] = [];
  for (const z of zs) {
    const src = z > beak.root[2] - 20 ? noBeak : goose;
    const [x, y, a] = centroid(src.slice(z).toPolygons() as [number, number][][]);
    ox.push(a > 1 ? x : NaN); oy.push(a > 1 ? y : NaN);
    const [hx, hy, ha] = centroid(g.slice(z).hull().toPolygons() as [number, number][][]);
    gx.push(ha > 1 ? hx : NaN); gy.push(ha > 1 ? hy : NaN);
  }
  // above the head there is no goose: carry its last middle up
  for (let k = 1; k < zs.length; k++) if (!Number.isFinite(ox[k])) { ox[k] = ox[k - 1]; oy[k] = oy[k - 1]; }
  for (let k = zs.length - 2; k >= 0; k--) if (!Number.isFinite(ox[k])) { ox[k] = ox[k + 1]; oy[k] = oy[k + 1]; }
  const w = Math.round(10 / step);
  const sox = smoothSeries(ox, w), soy = smoothSeries(oy, w), sgx = smoothSeries(gx, w), sgy = smoothSeries(gy, w);
  const shiftX = smoothSeries(sox.map((v, k) => v - sgx[k]), w), shiftY = smoothSeries(soy.map((v, k) => v - sgy[k]), w);
  const kOf = (z: number) => Math.min(zs.length - 1, Math.max(0, (z - zs[0]) / step));
  const lerp = (arr: number[], z: number) => { const kf = kOf(z), k0 = Math.floor(kf), k1 = Math.min(arr.length - 1, k0 + 1), t = kf - k0; const a = Number.isFinite(arr[k0]) ? arr[k0] : arr[k1], b = Number.isFinite(arr[k1]) ? arr[k1] : arr[k0]; return a * (1 - t) + b * t; };

  // the moved garment, sampled finely so the moves bend it smoothly
  const tags = opts.tags;
  const refined = g.refineToLength(2);
  const tagged = tags ? fromManifoldTagged(refined, tags.firstID, tags.count, tags.fallback ?? 0) : null;
  const m = tagged ? tagged.mesh : fromManifold(refined);
  const P = Float32Array.from(m.positions);
  for (let i = 0; i < P.length; i += 3) { P[i] += lerp(shiftX, P[i + 2]); P[i + 1] += lerp(shiftY, P[i + 2]); }
  let moved = tags ? await toManifoldTagged({ positions: P, triangles: m.triangles }, tagged!.faceMaterial, tags.firstID) : await toManifold({ positions: P, triangles: m.triangles });

  // where its inside would touch the goose, push it out: per height and angle round our goose's middle, smoothed
  const N = 72, B = zs.length;
  const need = new Float32Array(N * B);
  for (let k = 0; k < B; k++) {
    const z = zs[k], cx = sox[k], cy = soy[k];
    const gin = new Float32Array(N).fill(Infinity), gout = new Float32Array(N);
    radialExtents(moved.slice(z).toPolygons() as [number, number][][], cx, cy, N, 0, gin, gout);
    const oin = new Float32Array(N).fill(Infinity), oout = new Float32Array(N);
    radialExtents(goose.slice(z).toPolygons() as [number, number][][], cx, cy, N, 0, oin, oout);
    for (let i = 0; i < N; i++) if (gin[i] < Infinity && oout[i] > 0) need[k * N + i] = Math.max(0, oout[i] + clearance - gin[i]);
  }
  let push = need;
  {
    // the largest over the blur's reach, then a blur: the wall moves out smoothly and never back in where the goose needs room
    const ma = 4, mb = 3;
    const grown = new Float32Array(push.length);
    for (let k = 0; k < B; k++) for (let i = 0; i < N; i++) {
      let mx = 0;
      for (let dk = -mb; dk <= mb; dk++) { const k2 = Math.min(B - 1, Math.max(0, k + dk)); for (let di = -ma; di <= ma; di++) mx = Math.max(mx, push[k2 * N + ((i + di + N) % N)]); }
      grown[k * N + i] = mx;
    }
    push = grown;
    for (let pass = 0; pass < 3; pass++) {
      const next = new Float32Array(push.length);
      for (let k = 0; k < B; k++) for (let i = 0; i < N; i++) {
        let sum = 0, n = 0;
        for (let dk = -mb; dk <= mb; dk++) { const k2 = Math.min(B - 1, Math.max(0, k + dk)); for (let di = -ma; di <= ma; di++) { sum += push[k2 * N + ((i + di + N) % N)]; n++; } }
        next[k * N + i] = sum / n;
      }
      push = next;
    }
  }
  let most = 0;
  for (const v of push) most = Math.max(most, v);
  if (most > 0.05) {
    for (let i = 0; i < P.length; i += 3) {
      const z = P[i + 2], kf = kOf(z), k0 = Math.floor(kf), k1 = Math.min(B - 1, k0 + 1), t = kf - k0;
      const cx = lerp(sox, z), cy = lerp(soy, z);
      const dx = P[i] - cx, dy = P[i + 1] - cy, r = Math.hypot(dx, dy);
      if (r < 1e-6) continue;
      const af = ((Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * N - 0.5;
      const i0 = ((Math.floor(af) % N) + N) % N, i1 = (i0 + 1) % N, fa = af - Math.floor(af);
      const row = (k: number) => push[k * N + i0] * (1 - fa) + push[k * N + i1] * fa;
      const d = row(k0) * (1 - t) + row(k1) * t;
      P[i] += (dx / r) * d; P[i + 1] += (dy / r) * d;
    }
    moved.delete();
    moved = tags ? await toManifoldTagged({ positions: P, triangles: m.triangles }, tagged!.faceMaterial, tags.firstID) : await toManifold({ positions: P, triangles: m.triangles });
    notes.push(`pushed out by up to ${most.toFixed(1)} mm where it would touch the goose`);
  }
  // what the smoothed push left touching the goose (a few mm³ at most) is cut away
  const overlap = moved.intersect(goose).volume();
  if (overlap > 0.5) {
    const cut = moved.subtract(goose);
    const bodies = cut.decompose().sort((a, b) => b.volume() - a.volume());
    moved.delete();
    moved = bodies.length > 1 ? Manifold.union(bodies.filter((b) => b.volume() > 0.02 * bodies[0].volume())) : bodies[0];
    notes.push(`${overlap.toFixed(0)} mm³ still touching the goose cut away`);
  }
  const out = tags ? fromManifoldTagged(moved, tags.firstID, tags.count, tags.fallback ?? 0) : { mesh: fromManifold(moved), faceMaterial: undefined };
  return { solid: moved, mesh: out.mesh, faceMaterial: out.faceMaterial, warnings, notes };
}
