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
  /**
   * An outfit that closes under the belly with a hole round each leg (a romper, overalls). The legs are found under
   * the body; the bottom comes down to just under the belly (the default, and the highest it may be), a floor closes
   * the model's inside there (unless it has a bottom of its own, kept as it is), and the legs, swept straight down,
   * are carved through it with the clearance. It cannot slide on: split it front and back, and the cut goes through
   * both leg holes.
   */
  legHoles?: boolean;
  /**
   * With leg holes, when the model has two legs of its own (shorts, a romper): line them up with the goose's legs
   * (default true). The size comes from how far apart the legs are, the model is turned and moved so each of its legs
   * stands round one of the goose's, and its bottom so that its inside starts just under the belly. A size typed in is
   * kept; the bottom and top heights are not used then.
   */
  legAlign?: boolean;
  /**
   * 'auto' (default): when the model has straps (its top does not go round, and stands on the body at two places or
   * more), it is sized by its body: the straps' feet land where the body narrows into the neck. Then the straps are
   * laid on the body (drawn in all the way, to the ease off it) and the outfit's body is drawn in all round (by up to
   * `drawIn`, or 10 mm), so it rests on the goose instead of hanging from its straps. 'off': nothing of that.
   */
  straps?: 'auto' | 'off';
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
  /** with leg holes: the centre of each leg where it goes through, the height of the floor's top (under the belly), and whether the model's own legs were lined up with them */
  legs?: { centres: [number, number][]; floor: number; aligned: boolean };
  /** straps found on the model: how many, and the height on the goose where the outfit's body ends and they start */
  straps?: { count: number; from: number };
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

/** A loop's signed area: positive for an outline, negative for a hole (as `toPolygons` winds them). */
function loopArea(l: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < l.length; i++) { const [x0, y0] = l[i], [x1, y1] = l[(i + 1) % l.length]; a += x0 * y1 - x1 * y0; }
  return a / 2;
}
type Box2 = [number, number, number, number];
const boxOf = (l: [number, number][]): Box2 => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of l) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
/** The outlines of a section, each filled (its holes ignored), leaving out islands inside a hole (a pin inside a leg) and crumbs. */
function outlinesOf(polys: [number, number][][], least = 0.5): { loop: [number, number][]; area: number; box: Box2 }[] {
  const holes = polys.filter((l) => loopArea(l) < 0);
  return polys.filter((l) => loopArea(l) >= least && !holes.some((h) => insideLoops([h], l[0][0], l[0][1]))).map((loop) => ({ loop, area: loopArea(loop), box: boxOf(loop) }));
}
/** Whether two outlines on neighbouring sections overlap (near enough: one has a corner inside the other). */
function touches(a: { loop: [number, number][]; box: Box2 }, b: { loop: [number, number][]; box: Box2 }): boolean {
  if (a.box[0] > b.box[2] || b.box[0] > a.box[2] || a.box[1] > b.box[3] || b.box[1] > a.box[3]) return false;
  return a.loop.some(([x, y]) => insideLoops([b.loop], x, y)) || b.loop.some(([x, y]) => insideLoops([a.loop], x, y));
}

/** The goose's section areas, a millimetre apart, from its bottom up, and the largest of the body's. */
const areaCache = new WeakMap<ManifoldT, { z0: number; areas: number[]; body: number; wide: number }>();
function areasOf(goose: ManifoldT) {
  let a = areaCache.get(goose);
  if (a) return a;
  const bb = goose.boundingBox(), areas: number[] = [];
  for (let z = bb.min[2] + 0.5; z < bb.max[2]; z += 1) areas.push(goose.slice(z).area());
  // a base it stands on can be larger than the body: the body is the largest section above where the base ends
  let from = areas.findIndex((v) => v < 0.3 * areas[0]);
  if (from < 0) from = 0;
  let wide = from;
  for (let i = from; i < areas.length; i++) if (areas[i] > areas[wide]) wide = i;
  a = { z0: bb.min[2] + 0.5, areas, body: areas[wide], wide: bb.min[2] + 0.5 + wide };
  areaCache.set(goose, a);
  return a;
}

/**
 * The top of the body, where it narrows into the neck: going up from its widest section, the first whose area is down
 * to 30% of the way from the neck's (the thinnest section under the head) to the widest. About z=99 on the goose.
 */
function shoulderOf(goose: ManifoldT): number {
  const { z0, areas, wide } = areasOf(goose);
  const iw = Math.round(wide - z0);
  let neck = areas[iw];
  for (let i = iw; i < areas.length; i++) { if (areas[i] > 1.5 * neck) break; neck = Math.min(neck, areas[i]); }
  const want = neck + 0.3 * (areas[iw] - neck);
  for (let i = iw; i < areas.length; i++) if (areas[i] <= want) return z0 + i;
  return wide;
}

