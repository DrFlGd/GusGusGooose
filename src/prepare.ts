// Turns a downloaded model into an accessory in the fitting frame: the side
// that meets the goose faces -Z, the model is scaled to the goose, centred on
// the origin with its base at z = 0, and optionally given solid material
// underneath so a hollow model has something to carve and to hold the
// magnet: a plain plug cylinder, or a fill of the cavity above the base
// (a hat's crown) that follows the walls and stops short of the top.

import type { CrossSection as CrossSectionT, Manifold as ManifoldT } from 'manifold-3d';
import { manifold, rejoin, scoped } from './fit.ts';

export type Side = '-z' | '+z' | '-x' | '+x' | '-y' | '+y';

export interface PrepareOptions {
  /** which side of the model, as downloaded, should meet the goose */
  down: Side;
  /** uniform scale factor, applied after orientation (1 = as downloaded; 25.4 = inches to mm) */
  scale: number;
  /** if set, scale is chosen so the larger footprint dimension equals this width in mm (overrides `scale`) */
  width?: number;
  /** solid cylinder unioned from the base upward, for hollow models */
  plug?: { diameter: number; height: number };
  /**
   * fill the hollow underside this deep, mm: the lowest cavity enclosed by
   * the model's walls above the magnet axis is filled from its floor up,
   * following the walls, never through the top; the model is then lowered
   * so the fill's floor is the base (a hat's brim may hang below it)
   */
  fill?: number;
  /** centre on the footprint of the lowest `footprintDepth` mm instead of the whole bounding box */
  centre: 'bbox' | 'footprint';
  /**
   * a puck under the model to hold the magnet, for models too small or thin
   * to take the pocket themselves (a sword): a cylinder let 1 mm into the
   * underside at `at` (default: the point deepest inside the model's
   * footprint), the model lifted by its height. The puck becomes the base and
   * the magnet point, so the model slides to put `at` on the origin.
   * `attach: 'behind'` puts the puck beside the model instead, let into its
   * back (+y) at the bottom, both standing on the base: the model stands just
   * in front of the puck (`at` then only sets the puck's x).
   */
  puck?: { diameter: number; height: number; at?: [number, number]; attach?: 'under' | 'behind' };
  /**
   * cut part of the model away before anything else is added: a plane across
   * one of its axes as turned to meet the goose (z: across its height), `at`
   * mm from its low end along that axis (through the middle of the other
   * two), leaned by `tilt` degrees (about the next axis, then the one after),
   * keeping the part on the `keep` side ('high': above it, or toward +x, +y)
   */
  crop?: Crop;
}

export interface Crop { axis: 'x' | 'y' | 'z'; at: number; tilt: [number, number]; keep: 'high' | 'low' }

/** The crop's plane in the model's frame as turned and scaled: a point on it and its normal toward the kept side. */
export function cropPlane(crop: Crop, bb: { min: ArrayLike<number>; max: ArrayLike<number> }): { point: [number, number, number]; normal: [number, number, number] } {
  const i = 'xyz'.indexOf(crop.axis), j = (i + 1) % 3, k = (i + 2) % 3;
  const point: [number, number, number] = [0, 1, 2].map((d) => (bb.min[d] + bb.max[d]) / 2) as [number, number, number];
  point[i] = bb.min[i] + crop.at;
  // the axis leaned by the first tilt toward the next axis, then by the second toward the one after
  const a = (crop.tilt[0] * Math.PI) / 180, b = (crop.tilt[1] * Math.PI) / 180;
  const n: [number, number, number] = [0, 0, 0];
  n[i] = Math.cos(a) * Math.cos(b);
  n[j] = Math.sin(a) * Math.cos(b);
  n[k] = Math.sin(b);
  const s = crop.keep === 'high' ? 1 : -1;
  return { point, normal: [n[0] * s, n[1] * s, n[2] * s] };
}

export const DEFAULT_PREPARE: PrepareOptions = { down: '-z', scale: 1, centre: 'bbox' };

/** Rotation (degrees about x, y, z, applied in that order by Manifold) that brings `side` to -Z. */
export const SIDE_ROTATION: Record<Side, [number, number, number]> = {
  '-z': [0, 0, 0],
  '+z': [180, 0, 0],
  '-x': [0, -90, 0],
  '+x': [0, 90, 0],
  '-y': [90, 0, 0],
  '+y': [-90, 0, 0],
};

