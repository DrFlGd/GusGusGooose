// Face pieces on the goose's bill magnet: masks, mustaches and beards.
//
// The bill's magnet sits in its underside, facing down. Every face piece
// takes its magnet there, from below:
//
// - a mask covers the bill (its inside a chosen gap in front of the tip) or
//   has its front cut out so it slides over the bill; either way it slides on
//   from the front, along the bill;
// - a mustache rests on top of the bill and a band round the bill carries it
//   down to the magnet underneath; it slides on from the tip too;
// - a beard hangs under the bill and comes up onto the magnet from below.
//
// Each is carved against the goose swept the way it goes on, so nothing
// hooks round the bill or the face, and gets a holder for its magnet (a puck
// under the bill, joined to the piece by a bar) when it has no room of its own.
//
// Frames: a mask and a beard are placed with their front (+Z of the prepared
// model) along the bill and their top (+Y) up; a mustache with its underside
// (-Z) on the bill and its top (+Y) towards the head. A model drawn as a relief
// facing the viewer (front +Z, top +Y) therefore goes on as it is.

import type { Manifold as ManifoldT } from 'manifold-3d';
import type { IndexedMesh } from './stl.ts';
import type { MagnetVoid } from './voids.ts';
import { finishFit, frameAt, grownGooseNear, manifold, pocketSize, scoped, type FitProfile, type FitResult, type PocketSpec, type V3 } from './fit.ts';

export type FaceKind = 'mask' | 'mustache' | 'beard';

/** The bill, read from the goose's orange faces round the beak magnet. */
export interface Bill {
  /** the bill's vertices */
  points: V3[];
  /** where the bill meets the face (the middle of the seam) */
  base: V3;
  tip: V3;
  /** unit vectors: base to tip; up, square to it; and across, up × forward (the viewer's right, seen from the front) */
  forward: V3;
  up: V3;
  side: V3;
  /** forward made level (the bill points down a little), for pieces that stand upright in front of the face */
  level: V3;
  /** base to tip, mm */
  length: number;
}

/**
 * Finds the bill: the faces of `material` (the goose's orange) within `reach`
 * mm of the beak magnet. The base is the middle of the seam where those faces
 * meet the rest of the goose, the tip the bill's point farthest from it.
 */
export function billOf(mesh: IndexedMesh, faceMaterial: Uint8Array, beak: { center: V3 }, material = 0, reach = 30): Bill | null {
  const P = mesh.positions, T = mesh.triangles;
  const nv = P.length / 3;
  const inBill = new Uint8Array(nv), outside = new Uint8Array(nv);
  const near = (i: number) => Math.hypot(P[i * 3] - beak.center[0], P[i * 3 + 1] - beak.center[1], P[i * 3 + 2] - beak.center[2]) < reach;
  for (let t = 0; t < T.length / 3; t++) {
    const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2];
    const mine = faceMaterial[t] === material && near(a) && near(b) && near(c);
    for (const v of [a, b, c]) (mine ? inBill : outside)[v] = 1;
  }
  const points: V3[] = [], seam: V3[] = [];
  for (let v = 0; v < nv; v++) {
    if (!inBill[v]) continue;
    const p: V3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    points.push(p);
    if (outside[v]) seam.push(p);
  }
  if (points.length < 10) return null;
  // no shared seam (a bill that is its own shell): its back is the end nearest the head, i.e. away from the farthest point
  let base: V3;
  if (seam.length >= 3) base = mean(seam);
  else {
    const c = mean(points);
    const far = points.reduce((best, p) => (dist(p, c) > dist(best, c) ? p : best), points[0]);
    const back = points.reduce((best, p) => (dist(p, far) > dist(best, far) ? p : best), points[0]);
    base = mean(points.filter((p) => dist(p, back) < 4));
  }
  const tip = points.reduce((best, p) => (dist(p, base) > dist(best, base) ? p : best), points[0]);
  const forward = unit(sub(tip, base));
  const up = unit(sub([0, 0, 1], scale(forward, forward[2])));
  const level = unit([forward[0], forward[1], 0]);
  return { points, base, tip, forward, up, side: cross(up, forward), level, length: dist(tip, base) };
}