/**
 * What stands under the body: the legs' outlines a quarter millimetre apart from where they leave the base (or from
 * the feet) up to just under the body, and `clear`, the height under which there is nothing but legs. The pieces of a
 * section are followed up from the bottom: one that stands on a leg below it and stays small (under 15% of the body's
 * largest section) is a leg; the first that does not (the belly, a bulge hanging lower, or the legs joining the
 * body) ends them. Pins inside a leg are part of it. Null when nothing stands under the body on legs.
 */
interface LegScan { clear: number; slices: { z: number; loops: [number, number][][] }[] }
const legCache = new WeakMap<ManifoldT, LegScan | null>();
function legScan(goose: ManifoldT): LegScan | null {
  if (legCache.has(goose)) return legCache.get(goose)!;
  const { body, wide } = areasOf(goose);
  const bb = goose.boundingBox(), step = 0.25, small = 0.15 * body;
  const slices: LegScan['slices'] = [];
  let legs: ReturnType<typeof outlinesOf> | null = null, clear = NaN;
  for (let z = bb.min[2] + step / 2; z < wide; z += step) {
    const pieces = outlinesOf(goose.slice(z).toPolygons() as [number, number][][]);
    if (!pieces.length) { legs = null; slices.length = 0; continue; }
    if (!legs) {
      // the base (or nothing yet): legs start where every piece is small
      if (pieces.every((p) => p.area < small)) { legs = pieces; slices.push({ z, loops: pieces.map((p) => p.loop) }); }
      continue;
    }
    const prev: ReturnType<typeof outlinesOf> = legs;
    if (!pieces.every((p) => p.area < small && prev.some((q) => touches(p, q)))) { clear = z - step; break; }
    legs = pieces;
    slices.push({ z, loops: pieces.map((p) => p.loop) });
  }
  const scan = Number.isFinite(clear) && slices.length >= 8 ? { clear, slices } : null;
  legCache.set(goose, scan);
  return scan;
}

/**
 * The straps of a model (its own frame): from its top down, the sections that do not go round its axis (they cover
 * under 80% of the angles about it, or come in more than one piece) down to where they close round. They are straps
 * when what stands above that is at least 8% of the model's height and each piece of it stands on the body at two or
 * more places (a strap from the front over to the back; an ear or a hood's peak stands on one).
 */
interface Straps { count: number; bodyTop: number }
const strapCache = new WeakMap<ManifoldT, Map<string, Straps | null>>();
function strapsOf(source: ManifoldT, key: string, garment: ManifoldT, gcx: number, gcy: number): Straps | null {
  let byKey = strapCache.get(source);
  if (!byKey) strapCache.set(source, (byKey = new Map()));
  if (byKey.has(key)) return byKey.get(key)!;
  const bb = garment.boundingBox(), z0 = bb.min[2], gh = bb.max[2] - z0, N = 180;
  const rin = new Float32Array(N), rout = new Float32Array(N);
  const round = (z: number) => {
    const polys = garment.slice(z).toPolygons() as [number, number][][];
    rin.fill(Infinity); rout.fill(0);
    radialExtents(polys, gcx, gcy, N, 0, rin, rout);
    let n = 0;
    for (let i = 0; i < N; i++) if (rout[i] > 0) n++;
    return { cover: n / N, pieces: outlinesOf(polys, 0.02 * Math.max(1, gh)).length };
  };
  let found: Straps | null = null;
  let open = 0, split = false;
  const step = gh / 150;
  for (let z = bb.max[2] - step / 2; z > z0 + gh * 0.3; z -= step) {
    const r = round(z);
    if (r.cover >= 0.8 && r.pieces === 1) {
      if (open * step >= 0.08 * gh && split) {
        const top = z + step / 2, above = garment.trimByPlane([0, 0, 1], top).decompose();
        // where each piece stands on the body: its pieces a little above the body's top edge
        const feet = above.map((p) => outlinesOf(p.slice(top + Math.max(0.3, 0.015 * gh)).toPolygons() as [number, number][][], 0.005 * gh).length);
        if (above.length && feet.every((f) => f >= 2)) found = { count: above.length, bodyTop: top };
      }
      break;
    }
    open++;
    if (r.pieces >= 2) split = true;
  }
  byKey.set(key, found);
  return found;
}

/** A loop's centre of area. */
function centroidOf(l: [number, number][]): [number, number] {
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < l.length; i++) { const [x0, y0] = l[i], [x1, y1] = l[(i + 1) % l.length], c = x0 * y1 - x1 * y0; a += c; x += (x0 + x1) * c; y += (y0 + y1) * c; }
  return Math.abs(a) > 1e-9 ? [x / (3 * a), y / (3 * a)] : l[0];
}
/** The goose's two legs a few millimetres under the belly (the thighs): their centres, the two largest pieces there (pins inside them are left out). */
function gooseLegCentres(legs: LegScan): [[number, number], [number, number]] | null {
  const at = legs.slices.filter((sl) => sl.z <= legs.clear - 3).pop() ?? legs.slices[legs.slices.length - 1];
  const big = at.loops.map((l) => ({ l, a: Math.abs(loopArea(l)) })).sort((p, q) => q.a - p.a);
  if (big.length < 2 || big[1].a < 0.3 * big[0].a) return null;
  return [centroidOf(big[0].l), centroidOf(big[1].l)];
}
/**
 * A model's own two legs (its frame): from its bottom up, the first sections in two pieces of about the same size, up to
 * where they join (the crotch) and then to where the model is hollow above that (its inside starts). Null when its
 * bottom is not two legs.
 */