export interface Prepared {
  solid: ManifoldT;
  scale: number;
  /** size after preparation, mm: x, y, z */
  size: [number, number, number];
  /** what the fill did: how far above the model's lowest point its floor is, its depth and volume; absent when none was asked for or none fitted */
  fill?: { floor: number; depth: number; volume: number };
  /** where the puck went, in the model's frame before it slid onto the puck */
  puck?: { at: [number, number] };
  /** the model on its own, without the plug or puck (the same as `solid` when there is neither) */
  body: ManifoldT;
  /** the plug and the puck that hold the magnet, on their own, in the same frame; absent when there is neither */
  mount?: ManifoldT;
  /** the crop's plane in the prepared frame (a point on it, its normal toward the kept side), and how far the model reached along the crop's axis before the cut */
  crop?: { point: [number, number, number]; normal: [number, number, number]; length: number; size: number; removed: number };
  /**
   * The model as loaded → the prepared model (column-major 4x4: the turn, the
   * scale and the moves). A point on the model maps the same way whatever was
   * added (fill, plug, puck), so paint can follow the model through a change
   * of these settings.
   */
  transform: number[];
  warnings: string[];
}

/** Column-major 4x4 for Manifold's rotate([x, y, z]): about global x, then y, then z (degrees). */
export function rotationMatrix([x, y, z]: [number, number, number]): number[] {
  const r = (d: number) => (d * Math.PI) / 180;
  const c = (d: number) => { const v = Math.cos(r(d)); return Math.abs(v) < 1e-12 ? 0 : v; };
  const s = (d: number) => { const v = Math.sin(r(d)); return Math.abs(v) < 1e-12 ? 0 : v; };
  const rx = [1, 0, 0, 0, 0, c(x), s(x), 0, 0, -s(x), c(x), 0, 0, 0, 0, 1];
  const ry = [c(y), 0, -s(y), 0, 0, 1, 0, 0, s(y), 0, c(y), 0, 0, 0, 0, 1];
  const rz = [c(z), s(z), 0, 0, -s(z), c(z), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return mul4(rz, mul4(ry, rx));
}
const translation = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
function mul4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
/** Applies a column-major 4x4 to a point. */
export function applyMatrix(m: number[], p: ArrayLike<number>): [number, number, number] {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}
/** The inverse of a turn, a uniform scale and a move (what prepare and a placement make). */
export function invertSimilarity(m: number[]): number[] {
  const s2 = m[0] * m[0] + m[1] * m[1] + m[2] * m[2]; // the scale squared
  // the 3x3 part's inverse is its transpose over the scale squared
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1].map((v, i) => (i % 4 === 3 ? v : v / s2));
  r[15] = 1;
  const t = applyMatrix(r, [m[12], m[13], m[14]]);
  r[12] = -t[0]; r[13] = -t[1]; r[14] = -t[2];
  return r;
}