export interface FacePlacement {
  kind: FaceKind;
  /**
   * mask: 'covered' keeps the bill inside, the mask's inside `gap` mm in front
   * of the tip; 'through' cuts the front out so the bill comes through, and
   * the mask's back sits `gap` mm in front of where the bill meets the face
   */
  bill?: 'covered' | 'through';
  /** mask only, mm (see `bill`) */
  gap?: number;
  /** mustache and beard: how far into the bill it reaches, mm; it is carved to fit */
  sink: number;
  /** turn about the model's own front (mask, beard) or up (mustache), degrees */
  spin: number;
  /** tilt about the model's own x then y, degrees */
  tilt?: [number, number];
  /** slide in the model's own x and y, mm (a mustache's y runs along the bill, towards the head) */
  offset: [number, number];
  /** a puck under the bill for the magnet, joined to the piece: when it has no room of its own, always, or never. A mustache always has its band. */
  holder?: 'auto' | 'always' | 'never';
  pocket?: PocketSpec;
}

/** How thick the holder's walls are round the pocket and under its floor, mm. */
export const HOLDER_WALL = 1.6;
const HOLDER_FLOOR = 1.2;
/** how far a holder reaches up into the bill before it is carved to the bill's shape */
const HOLDER_UP = 3;

/**
 * Where a face piece goes: its own frame → world, column-major 4x4. `mesh` is
 * the prepared model in its own frame; a covered mask is moved along the
 * bill until its nearest surface in front of the tip is `gap` mm away, and a
 * beard hangs from its top edge, centred on the magnet when it is thick
 * enough to hold it, else with its back just in front of the holder.
 */
export function faceMatrix(bill: Bill, magnet: MagnetVoid, mesh: IndexedMesh, pl: FacePlacement, pocketRadius = magnet.diameter / 2): { matrix: number[]; note: string } {
  const { forward: F, up: U, side: S } = bill;
  // masks and beards stand upright, facing level along the bill
  const Z: V3 = [0, 0, 1], L = bill.level, X = cross(Z, L);
  const rot = mul4(mul4(rotZ(pl.spin), rotY(pl.tilt?.[1] ?? 0)), rotX(pl.tilt?.[0] ?? 0));
  const bb = boundsOf(mesh.positions);
  const along = dot(sub(magnet.center, bill.base), F);
  let note = '';
  if (pl.kind === 'mustache') {
    // underside on the top of the bill, slid along it by the y offset (towards the head)
    const s = along - pl.offset[1];
    const o = add(add(bill.base, scale(F, s)), scale(U, billTop(bill, s) - pl.sink));
    const basis = columns(S, scale(F, -1), U, o);
    return { matrix: mul4(mul4(basis, rot), translate(pl.offset[0], 0, 0)), note };
  }
  const slide = translate(pl.offset[0], pl.offset[1], 0);
  if (pl.kind === 'beard') {
    const holderR = pocketRadius + HOLDER_WALL;
    const thick = bb.max[2] - bb.min[2] >= 2 * holderR;
    const anchor: V3 = [0, bb.max[1], thick ? (bb.min[2] + bb.max[2]) / 2 : bb.min[2]];
    const o = add(add(magnet.center, scale(Z, pl.sink)), thick ? [0, 0, 0] : scale(L, holderR - 1.5));
    note = thick ? 'The beard is thick enough to take the magnet in its top.' : 'The beard hangs just in front of the magnet holder.';
    return { matrix: mul4(mul4(mul4(columns(X, Z, L, o), rot), slide), translate(-anchor[0], -anchor[1], -anchor[2])), note };
  }
  // mask
  if (pl.bill === 'through') {
    const o = add(bill.base, scale(F, pl.gap ?? 0));
    return { matrix: mul4(mul4(columns(X, Z, L, o), rot), slide), note };
  }
  const m0 = mul4(mul4(columns(X, Z, L, bill.tip), rot), slide);
  const world = transformPoints(mesh.positions, m0);
  // the nearest surface in front of the tip, on rays along the bill through a 3 mm disc round it
  let nearest = Infinity;
  for (const [a, b] of [[0, 0], ...Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4) * 3, Math.sin((i * Math.PI) / 4) * 3])]) {
    const o = add(add(bill.tip, scale(X, a)), scale(Z, b));
    const hits = lineHits(world, mesh.triangles, o, F);
    const first = hits.find((h) => h.entering && h.t > -bill.length);
    if (first) nearest = Math.min(nearest, first.t);
  }
  if (nearest === Infinity) {
    // nothing in front of the tip (a hole there): the model's front a little beyond the gap
    let front = -Infinity;
    for (let i = 0; i < world.length; i += 3) front = Math.max(front, (world[i] - bill.tip[0]) * F[0] + (world[i + 1] - bill.tip[1]) * F[1] + (world[i + 2] - bill.tip[2]) * F[2]);
    nearest = front - 2;
    note = 'Nothing of the mask is in front of the bill tip, so it is placed by its front.';
  }
  const shift = (pl.gap ?? 2) - nearest;
  return { matrix: mul4(translate(F[0] * shift, F[1] * shift, F[2] * shift), m0), note };
}

