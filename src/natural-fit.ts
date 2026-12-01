// A natural clothing fit (prototype, CLI only: `node src/cli.ts natural`).
//
// `wrapGarment` re-seats every vertex of the model on the goose: it squashes
// the model's height to the hem-to-neck span, shears it along the neck's
// lean, and reads each vertex's new radius off the body at its own angle and
// height. Sleeves, hoods and pockets are stretched and smeared with the wall
// they sit on, and the body's relief and the grid of the reference tables
// print through as bands.
//
// This fit changes the model as little as it can instead:
//   1. the model keeps its own shape at one uniform scale, upright, its axis
//      through the neck (only a plain band of its height may be squeezed);
//   2. the goose is carved out of its inside (the drop-on shape, so it still
//      slides on over the head), which costs nothing on the outside;
//   3. only where the goose would come through the wall is the wall pushed
//      out, radially about the model's own axis, by a smooth field (dilated,
//      blurred, sampled with a cubic B-spline), so what stands on that wall
//      moves with it in one piece;
//   4. where the push would pass `maxPush`, the wall is opened instead, with
//      a smooth outline cut square to the wall: the back and tail come out
//      of the garment, as they would out of a real one.

import type { Manifold as ManifoldT } from 'manifold-3d';
import { contours } from 'd3-contour';
import type { IndexedMesh } from './stl.ts';
import { fromManifold, fromManifoldTagged, manifold, toManifold, toManifoldTagged } from './fit.ts';
import { bodyProfile, sweepDown, envelopeProfile, smoothProfile, maxProfile, offsetProfile, clipProfile, loftSolid, trimGarment, cavityProfile, radialExtents, DEFAULT_GARMENT, type BodyProfile, type WrapOptions } from './clothing.ts';

export interface NaturalOptions {
  /** uniform scale of the model; default: so that it reaches from `bottom` to `top` */
  size?: number;
  /** height on the goose where the model's bottom edge lands, mm (default 40, the underside of the body) */
  bottom?: number;
  /** the highest the model's top edge may reach when the size is automatic, mm (default 124, a collar's height up the neck) */
  top?: number;
  /** degrees about the vertical on top of facing the model's -y to the goose's front */
  turn?: number;
  /** move the model's axis off the neck's centre: mm toward the tail, mm toward the goose's left */
  back?: number;
  left?: number;
  /** wall kept between the goose and the outside, mm */
  minWall?: number;
  /** gap between goose and garment, mm */
  clearance?: number;
  /** the most the wall may be pushed out, mm; past that it is opened instead. Infinity (default) covers the whole body, tail included */
  maxPush?: number;
  /** squeeze a plain band of the model's height: from `from` to `to` mm above its bottom (its own scale), to `factor` of that height */
  plain?: { from: number; to: number; factor: number };
  /** reach of the smoothing of the push, mm */
  blur?: number;
  floor?: WrapOptions['floor'];
  garmentBand?: [number, number];
  /** the model's material runs (from loadModel), carried through into result.faceMaterial */
  tags?: { firstID: number; count: number; fallback?: number };
}

export interface NaturalResult {
  solid: ManifoldT;
  mesh: IndexedMesh;
  faceMaterial?: Uint8Array;
  /** the scale used */
  size: number;
  /** heights of the garment's bottom and top edges on the goose */
  span: [number, number];
  /** the largest push the goose asked for, mm, and the wall opened where it comes through, mm² */
  mostNeeded: number;
  opened: number;
  notes: string[];
}

/** A max filter (optional) then three box blurs over a [K][N] grid; the angle wraps, the height clamps. */
function dilateBlur(g: Float32Array, K: number, N: number, kz: number, ka: number, dilate = true): Float32Array {
  const pass = (src: Float32Array, fn: 'max' | 'mean') => {
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
    for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
      let m = fn === 'max' ? -Infinity : 0;
      for (let a = -ka; a <= ka; a++) { const v = src[k * N + ((i + a + N) % N)]; m = fn === 'max' ? Math.max(m, v) : m + v; }
      tmp[k * N + i] = fn === 'max' ? m : m / (2 * ka + 1);
    }
    for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
      let m = fn === 'max' ? -Infinity : 0;
      for (let d = -kz; d <= kz; d++) { const v = tmp[Math.min(K - 1, Math.max(0, k + d)) * N + i]; m = fn === 'max' ? Math.max(m, v) : m + v; }
      out[k * N + i] = fn === 'max' ? m : m / (2 * kz + 1);
    }
    return out;
  };
  let w = dilate ? pass(g, 'max') : g;
  for (let n = 0; n < 3; n++) w = pass(w, 'mean');
  return w;
}