async function prepareAccessoryWork(raw: ManifoldT, opts: PrepareOptions): Promise<Prepared> {
  const { Manifold } = await manifold();
  let m = raw.rotate(SIDE_ROTATION[opts.down]);
  let transform = rotationMatrix(SIDE_ROTATION[opts.down]);
  const move = (x: number, y: number, z: number) => { transform = mul4(translation(x, y, z), transform); };
  let bb = m.boundingBox();
  let scale = opts.scale;
  if (opts.width) {
    const footprint = Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]);
    scale = footprint > 0 ? opts.width / footprint : 1;
  }
  if (scale !== 1) { m = m.scale(scale); bb = m.boundingBox(); transform = transform.map((v, i) => (i % 4 === 3 ? v : v * scale)); }
  // the crop, in the model's frame as turned and scaled; its plane follows the moves below
  let cropAt: { point: [number, number, number]; normal: [number, number, number]; length: number; size: number; removed: number; before: number[] } | undefined;
  const warnings: string[] = [];
  if (opts.crop) {
    const plane = cropPlane(opts.crop, bb);
    const i = 'xyz'.indexOf(opts.crop.axis);
    const before = m.volume();
    // a thousandth of a millimetre into the part kept: a cut right along a face of the model would leave a skin of
    // that face behind on the cut
    const kept = m.trimByPlane(plane.normal, plane.normal[0] * plane.point[0] + plane.normal[1] * plane.point[1] + plane.normal[2] * plane.point[2] + 1e-3);
    const size = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
    const length = bb.max[i] - bb.min[i];
    if (kept.isEmpty()) warnings.push('the crop keeps nothing of the model, so it was not cut; move the cut line or keep the other side');
    else { m = kept; bb = m.boundingBox(); }
    cropAt = { ...plane, length, size, removed: kept.isEmpty() ? 0 : before - kept.volume(), before: transform.slice() };
  }
  let cx = (bb.min[0] + bb.max[0]) / 2, cy = (bb.min[1] + bb.max[1]) / 2;
  if (opts.centre === 'footprint') {
    // centre of the bounding box of the lowest 2 mm, where the model meets the goose
    const slab = m.intersect(Manifold.cube([bb.max[0] - bb.min[0] + 2, bb.max[1] - bb.min[1] + 2, 2], false).translate(bb.min[0] - 1, bb.min[1] - 1, bb.min[2]));
    const sb = slab.boundingBox();
    if (sb.max[0] > sb.min[0]) { cx = (sb.min[0] + sb.max[0]) / 2; cy = (sb.min[1] + sb.max[1]) / 2; }
  }
  m = m.translate(-cx, -cy, -bb.min[2]);
  move(-cx, -cy, -bb.min[2]);
  let fill: Prepared['fill'];
  if (opts.fill && opts.fill > 0) {
    const f = await fillCavity(m, opts.fill);
    if (f) {
      m = f.solid;
      move(0, 0, -f.floor); // the base was at 0, so the floor's height is where it was
      fill = { floor: f.floor, depth: f.depth, volume: f.volume };
      if (f.depth < opts.fill - 0.01) warnings.push(`the cavity is only ${f.depth.toFixed(1)} mm tall above its floor, so the fill stops there`);
    } else {
      warnings.push('no hollow found above the magnet axis to fill');
    }
  }
  // the plug and the puck are kept apart from the model as well as joined to it, so the app can leave them on the
  // magnet while the model moves
  let body = m;
  let mount: ManifoldT | undefined;
  if (opts.plug && opts.plug.diameter > 0 && opts.plug.height > 0) {
    mount = Manifold.cylinder(opts.plug.height, opts.plug.diameter / 2, opts.plug.diameter / 2, 96, false);
    m = m.add(mount);
  }
  let puck: Prepared['puck'];
  if (opts.puck && opts.puck.diameter > 0 && opts.puck.height > 0) {
    const r = opts.puck.diameter / 2;
    bb = m.boundingBox();
    if (opts.puck.attach === 'behind') {
      // beside the model's back at the bottom: x from `at` (default the middle), y so the puck's front is let in by
      // up to 1.5 mm, measured on the model's lowest slab, where they meet
      // the model's back where the puck meets it: its lowest slab, in a strip as wide as half the puck
      const x = opts.puck.at?.[0] ?? (bb.min[0] + bb.max[0]) / 2;
      const strip = m.intersect(Manifold.cube([r, bb.max[1] - bb.min[1] + 2, Math.min(opts.puck.height, bb.max[2] - bb.min[2])], false).translate(x - r / 2, bb.min[1] - 1, bb.min[2]));
      const sb = strip.isEmpty() ? bb : strip.boundingBox();
      if (strip.isEmpty()) warnings.push('nothing of the model is over the puck there; move it along the model');
      const overlap = Math.min(1.5, (sb.max[1] - sb.min[1]) / 2);
      const at: [number, number] = [x, sb.max[1] + r - overlap];
      const cyl = Manifold.cylinder(opts.puck.height, r, r, 64, false).translate(at[0], at[1], bb.min[2]);
      const shift: [number, number, number] = [-at[0], -at[1], -bb.min[2]];
      m = m.add(cyl).translate(...shift);
      body = body.translate(...shift);
      mount = (mount ? mount.add(cyl) : cyl).translate(...shift);
      move(...shift);
      puck = { at };
    } else {
      const at = opts.puck.at ?? footprintPole(m);
      const sink = Math.min(1, Math.max(0.2, (bb.max[2] - bb.min[2]) / 2));
      const cyl = Manifold.cylinder(opts.puck.height + sink, r, r, 64, false).translate(at[0], at[1], -opts.puck.height);
      const shift: [number, number, number] = [-at[0], -at[1], opts.puck.height];
      m = m.add(cyl).translate(...shift);
      body = body.translate(...shift);
      mount = (mount ? mount.add(cyl) : cyl).translate(...shift);
      move(...shift);
      puck = { at };
    }
  }
  bb = m.boundingBox();
  let crop: Prepared['crop'];
  if (cropAt) {
    // the plane went through the same moves as the model since the cut: the turned and scaled frame → the prepared one
    const { before, ...plane } = cropAt;
    const there = mul4(transform, invertSimilarity(before));
    crop = { ...plane, point: applyMatrix(there, plane.point) };
  }
  return { solid: m, body, mount, scale, size: [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]], fill, puck, crop, transform, warnings };
}