/** The height of the bill's top above its base, along the up direction, at `s` mm from the base along the bill. */
export function billTop(bill: Bill, s: number): number {
  let best = -Infinity, wide = -Infinity;
  for (const p of bill.points) {
    const d = sub(p, bill.base);
    const a = dot(d, bill.forward), h = dot(d, bill.up);
    if (Math.abs(a - s) < 3) wide = Math.max(wide, h);
    if (Math.abs(a - s) < 1.5 && Math.abs(dot(d, bill.side)) < 2.5) best = Math.max(best, h);
  }
  if (best > -Infinity) return best;
  if (wide > -Infinity) return wide;
  // past the bill's ends: its top at the nearest end
  const c = Math.max(0.5, Math.min(bill.length - 0.5, s));
  return c === s ? 0 : billTop(bill, c);
}

/** Which way the goose moves, seen from the piece, as the piece goes on: masks and mustaches slide back over the bill from the front, beards come up from below. */
export function approach(bill: Bill, magnet: MagnetVoid, kind: FaceKind): V3 {
  return kind === 'beard' ? scale(unit(magnet.axis), -1) : scale(bill.forward, -1);
}

export interface FaceFitResult extends FitResult {
  /** the face piece's own frame → world, as placed */
  matrix: number[];
  /** what was added to hold the magnet, in words */
  holder: string;
}

/**
 * Fits a face piece at the bill magnet: places it (faceMatrix), adds a magnet
 * holder when needed, carves the goose swept along the way the piece goes on
 * (plus the bill's own outline straight through for a mask with its front
 * cut out), and cuts the pocket.
 */