/** Cubic B-spline sample of a [K][N] grid at fractional (height, angle) indices: C2, so the pushed surface has no crease along a grid line. */
function bspline(g: Float32Array, K: number, N: number, kf: number, af: number): number {
  const w = (t: number) => [((1 - t) ** 3) / 6, (3 * t ** 3 - 6 * t ** 2 + 4) / 6, (-3 * t ** 3 + 3 * t ** 2 + 3 * t + 1) / 6, (t ** 3) / 6];
  const k0 = Math.floor(kf), i0 = Math.floor(af), wk = w(kf - k0), wa = w(af - i0);
  let sum = 0;
  for (let dk = 0; dk < 4; dk++) {
    const k = Math.min(K - 1, Math.max(0, k0 - 1 + dk));
    let row = 0;
    for (let da = 0; da < 4; da++) row += wa[da] * g[k * N + ((((i0 - 1 + da) % N) + N) % N)];
    sum += wk[dk] * row;
  }
  return sum;
}

/** The centre of the neck just above the body: the biggest section 4 mm over the default neck height. */
function neckCentre(goose: ManifoldT): [number, number] {
  let best = { x: 0, y: 0, a: 0 };
  for (const poly of goose.slice(DEFAULT_GARMENT.neck + 4).toPolygons() as [number, number][][]) {
    let a = 0, x = 0, y = 0;
    for (let i = 0; i < poly.length; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length], c = x0 * y1 - x1 * y0; a += c; x += (x0 + x1) * c; y += (y0 + y1) * c; }
    if (Math.abs(a / 2) > best.a) best = { x: x / (3 * a), y: y / (3 * a), a: Math.abs(a / 2) };
  }
  return [best.x, best.y];
}

/**
 * Fits an imported garment (its own frame: bottom down, front at -y) to the
 * goose while keeping its shape: see the top of this file.
 */