/** The point deepest inside the model's footprint (its outline seen from above), by a grid search; the footprint's centre when it has no area. */
export function footprintPole(m: ManifoldT): [number, number] {
  const polys = m.project().toPolygons() as [number, number][][];
  if (!polys.length) { const bb = m.boundingBox(); return [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2]; }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polys) for (const [x, y] of p) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const inside = (x: number, y: number) => {
    let c = 0;
    for (const p of polys) for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i], [xj, yj] = p[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c++;
    }
    return c % 2 === 1;
  };
  const dist = (x: number, y: number) => {
    let d = Infinity;
    for (const p of polys) for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [ax, ay] = p[j], [bx, by] = p[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      d = Math.min(d, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
    }
    return d;
  };
  const steps = 40, sx = (maxX - minX) / steps, sy = (maxY - minY) / steps;
  let best: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2], bestD = -1;
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
    const x = minX + i * sx, y = minY + j * sy;
    if (!inside(x, y)) continue;
    const d = dist(x, y);
    if (d > bestD) { bestD = d; best = [x, y]; }
  }
  for (let pass = 0; pass < 3; pass++) {
    const h = Math.max(sx, sy) / 2 ** (pass + 1);
    for (const [ox, oy] of [[-h, 0], [h, 0], [0, -h], [0, h], [-h, -h], [h, h], [-h, h], [h, -h]]) {
      const x = best[0] + ox, y = best[1] + oy;
      if (!inside(x, y)) continue;
      const d = dist(x, y);
      if (d > bestD) { bestD = d; best = [x, y]; }
    }
  }
  return best;
}

/**
 * Whether a prepared model can hold a magnet of this size on its own: is there
 * solid material round the origin, `diameter` plus 3 mm wide and `thickness`
 * plus 1.5 mm tall, for the pocket and its walls? Under 90% full means no.
 */
async function holdsMagnetWork(m: ManifoldT, diameter: number, thickness: number): Promise<boolean> {
  const { Manifold } = await manifold();
  const r = diameter / 2 + 1.5, h = thickness + 1.5;
  const probe = Manifold.cylinder(h, r, r, 48, false);
  return m.intersect(probe).volume() >= probe.volume() * 0.9;
}

/**
 * Fills the cavity that the model's walls enclose around the magnet axis
 * (x = y = 0), from the cavity's floor up to `depth` mm, following the walls
 * and stopping under the top. The model is sliced upward from its base; at
 * each height the innermost loop around the axis says whether the axis is in
 * an enclosed void (a hole), in material, or in open air. The floor is the
 * lowest height whose void is still there, about as wide, part way up (the
 * depth, or half way to the ceiling): the space under a brim whose rim dips
 * below the crown opening fails that test, since higher up only the crown's
 * much smaller hole is left. The ceiling is the first material on the axis
 * above the base. The fill is the hole, extruded over the depth, cut back to
 * the walls. Returns the model lowered so the floor is at z = 0 with the fill
 * added, or null when there is no cavity.
 */