async function fitFaceWork(goose: ManifoldT, accessory: ManifoldT, mesh: IndexedMesh, profile: FitProfile, bill: Bill, pl: FacePlacement): Promise<FaceFitResult> {
  const { Manifold } = await manifold();
  const magnet = profile.points.beak;
  if (!magnet) throw new Error('this character has no beak magnet');
  const warnings: string[] = [];
  const spec = pl.pocket ?? {};
  const { depth, radius } = pocketSize(magnet, profile, spec);
  const { matrix, note } = faceMatrix(bill, magnet, mesh, pl, radius);
  const placed = accessory.transform(matrix as any);
  const volumeBefore = placed.volume();
  const A = unit(magnet.axis);
  const holderR = radius + HOLDER_WALL;
  const holderLen = HOLDER_UP + profile.clearance + depth + HOLDER_FLOOR;
  const magnetFrame = frameAt(magnet.center, A);
  const puck = Manifold.cylinder(holderLen, holderR, holderR, 64, false).translate(0, 0, -HOLDER_UP).transform(magnetFrame as any);

  // the holder
  let holder: ManifoldT | null = null;
  let holderNote = '';
  const want = pl.holder ?? 'auto';
  if (pl.kind === 'mustache') {
    if (want === 'never') holderNote = 'No band: the mustache has nothing to hold it to the magnet, so glue it on.';
    else {
      // a band round the bill as wide as the puck, reaching along it to the mustache, and the puck under it
      const grownOut = Manifold.hull(offsetPoints(bill.points, profile.clearance + HOLDER_WALL));
      const s = dot(sub(magnet.center, bill.base), bill.forward);
      const world = transformPoints(mesh.positions, matrix);
      let m0 = Infinity, m1 = -Infinity;
      for (let i = 0; i < world.length; i += 3) {
        const a = (world[i] - bill.base[0]) * bill.forward[0] + (world[i + 1] - bill.base[1]) * bill.forward[1] + (world[i + 2] - bill.base[2]) * bill.forward[2];
        m0 = Math.min(m0, a); m1 = Math.max(m1, a);
      }
      const a0 = Math.max(-2, Math.min(s - holderR, m1 - 2)), a1 = Math.min(bill.length + 2, Math.max(s + holderR, m0 + 2));
      const slab = Manifold.cube([80, 80, a1 - a0], false).translate(-40, -40, a0).transform(columns(bill.side, bill.up, bill.forward, bill.base) as any);
      holder = grownOut.intersect(slab).add(puck);
      holderNote = `A band ${(a1 - a0).toFixed(1)} mm wide round the bill carries the mustache down to the magnet underneath.`;
    }
  } else if (want !== 'never') {
    const probe = Manifold.cylinder(depth + HOLDER_FLOOR, holderR - 0.1, holderR - 0.1, 48, false).translate(0, 0, profile.clearance).transform(magnetFrame as any);
    const room = placed.intersect(probe).volume() >= probe.volume() * 0.9;
    if (want === 'always' || !room) {
      // a bar from the puck to the nearest of the piece in front of or behind it, kept inside the piece's outline
      const world = transformPoints(mesh.positions, matrix);
      const from = add(magnet.center, scale(A, profile.clearance + (depth + HOLDER_FLOOR) / 2));
      const ahead = firstEntry(lineHits(world, mesh.triangles, from, bill.forward), 1);
      const behind = firstEntry(lineHits(world, mesh.triangles, from, scale(bill.forward, -1)), 1);
      const inside = lineHits(world, mesh.triangles, from, bill.forward).filter((h) => h.t > 0).length % 2 === 1;
      const reach = 40;
      let bar: ManifoldT | null = null;
      if (!inside) {
        const pick = Math.min(ahead, behind);
        if (pick <= reach) {
          const dir = ahead <= behind ? bill.forward : scale(bill.forward, -1);
          const end = puck.translate(dir[0] * (pick + 2), dir[1] * (pick + 2), dir[2] * (pick + 2));
          bar = Manifold.hull([puck, end]).intersect(Manifold.hull([placed, puck]));
          holderNote = `A holder under the bill takes the magnet, joined to the ${pl.kind} by a ${pick.toFixed(1)} mm bar ${ahead <= behind ? 'in front' : 'behind'}.`;
        } else {
          warnings.push(`nothing of the ${pl.kind} is within ${reach} mm in front of or behind the magnet, so the holder stands alone`);
          holderNote = 'A holder under the bill takes the magnet, but nothing joins it to the piece.';
        }
      } else holderNote = `A holder under the bill takes the magnet, inside the ${pl.kind}.`;
      holder = bar ? puck.add(bar) : puck;
    } else holderNote = `The ${pl.kind} has room for the magnet itself; no holder added.`;
  } else holderNote = 'No holder: the pocket is cut wherever the piece is at the magnet.';

  const body = holder ? placed.add(holder) : placed;

  // carve: the goose round it, grown by the clearance, swept the way the piece goes on
  const dir = approach(bill, magnet, pl.kind);
  const grown = await grownGooseNear(goose, profile, body.boundingBox());
  const bb = body.boundingBox();
  const span = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
  let cutter = sweep(grown, dir, span + 2);
  if (pl.kind === 'mask' && pl.bill === 'through') {
    // the bill's outline straight out through the front
    const g = Manifold.hull(offsetPoints(bill.points, profile.clearance));
    const F = bill.forward, L = span + 2;
    cutter = cutter.add(Manifold.hull([g, g.translate(F[0] * L, F[1] * L, F[2] * L)]));
  }
  const carved = body.subtract(cutter);
  const r = await finishFit(carved, volumeBefore, magnet, profile, spec, HOLDER_UP + profile.clearance + 1, warnings);
  return { ...r, matrix, holder: [note, holderNote].filter(Boolean).join(' ') };
}

