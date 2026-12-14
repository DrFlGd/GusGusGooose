// A natural clothing fit: the default for a loaded model on the Clothing tab,
// and `node src/cli.ts natural`.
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
import { fromManifold, fromManifoldTagged, manifold, scoped, scopedNow, toManifold, toManifoldTagged } from './fit.ts';
import { bodyProfile, sweepDown, envelopeProfile, smoothProfile, maxProfile, offsetProfile, clipProfile, loftSolid, trimGarment, cavityProfile, radialExtents, insideLoops, smoothMesh, splitGarment, meshOfHalves, DEFAULT_GARMENT, type CutKit, type SplitPlane, type BodyProfile, type GarmentOptions, type WrapOptions } from './clothing.ts';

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
  /**
   * Draws loose fabric in to the body: the most the wall may be moved toward the goose, mm (0, the default: never). A
   * model cut for a deeper chest or a wider neck then closes on the goose instead of standing off it.
   */
  drawIn?: number;
  /** where it is drawn in: the front only (the chest and the front of the neck, fading out toward the sides), or all round */
  drawWhere?: 'front' | 'all';
  /** the gap kept between the goose's seat and the drawn-in wall, mm (default 1) */
  drawEase?: number;
  /** squeeze a plain band of the model's height: from `from` to `to` mm above its bottom (its own scale), to `factor` of that height */
  plain?: { from: number; to: number; factor: number };
  /** reach of the smoothing of the push, mm */
  blur?: number;
  floor?: WrapOptions['floor'];
  /** the band of the model that is used, mm above its bottom; the rest is cut away */
  garmentBand?: [number, number];
  /** mm cut off the model's sides in its own frame: [left, right, front, back] */
  garmentCrop?: [number, number, number, number];
  /** where the model's axis is, mm from the centre of its bounding box */
  garmentShift?: [number, number];
  /** passes of mesh smoothing on the model first (0 = none) */
  smoothModel?: number;
  /**
   * 'tilt' (default): the collar is cut for the neck, so the garment goes on tilted, beak first. 'drop': the head
   * and beak are cut out all the way down, so it drops straight on; where they pass the model's front the wall is
   * pushed out. 'back': it also drops on over the head, but the room is made behind the neck instead: the garment
   * goes down over the head held forward, then slides back onto the neck, so its front keeps its shape.
   */
  collar?: 'tilt' | 'drop' | 'back';
  /** extra room round the neck over the top `neckSpreadHeight` mm of the garment, mm: widens the neck hole all round */
  collarGap?: number;
  /** opens the collar out by this much at the very top, mm, from nothing `neckSpreadHeight` mm below it (a funnel) */
  neckSpread?: number;
  /** the height of the garment's top that the two above work on, mm (default 15) */
  neckSpreadHeight?: number;
  /**
   * carve the body as it is, undercuts and all, instead of the shape that drops on: the garment hugs the chest and
   * closes in under the tail. It cannot slide on then; it is for split halves.
   */
  formFit?: boolean;
  /** cut the fitted garment in two with magnet pockets in the seams (see splitGarment) */
  split?: GarmentOptions['split'];
  splitMagnets?: number;
  splitMagnetDiameter?: number;
  splitMagnetThickness?: number;
  /** where the cut goes: moved across itself (mm), turned about the upright and leaned (degrees); see `splitCut` */
  splitMove?: number;
  splitTurn?: number;
  splitLean?: number;
  /** pads outside a wall too thin for a magnet, and the magnets placed by hand as [u, v] on the cut; see GarmentOptions */
  splitPads?: boolean;
  splitSites?: [number, number][];
  /** domed roofs on the magnet pockets' far ends (default pointed) and their rise; see GarmentOptions */
  splitDome?: GarmentOptions['splitDome'];
  splitDomeRise?: number;
  /** the model's material runs (from loadModel), carried through into result.faceMaterial */
  tags?: { firstID: number; count: number; fallback?: number };
  /** patches of the fabric grabbed by hand: slid along the body, or kept in their own shape while the fabric round them takes the stretch */
  handles?: NaturalHandle[];
}

/**
 * A patch of the model's fabric, grabbed where it stands before fitting (so it stays on the same fabric whatever is
 * done with it afterwards).
 */
export interface NaturalHandle {
  /** degrees about the model's axis from the goose's front, counter-clockwise seen from above (180 = the back) */
  angle: number;
  /** height on the goose, mm */
  z: number;
  /** radius of the patch, mm, measured on the fabric; the fabric round it follows and fades back over a ring outside */
  size: number;
  /** slide the patch along the body: mm up (negative: down) and mm round it (positive: counter-clockwise seen from above) */
  up?: number;
  around?: number;
  /** the patch keeps its own shape: it is laid on the body in one piece, and the stretch goes into the fabric round it */
  keep?: boolean;
}

export interface NaturalResult {
  solid: ManifoldT;
  mesh: IndexedMesh;
  faceMaterial?: Uint8Array;
  /** the scale used */
  size: number;
  /** heights of the garment's bottom and top edges on the goose */
  span: [number, number];
  /** the most the wall was drawn in to the body, mm (0 when it was not asked for, or nothing was loose) */
  drawn: number;
  /** the largest push the goose asked for, mm, and the wall opened where it comes through, mm² */
  mostNeeded: number;
  opened: number;
  /** the halves when the garment is split; `solid` is the garment uncut, `mesh` the two halves as bodies of their own */
  parts?: ManifoldT[];
  /** the cut between the halves (see `halvesOfMesh` in clothing.ts) */
  splitPlane?: SplitPlane;
  /** what cutting it again (another place, other magnets) needs, without fitting it again */
  recut: CutKit;
  /** where each handle ended up on the fitted garment's outside (null: it was off the model) */
  handles?: ([number, number, number] | null)[];
  /** with the 'back' collar: how far forward the garment is held while it goes over the head (mm), the height above its seat at which it slides back (mm), and the way the goose faces (radians) */
  passage?: { forward: number; lift: number; front: number };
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

/** The centre of the neck just above the body (the biggest section 4 mm over the default neck height) and the goose's front, kept per goose. */
const standCache = new WeakMap<ManifoldT, { front: number; nx: number; ny: number }>();
function standOf(goose: ManifoldT) {
  let st = standCache.get(goose);
  if (st) return st;
  let best = { x: 0, y: 0, a: 0 };
  for (const poly of goose.slice(DEFAULT_GARMENT.neck + 4).toPolygons() as [number, number][][]) {
    let a = 0, x = 0, y = 0;
    for (let i = 0; i < poly.length; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length], c = x0 * y1 - x1 * y0; a += c; x += (x0 + x1) * c; y += (y0 + y1) * c; }
    if (Math.abs(a / 2) > best.a) best = { x: x / (3 * a), y: y / (3 * a), a: Math.abs(a / 2) };
  }
  st = { front: cavityProfile(goose, { ...DEFAULT_GARMENT, axisToNeck: 0 }).front, nx: best.x, ny: best.y };
  standCache.set(goose, st);
  return st;
}