async function fillCavityWork(m: ManifoldT, depth: number): Promise<{ solid: ManifoldT; floor: number; depth: number; volume: number } | null> {
  const { Manifold, CrossSection } = await manifold();
  const bb = m.boundingBox();
  const height = bb.max[2] - bb.min[2];
  const dz = Math.min(1, Math.max(0.2, height / 80));
  /** the innermost loop around the axis at height z, when it is a hole (void at the axis), with its area */
  const holeAt = (z: number): { poly: [number, number][]; area: number } | null => {
    const polys = m.slice(z).toPolygons() as [number, number][][];
    let best: [number, number][] | null = null, bestArea = Infinity;
    for (const poly of polys) {
      if (!containsOrigin(poly)) continue;
      const a = Math.abs(signedArea(poly));
      if (a < bestArea) { bestArea = a; best = poly; }
    }
    // Manifold winds outer contours counter-clockwise and holes clockwise
    return best && signedArea(best) < 0 ? { poly: best, area: bestArea } : null;
  };
  // the ceiling: the first material on the axis above the base
  const pillar = Manifold.cylinder(height + 2, 0.3, 0.3, 8, false).translate(0, 0, bb.min[2] - 1);
  const onAxis = m.intersect(pillar).decompose().map((b) => b.boundingBox().min[2]).filter((z) => z > bb.min[2] + 1e-6);
  const ceiling = onAxis.length ? Math.min(...onAxis) : bb.max[2];
  let floor = -Infinity;
  for (let z = bb.min[2] + dz / 2; z < ceiling - dz; z += dz) {
    const here = holeAt(z);
    if (!here) continue;
    const up = holeAt(Math.min(z + depth, z + (ceiling - z) / 2));
    if (up && up.area >= 0.5 * here.area) { floor = Math.max(bb.min[2], z - dz / 2); break; }
  }
  if (floor === -Infinity) return null;
  const top = Math.min(floor + depth, ceiling);
  if (top - floor < dz) return null;
  // the fill: the hole extruded over the depth, cut back to the walls; the hole at a few heights covers walls that lean
  // either way, and prisms alike in area are left out so no two near-coincident walls meet in the union
  const holes: { area: number; poly: [number, number][] }[] = [];
  for (let z = floor + dz / 2; z < top; z += dz) { const h = holeAt(z); if (h) holes.push(h); }
  holes.sort((a, b) => b.area - a.area);
  const prisms: ManifoldT[] = [];
  const areas: number[] = [];
  for (const h of holes) {
    if (areas.some((a) => Math.abs(a - h.area) < 0.05 * a)) continue;
    areas.push(h.area);
    prisms.push(new CrossSection([h.poly], 'EvenOdd').extrude(top - floor).translate(0, 0, floor));
    if (prisms.length === 4) break;
  }
  if (!prisms.length) return null;
  // what is left after the walls are cut away: keep the bodies the axis runs through, not bits that poked outside a thin wall
  const probe = Manifold.cylinder(top - floor, 0.3, 0.3, 8, false).translate(0, 0, floor);
  const bodies = Manifold.union(prisms).subtract(m).decompose().filter((b) => b.volume() > 0.01 && b.intersect(probe).volume() > 0);
  if (!bodies.length) return null;
  const fill = bodies.length === 1 ? bodies[0] : Manifold.union(bodies);
  const volume = fill.volume();
  if (volume < 1) return null;
  // the fill's faces are copies of the walls they were cut against, and that union leaves zero-volume slivers; a sealed
  // pocket above the fill comes out as a body of negative volume and is kept, since it is a real void in the print
  let joined = m.add(fill);
  const pieces = joined.decompose();
  const real = pieces.filter((b) => Math.abs(b.volume()) > 1e-6);
  if (real.length < pieces.length) joined = await rejoin(real);
  return { solid: joined.translate(0, 0, -floor), floor: floor - bb.min[2], depth: top - floor, volume };
}

function signedArea(poly: number[][]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

function containsOrigin(poly: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > 0 !== yj > 0 && 0 < ((xj - xi) * (0 - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// each of these runs in a scope of its own, so the engine's memory for what it made on the way is given back (see scoped in fit.ts)
export function prepareAccessory(...a: Parameters<typeof prepareAccessoryWork>): ReturnType<typeof prepareAccessoryWork> { return scoped(() => prepareAccessoryWork(...a)) as ReturnType<typeof prepareAccessoryWork>; }
export function holdsMagnet(...a: Parameters<typeof holdsMagnetWork>): ReturnType<typeof holdsMagnetWork> { return scoped(() => holdsMagnetWork(...a)) as ReturnType<typeof holdsMagnetWork>; }
export function fillCavity(...a: Parameters<typeof fillCavityWork>): ReturnType<typeof fillCavityWork> { return scoped(() => fillCavityWork(...a)) as ReturnType<typeof fillCavityWork>; }