/**
 * The solid swept by `body` moving `length` mm along `dir`: copies shifted in
 * 0.5 mm steps, unioned by doubling (each pass adds a copy of everything so
 * far, shifted by twice the last shift).
 */
export function sweep(body: ManifoldT, dir: V3, length: number, step = 0.5): ManifoldT {
  const d = unit(dir);
  let out = body, shift = step, covered = 0;
  while (covered < length) {
    out = out.add(out.translate(d[0] * shift, d[1] * shift, d[2] * shift));
    covered += shift;
    shift *= 2;
  }
  return out;
}

/** The points pushed out by `r` along 14 directions (and kept), for a hull grown by about `r`. */
function offsetPoints(points: V3[], r: number): V3[] {
  const k = r / Math.sqrt(3);
  const dirs: V3[] = [[0, 0, 0], [r, 0, 0], [-r, 0, 0], [0, r, 0], [0, -r, 0], [0, 0, r], [0, 0, -r]];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) dirs.push([x * k, y * k, z * k]);
  const out: V3[] = [];
  for (const p of points) for (const d of dirs) out.push(add(p, d));
  return out;
}

/** Where a line (origin `o`, unit `dir`) crosses a mesh, both ways along it, nearest first; entering = crossing a face from outside. */
export function lineHits(P: Float32Array, T: Uint32Array, o: V3, dir: V3): { t: number; entering: boolean }[] {
  const hits: { t: number; entering: boolean }[] = [];
  for (let f = 0; f < T.length; f += 3) {
    const i0 = T[f] * 3, i1 = T[f + 1] * 3, i2 = T[f + 2] * 3;
    const ax = P[i0], ay = P[i0 + 1], az = P[i0 + 2];
    const e1: V3 = [P[i1] - ax, P[i1 + 1] - ay, P[i1 + 2] - az], e2: V3 = [P[i2] - ax, P[i2 + 1] - ay, P[i2 + 2] - az];
    const pv = cross(dir, e2), det = dot(e1, pv);
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tv: V3 = [o[0] - ax, o[1] - ay, o[2] - az];
    const u = dot(tv, pv) * inv;
    if (u < 0 || u > 1) continue;
    const qv = cross(tv, e1), v = dot(dir, qv) * inv;
    if (v < 0 || u + v > 1) continue;
    hits.push({ t: dot(e2, qv) * inv, entering: dot(cross(e1, e2), dir) < 0 });
  }
  return hits.sort((a, b) => a.t - b.t);
}

/** The nearest place a line enters the mesh ahead of its origin (past `from`), or Infinity. */
function firstEntry(hits: { t: number; entering: boolean }[], from = 0): number {
  return hits.find((h) => h.entering && h.t > from)?.t ?? Infinity;
}

function transformPoints(P: Float32Array, m: number[]): Float32Array {
  const out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return out;
}

function boundsOf(P: Float32Array): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[i + k]); max[k] = Math.max(max[k], P[i + k]); }
  return { min, max };
}

/** Column-major 4x4 with these columns and origin. */
function columns(x: V3, y: V3, z: V3, o: V3): number[] {
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, o[0], o[1], o[2], 1];
}
const translate = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
function rotX(deg: number): number[] { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; }
function rotY(deg: number): number[] { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; }
function rotZ(deg: number): number[] { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
export function mul4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mean = (ps: V3[]): V3 => scale(ps.reduce((s, p) => add(s, p), [0, 0, 0] as V3), 1 / ps.length);

// each of these runs in a scope of its own, so the engine's memory for what it made on the way is given back (see scoped in fit.ts)
export function fitFace(...a: Parameters<typeof fitFaceWork>): ReturnType<typeof fitFaceWork> { return scoped(() => fitFaceWork(...a)) as ReturnType<typeof fitFaceWork>; }