/** Where the model stands and how big: everything `naturalFit` decides before it touches the mesh. */
function placement(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions, notes: string[]) {
  const zBot = opts.bottom ?? 40;
  const t = trimGarment(garment, { floor: opts.floor ?? 'auto', garmentBand: opts.garmentBand, garmentCrop: opts.garmentCrop, garmentShift: opts.garmentShift }, notes);
  const { bb, gcx, gcy } = t;
  const gz0 = bb.min[2], gh = bb.max[2] - gz0;
  // height map: uniform, except a plain band squeezed to `factor`, its ends eased over 4 mm so the map has no kink
  const pl = opts.plain && opts.plain.to > opts.plain.from && opts.plain.factor < 1 ? opts.plain : undefined;
  const rate = (h: number) => {
    if (!pl) return 1;
    const e = 4, sm = (v: number) => { const c = Math.min(1, Math.max(0, v)); return c * c * (3 - 2 * c); };
    return 1 - (1 - Math.max(0.05, pl.factor)) * sm((h - (pl.from - e)) / (2 * e)) * sm(((pl.to + e) - h) / (2 * e));
  };
  const STEP = 0.25, nz = Math.max(1, Math.ceil(gh / STEP));
  const acc = new Float32Array(nz + 1);
  for (let j = 1; j <= nz; j++) acc[j] = acc[j - 1] + STEP * rate((j - 0.5) * STEP);
  const s = opts.size && opts.size > 0 ? opts.size : Math.min(1.5, Math.max(0.05, ((opts.top ?? 124) - zBot) / acc[nz]));
  const Zof = (zg: number) => { const f = Math.min(nz - 1e-6, Math.max(0, (zg - gz0) / STEP)), j = Math.floor(f); return zBot + s * (acc[j] + (acc[j + 1] - acc[j]) * (f - j)); };
  const zTop = Zof(gz0 + gh);
  // its axis through the neck, its front (-y) to the goose's front
  const { front, nx, ny } = standOf(goose);
  const fx = Math.cos(front), fy = Math.sin(front);
  const px = nx - (opts.back ?? 0) * fx - (opts.left ?? 0) * fy, py = ny - (opts.back ?? 0) * fy + (opts.left ?? 0) * fx;
  const turn = front + Math.PI / 2 + ((opts.turn ?? 0) * Math.PI) / 180;
  return { garment: t.garment, bb, gcx, gcy, gz0, gh, s, zBot, zTop, Zof, front, px, py, turn, squeeze: acc[nz] / gh };
}