export async function naturalFit(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions = {}): Promise<NaturalResult> {
  const { Manifold, CrossSection } = await manifold();
  const notes: string[] = [];
  const clearance = opts.clearance ?? 0.4, minWall = opts.minWall ?? 1.2, maxPush = opts.maxPush ?? Infinity;
  const zBot = opts.bottom ?? 40;
  const t = trimGarment(garment, { floor: opts.floor ?? 'auto', garmentBand: opts.garmentBand }, notes);
  garment = t.garment;
  const { bb, gcx, gcy } = t;
  const gz0 = bb.min[2], gh = bb.max[2] - gz0;

  // height map: uniform, except a plain band squeezed to `factor`, its ends eased over 4 mm so the map has no kink
  const pl = opts.plain;
  const rate = (h: number) => {
    if (!pl) return 1;
    const e = 4, sm = (v: number) => { const c = Math.min(1, Math.max(0, v)); return c * c * (3 - 2 * c); };
    return 1 - (1 - pl.factor) * sm((h - (pl.from - e)) / (2 * e)) * sm(((pl.to + e) - h) / (2 * e));
  };
  const STEP = 0.25, nz = Math.ceil(gh / STEP);
  const acc = new Float32Array(nz + 1);
  for (let j = 1; j <= nz; j++) acc[j] = acc[j - 1] + STEP * rate((j - 0.5) * STEP);
  const s = opts.size ?? Math.min(1.5, ((opts.top ?? 124) - zBot) / acc[nz]);
  const Zof = (zg: number) => { const f = Math.min(nz - 1e-6, Math.max(0, (zg - gz0) / STEP)), j = Math.floor(f); return zBot + s * (acc[j] + (acc[j + 1] - acc[j]) * (f - j)); };
  const Zinv = (z: number) => { let lo = gz0, hi = gz0 + gh; for (let n = 0; n < 30; n++) { const m = (lo + hi) / 2; if (Zof(m) < z) lo = m; else hi = m; } return (lo + hi) / 2; };
  const zTop = Zof(gz0 + gh);
  notes.push(`size ×${s.toFixed(2)}: ${(s * (bb.max[0] - bb.min[0])).toFixed(0)} × ${(s * (bb.max[1] - bb.min[1])).toFixed(0)} mm across, from z=${zBot.toFixed(0)} to ${zTop.toFixed(0)}`);

  // where it stands: its axis through the neck, its front to the goose's front
  const front = cavityProfile(goose, { ...DEFAULT_GARMENT, axisToNeck: 0 }).front;
  const [nx, ny] = neckCentre(goose);
  const fx = Math.cos(front), fy = Math.sin(front);
  const px = nx - (opts.back ?? 0) * fx - (opts.left ?? 0) * fy, py = ny - (opts.back ?? 0) * fy + (opts.left ?? 0) * fx;
  const turn = front + Math.PI / 2 + ((opts.turn ?? 0) * Math.PI) / 180;

  // the goose about that axis: the drop-on seat from the garment's bottom to its top
  const dz = 1, N = 180;
  const body = sweepDown(clipProfile(bodyProfile(goose, zBot, dz, N, [px, py]), zBot, zTop));
  const seat: BodyProfile = offsetProfile(maxProfile(sweepDown(smoothProfile(envelopeProfile(body, 2, dz), 2)), body), clearance);
  const K = seat.z.length;
  // the placed garment's outside on the same grid
  const rIn = new Float32Array(K * N).fill(Infinity), rOut = new Float32Array(K * N);
  for (let k = 0; k < K; k++) {
    const zg = Zinv(seat.z[k]);
    if (zg <= gz0 + 0.05 || zg >= gz0 + gh - 0.05) continue;
    radialExtents(garment.slice(zg).toPolygons() as [number, number][][], gcx, gcy, N, turn, rIn.subarray(k * N, (k + 1) * N), rOut.subarray(k * N, (k + 1) * N));
  }
  for (let j = 0; j < K * N; j++) rOut[j] *= s;
  // how far the outside has to move for the goose and a wall to fit behind it
  const need = new Float32Array(K * N), open = new Float32Array(K * N);
  let most = 0, cells = 0;
  for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
    const j = k * N + i;
    if (rOut[j] <= 0) continue;
    const n = Math.max(0, seat.r[k][i] + minWall - rOut[j]);
    if (n > maxPush) open[j] = 1;
    need[j] = Math.min(n, maxPush);
    if (n > 0) { cells++; most = Math.max(most, n); }
  }
  const blur = opts.blur ?? 5;
  const filled = Array.from(rOut).filter((v) => v > 0).sort((a, b) => a - b);
  const rMed = filled[filled.length >> 1] ?? 30;
  const kz = Math.max(1, Math.round(blur / dz)), ka = Math.max(1, Math.round(((blur / rMed) * N) / (2 * Math.PI)));
  // smooth, and never short of what is needed: what the blur lost is blurred and added back, a few times
  let push = dilateBlur(need, K, N, kz, ka);
  for (let n = 0; n < 4; n++) {
    const short = Float32Array.from(need, (v, j) => Math.max(0, v - push[j]));
    if (!short.some((v) => v > 0.05)) break;
    const add = dilateBlur(short, K, N, kz, ka);
    push = Float32Array.from(push, (v, j) => v + 1.3 * add[j]);
  }
  // the opening: where the cap was hit, or the wall left after the push is too thin to print
  for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) { const j = k * N + i; if (rOut[j] > 0 && rOut[j] + push[j] - seat.r[k][i] < 0.5 * minWall) open[j] = 1; }
  notes.push(`the goose needs room over ${((100 * cells) / (K * N)).toFixed(0)}% of the garment, up to ${most.toFixed(1)} mm${Number.isFinite(maxPush) ? `; pushed at most ${maxPush} mm and opened past that` : ''}`);

  // move the model: scale and turn, then the radial push (eased to nothing toward the axis, so a solid top does not tear)
  const maxEdge = Math.min(3, Math.max(1, gh / 50));
  let refined = garment.refineToLength(maxEdge);
  if (refined.numTri() > 3_000_000) refined = garment.refineToLength(maxEdge * 3);
  const tagged = opts.tags ? fromManifoldTagged(refined, opts.tags.firstID, opts.tags.count, opts.tags.fallback ?? 0) : null;
  const g = tagged ? tagged.mesh : fromManifold(refined);
  const P = new Float32Array(g.positions.length), nv = P.length / 3;
  const rRef = 0.5 * rMed, z0 = seat.z[0], zSpan = seat.z[K - 1] - z0;
  for (let v = 0; v < nv; v++) {
    const x = g.positions[v * 3] - gcx, y = g.positions[v * 3 + 1] - gcy;
    const th = (Math.atan2(y, x) + turn + Math.PI * 8) % (Math.PI * 2);
    const r = s * Math.hypot(x, y), z = Zof(g.positions[v * 3 + 2]);
    const kf = Math.min(K - 1, Math.max(0, ((z - z0) / zSpan) * (K - 1)));
    const d = Math.max(0, bspline(push, K, N, kf, (th / (Math.PI * 2)) * N)) * Math.min(1, r / rRef);
    P[v * 3] = px + (r + d) * Math.cos(th); P[v * 3 + 1] = py + (r + d) * Math.sin(th); P[v * 3 + 2] = z;
  }
  let solid: ManifoldT;
  try {
    solid = tagged ? await toManifoldTagged({ positions: P, triangles: g.triangles }, tagged.faceMaterial, opts.tags!.firstID) : await toManifold({ positions: P, triangles: g.triangles });
  } catch (e) {
    throw new Error(`the fitted garment is not a valid solid (${(e as Error).message})`);
  }
  // carve the goose out
  const cut: BodyProfile = { ...seat, z: seat.z.map((z, k) => (k === 0 ? z - 5 : k === K - 1 ? z + 5 : z)) };
  solid = solid.subtract(await toManifold(loftSolid(cut)));
  // the opening: its outline traced on the (angle, height) grid with the seam at the front, rounded, then stood up
  // radially, so the cut is square to the wall and its edge is smooth
  let opened = 0;
  if (open.some((v) => v > 0)) {
    const openS = dilateBlur(open, K, N, Math.max(1, kz >> 1), Math.max(1, ka >> 1), false);
    const iFront = ((Math.round((front / (Math.PI * 2)) * N) % N) + N) % N;
    const shifted = new Float32Array(K * N);
    for (let k = 0; k < K; k++) for (let c = 0; c < N; c++) shifted[k * N + c] = openS[k * N + ((c + iFront) % N)];
    const outline = contours().size([N, K]).thresholds([0.5])(Array.from(shifted))[0];
    const toXY = ([x, y]: number[]): [number, number] => [((x - 0.5) / N) * Math.PI * 2 * rMed, y <= 0.5 ? zBot - 6 : y >= K - 0.5 ? zTop + 6 : z0 + (y - 0.5) * dz];
    const polys: [number, number][][] = [];
    for (const poly of outline.coordinates) for (const ring of poly) polys.push(ring.slice(0, -1).map(toXY));
    if (polys.length) {
      const a = 3;
      const cs = new CrossSection(polys, 'EvenOdd').offset(-a, 'Round', 2, 24).offset(2 * a, 'Round', 2, 24).offset(-a, 'Round', 2, 24);
      if (cs.area() > 4) {
        const slab = Manifold.extrude(cs, 300, 1).refineToLength(1.5).warp((v: [number, number, number]) => {
          const th = v[0] / rMed + (iFront / N) * Math.PI * 2, r = 1 + v[2], z = v[1];
          v[0] = px + r * Math.cos(th); v[1] = py + r * Math.sin(th); v[2] = z;
        });
        solid = solid.subtract(slab);
        opened = cs.area();
        notes.push(`opened ${(opened / 100).toFixed(0)} cm² of wall where the goose comes through`);
      }
    }
  }
  // the garment itself: crumbs the cuts leave behind go
  const bodies = solid.decompose().sort((a, b) => b.volume() - a.volume());
  const kept = bodies.filter((b) => b.volume() > 0.03 * bodies[0].volume());
  if (bodies.length > kept.length) notes.push(`${bodies.length - kept.length} crumb(s) left out`);
  if (kept.length > 1) notes.push(`${kept.length} separate pieces`);
  solid = kept.length > 1 ? Manifold.union(kept) : kept[0];
  const out = opts.tags ? fromManifoldTagged(solid, opts.tags.firstID, opts.tags.count, opts.tags.fallback ?? 0) : { mesh: fromManifold(solid), faceMaterial: undefined };
  return { solid, mesh: out.mesh, faceMaterial: out.faceMaterial, size: s, span: [zBot, zTop], mostNeeded: most, opened, notes };
}