function modelLegs(garment: ManifoldT, gz0: number, gh: number): { a: [number, number]; b: [number, number]; inside: number } | null {
  const step = gh / 240, pieces = (z: number) => outlinesOf(garment.slice(z).toPolygons() as [number, number][][], 0.002 * gh * gh).sort((p, q) => q.area - p.area);
  let first = NaN, joined = NaN;
  for (let z = gz0 + step; z < gz0 + 0.45 * gh; z += step) {
    const p = pieces(z);
    const two = p.length >= 2 && p[1].area > 0.4 * p[0].area;
    if (Number.isNaN(first)) { if (two) first = z; continue; }
    if (!two) { joined = z; break; }
  }
  if (!Number.isFinite(first) || !Number.isFinite(joined) || joined - first < 0.04 * gh) return null;
  const mid = pieces((first + joined) / 2);
  const a = centroidOf(mid[0].loop), b = centroidOf(mid[1].loop);
  // the inside: the first section above the crotch with a hole of some size in it
  let inside = NaN;
  for (let z = joined; z < gz0 + 0.8 * gh; z += step) {
    const polys = garment.slice(z).toPolygons() as [number, number][][];
    if (polys.some((l) => -loopArea(l) > 0.01 * gh * gh)) { inside = z; break; }
  }
  if (!Number.isFinite(inside)) inside = joined + 0.1 * gh;
  return { a, b, inside };
}