/** A handle as the fit uses it: absolute angle, and the fabric's radius there. */
interface Grip { th: number; z: number; R: number; up: number; around: number; keep: boolean; rh: number; index: number }
type Place = ReturnType<typeof placement>;
const wrapAngle = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
/** 1 inside the patch, easing to 0 across the ring outside it. */
function gripWeight(d: number, R: number, F: number): number {
  if (d <= R) return 1;
  if (d >= R + F) return 0;
  const t = 1 - (d - R) / F;
  return t * t * (3 - 2 * t);
}
function placedHeight(place: Place, z: number): number {
  let lo = place.gz0, hi = place.gz0 + place.gh;
  for (let n = 0; n < 30; n++) { const m = (lo + hi) / 2; if (place.Zof(m) < z) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** The handles that land on the model, each with the radius of the model's outside where it was grabbed. */
function gripsOf(place: Place, handles: NaturalHandle[] | undefined, notes: string[]): Grip[] {
  const out: Grip[] = [];
  const N = 180;
  (handles ?? []).forEach((h, index) => {
    if (!(h.size > 0) || !Number.isFinite(h.angle) || !Number.isFinite(h.z)) return;
    const z = Math.min(place.zTop - 0.5, Math.max(place.zBot + 0.5, h.z));
    const th = ((place.front + (h.angle * Math.PI) / 180) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
    const rin = new Float32Array(N).fill(Infinity), rout = new Float32Array(N);
    radialExtents(place.garment.slice(placedHeight(place, z)).toPolygons() as [number, number][][], place.gcx, place.gcy, N, place.turn, rin, rout);
    // the outside at the handle's own angle, or the nearest angle that has any within 10 degrees
    const i0 = Math.round((th / (Math.PI * 2)) * N);
    let rh = 0;
    for (let d = 0; d <= 5 && !rh; d++) rh = Math.max(rout[(i0 + d + N) % N], rout[(i0 - d + N) % N]) * place.s;
    if (!rh) { notes.push(`handle ${index + 1} is off the model and was left out`); return; }
    out.push({ th, z, R: h.size, up: h.up ?? 0, around: h.around ?? 0, keep: !!h.keep, rh, index });
  });
  return out;
}
/**
 * Where the handles' pulls take a point of the placed model: (angle, height) to (angle, height). A pull toward the
 * model's top or bottom edge fades out before it, so both edges stay where they are.
 *
 * Each handle's own patch goes exactly where that handle says, whatever the others do. A pull's ring reaches well
 * past its patch, so the pulls are not simply added (a second pull would drag the first handle's part along): every
 * pull gives way round the other handles, down to nothing on their patches, and the fabric between two handles takes
 * the difference. A handle that is not slid holds its part where it is while the others pull.
 */
function pullOf(place: Place, grips: Grip[], notes?: string[]): ((th: number, z: number) => [number, number]) | null {
  if (!grips.some((g) => g.up !== 0 || g.around !== 0)) return null;
  const { zBot, zTop } = place;
  const unit = (v: number) => Math.min(1, Math.max(0, v));
  const smin = (a: number, b: number) => (a + b - Math.hypot(a - b, 0.1)) / 2, whole = smin(1, 1);
  const reach = (g: Grip, th: number, z: number) => Math.hypot(z - g.z, g.rh * wrapAngle(th - g.th));
  // the ring is wide enough that the fabric in it is stretched or gathered, never folded over itself
  const ringFor = (g: Grip, slide: number) => Math.max(6, 0.6 * g.R, 2.2 * slide);
  const pulls = grips.map((g) => ({ g, F: ringFor(g, Math.hypot(g.up, g.around)), turn: g.around / g.rh, yields: [] as { to: Grip; over: number }[] }));
  for (const p of pulls) {
    if (p.g.up === 0 && p.g.around === 0) continue;
    for (const o of grips) {
      if (o === p.g) continue;
      // it gives way over the fabric between the two patches, or over as much as the difference of their slides needs
      const between = reach(p.g, o.th, o.z) - p.g.R - o.R, apart = Math.hypot(p.g.up - o.up, p.g.around - o.around);
      if (between >= p.F + ringFor(o, apart)) continue; // out of each other's way
      p.yields.push({ to: o, over: Math.max(1, Math.min(between, ringFor(o, apart))) });
      if (notes && o.index > p.g.index && 1.5 * apart > Math.max(1, between)) notes.push(`handles ${p.g.index + 1} and ${o.index + 1} are slid ${apart.toFixed(0)} mm apart from each other with ${Math.max(0, between).toFixed(0)} mm of fabric between them: it may fold there`);
    }
  }
  const moving = pulls.filter((p) => p.g.up !== 0 || p.g.around !== 0);
  return (th, z) => {
    let dth = 0, dz = 0;
    for (const p of moving) {
      const g = p.g;
      let w = gripWeight(reach(g, th, z), g.R, p.F);
      for (const y of p.yields) { if (w <= 0) break; w *= 1 - gripWeight(reach(y.to, th, z), y.to.R, y.over); }
      if (w <= 0) continue;
      // toward the edge ahead of it the pull dies away over a little more than its own length, so the fabric there gathers
      // and never folds (a smooth minimum with the patch's own weight: no steeper than either); the edge behind it stays too
      const ahead = g.up > 0 ? zTop - z : z - zBot, behind = g.up > 0 ? z - zBot : zTop - z;
      const lift = g.up === 0 ? 0 : (Math.max(0, smin(w, unit(ahead / (1.6 * Math.abs(g.up))))) / whole) * unit(behind / 10);
      dz += g.up * lift;
      dth += p.turn * w;
    }
    return [th + dth, z + dz];
  };
}

/** Solves a 3x3 system (row-major), or null when it has no one answer. */
function solve3(m: number[], b: number[]): number[] | null {
  const [a, bb, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
  if (!(Math.abs(det) > 1e-9)) return null;
  const inv = [(e * i - f * h), (c * h - bb * i), (bb * f - c * e), (f * g - d * i), (a * i - c * g), (c * d - a * f), (d * h - e * g), (bb * g - a * h), (a * e - bb * d)].map((v) => v / det);
  return [0, 1, 2].map((r) => inv[r * 3] * b[0] + inv[r * 3 + 1] * b[1] + inv[r * 3 + 2] * b[2]);
}
/** The smallest rotation (row-major 3x3) that turns unit vector `a` onto unit vector `b`. */
function rotationBetween(a: number[], b: number[]): number[] {
  const v = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (c < -0.999999) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const k = 1 / (1 + c);
  return [
    c + k * v[0] * v[0], k * v[0] * v[1] - v[2], k * v[0] * v[2] + v[1],
    k * v[1] * v[0] + v[2], c + k * v[1] * v[1], k * v[1] * v[2] - v[0],
    k * v[2] * v[0] - v[1], k * v[2] * v[1] + v[0], c + k * v[2] * v[2],
  ];
}

/**
 * A picked point of the scene as a handle's place on the fabric: the angle from the goose's front and the height.
 * `fitted` says the point was picked on the fitted garment, where the handles' own pulls have already moved the
 * fabric: they are undone, so the handle lands on the fabric that is under the cursor now.
 */
function naturalGrabWork(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions, point: [number, number, number], fitted = false): { angle: number; z: number; radius: number | null; up: number; around: number } {
  const place = placement(garment, goose, opts, []);
  const target: [number, number] = [Math.atan2(point[1] - place.py, point[0] - place.px), Math.min(place.zTop, Math.max(place.zBot, point[2]))];
  let at: [number, number] = [target[0], target[1]];
  const pull = fitted ? pullOf(place, gripsOf(place, opts.handles, [])) : null;
  if (pull) for (let n = 0; n < 12; n++) { const [a, z] = pull(at[0], at[1]); at = [at[0] + wrapAngle(target[0] - a), at[1] + (target[1] - z)]; }
  const deg = ((wrapAngle(at[0] - place.front) * 180) / Math.PI + 360) % 360;
  const here = { angle: Math.round(deg * 10) / 10, z: Math.round(at[1] * 10) / 10 };
  // the radius of the model's outside there, before fitting: what a millimetre round the body is measured on (null: off the model)
  const grip = gripsOf(place, [{ ...here, size: 1 }], [])[0];
  // how far the other handles have already slid that fabric: a handle put there holds it where it is now
  const tenth = (v: number) => Math.round(v * 10) / 10 || 0;
  const slid = pull && grip ? { up: tenth(target[1] - at[1]), around: tenth(wrapAngle(target[0] - at[0]) * grip.rh) } : { up: 0, around: 0 };
  return { ...here, radius: grip ? Math.round(grip.rh * 10) / 10 : null, ...slid };
}

/** An affine preview of where the fit puts the model: column-major 4x4 matrix in the goose's frame (a squeezed plain band is spread over the whole height). */
function naturalFrameWork(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions = {}): { matrix: number[]; size: number; span: [number, number]; axis: [number, number]; front: number } {
  const p = placement(garment, goose, opts, []);
  const c = Math.cos(p.turn) * p.s, sn = Math.sin(p.turn) * p.s, h = p.s * p.squeeze;
  // M = T(px, py, zBot) · S(s, s, h) · Rz(turn) · T(-gcx, -gcy, -gz0)
  return { matrix: [c, sn, 0, 0, -sn, c, 0, 0, 0, 0, h, 0, p.px - (c * p.gcx - sn * p.gcy), p.py - (sn * p.gcx + c * p.gcy), p.zBot - h * p.gz0, 1], size: p.s, span: [p.zBot, p.zTop], axis: [p.px, p.py], front: p.front };
}

/**
 * The upper envelope of a body profile over about `mm` millimetres, for a profile with empty directions: each sample
 * spreads over the window its own radius gives, so a direction with no body is covered only by what lies next to it
 * (`envelopeProfile` sizes the window at the sample being filled, which at zero radius reaches a quarter turn).
 */
function bodyEnvelope(p: BodyProfile, mm: number, dz: number): BodyProfile {
  const N = p.nTheta, K = p.r.length, kz = Math.max(1, Math.round(mm / dz));
  const r = p.r.map(() => new Float32Array(N));
  for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
    const v = p.r[k][i];
    if (v <= 0) continue;
    const ka = Math.min(N >> 3, Math.max(1, Math.round(((mm / Math.max(1, v)) * N) / (2 * Math.PI))));
    for (let j = Math.max(0, k - kz); j <= Math.min(K - 1, k + kz); j++) for (let a = -ka; a <= ka; a++) {
      const c = (i + a + N) % N;
      if (r[j][c] < v) r[j][c] = v;
    }
  }
  return { ...p, r };
}

/**
 * Room for the head to pass behind the neck instead of in front of it. The
 * garment comes down over the head held forward by the length the head and beak
 * stand out in front of the neck, until its collar is under the head; there it
 * slides back onto the neck and goes down the rest of the way. What the goose
 * sweeps through the garment on that path, per garment ring and angle about
 * the garment's axis, or null when the head needs no room.
 */
function passageBehind(goose: ManifoldT, whole: BodyProfile, K: number, [px, py]: [number, number], front: number, dz: number, notes: string[]): { rows: Float32Array[]; forward: number; lift: number } | null {
  const N = whole.nTheta, Kw = whole.z.length, twoPi = Math.PI * 2;
  const forward = (row: Float32Array) => { let m = 0; for (let i = 0; i < N; i++) { const c = Math.cos((i / N) * twoPi - front); if (c > 0) m = Math.max(m, row[i] * c); } return m; };
  // how far the neck stands in front of the axis at the collar; the head starts where the goose passes that by 2 mm
  const neck = forward(whole.r[K - 1]) + 2;
  let h0 = 0;
  while (K + h0 < Kw && forward(whole.r[K + h0]) <= neck) h0++;
  let head = 0;
  for (let g = K + h0; g < Kw; g++) head = Math.max(head, forward(whole.r[g]));
  const L = head - neck;
  if (L < 1) return null;
  // the goose's sections from h0 rings above the garment's bottom to its top, as outlines
  const top = goose.boundingBox().max[2] - 0.05;
  const outlines: [number, number][][][] = [];
  for (let g = h0; g < Kw; g++) {
    const polys: [number, number][][] = [];
    for (let j = 0; j < 3; j++) polys.push(...(goose.slice(Math.min(whole.z[g] + (j * dz) / 3, top)).toPolygons() as [number, number][][]));
    outlines.push(polys);
  }
  const fx = Math.cos(front), fy = Math.sin(front);
  // ring g (counted from h0) of the goose moved back by t, about the garment's axis
  const far = new Float32Array(N);
  const ringAt = (g: number, t: number) => { const row = new Float32Array(N); far.fill(Infinity); radialExtents(outlines[g], px + t * fx, py + t * fy, N, 0, far, row); return row; };
  const grow = (into: Float32Array, row: Float32Array) => { for (let i = 0; i < N; i++) if (row[i] > into[i]) into[i] = row[i]; };
  const rows = Array.from({ length: K }, () => new Float32Array(N));
  // held forward all the way down to there: every ring of the goose from h0 above a garment ring upward, moved back by L
  const above = new Float32Array(N);
  for (let g = Kw - 1 - h0; g >= 0; g--) { grow(above, ringAt(g, L)); if (g < K) grow(rows[g], above); }
  // the slide back: the ring h0 above each garment ring, at every place between
  const steps = Math.max(1, Math.ceil(L / 3));
  for (let k = 0; k < K && k < outlines.length; k++) for (let n = 0; n < steps; n++) grow(rows[k], ringAt(k, (L * n) / steps));
  // down the rest of the way: the rings between a garment ring and h0 above it, where they are
  for (let k = 0; k < K; k++) for (let g = k; g <= Math.min(k + h0, Kw - 1); g++) grow(rows[k], whole.r[g]);
  notes.push(`goes on over the head held ${L.toFixed(0)} mm forward, then slides back: the room for it is behind the neck`);
  return { rows, forward: L, lift: h0 * dz };
}

/**
 * Fits an imported garment (its own frame: bottom down, front at -y) to the
 * goose while keeping its shape: see the top of this file.
 */
async function naturalFitWork(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions = {}): Promise<NaturalResult> {
  const { Manifold, CrossSection } = await manifold();
  const notes: string[] = [];
  const clearance = opts.clearance ?? 0.4, minWall = opts.minWall ?? 1.2, maxPush = opts.maxPush ?? Infinity;
  const place = placement(garment, goose, opts, notes);
  garment = place.garment;
  const { bb, gcx, gcy, gz0, gh, s, zBot, zTop, Zof, front, px, py, turn } = place;
  const Zinv = (z: number) => placedHeight(place, z);
  notes.push(`size ×${s.toFixed(2)}: ${(s * (bb.max[0] - bb.min[0])).toFixed(0)} × ${(s * (bb.max[1] - bb.min[1])).toFixed(0)} mm across, from z=${zBot.toFixed(0)} to ${zTop.toFixed(0)}`);

  // the handles' pulls come first: the fabric is slid on the model as it stands, and everything after fits the model so pulled
  const grips = gripsOf(place, opts.handles, notes);
  const pull = pullOf(place, grips, notes);
  const maxEdge = Math.min(3, Math.max(1, gh / 50));
  let refined = garment.refineToLength(maxEdge);
  if (refined.numTri() > 3_000_000) refined = garment.refineToLength(maxEdge * 3);
  if (pull) {
    refined = refined.warp((v: [number, number, number]) => {
      const x = v[0] - gcx, y = v[1] - gcy, th = Math.atan2(y, x) + turn, z = Zof(v[2]);
      const [th2, z2] = pull(th, z);
      if (th2 === th && z2 === z) return;
      const r = Math.hypot(x, y);
      v[0] = gcx + r * Math.cos(th2 - turn); v[1] = gcy + r * Math.sin(th2 - turn);
      if (z2 !== z) v[2] = Zinv(Math.min(zTop, Math.max(zBot, z2)));
    });
    if (refined.status() !== 'NoError') throw new Error('the pulled model is not a valid solid; pull less, or make the handle larger');
    garment = refined;
    const moved = grips.filter((g) => g.up !== 0 || g.around !== 0).length, still = grips.length - moved;
    notes.push(`${moved} patch${moved === 1 ? '' : 'es'} slid along the body${still ? `, ${still} held where ${still === 1 ? 'it was' : 'they were'}` : ''}`);
  }

  // the goose about that axis: the drop-on seat from the garment's bottom to its top
  const dz = 1, N = 180;
  const whole = bodyProfile(goose, zBot, dz, N, [px, py]);
  const inRange = clipProfile(whole, zBot, zTop);
  // a profile made into a seat: bulges between rings covered, smoothed, never inside the body, plus the clearance
  const settle = (b: BodyProfile, drops: boolean) => {
    const soft = smoothProfile(envelopeProfile(b, 2, dz), 2);
    return offsetProfile(maxProfile(drops ? sweepDown(soft) : soft, b), clearance);
  };
  // the placed garment's inside and outside on the same grid
  const K = inRange.z.length;
  const rIn = new Float32Array(K * N).fill(Infinity), rOut = new Float32Array(K * N);
  // rows where the axis itself is in the model's material (a floor): the nearest crossing is then where the material ends
  const cored = new Uint8Array(K);
  for (let k = 0; k < K; k++) {
    const zg = Zinv(inRange.z[k]);
    if (zg <= gz0 + 0.05 || zg >= gz0 + gh - 0.05) continue;
    const polys = garment.slice(zg).toPolygons() as [number, number][][];
    radialExtents(polys, gcx, gcy, N, turn, rIn.subarray(k * N, (k + 1) * N), rOut.subarray(k * N, (k + 1) * N));
    cored[k] = insideLoops(polys, gcx, gcy) ? 1 : 0;
  }
  for (let j = 0; j < K * N; j++) rOut[j] *= s;
  // `seat` is what is carved out; `plainSeat` is the body alone, which decides where the wall is opened (room made
  // for the head to pass, or for a wider neck, is always pushed: it must not cut the collar away)
  let seat: BodyProfile, plainSeat: BodyProfile;
  let passage: NaturalResult['passage'];
  if (opts.formFit) {
    // the body as it is at each height, undercuts included. The axis runs through the neck, and low down that is outside
    // the body's section, so many directions meet no body at all: those stay empty (nothing is eased or carved there)
    const soft = smoothProfile(bodyEnvelope(inRange, 2, dz), 2);
    const fit = offsetProfile(maxProfile(soft, inRange), clearance);
    seat = plainSeat = { ...fit, r: fit.r.map((row) => Float32Array.from(row, (v) => Math.max(v, 0.3))) };
    if ((opts.split ?? 'none') === 'none') notes.push('a form-fitting garment cannot slide on; split it to wear it');
  } else {
    // 'tilt' sweeps down only what is inside the garment's height; 'drop' the head and beak too; 'back' the head and
    // beak moved back behind the neck
    const plain = sweepDown(inRange);
    plainSeat = settle(plain, true);
    const behind = opts.collar === 'back' ? passageBehind(goose, whole, inRange.z.length, [px, py], front, dz, notes) : null;
    seat = opts.collar === 'drop' ? settle(clipProfile(sweepDown(whole), zBot, zTop), true) : behind ? settle({ ...plain, r: plain.r.map((row, k) => Float32Array.from(row, (v, i) => Math.max(v, behind.rows[k][i]))) }, true) : plainSeat;
    if (behind) passage = { forward: behind.forward, lift: behind.lift, front };
  }
  // a wider neck: the top of the seat grows all round by the gap, and opens out to the spread at the very top
  const gap = Math.max(0, opts.collarGap ?? 0), spread = Math.max(0, opts.neckSpread ?? 0), neckH = Math.max(1, opts.neckSpreadHeight ?? 15);
  if (gap > 0 || spread > 0) {
    const step = (f: number) => { const c = Math.min(1, Math.max(0, f)); return c * c * (3 - 2 * c); };
    seat = { ...seat, r: seat.r.map((row, k) => {
      const add = gap * step((seat.z[k] - (zTop - neckH - 4)) / 4) + spread * step((seat.z[k] - (zTop - neckH)) / neckH);
      return add > 0 ? Float32Array.from(row, (v) => v + add) : row;
    }) };
    notes.push(`neck ${[gap > 0 ? `${gap} mm wider all round` : '', spread > 0 ? `opened out ${spread} mm at the top` : ''].filter(Boolean).join(' and ')} over its top ${neckH} mm`);
  }
  // A model's own inside is not always a plain tube down to its bottom edge. Where a closed bottom was cut off and its
  // top was not flat, a film of it or the rounded corner between it and the wall is left across the inside of the hem,
  // and a model's inside can close in to a floor of its own higher up. The plain fit carves most of that away with the
  // shape that drops on; form fit, carving the body alone, left all of it: flat fabric under the body that bridges
  // across the print. So the floor goes too, and only the floor: where the model's inside closes in faster going down
  // than 1 mm per mm it is carved back to that slope, never into the wall as thick as it is just above. Higher than
  // 3 mm above the bottom edge that is done with form fit only, and never past what the plain fit would carve.
  // with form fit, the seat a garment that drops on would have: what the floor is carved back to, and what loose fabric is drawn in to
  const drop = opts.formFit ? settle(sweepDown(inRange), true) : null;
  {
    // the bottom edge itself, where the grid above has nothing: the model is read a hair above its edge
    const edgeIn = new Float32Array(N).fill(Infinity), edgeOut = new Float32Array(N);
    const edgePolys = garment.slice(gz0 + Math.min(0.15, gh / 4)).toPolygons() as [number, number][][];
    radialExtents(edgePolys, gcx, gcy, N, turn, edgeIn, edgeOut);
    const edgeCored = insideLoops(edgePolys, gcx, gcy);
    const inside = new Float32Array(N).fill(NaN), wall = new Float32Array(N).fill(minWall), walled = new Uint8Array(N);
    const rows = seat.r.map((row) => Float32Array.from(row));
    let floors = 0;
    for (let k = K - 1; k >= 0; k--) for (let i = 0; i < N; i++) {
      const j = k * N + i, edge = k === 0 && rOut[j] <= 0;
      const outer = edge ? edgeOut[i] * s : rOut[j];
      if (outer <= 0) { inside[i] = NaN; walled[i] = 0; continue; } // no garment here: what is below starts afresh
      const own = (edge ? edgeCored : cored[k]) ? 0 : (edge ? edgeIn[i] : rIn[j]) * s, above = inside[i];
      inside[i] = Number.isNaN(above) ? own : Math.max(own, above - dz);
      if (inside[i] - own < 0.5) { wall[i] = Math.max(minWall, outer - own); walled[i] = 1; continue; }
      const low = seat.z[k] - zBot <= 3;
      const to = Math.min(low ? Infinity : drop ? drop.r[k][i] : 0, inside[i], outer - wall[i]);
      if (to > rows[k][i] + 0.3 && to > own + 0.3) {
        rows[k][i] = to;
        floors++;
        // a floor thinner than the rows are apart is carved between them: the row above opens to just inside its own wall
        if (walled[i] && k + 1 < K) rows[k + 1][i] = Math.max(rows[k + 1][i], Math.min(low ? Infinity : drop ? drop.r[k + 1][i] : 0, above - 0.4));
      }
      walled[i] = 0;
    }
    if (floors) {
      seat = { ...seat, r: rows };
      if (floors > 20) notes.push('carved away what was left of the model\'s inner floor, which would bridge under the body');
    }
  }
  // how far the outside has to move for the goose and a wall to fit behind it
  const need = new Float32Array(K * N), open = new Float32Array(K * N);
  let most = 0, cells = 0;
  for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
    const j = k * N + i;
    if (rOut[j] <= 0) continue;
    const n = Math.max(0, seat.r[k][i] + minWall - rOut[j]);
    // opened only where the body itself needs more than the cap; there the push stops at the cap
    const capped = Math.max(0, plainSeat.r[k][i] + minWall - rOut[j]) > maxPush;
    if (capped) open[j] = 1;
    need[j] = capped ? Math.min(n, maxPush) : n;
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
  // Loose fabric drawn in: where the model's inside stands off the seat, the wall moves in toward it, by no more than
  // is free there (its inside stays the ease off the seat, its outside a wall's thickness off it), no more than was
  // asked, and not at all in a direction with no body in it. The field is the least of its neighbourhood, then
  // smoothed, so it is never more than is free at any place; where there is no garment (above the collar's edge, below
  // the hem) it carries on as at the nearest garment above or below, so an edge is drawn in with the wall it ends.
  let drawn = 0;
  const drawMax = Math.max(0, opts.drawIn ?? 0);
  if (drawMax > 0) {
    const ease = Math.max(0, opts.drawEase ?? 1), all = opts.drawWhere === 'all';
    const step = (f: number) => { const c = Math.min(1, Math.max(0, f)); return c * c * (3 - 2 * c); };
    const free = new Float32Array(K * N).fill(Infinity);
    for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
      const j = k * N + i;
      if (rOut[j] <= 0) continue;
      // Form fit's seat is the body at this height alone, and under the chest that is far back or not there at all, which
      // left the hem standing out below a front that was drawn in. The wall is drawn in to the shape that drops on, as
      // without form fit: the chest's own line carried down to the hem.
      const body = drop ? Math.max(seat.r[k][i], drop.r[k][i]) : seat.r[k][i];
      if (cored[k] || !Number.isFinite(rIn[j]) || body <= clearance + 0.35 || need[j] > 0) { free[j] = 0; continue; }
      // the front: all of it within 70° of the way the goose faces, none past 120°
      const off = Math.abs(wrapAngle((i / N) * Math.PI * 2 - front)) * (180 / Math.PI);
      const w = all ? 1 : 1 - step((off - 70) / 50);
      free[j] = w * Math.max(0, Math.min(drawMax, rIn[j] * s - body - ease, rOut[j] - body - minWall));
    }
    // the least within the blur's reach, sideways and then up and down; places with no garment do not count
    const least = (src: Float32Array, along: 'a' | 'z') => {
      const out = new Float32Array(K * N);
      for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
        let m = Infinity;
        if (along === 'a') for (let a = -ka; a <= ka; a++) m = Math.min(m, src[k * N + ((i + a + N) % N)]);
        else for (let d = -kz; d <= kz; d++) m = Math.min(m, src[Math.min(K - 1, Math.max(0, k + d)) * N + i]);
        out[k * N + i] = m;
      }
      return out;
    };
    const low = least(least(free, 'a'), 'z');
    for (let i = 0; i < N; i++) {
      let last = NaN;
      for (let k = 0; k < K; k++) { const j = k * N + i; if (Number.isFinite(low[j])) last = low[j]; else if (!Number.isNaN(last)) low[j] = last; }
      last = NaN;
      for (let k = K - 1; k >= 0; k--) { const j = k * N + i; if (Number.isFinite(low[j])) last = low[j]; else low[j] = Number.isNaN(last) ? 0 : last; }
    }
    const draw = dilateBlur(low, K, N, kz, ka, false);
    for (let j = 0; j < K * N; j++) if (draw[j] > 0.05) { push[j] -= draw[j]; if (rOut[j] > 0) drawn = Math.max(drawn, draw[j]); }
    if (drawn > 0.5) {
      notes.push(`drew ${all ? 'the wall' : 'the front'} in to the body by up to ${drawn.toFixed(1)} mm, leaving ${ease} mm`);
      // a collar closed on the neck: with the collar that tilts on, nothing here has made sure the head passes it
      let atTop = 0;
      for (let k = Math.max(0, K - 1 - Math.round(neckH / dz)); k < K; k++) for (let i = 0; i < N; i++) if (rOut[k * N + i] > 0) atTop = Math.max(atTop, draw[k * N + i]);
      if (atTop > 2 && (opts.split ?? 'none') === 'none' && (opts.collar ?? 'tilt') === 'tilt') notes.push(`the neck hole is up to ${atTop.toFixed(0)} mm smaller: check that the head still goes through, or split the garment`);
    }
    else { drawn = 0; notes.push(`nothing to draw in: ${all ? 'the model' : 'its front'} already sits on the body`); }
  }
  // the opening: where the cap was hit, or the wall left after the push is too thin to print
  for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) { const j = k * N + i; if (rOut[j] > 0 && rOut[j] + push[j] - seat.r[k][i] < 0.5 * minWall) open[j] = 1; }
  notes.push(`the goose needs room over ${((100 * cells) / (K * N)).toFixed(0)}% of the garment, up to ${most.toFixed(1)} mm${Number.isFinite(maxPush) ? `; pushed at most ${maxPush} mm and opened past that` : ''}`);

  // move the model: scale and turn, then the radial push (eased to nothing toward the axis, so a solid top does not tear)
  const tagged = opts.tags ? fromManifoldTagged(refined, opts.tags.firstID, opts.tags.count, opts.tags.fallback ?? 0) : null;
  const g = smoothMesh(tagged ? tagged.mesh : fromManifold(refined), opts.smoothModel ?? 0);
  const P = new Float32Array(g.positions.length), nv = P.length / 3;
  const rRef = 0.5 * rMed, z0 = seat.z[0], zSpan = seat.z[K - 1] - z0;
  // (less than nothing where the wall is drawn in)
  const pushAt = (th: number, z: number) => bspline(push, K, N, Math.min(K - 1, Math.max(0, ((z - z0) / zSpan) * (K - 1))), (th / (Math.PI * 2)) * N);
  const holds = grips.filter((h) => h.keep);
  // the model as it stands before the push (angle, radius, height), kept for the patches that hold their shape
  const Q = holds.length ? new Float32Array(g.positions.length) : null;
  for (let v = 0; v < nv; v++) {
    const x = g.positions[v * 3] - gcx, y = g.positions[v * 3 + 1] - gcy;
    const th = (Math.atan2(y, x) + turn + Math.PI * 8) % (Math.PI * 2);
    const r = s * Math.hypot(x, y), z = Zof(g.positions[v * 3 + 2]);
    // a move inward is eased over a reach longer than the move itself, so nothing is carried through the axis
    const m = pushAt(th, z), d = m * Math.min(1, r / (m < 0 ? Math.max(rRef, -1.25 * m) : rRef));
    P[v * 3] = px + (r + d) * Math.cos(th); P[v * 3 + 1] = py + (r + d) * Math.sin(th); P[v * 3 + 2] = z;
    if (Q) { Q[v * 3] = th; Q[v * 3 + 1] = r; Q[v * 3 + 2] = z; }
  }
  // where each handle is now: on the model's outside where it was grabbed, slid and pushed with it
  const marks: ([number, number, number] | null)[] = (opts.handles ?? []).map(() => null);
  const centre = new Map<Grip, [number, number]>();
  for (const h of grips) {
    const [th, z] = pull ? pull(h.th, h.z) : [h.th, h.z];
    const tw = ((th % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    centre.set(h, [tw, z]);
    const r = h.rh + pushAt(tw, z);
    marks[h.index] = [px + r * Math.cos(tw), py + r * Math.sin(tw), z];
  }
  // a held patch is laid on the pushed wall in one piece: inside it, the rigid move that takes the patch's own outside onto
  // the pushed outside (its middle to the middle, its slope to the slope) takes the place of the push, and the ring round it
  // blends back to the pushed wall, so the stretch is there. The model's top and bottom edges stay with the wall.
  let held = 0;
  if (Q && holds.length) {
    const kOf = (z: number) => Math.min(K - 1, Math.max(0, Math.round(((z - z0) / zSpan) * (K - 1))));
    const iOf = (th: number) => ((Math.round((th / (Math.PI * 2)) * N) % N) + N) % N;
    const ease = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };
    const near = new Uint8Array(K * N);
    for (const h of holds) {
      const [hth, hz] = centre.get(h)!;
      const F = Math.max(8, h.R);
      const idx: number[] = [], ws: number[] = [];
      // the outside before and after the push, as planes r = a + b (z - hz) + c t over the patch (t: mm round the body)
      const A = [new Array(9).fill(0), new Array(9).fill(0)], B = [[0, 0, 0], [0, 0, 0]];
      for (let v = 0; v < nv; v++) {
        const zq = Q[v * 3 + 2], dzv = zq - hz;
        if (Math.abs(dzv) > h.R + F) continue;
        const t = h.rh * wrapAngle(Q[v * 3] - hth);
        const w = gripWeight(Math.hypot(dzv, t), h.R, F) * ease(Math.min(zTop - zq, zq - zBot) / 10);
        if (w <= 0) continue;
        idx.push(v); ws.push(w);
        // only what is on the model's outside says where the outside is
        const out = rOut[kOf(zq) * N + iOf(Q[v * 3])];
        if (!(out > 0) || out - Q[v * 3 + 1] > 1.5) continue;
        const row = [1, dzv, t], rs = [Q[v * 3 + 1], Math.hypot(P[v * 3] - px, P[v * 3 + 1] - py)];
        for (let e = 0; e < 2; e++) for (let i = 0; i < 3; i++) { B[e][i] += w * row[i] * rs[e]; for (let j = 0; j < 3; j++) A[e][i * 3 + j] += w * row[i] * row[j]; }
      }
      const planes = A.map((m, e) => solve3(m, B[e]));
      if (idx.length < 4 || !planes[0] || !planes[1]) { notes.push(`handle ${h.index + 1} holds too little of the model to keep its shape`); continue; }
      // in the handle's own frame (out from the axis, round the body, up) the outside's normal is (1, -c, -b)
      const er = [Math.cos(hth), Math.sin(hth), 0], et = [-Math.sin(hth), Math.cos(hth), 0], ez = [0, 0, 1];
      const normal = ([, b, c]: number[]) => { const l = Math.hypot(1, b, c); return [0, 1, 2].map((a) => (er[a] - c * et[a] - b * ez[a]) / l); };
      const rot = rotationBetween(normal(planes[0]), normal(planes[1]));
      const cq = [px + planes[0][0] * er[0], py + planes[0][0] * er[1], hz], cp = [px + planes[1][0] * er[0], py + planes[1][0] * er[1], hz];
      const lay = (x: number, y: number, z: number): [number, number, number] => {
        const q = [x - cq[0], y - cq[1], z - cq[2]];
        return [0, 1, 2].map((a) => cp[a] + rot[a * 3] * q[0] + rot[a * 3 + 1] * q[1] + rot[a * 3 + 2] * q[2]) as [number, number, number];
      };
      idx.forEach((v, n) => {
        const r = Q[v * 3 + 1], th = Q[v * 3], to = lay(px + r * Math.cos(th), py + r * Math.sin(th), Q[v * 3 + 2]);
        for (let a = 0; a < 3; a++) P[v * 3 + a] += ws[n] * (to[a] - P[v * 3 + a]);
      });
      marks[h.index] = lay(px + h.rh * er[0], py + h.rh * er[1], hz);
      // the cells this patch and its ring can have moved, for the check below
      const reach = h.R + F + 12, kr = Math.ceil(reach / dz), ir = Math.ceil(((reach / h.rh) * N) / (Math.PI * 2));
      for (let k = Math.max(0, kOf(hz) - kr); k <= Math.min(K - 1, kOf(hz) + kr); k++) for (let d = -Math.min(ir, N >> 1); d <= Math.min(ir, N >> 1); d++) near[k * N + ((iOf(hth) + d + N * 2) % N)] = 1;
      held++;
    }
    // laying a patch down can leave the goose short of room under it (a flat patch over a round back, the ring's short cut
    // across a bulge): the moved model's outside is measured again, and eased out once more, smoothly, by what is missing
    if (held) for (let round = 0; round < 2; round++) {
      const moved = await toManifold({ positions: P, triangles: g.triangles });
      const lack = new Float32Array(K * N), in2 = new Float32Array(N), out2 = new Float32Array(N);
      let worst = 0;
      for (let k = 0; k < K; k++) {
        if (!near.subarray(k * N, (k + 1) * N).some((c) => c > 0)) continue;
        in2.fill(Infinity); out2.fill(0);
        radialExtents(moved.slice(Math.min(zTop - 0.05, Math.max(zBot + 0.05, seat.z[k]))).toPolygons() as [number, number][][], px, py, N, 0, in2, out2);
        for (let i = 0; i < N; i++) {
          const j = k * N + i;
          if (!near[j] || open[j] > 0 || !(out2[i] > 0) || !(rOut[j] > 0)) continue;
          lack[j] = Math.max(0, seat.r[k][i] + minWall - out2[i]);
          worst = Math.max(worst, lack[j]);
        }
      }
      if (worst < 0.05) break;
      let more = dilateBlur(lack, K, N, kz, ka);
      for (let n = 0; n < 4; n++) {
        const short = Float32Array.from(lack, (v, j) => Math.max(0, v - more[j]));
        if (!short.some((v) => v > 0.05)) break;
        const add = dilateBlur(short, K, N, kz, ka);
        more = Float32Array.from(more, (v, j) => v + 1.3 * add[j]);
      }
      for (let v = 0; v < nv; v++) {
        const x = P[v * 3] - px, y = P[v * 3 + 1] - py, r = Math.hypot(x, y);
        if (r < 1e-6) continue;
        const th = (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2), z = P[v * 3 + 2];
        const d = Math.max(0, bspline(more, K, N, Math.min(K - 1, Math.max(0, ((z - z0) / zSpan) * (K - 1))), (th / (Math.PI * 2)) * N)) * Math.min(1, r / rRef);
        if (d > 0) { P[v * 3] += (x / r) * d; P[v * 3 + 1] += (y / r) * d; }
      }
    }
    if (held) notes.push(`${held} patch${held === 1 ? '' : 'es'} kept in ${held === 1 ? 'its' : 'their'} own shape`);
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
  let parts: ManifoldT[] | undefined, splitPlane: SplitPlane | undefined;
  const recut: CutKit = { whole: solid, frame: { centre: [px, py], front, shear: { sx: 0, sy: 0, z0: zBot } }, hem: zBot, neck: zTop };
  if (opts.split && opts.split !== 'none') {
    const o: GarmentOptions = { ...DEFAULT_GARMENT, hem: zBot, neck: zTop, split: opts.split, splitMagnets: opts.splitMagnets ?? 3, splitMagnetDiameter: opts.splitMagnetDiameter ?? 3, splitMagnetThickness: opts.splitMagnetThickness ?? 1, splitMove: opts.splitMove, splitTurn: opts.splitTurn, splitLean: opts.splitLean, splitPads: opts.splitPads, splitSites: opts.splitSites, splitDome: opts.splitDome, splitDomeRise: opts.splitDomeRise };
    const cutting = await splitGarment(solid, recut.frame, o, notes);
    ({ solid, parts, plane: splitPlane } = cutting);
    Object.assign(recut, { cut: cutting.cut, section: cutting.section, sites: cutting.sites });
  }
  const out = splitPlane && parts ? meshOfHalves(parts, opts.tags) : opts.tags ? fromManifoldTagged(solid, opts.tags.firstID, opts.tags.count, opts.tags.fallback ?? 0) : { mesh: fromManifold(solid), faceMaterial: undefined };
  return { solid, mesh: out.mesh, faceMaterial: out.faceMaterial, size: s, span: [zBot, zTop], mostNeeded: most, drawn, opened, parts, splitPlane, recut, handles: opts.handles?.length ? marks : undefined, passage, notes };
}

// each of these runs in a scope of its own, so the engine's memory for what it made on the way is given back (see scoped in fit.ts)
export function naturalFit(...a: Parameters<typeof naturalFitWork>): ReturnType<typeof naturalFitWork> { return scoped(() => naturalFitWork(...a)) as ReturnType<typeof naturalFitWork>; }
export function naturalGrab(...a: Parameters<typeof naturalGrabWork>): ReturnType<typeof naturalGrabWork> { return scopedNow(() => naturalGrabWork(...a)); }
export function naturalFrame(...a: Parameters<typeof naturalFrameWork>): ReturnType<typeof naturalFrameWork> { return scopedNow(() => naturalFrameWork(...a)); }