/** Where the model stands and how big: everything `naturalFit` decides before it touches the mesh. */
function placement(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions, notes: string[]) {
  let zBot = opts.bottom ?? 40;
  // with leg holes the bottom edge comes down to just under the belly, where a floor of the wall's thickness fits
  // between it and the legs-only part below (z=35.5 on the goose, whose legs join the belly at about 37.5)
  const legs = opts.legHoles ? legScan(goose) : null;
  const clearance = opts.clearance ?? 0.4, floorT = Math.max(1, opts.minWall ?? 1.2);
  let floorTop = NaN, lowered = '';
  if (opts.legHoles && !legs) notes.push(`no legs were found under the body: leg holes left out`);
  if (legs) {
    floorTop = legs.clear - clearance;
    const most = Math.floor((floorTop - floorT) * 2) / 2;
    if (opts.bottom === undefined) zBot = most;
    else if (zBot > most) { lowered = `with leg holes the bottom edge comes down to z=${most.toFixed(1)} (from ${zBot}), under the belly`; zBot = most; }
  }
  // (a solid closed bottom is cut off as ever: a bottom with leg holes in it is not one, and is kept)
  const floor = opts.floor ?? 'auto';
  const t = trimGarment(garment, { floor, garmentBand: opts.garmentBand, garmentCrop: opts.garmentCrop, garmentShift: opts.garmentShift }, notes);
  const { bb } = t;
  const straps = opts.straps === 'off' ? null : strapsOf(garment, JSON.stringify([floor, opts.garmentBand, opts.garmentCrop, opts.garmentShift]), t.garment, t.gcx, t.gcy);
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
  const accAt = (zg: number) => { const f = Math.min(nz - 1e-6, Math.max(0, (zg - gz0) / STEP)), j = Math.floor(f); return acc[j] + (acc[j + 1] - acc[j]) * (f - j); };
  const sized = opts.size && opts.size > 0;
  const { front, nx, ny } = standOf(goose);
  let turn = front + Math.PI / 2 + ((opts.turn ?? 0) * Math.PI) / 180;
  let gcx = t.gcx, gcy = t.gcy;
  // With leg holes, a model with two legs of its own has them lined up with the goose's: sized by how far apart they
  // are, turned so they lie the same way, moved so each stands round one, and stood so its inside starts under the belly
  const gl = legs && opts.legAlign !== false ? gooseLegCentres(legs) : null;
  const ml = gl ? modelLegs(t.garment, gz0, gh) : null;
  let aligned = false, sAlign = NaN;
  if (gl && ml) {
    const dm = Math.hypot(ml.b[0] - ml.a[0], ml.b[1] - ml.a[1]), dg = Math.hypot(gl[1][0] - gl[0][0], gl[1][1] - gl[0][1]);
    if (dm > 1e-3) {
      aligned = true;
      sAlign = Math.min(4, Math.max(0.2, dg / dm));
      // the turn that lays the model's leg line on the goose's, the nearer of the two ways round to facing its front
      const want = Math.atan2(gl[1][1] - gl[0][1], gl[1][0] - gl[0][0]) - Math.atan2(ml.b[1] - ml.a[1], ml.b[0] - ml.a[0]);
      turn = want + Math.PI * Math.round((turn - want) / Math.PI);
    }
  } else if (legs && opts.legAlign !== false) notes.push(ml === null && gl ? 'the model has no legs of its own to line up with the goose\'s: it stands by its height range' : 'the goose\'s legs could not be told apart: the model stands by its height range');
  // a model with straps is sized by its body: where the straps start lands where the goose's body narrows into the neck
  const shoulder = straps && !aligned ? shoulderOf(goose) : NaN;
  const s = sized ? opts.size! : aligned ? sAlign : Math.min(1.5, Math.max(0.05, straps && shoulder > zBot + 5 ? (shoulder - zBot) / accAt(straps.bodyTop) : ((opts.top ?? 124) - zBot) / acc[nz]));
  if (aligned) zBot = floorTop - s * accAt(ml!.inside);
  else if (lowered) notes.push(lowered);
  const Zof = (zg: number) => zBot + s * accAt(zg);
  const zTop = Zof(gz0 + gh);
  // its axis through the neck, its front (-y) to the goose's front
  const fx = Math.cos(front), fy = Math.sin(front);
  let ax = nx, ay = ny;
  if (aligned) {
    // The fit works radially about the model's own axis, which must be inside it: so the axis is not the neck's here but
    // the middle of the model where it lands with its legs round the goose's (the legs stand well behind the neck)
    const gm = [(gl![0][0] + gl![1][0]) / 2, (gl![0][1] + gl![1][1]) / 2], mm = [(ml!.a[0] + ml!.b[0]) / 2, (ml!.a[1] + ml!.b[1]) / 2];
    const c = Math.cos(turn) * s, sn = Math.sin(turn) * s, d = [t.gcx - mm[0], t.gcy - mm[1]];
    ax = gm[0] + c * d[0] - sn * d[1]; ay = gm[1] + sn * d[0] + c * d[1];
    notes.push(`lined its legs up with the goose's: size ×${s.toFixed(2)}${sized ? ' (as typed)' : ''}, its inside starting under the belly at z=${floorTop.toFixed(1)}`);
  }
  const px = ax - (opts.back ?? 0) * fx - (opts.left ?? 0) * fy, py = ay - (opts.back ?? 0) * fy + (opts.left ?? 0) * fx;
  return { garment: t.garment, bb, gcx, gcy, gz0, gh, s, zBot, zTop, Zof, front, px, py, turn, squeeze: acc[nz] / gh, legs, legsAligned: aligned, floorTop, floorT, straps, strapsFrom: straps ? Zof(straps.bodyTop) : NaN, sizedByStraps: !!straps && !sized && !aligned && shoulder > zBot + 5 };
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
function naturalFrameWork(garment: ManifoldT, goose: ManifoldT, opts: NaturalOptions = {}): { matrix: number[]; size: number; span: [number, number]; axis: [number, number]; front: number; legsAligned: boolean } {
  const p = placement(garment, goose, opts, []);
  const c = Math.cos(p.turn) * p.s, sn = Math.sin(p.turn) * p.s, h = p.s * p.squeeze;
  // M = T(px, py, zBot) · S(s, s, h) · Rz(turn) · T(-gcx, -gcy, -gz0)
  return { matrix: [c, sn, 0, 0, -sn, c, 0, 0, 0, 0, h, 0, p.px - (c * p.gcx - sn * p.gcy), p.py - (sn * p.gcx + c * p.gcy), p.zBot - h * p.gz0, 1], size: p.s, span: [p.zBot, p.zTop], axis: [p.px, p.py], front: p.front, legsAligned: p.legsAligned };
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
  if (place.straps) notes.push(`${place.straps.count} strap${place.straps.count === 1 ? '' : 's'} found: the outfit's body ends ${(100 * (place.straps.bodyTop - gz0) / gh).toFixed(0)}% up the model, at z=${place.strapsFrom.toFixed(0)} on the goose${place.sizedByStraps ? ', where its body narrows into the neck (sized by the body, not the strap tops)' : ''}`);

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
  // Straps go over the shoulders beside the neck: where the model stands with its axis behind the neck (lined up with the
  // legs, or shifted), the top of its straps is carried forward 60% of the way to the neck's centre, the more the higher
  // up the strap, so its highest point comes forward toward the neck (all the way, the front of the strap turned up too
  // tightly) and it runs down the back in a long slope
  if (place.straps && place.strapsFrom < zTop - 2) {
    const neck = standOf(goose), fx = Math.cos(front), fy = Math.sin(front);
    const ahead = 0.6 * ((neck.nx - px) * fx + (neck.ny - py) * fy);
    if (ahead > 1) {
      // the move in the model's own frame: the goose's front turned back into it, and its millimetres into the model's
      const mx = (Math.cos(front - turn) * ahead) / s, my = (Math.sin(front - turn) * ahead) / s, from = place.strapsFrom;
      const ease = (z: number) => { const c = Math.min(1, Math.max(0, (z - from) / (zTop - from))); return c * c * (3 - 2 * c); };
      refined = refined.warp((v: [number, number, number]) => {
        const w = ease(Zof(v[2]));
        if (w > 0) { v[0] += w * mx; v[1] += w * my; }
      });
      if (refined.status() === 'NoError') {
        garment = refined;
        notes.push(`carried the straps' tops ${ahead.toFixed(0)} mm forward, toward the neck`);
      }
    }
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
  // With leg holes, a model with leg tubes of its own (shorts) has nothing but the legs inside it under the belly: those
  // rows are eased out only where a leg would come through a tube, not to the shape of the body above, which would
  // smear the tubes outward. (A plain hem is eased with the wall above it, so it stands straight down past the floor.)
  const tubes = !!place.legs && place.legsAligned || !!place.legs && [0.1, 0.3, 0.5, 0.7, 0.9].some((f) => {
    const polys = garment.slice(Zinv(zBot + f * (place.floorTop - zBot))).toPolygons() as [number, number][][];
    const outs = outlinesOf(polys), holes = polys.filter((l) => loopArea(l) < 0);
    return outs.filter((o) => holes.some((h) => -loopArea(h) > 0.2 * o.area && insideLoops([o.loop], h[0][0], h[0][1]))).length >= 2;
  });
  // A split outfit with straps (and one with leg holes, which is always split) need not drop on over the head, so its
  // straps' rows are carved to the body as it is there: the straps and the top of the bib can then lie on the shoulders,
  // the neck and the back instead of standing off the shape that drops on, which takes in the head and beak above them
  const strapsForm = !!place.straps && !opts.formFit && (!!place.legs || (opts.split ?? 'none') !== 'none');
  if (tubes || strapsForm) {
    const soft = smoothProfile(bodyEnvelope(inRange, 2, dz), 2), bodySeat = offsetProfile(maxProfile(soft, inRange), clearance);
    const asBody = (p: BodyProfile): BodyProfile => ({ ...p, r: p.r.map((row, k) => ((tubes && p.z[k] < place.floorTop) || (strapsForm && p.z[k] > place.strapsFrom) ? Float32Array.from(bodySeat.r[k], (v) => Math.max(v, 0.3)) : row)) });
    seat = asBody(seat);
    plainSeat = asBody(plainSeat);
  }
  if (place.straps && !strapsForm && !opts.formFit) notes.push('the straps stand off the neck so the outfit can go on over the head: split it to lay them on the body');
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
  // With leg holes, what the belly needs just above the floor is carried down under it, easing to nothing at the hem:
  // a front pushed out over the belly then hangs down from it, as fabric does, instead of tucking straight back in
  // under the belly to a ledge with a point on it
  if (place.legs) {
    const kf = seat.z.findIndex((z) => z >= place.floorTop);
    if (kf > 0) for (let i = 0; i < N; i++) {
      let nf = 0;
      for (let k = kf; k < Math.min(K, kf + Math.round(4 / dz)); k++) nf = Math.max(nf, need[k * N + i]);
      if (nf <= 0) continue;
      for (let k = 0; k < kf; k++) {
        const j = k * N + i;
        if (rOut[j] <= 0) continue;
        const t = Math.min(1, Math.max(0, (seat.z[k] - zBot) / Math.max(1, place.floorTop - zBot)));
        need[j] = Math.max(need[j], nf * t * (2 - t));
      }
    }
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
  // With straps, the outfit is drawn in all round so it rests on the body (by up to the limit asked for, or 10 mm), and
  // the straps' rows all the way: laid on the shoulders and the neck rather than standing off them.
  const straps = place.straps;
  const userDraw = Math.max(0, opts.drawIn ?? 0);
  const drawMax = userDraw || (straps ? 10 : 0), strapMax = straps ? Math.max(drawMax, 60) : 0;
  const strapRow = (k: number) => !!straps && seat.z[k] > place.strapsFrom;
  if (drawMax > 0) {
    const ease = Math.max(0, opts.drawEase ?? 1), all = userDraw > 0 ? opts.drawWhere === 'all' : true;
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
      const w = all || strapRow(k) ? 1 : 1 - step((off - 70) / 50);
      free[j] = w * Math.max(0, Math.min(strapRow(k) ? strapMax : drawMax, rIn[j] * s - body - ease, rOut[j] - body - minWall));
    }
    // the least within the blur's reach, sideways and then up and down; places with no garment do not count
    // (a strap's rows look only 2 mm up and down: the body it lies on can fall away fast, as the back does behind the neck)
    const least = (src: Float32Array, along: 'a' | 'z') => {
      const out = new Float32Array(K * N);
      for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
        let m = Infinity;
        const rz = strapRow(k) ? Math.min(kz, Math.max(1, Math.round(2 / dz))) : kz;
        if (along === 'a') for (let a = -ka; a <= ka; a++) m = Math.min(m, src[k * N + ((i + a + N) % N)]);
        else for (let d = -rz; d <= rz; d++) m = Math.min(m, src[Math.min(K - 1, Math.max(0, k + d)) * N + i]);
        out[k * N + i] = m;
      }
      return out;
    };
    const low = least(least(free, 'a'), 'z');
    // between the straps of a row the field runs straight from one strap's to the next, round the body: a strap is then
    // moved in one piece, not drawn in down its middle and held back at its edges by the blur
    if (straps) for (let k = 0; k < K; k++) {
      if (!strapRow(k)) continue;
      const row = low.subarray(k * N, (k + 1) * N), have: number[] = [];
      for (let i = 0; i < N; i++) if (Number.isFinite(row[i])) have.push(i);
      if (!have.length || have.length === N) continue;
      for (let h = 0; h < have.length; h++) {
        const a = have[h], b = have[(h + 1) % have.length], gap = (b - a + N) % N || N;
        for (let d = 1; d < gap; d++) row[(a + d) % N] = row[a] + ((row[b] - row[a]) * d) / gap;
      }
    }
    for (let i = 0; i < N; i++) {
      let last = NaN;
      for (let k = 0; k < K; k++) { const j = k * N + i; if (Number.isFinite(low[j])) last = low[j]; else if (!Number.isNaN(last)) low[j] = last; }
      last = NaN;
      for (let k = K - 1; k >= 0; k--) { const j = k * N + i; if (Number.isFinite(low[j])) last = low[j]; else low[j] = Number.isNaN(last) ? 0 : last; }
    }
    const draw = dilateBlur(low, K, N, kz, ka, false);
    // the straps are not held back by the outfit's top edge: over their first 4 mm they go over to a field smoothed less
    // up and down, so a strap bends in from its foot and lies on the body all the way up (smoothed over 10 mm still: over
    // 1 or 3 mm a strap creased or bent sharply where it turns over the shoulder)
    if (straps) {
      const sharp = dilateBlur(low, K, N, Math.max(1, Math.round(10 / dz)), ka, false);
      for (let k = 0; k < K; k++) {
        const w = step((seat.z[k] - place.strapsFrom) / 4);
        if (w > 0) for (let i = 0; i < N; i++) { const j = k * N + i; draw[j] += w * (sharp[j] - draw[j]); }
      }
    }
    if (process.env.DEBUG_STRAPS) for (const deg of [30, 150]) { const i = Math.round((((front + (deg * Math.PI) / 180) / (Math.PI * 2)) % 1 + 1) % 1 * N) % N; for (let k = 0; k < K; k += 3) { const j = k * N + i; if (seat.z[k] > place.strapsFrom - 6) console.log(deg, seat.z[k].toFixed(0), 'rIn', (rIn[j] * s).toFixed(1), 'rOut', rOut[j].toFixed(1), 'seat', seat.r[k][i].toFixed(1), 'need', need[j].toFixed(1), 'free', free[j].toFixed(1), 'low', low[j].toFixed(1), 'draw', draw[j].toFixed(1)); } }
    let drawnStraps = 0;
    for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) {
      const j = k * N + i;
      if (draw[j] <= 0.05) continue;
      push[j] -= draw[j];
      if (rOut[j] > 0) { if (strapRow(k)) drawnStraps = Math.max(drawnStraps, draw[j]); else drawn = Math.max(drawn, draw[j]); }
    }
    if (drawn > 0.5) notes.push(`drew ${all ? 'the wall' : 'the front'} in to the body by up to ${drawn.toFixed(1)} mm, leaving ${ease} mm`);
    if (drawnStraps > 0.5) notes.push(`laid the straps on the body: drawn in by up to ${drawnStraps.toFixed(1)} mm, leaving ${ease} mm`);
    drawn = Math.max(drawn, drawnStraps);
    if (drawn > 0.5) {
      // a collar closed on the neck: with the collar that tilts on, nothing here has made sure the head passes it
      let atTop = 0;
      for (let k = Math.max(0, K - 1 - Math.round(neckH / dz)); k < K; k++) for (let i = 0; i < N; i++) if (rOut[k * N + i] > 0) atTop = Math.max(atTop, draw[k * N + i]);
      if (atTop > 2 && (opts.split ?? 'none') === 'none' && (opts.collar ?? 'tilt') === 'tilt') {
        notes.push(straps ? `the straps now lie on the neck, up to ${atTop.toFixed(0)} mm closer in: check that the head still goes through between them, or split the outfit` : `the neck hole is up to ${atTop.toFixed(0)} mm smaller: check that the head still goes through, or split the garment`);
      }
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
  const strapEase = (z: number) => { const c = Math.min(1, Math.max(0, (z - place.strapsFrom) / 4)); return c * c * (3 - 2 * c); };
  // the model as it stands before the push (angle, radius, height), kept for the patches that hold their shape
  const Q = holds.length ? new Float32Array(g.positions.length) : null;
  for (let v = 0; v < nv; v++) {
    const x = g.positions[v * 3] - gcx, y = g.positions[v * 3 + 1] - gcy;
    const th = (Math.atan2(y, x) + turn + Math.PI * 8) % (Math.PI * 2);
    const r = s * Math.hypot(x, y), z = Zof(g.positions[v * 3 + 2]);
    // a move inward is eased over a reach longer than the move itself, so nothing is carried through the axis
    const m = pushAt(th, z), d = m * Math.min(1, r / (m < 0 ? Math.max(rRef, -1.25 * m) : rRef));
    P[v * 3] = px + (r + d) * Math.cos(th); P[v * 3 + 1] = py + (r + d) * Math.sin(th); P[v * 3 + 2] = z;
    // Straps drawn in move only toward the front or the back, never sideways: drawn in toward the axis, the two straps
    // of the back closed in on each other where the back narrows. Moved along the way the goose faces, by the part of
    // the draw that lies that way, they stay as far apart as they were made.
    const ws = straps && d < 0 ? strapEase(z) : 0;
    if (ws > 0) {
      const a = d * Math.cos(th - front);
      const qx = px + r * Math.cos(th) + a * Math.cos(front), qy = py + r * Math.sin(th) + a * Math.sin(front);
      P[v * 3] += ws * (qx - P[v * 3]); P[v * 3 + 1] += ws * (qy - P[v * 3 + 1]);
    }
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
  // Leg holes: under the floor's top the goose is carved as it is (nothing there but its legs), each leg swept straight
  // down from where it joins the belly to the garment's bottom, with the clearance. Unless the model closes there by
  // itself (a bottom, or leg tubes of its own), a floor as thick as the wall closes its inside under the belly.
  let legs: NaturalResult['legs'], legCut: ManifoldT | null = null;
  if (place.legs) {
    const top = place.floorTop, under = Math.max(zBot, top - place.floorT);
    const loops = place.legs.slices.filter((sl) => sl.z >= zBot - 0.5).flatMap((sl) => sl.loops);
    const holes = new CrossSection(loops, 'Positive').offset(clearance, 'Round', 2, 32);
    const centres = holes.decompose().map((h) => { const b = h.bounds(); return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2] as [number, number]; });
    legCut = Manifold.extrude(holes, top + 1.5 - (zBot - 5)).translate([0, 0, zBot - 5]);
    legs = { centres, floor: top, aligned: place.legsAligned };
    // places under the belly, 2 mm apart, away from the legs: what a bottom of the model's own would cover
    const belly = goose.slice(place.legs.clear + 1).subtract(goose.slice(place.legs.clear).offset(2, 'Round', 2, 16));
    const spots: [number, number][] = [], bellyLoops = belly.toPolygons() as [number, number][][], bb2 = belly.bounds();
    for (let x = bb2.min[0] + 1; x < bb2.max[0]; x += 2) for (let y = bb2.min[1] + 1; y < bb2.max[1]; y += 2) if (insideLoops(bellyLoops, x, y)) spots.push([x, y]);
    // what the model is at the floor's heights: its outline round the axis, whether it covers the belly (a bottom of its
    // own), and how many rings it has (leg tubes)
    const at = (z: number) => {
      const polys = solid.slice(z).toPolygons() as [number, number][][];
      const outs = outlinesOf(polys), holes = polys.filter((l) => loopArea(l) < 0);
      const round = outs.find((o) => insideLoops([o.loop], px, py));
      const covered = spots.filter(([x, y]) => insideLoops(polys, x, y)).length;
      const rings = outs.filter((o) => holes.some((h) => -loopArea(h) > 0.2 * o.area && insideLoops([o.loop], h[0][0], h[0][1]))).length;
      return { closed: spots.length > 0 && covered > 0.5 * spots.length, rings, round };
    };
    // a bottom of its own as thick as half the floor at least (a film left inside a hem is not one), or leg tubes
    const samples = Array.from({ length: 8 }, (_, n) => at(zBot + 0.1 + ((n + 0.5) / 8) * (top - zBot - 0.2)));
    const own = place.legsAligned || tubes || samples.filter((m) => m.closed).length >= 4 || samples.some((m) => m.rings >= 2);
    if (own) notes.push(`leg holes: kept the model's own bottom, the ${centres.length} legs carved through it`);
    else {
      const lo = at(under + 0.05).round ?? at(under + 0.3).round, hi = at(top - 0.05).round;
      if (lo && hi) {
        const plate = new CrossSection([lo.loop], 'Positive').intersect(new CrossSection([hi.loop], 'Positive')).offset(-0.05, 'Round', 2, 32);
        if (plate.area() > 1) {
          solid = solid.add(Manifold.extrude(plate, top - under).translate([0, 0, under]));
          notes.push(`leg holes: closed the bottom under the belly with a ${(top - under).toFixed(1)} mm floor at z=${under.toFixed(1)}–${top.toFixed(1)}, a hole round each of the ${centres.length} legs`);
        }
      }
      if (!(lo && hi)) notes.push('leg holes: the model has no wall at the floor\'s height, so nothing closes under the belly');
    }
  }
  // carve the goose out (with leg holes, only above the floor: below it the legs are carved instead)
  const k0 = legs ? Math.max(0, seat.z.findIndex((z) => z >= legs!.floor)) : 0;
  const cut: BodyProfile = { ...seat, z: seat.z.slice(k0).map((z, k) => (k === 0 ? (legs ? legs.floor : z - 5) : k === K - 1 - k0 ? z + 5 : z)), r: seat.r.slice(k0) };
  solid = solid.subtract(await toManifold(loftSolid(cut)));
  if (legCut) solid = solid.subtract(legCut);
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
  if (legs) {
    const how = opts.split ?? 'none';
    if (how === 'none') notes.push('an outfit with leg holes cannot slide on: split it front and back, and the cut goes through both leg holes');
    else if (how === 'sides') notes.push('a left and right split leaves each leg hole whole in one half, and a closed hole cannot go round a leg: split it front and back');
    else if (legs.centres.length !== 2) notes.push(`${legs.centres.length} legs were found: move the cut through the leg holes yourself`);
    else {
      // The cut goes through both legs, where they pass the floor, and through the garment's axis at its top (the neck):
      // its frame is turned to the line between the legs and leaned along it, so the plain cut is that one and moving,
      // turning or leaning it starts from there
      let [a, b] = legs.centres;
      if (Math.abs(wrapAngle(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2 - front)) > Math.PI / 2) [a, b] = [b, a];
      const zl = legs.floor - place.floorT / 2, m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const sx = (px - m[0]) / (zTop - zl), sy = (py - m[1]) / (zTop - zl), legFront = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;
      recut.frame = { centre: [m[0], m[1]], front: legFront, shear: { sx, sy, z0: zl } };
      notes.push(`the cut goes through both leg holes and the neck: turned ${((wrapAngle(legFront - front) * 180) / Math.PI).toFixed(0)}° and leaned ${((Math.atan(Math.hypot(sx, sy)) * 180) / Math.PI).toFixed(0)}° from the plain cut, so the halves close round the legs`);
    }
  }
  if (opts.split && opts.split !== 'none') {
    const o: GarmentOptions = { ...DEFAULT_GARMENT, hem: zBot, neck: zTop, split: opts.split, splitMagnets: opts.splitMagnets ?? 3, splitMagnetDiameter: opts.splitMagnetDiameter ?? 3, splitMagnetThickness: opts.splitMagnetThickness ?? 1, splitMove: opts.splitMove, splitTurn: opts.splitTurn, splitLean: opts.splitLean, splitPads: opts.splitPads, splitSites: opts.splitSites, splitDome: opts.splitDome, splitDomeRise: opts.splitDomeRise };
    const cutting = await splitGarment(solid, recut.frame, o, notes);
    ({ solid, parts, plane: splitPlane } = cutting);
    Object.assign(recut, { cut: cutting.cut, section: cutting.section, sites: cutting.sites });
  }
  const out = splitPlane && parts ? meshOfHalves(parts, opts.tags) : opts.tags ? fromManifoldTagged(solid, opts.tags.firstID, opts.tags.count, opts.tags.fallback ?? 0) : { mesh: fromManifold(solid), faceMaterial: undefined };
  return { solid, mesh: out.mesh, faceMaterial: out.faceMaterial, size: s, span: [zBot, zTop], mostNeeded: most, drawn, opened, parts, splitPlane, recut, handles: opts.handles?.length ? marks : undefined, passage, legs, straps: place.straps ? { count: place.straps.count, from: place.strapsFrom } : undefined, notes };
}

// each of these runs in a scope of its own, so the engine's memory for what it made on the way is given back (see scoped in fit.ts)
export function naturalFit(...a: Parameters<typeof naturalFitWork>): ReturnType<typeof naturalFitWork> { return scoped(() => naturalFitWork(...a)) as ReturnType<typeof naturalFitWork>; }
export function naturalGrab(...a: Parameters<typeof naturalGrabWork>): ReturnType<typeof naturalGrabWork> { return scopedNow(() => naturalGrabWork(...a)); }
export function naturalFrame(...a: Parameters<typeof naturalFrameWork>): ReturnType<typeof naturalFrameWork> { return scopedNow(() => naturalFrameWork(...a)); }
