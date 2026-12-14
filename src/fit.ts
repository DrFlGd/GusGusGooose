// The fitting pipeline: place an accessory at a goose magnet point, carve the
// goose (plus clearance) out of it, cut the magnet pocket, sanity-check.

import Module from 'manifold-3d';
import type { Manifold as ManifoldT, ManifoldToplevel, Mesh as MeshT } from 'manifold-3d';
import type { IndexedMesh } from './stl.ts';
import type { MagnetVoid } from './voids.ts';

export type V3 = [number, number, number];

export interface FitProfile {
  /** gap between goose surface and the carved accessory face, mm */
  clearance: number;
  /** pocket radius = void radius + this, mm */
  pocketRadialClearance: number;
  /** pocket depth = magnet thickness + this, mm */
  pocketAxialClearance: number;
  /** magnet thickness; the pocket is this deep plus axial clearance. Defaults to the void depth. */
  magnetThickness?: number;
  points: Record<string, MagnetVoid & { polarityOut?: 'N' | 'S' }>;
  /** other openings in the goose (magnet insertion slots) the fit treats as solid */
  slots?: MagnetVoid[];
  /** the character's forward direction, when the points cannot tell it (the goose's is from its head to its beak) */
  forward?: [number, number, number];
}

export const DEFAULT_PROFILE: Omit<FitProfile, 'points'> = {
  clearance: 0.2,
  pocketRadialClearance: 0.0, // the goose void already fits the magnet; mirror it
  pocketAxialClearance: 0.1,
};

export interface Placement {
  /** which entry of profile.points */
  point: string;
  /** how far the accessory's base plane sinks below the void mouth, mm */
  sink: number;
  /** rotation of the accessory about the magnet axis, degrees */
  spin: number;
  /** tilt of the accessory about its own x then y axes, degrees, pivoting on the magnet point (before the spin) */
  tilt?: [number, number];
  /** slide of the accessory base in its own XY, mm */
  offset: [number, number];
  /**
   * stand the accessory along this direction instead of the magnet axis (the
   * tilt of the surface around the magnet, from `surfaceUp`): the magnet frame
   * turned by the smallest rotation onto it, so the spin still faces the same
   * way; the pocket stays square to the magnet
   */
  up?: V3;
  /** per-accessory pocket overrides; anything unset mirrors the goose void and the profile */
  pocket?: PocketSpec;
  /**
   * Free placement: the accessory's own frame → the world (column-major 4x4,
   * see freeMatrix), used for the model instead of the stand frame, tilt and
   * slide. The mount (the plug or puck that holds the magnet) stays square on
   * the magnet point in the stand frame, sunk and spun but never tilted or slid.
   */
  model?: number[];
}

/** The character's directions for free placement: its right, its forward (head to beak) and up. */
export interface Axes { right: V3; forward: V3; up: V3 }

/** The axes from a forward direction in the plane: up is +Z, right is forward × up. */
export function axesFrom(forward: V3): Axes {
  const f = normalize([forward[0], forward[1], 0]);
  return { right: cross(f, [0, 0, 1]), forward: f, up: [0, 0, 1] };
}

/** Where a free move and turn put the accessory: degrees and mm, along the character's axes. */
export interface FreeMove {
  /** right, forward, up, mm */
  move: V3;
  /** turn (about up, toward the left seen from above), tip forward (the top toward the beak), lean right (the top toward the right), degrees */
  turn: V3;
}

/**
 * The accessory's own frame → the world under a free move and turn: it starts
 * at `start` (where the magnet frame puts it), turns about its own centre
 * (`centre`, in its own frame) by the turn read in the character's axes (turn
 * about up, then tip about right, then lean about forward), and moves along
 * those axes. Column-major 4x4.
 */
export function freeMatrix(start: number[], centre: V3, axes: Axes, free: FreeMove): number[] {
  const c = applyPoint(start, centre);
  const { right: r, forward: f, up: u } = axes;
  const G = [r[0], r[1], r[2], 0, f[0], f[1], f[2], 0, u[0], u[1], u[2], 0, 0, 0, 0, 1];
  const Gt = [r[0], f[0], u[0], 0, r[1], f[1], u[1], 0, r[2], f[2], u[2], 0, 0, 0, 0, 1];
  const rad = (d: number) => (d * Math.PI) / 180;
  const R = mul4(mul4(rotZ(rad(free.turn[0])), rotX(-rad(free.turn[1]))), rotY(rad(free.turn[2])));
  const m = free.move;
  const shift: V3 = [r[0] * m[0] + f[0] * m[1] + u[0] * m[2], r[1] * m[0] + f[1] * m[1] + u[1] * m[2], r[2] * m[0] + f[2] * m[1] + u[2] * m[2]];
  const to = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, c[0] + shift[0], c[1] + shift[1], c[2] + shift[2], 1];
  const from = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -c[0], -c[1], -c[2], 1];
  return mul4(mul4(mul4(mul4(to, G), R), Gt), mul4(from, start));
}
const rotX = (a: number) => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
const rotY = (a: number) => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
const rotZ = (a: number) => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function applyPoint(m: number[], p: V3): V3 {
  return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
}

export interface PocketSpec {
  /** magnet diameter, mm (default: the goose void's diameter) */
  diameter?: number;
  /** magnet thickness, mm (default: profile.magnetThickness, else the void's depth) */
  thickness?: number;
  /** extra radius, mm (default: profile.pocketRadialClearance) */
  radialClearance?: number;
  /** extra depth, mm (default: profile.pocketAxialClearance) */
  axialClearance?: number;
  /** skip the pocket entirely, for accessories that hold their magnet some other way */
  none?: boolean;
  /** crush ribs on the pocket wall: how many (0 = none). They let a loose pocket grip the magnet. */
  ribs?: number;
  /** how far each rib's tip reaches inside the magnet's nominal radius, mm (default 0.15); the rib squashes by that much */
  ribCrush?: number;
  /**
   * a domed roof on the pocket's far end, so it prints without supports with its mouth down: 'pointed' (a cone, the
   * default; true means the same), 'rounded' (a half ellipsoid) or false for a flat end. The roof is as tall as
   * `domeRise` asks, or as the part allows, keeping `DOME.skin` of plastic over it.
   */
  dome?: boolean | DomeStyle;
  /** how far the dome's peak stands above the magnet's top face, mm (default: the magnet's radius, 45-degree sides) */
  domeRise?: number;
  /** without a rise, how steep a pointed dome's sides are, degrees off the flat end (default `DOME.angle`) */
  domeAngle?: number;
}

/** The two shapes of dome on a pocket's end. */
export type DomeStyle = 'pointed' | 'rounded';
/** The dome a setting asks for, or null for a flat end (undefined and true are the pointed default). */
export const domeStyle = (d: boolean | DomeStyle | undefined): DomeStyle | null => d === false ? null : d === 'rounded' ? 'rounded' : 'pointed';

/**
 * The domed roofs on magnet pockets: by default sides 45 degrees off the pocket's end (the steepest overhang slicers
 * print without support), so the peak stands the pocket's radius past its end; and 0.8 mm of plastic kept over them.
 * Where the part is thinner the roof is cut flat lower down, which still leaves a much shorter bridge than the
 * magnet's whole width.
 */
export const DOME = { angle: 45, skin: 0.8 };

/**
 * How a roof is made: its shape, how tall (`rise`, mm past the pocket's end; without one, set by `angle`), and the
 * way up when it prints, seen from the pocket (default its own axis, as for a part printed mouth down).
 */
export interface RoofSpec { style?: DomeStyle; rise?: number; angle?: number; up?: V3 }

/** What became of a pocket's roof: its height (mm, 0 = none), whether it reaches its full height, and the width of the flat top left when it does not, mm. */
export interface PocketRoof { height: number; full: boolean; flat: number }

/** The roof a fraction `frac` of its full height gives (see `fitRoof`). */
export function roofOf(shape: RoofShape, spec: RoofSpec, frac: number): PocketRoof {
  const width = 'radius' in shape ? 2 * shape.radius : Math.max(shape.box[0], shape.box[1]);
  const across = spec.style === 'rounded' ? Math.sqrt(Math.max(0, 1 - frac * frac)) : 1 - frac;
  return { height: frac * roofHeight(shape, spec), full: frac >= 0.999, flat: frac >= 0.999 ? 0 : width * across };
}

export interface FitResult {
  mesh: IndexedMesh;
  /** the same result as a Manifold, with the accessory's material runs intact (see fromManifoldTagged) */
  solid: ManifoldT;
  volumeBefore: number;
  volumeAfter: number;
  bodies: number;
  warnings: string[];
  /** the pocket's roof: how tall it is (mm, 0 = flat), whether it comes to its point (false: cut flat lower down, the part being thin there) and how wide its flat top is then, mm */
  roof?: PocketRoof;
}

// one engine for everyone: callers that start together must share it, or their solids cannot be mixed
let wasm: Promise<ManifoldToplevel> | null = null;
export function manifold(): Promise<ManifoldToplevel> {
  if (!wasm) wasm = Module().then((m) => { m.setup(); trackHandles(m); return m; });
  return wasm;
}

// ---------- the engine's memory ----------
// A solid or a cross-section lives in the engine's own memory, which the browser does not see: it only gives a
// handle's memory back when it gets round to collecting the small JavaScript object that stands for it, and with
// large models (a million faces, a dozen copies per fit) that is far too late: the engine runs into its 4 GB limit
// first ("memory access out of bounds"). So each piece of work runs in a scope: every handle made while it runs is
// given back when it ends, except the ones its result holds.
type Handle = { delete(): void; isDeleted(): boolean };
const isHandle = (v: unknown): v is Handle => !!v && typeof v === 'object' && typeof (v as Handle).delete === 'function' && typeof (v as Handle).isDeleted === 'function';
let scope: Set<Handle> | null = null;

/** Notes what a call into the engine made, for the scope that is running; never what was handed in. */
function note<T>(made: T, self: unknown, args: ArrayLike<unknown>): T {
  if (!made || typeof made !== 'object') return made;
  if (Array.isArray(made)) { for (const m of made) note(m, self, args); return made; }
  if (!isHandle(made) || made === self) return made;
  if (!scope) { counts.loose++; return made; }
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === made || (Array.isArray(a) && a.includes(made))) return made;
  }
  if (!scope.has(made)) { scope.add(made); counts.made++; }
  return made;
}
const counts = { made: 0, freed: 0, loose: 0 };
/** How many handles scopes have noted and given back so far, and how many were made outside any scope (left to the collector); for tests and for finding leaks. */
export const handleCounts = () => ({ ...counts });

/** Wraps the engine's classes once, so every solid and cross-section they hand out is noted. */
function trackHandles(m: ManifoldToplevel) {
  const mod = m as unknown as Record<string, unknown>;
  const leave = new Set(['constructor', 'delete', 'deleteLater', 'isDeleted', 'isAliasOf', 'clone', 'prototype']);
  for (const name of ['Manifold', 'CrossSection']) {
    const C = mod[name] as (new (...a: unknown[]) => unknown) & Record<string, unknown>;
    if (typeof C !== 'function') continue;
    // the methods of a solid are on the prototype the engine gives its instances, not on the class the module shows
    const sample = (name === 'Manifold' ? (C.cube as (s: number[]) => Handle)([1, 1, 1]) : (C.square as (s: number[]) => Handle)([1, 1]));
    const instances = Object.getPrototypeOf(sample) as Record<string, unknown>;
    sample.delete();
    for (const owner of [C as unknown as Record<string, unknown>, instances]) {
      for (const key of Object.getOwnPropertyNames(owner)) {
        if (leave.has(key)) continue;
        const d = Object.getOwnPropertyDescriptor(owner, key);
        if (!d || typeof d.value !== 'function' || !d.writable) continue;
        const f = d.value as (...a: unknown[]) => unknown;
        owner[key] = function (this: unknown, ...a: unknown[]) { return note(f.apply(this, a), this, a); };
      }
    }
    mod[name] = new Proxy(C, { construct: (target, a, newTarget) => note(Reflect.construct(target, a, newTarget) as object, null, a) });
  }
}

/** Every engine handle a result holds, looking through its arrays and plain parts. */
export function handlesIn(v: unknown, found = new Set<Handle>(), depth = 0): Set<Handle> {
  if (!v || typeof v !== 'object' || depth > 5 || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return found;
  if (isHandle(v)) { found.add(v); return found; }
  if (Array.isArray(v)) { for (const x of v) handlesIn(x, found, depth + 1); return found; }
  if (v instanceof Map) { for (const x of v.values()) handlesIn(x, found, depth + 1); return found; }
  for (const x of Object.values(v as Record<string, unknown>)) handlesIn(x, found, depth + 1);
  return found;
}

let openScopes = 0, tangled = false;
function beginScope(): [Set<Handle>, Set<Handle> | null] {
  const outer = scope, mine = new Set<Handle>();
  scope = mine;
  openScopes++;
  return [mine, outer];
}
function endScope(mine: Set<Handle>, outer: Set<Handle> | null, result: unknown) {
  openScopes--;
  // scopes close in the order they opened, innermost first. If one does not, two pieces of work ran into each other
  // and it is no longer known who made what: nothing is freed by hand until all of them are done (the collector does it)
  if (scope !== mine) tangled = true;
  if (tangled) { if (openScopes === 0) { scope = null; tangled = false; } return; }
  scope = outer;
  // what the result holds lives on: it is the caller's now (the scope round this one, when there is one)
  for (const h of handlesIn(result)) if (mine.delete(h)) outer?.add(h);
  // (the engine's own wrappers delete some of what they make on the way: those count as freed too)
  for (const h of mine) { try { if (!h.isDeleted()) h.delete(); } catch { /* already gone */ } counts.freed++; }
}

/**
 * Runs a piece of engine work and gives back the memory of everything it made
 * on the way, keeping only the solids its result holds. The work must not wait
 * on anything but the engine (no timers, no files): other work that ran in
 * such a wait would have its solids taken for this one's.
 *
 * Called from inside a running scope it is part of that scope (its result is
 * the outer work's to keep or drop). Called from outside it takes its turn:
 * two pieces of work started together run one after the other, so neither can
 * free what the other made.
 */
export function scoped<T>(work: () => Promise<T> | T): Promise<T> {
  if (scope) return runScope(work);
  const run = turn.then(() => runScope(work));
  turn = run.then(() => undefined, () => undefined);
  return run;
}
let turn: Promise<void> = Promise.resolve();
async function runScope<T>(work: () => Promise<T> | T): Promise<T> {
  await manifold();
  const [mine, outer] = beginScope();
  let result: T;
  try { result = await work(); } catch (err) { endScope(mine, outer, null); throw err; }
  endScope(mine, outer, result);
  return result;
}
/** The same for work that does not wait at all. */
export function scopedNow<T>(work: () => T): T {
  const [mine, outer] = beginScope();
  let result: T;
  try { result = work(); } catch (err) { endScope(mine, outer, null); throw err; }
  endScope(mine, outer, result);
  return result;
}
/** Whether a solid's memory has been given back (it must not be used again). */
export const isFreed = (h: unknown): boolean => isHandle(h) && h.isDeleted();
/** Gives a solid's memory back now; for one that has been replaced and is used nowhere else. Safe to call twice. */
export function release(...handles: unknown[]) {
  for (const h of handles) { try { if (isHandle(h) && !h.isDeleted()) { h.delete(); counts.freed++; } } catch { /* already gone */ } }
}

export async function toManifold(mesh: IndexedMesh): Promise<ManifoldT> {
  const { Manifold, Mesh } = await manifold();
  const m = new Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.triangles });
  m.merge();
  const man = new Manifold(m);
  const status = man.status();
  if (status !== 'NoError') throw new Error(`mesh is not manifold: ${status}`);
  return man;
}

/**
 * Like toManifold, but tags each triangle's material as a run so booleans
 * carry it through: run originalIDs are `firstID + material`, with firstID
 * from `Manifold.reserveIDs(materialCount)`. Triangles are sorted by material.
 */
export async function toManifoldTagged(mesh: IndexedMesh, faceMaterial: Uint8Array, firstID: number): Promise<ManifoldT> {
  const { Manifold, Mesh } = await manifold();
  const n = faceMaterial.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => faceMaterial[a] - faceMaterial[b] || a - b);
  const triVerts = new Uint32Array(n * 3);
  const runIndex: number[] = [], runOriginalID: number[] = [];
  let last = -1;
  order.forEach((t, i) => {
    triVerts[i * 3] = mesh.triangles[t * 3]; triVerts[i * 3 + 1] = mesh.triangles[t * 3 + 1]; triVerts[i * 3 + 2] = mesh.triangles[t * 3 + 2];
    if (faceMaterial[t] !== last) { last = faceMaterial[t]; runIndex.push(i * 3); runOriginalID.push(firstID + last); }
  });
  const m = new Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts, runIndex: Uint32Array.from(runIndex), runOriginalID: Uint32Array.from(runOriginalID) });
  m.merge();
  const man = new Manifold(m);
  const status = man.status();
  if (status !== 'NoError') throw new Error(`mesh is not manifold: ${status}`);
  return man;
}

/**
 * Reads a manifold back with one material index per triangle, from the run
 * originalIDs set by toManifoldTagged. Faces from other sources (cutters,
 * other inputs) get `fallback`.
 */
export function fromManifoldTagged(man: ManifoldT, firstID: number, materialCount: number, fallback = 0): { mesh: IndexedMesh; faceMaterial: Uint8Array } {
  const m: MeshT = man.getMesh();
  const mesh = fromManifold(man);
  const faceMaterial = new Uint8Array(m.numTri).fill(fallback);
  for (let r = 0; r < m.runOriginalID.length; r++) {
    const mat = m.runOriginalID[r] - firstID;
    if (mat < 0 || mat >= materialCount) continue;
    const end = r + 1 < m.runIndex.length ? m.runIndex[r + 1] : m.triVerts.length;
    for (let t = m.runIndex[r] / 3; t < end / 3; t++) faceMaterial[t] = mat;
  }
  return { mesh, faceMaterial };
}

/**
 * Puts decomposed bodies back into one solid. Bodies of negative volume are
 * sealed pockets (Manifold hands them out inside out); a plain union would
 * swallow them, so they are turned right side out and subtracted instead.
 */
export async function rejoin(bodies: ManifoldT[]): Promise<ManifoldT> {
  const { Manifold } = await manifold();
  const solids = bodies.filter((b) => b.volume() > 0);
  const voids = bodies.filter((b) => b.volume() < 0);
  let out = solids.length === 1 ? solids[0] : Manifold.union(solids);
  if (voids.length) {
    const flipped: ManifoldT[] = [];
    for (const v of voids) {
      const m = fromManifold(v);
      const tri = Uint32Array.from(m.triangles);
      for (let i = 0; i < tri.length; i += 3) { const t = tri[i + 1]; tri[i + 1] = tri[i + 2]; tri[i + 2] = t; }
      flipped.push(await toManifold({ positions: m.positions, triangles: tri }));
    }
    out = out.subtract(flipped.length === 1 ? flipped[0] : Manifold.union(flipped));
  }
  return out;
}

export function fromManifold(man: ManifoldT): IndexedMesh {
  const m: MeshT = man.getMesh();
  const positions = new Float32Array(m.numVert * 3);
  for (let v = 0; v < m.numVert; v++) {
    positions[v * 3] = m.vertProperties[v * m.numProp];
    positions[v * 3 + 1] = m.vertProperties[v * m.numProp + 1];
    positions[v * 3 + 2] = m.vertProperties[v * m.numProp + 2];
  }
  return { positions, triangles: Uint32Array.from(m.triVerts) };
}

/** Column-major 4x4 that maps local +Z onto `axis` with the origin at `origin`. */
export function frameAt(origin: V3, axis: V3, spinDeg = 0): number[] {
  const a = normalize(axis);
  const helper: V3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let u = normalize(cross(helper, a));
  let v = cross(a, u);
  const s = Math.sin((spinDeg * Math.PI) / 180), c = Math.cos((spinDeg * Math.PI) / 180);
  const u2: V3 = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s];
  const v2: V3 = [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s];
  u = u2; v = v2;
  return [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, a[0], a[1], a[2], 0, origin[0], origin[1], origin[2], 1];
}

/**
 * The frame an accessory stands in at a magnet point (column-major 4x4): its
 * base on the void mouth, sunk `sink` mm along the way it stands, spun about
 * the magnet axis; with `up`, turned by the smallest rotation that stands it
 * along `up` instead. The tilt and slide come on top (see placementMatrix).
 */
export function standFrame(pt: { center: V3; axis: V3 }, sink: number, spin: number, up?: V3): number[] {
  const along = up ? normalize(up) : normalize(pt.axis);
  const f = frameAt(add(pt.center, scale(along, -sink)), pt.axis, spin);
  if (!up) return f;
  const a = normalize(pt.axis);
  const k = cross(a, along), s = Math.hypot(k[0], k[1], k[2]), c = dot(a, along);
  if (s < 1e-9) return f;
  const n = scale(k, 1 / s);
  // Rodrigues: v cos θ + (n × v) sin θ + n (n · v)(1 − cos θ)
  const turn = (v: V3): V3 => { const nv = cross(n, v), d = dot(n, v) * (1 - c); return [v[0] * c + nv[0] * s + n[0] * d, v[1] * c + nv[1] * s + n[1] * d, v[2] * c + nv[2] * s + n[2] * d]; };
  const u = turn([f[0], f[1], f[2]]), v = turn([f[4], f[5], f[6]]), w = turn([f[8], f[9], f[10]]);
  return [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, w[0], w[1], w[2], 0, f[12], f[13], f[14], 1];
}

/** The whole placement as one column-major 4x4, accessory's own frame → world: standFrame · tilt (x, then y) · slide. */
export function placementMatrix(pt: { center: V3; axis: V3 }, pl: Omit<Placement, 'point'>): number[] {
  const m = standFrame(pt, pl.sink, pl.spin, pl.up);
  const [tx, ty] = (pl.tilt ?? [0, 0]).map((d) => (d * Math.PI) / 180);
  const rx = [1, 0, 0, 0, 0, Math.cos(tx), Math.sin(tx), 0, 0, -Math.sin(tx), Math.cos(tx), 0, 0, 0, 0, 1];
  const ry = [Math.cos(ty), 0, -Math.sin(ty), 0, 0, 1, 0, 0, Math.sin(ty), 0, Math.cos(ty), 0, 0, 0, 0, 1];
  const slide = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, pl.offset[0], pl.offset[1], 0, 1];
  return mul4(mul4(mul4(m, ry), rx), slide);
}

function mul4(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

/**
 * Which way the surface around a magnet point faces: rays come in along the
 * magnet axis on two rings just outside the void's mouth (`ring` and twice
 * `ring` mm past its rim), a plane is fitted through where they land, and
 * its normal is returned, on the axis's side. Null when too few rays land.
 * The rings stay close so they read the local tilt, not the curve of the
 * head round them (on the goose's head, rings past about 8 mm from the
 * centre start to land on its sides and swing the answer). For standing an
 * accessory along the head's own tilt rather than straight along the magnet.
 */
export function surfaceUp(mesh: IndexedMesh, pt: { center: V3; axis: V3; diameter: number }, ring = 1.2): { up: V3; tiltDeg: number } | null {
  const a = normalize(pt.axis);
  const helper: V3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = normalize(cross(helper, a)), v = cross(a, u);
  const P = mesh.positions, T = mesh.triangles;
  const rings = [pt.diameter / 2 + ring, pt.diameter / 2 + 2 * ring];
  const height = 40;
  // only triangles whose box, in the magnet's frame, reaches the rays
  const reach = rings[1] + 0.5;
  const near: number[] = [];
  for (let t = 0; t < T.length / 3; t++) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) {
      const i = T[t * 3 + k] * 3;
      const d: V3 = [P[i] - pt.center[0], P[i + 1] - pt.center[1], P[i + 2] - pt.center[2]];
      const q = [dot(d, u), dot(d, v), dot(d, a)];
      for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], q[j]); hi[j] = Math.max(hi[j], q[j]); }
    }
    if (lo[0] < reach && hi[0] > -reach && lo[1] < reach && hi[1] > -reach && lo[2] < height && hi[2] > -height) near.push(t);
  }
  const hits: [number, number, number][] = []; // (x, y, height) in the magnet's own frame
  for (const r of rings) for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * Math.PI * 2;
    const x = Math.cos(ang) * r, y = Math.sin(ang) * r;
    const o: V3 = [pt.center[0] + u[0] * x + v[0] * y + a[0] * height, pt.center[1] + u[1] * x + v[1] * y + a[1] * height, pt.center[2] + u[2] * x + v[2] * y + a[2] * height];
    let best = Infinity;
    for (const t of near) {
      const hit = rayTriangle(o, scale(a, -1), P, T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
      if (hit !== null && hit < best) best = hit;
    }
    if (best < Infinity) hits.push([x, y, height - best]);
  }
  if (hits.length < 12) return null;
  // least squares h = p x + q y + c
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sh = 0, sxh = 0, syh = 0;
  for (const [x, y, h] of hits) { sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sh += h; sxh += x * h; syh += y * h; }
  const n = hits.length;
  // solve [[sxx sxy sx][sxy syy sy][sx sy n]] [p q c] = [sxh syh sh]
  const M = [[sxx, sxy, sx, sxh], [sxy, syy, sy, syh], [sx, sy, n, sh]];
  for (let i = 0; i < 3; i++) {
    let piv = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    [M[i], M[piv]] = [M[piv], M[i]];
    if (Math.abs(M[i][i]) < 1e-12) return null;
    for (let r = 0; r < 3; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c < 4; c++) M[r][c] -= f * M[i][c]; }
  }
  const p = M[0][3] / M[0][0], q = M[1][3] / M[1][1];
  const up = normalize([a[0] - p * u[0] - q * v[0], a[1] - p * u[1] - q * v[1], a[2] - p * u[2] - q * v[2]]);
  return { up, tiltDeg: (Math.acos(Math.min(1, dot(up, a))) * 180) / Math.PI };
}

/** Distance along a ray (unit `dir`) to a triangle, or null (Möller–Trumbore, both sides). */
export function rayTriangle(o: V3, dir: V3, P: Float32Array, i0: number, i1: number, i2: number): number | null {
  const ax = P[i0 * 3], ay = P[i0 * 3 + 1], az = P[i0 * 3 + 2];
  const e1: V3 = [P[i1 * 3] - ax, P[i1 * 3 + 1] - ay, P[i1 * 3 + 2] - az], e2: V3 = [P[i2 * 3] - ax, P[i2 * 3 + 1] - ay, P[i2 * 3 + 2] - az];
  const pv = cross(dir, e2), det = dot(e1, pv);
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const tv: V3 = [o[0] - ax, o[1] - ay, o[2] - az];
  const bu = dot(tv, pv) * inv;
  if (bu < 0 || bu > 1) return null;
  const qv = cross(tv, e1), bv = dot(dir, qv) * inv;
  if (bv < 0 || bu + bv > 1) return null;
  const t = dot(e2, qv) * inv;
  return t > 0 ? t : null;
}

/** The spin, degrees, that turns the accessory's local direction `local` (in its base plane) to point along the world direction `world` at a point with this axis. */
export function spinToward(axis: V3, local: [number, number], world: V3): number {
  const f = frameAt([0, 0, 0], axis, 0);
  const u: V3 = [f[0], f[1], f[2]], v: V3 = [f[4], f[5], f[6]];
  // spinning by t maps local (x, y) to x·R(t)u + y·R(t)v; the angle of `world` in the (u, v) plane less the angle of `local`
  const want = Math.atan2(dot(world, v), dot(world, u));
  const have = Math.atan2(local[1], local[0]);
  let deg = ((want - have) * 180) / Math.PI;
  while (deg > 180) deg -= 360;
  while (deg < -180) deg += 360;
  return deg;
}

/**
 * Fit `accessory` (local frame: base centred on the origin, +Z up, so -Z is
 * the side that meets the goose) onto the goose at a magnet point.
 */
async function fitAccessoryWork(
  goose: ManifoldT,
  accessory: ManifoldT,
  profile: FitProfile,
  placement: Placement,
  /** the plug or puck that holds the magnet, in the accessory's own frame, when it is placed apart from the model (placement.model) */
  mount?: ManifoldT | null,
): Promise<FitResult> {
  const pt = profile.points[placement.point];
  if (!pt) throw new Error(`unknown magnet point "${placement.point}"; have ${Object.keys(profile.points).join(', ')}`);
  const warnings: string[] = [];

  // 1. place the accessory: base at the void mouth, sunk into the goose
  let placed: ManifoldT;
  if (placement.model) {
    // free placement: the model where it was moved to, the mount square on the magnet
    placed = accessory.transform(placement.model as any);
    if (mount && !mount.isEmpty()) {
      const plug = mount.transform(standFrame(pt, placement.sink, placement.spin, placement.up) as any);
      if (placed.intersect(plug).isEmpty()) warnings.push('the model does not reach the plug, so they print apart: move the model onto the plug');
      placed = placed.add(plug);
    }
  } else {
    const [tx, ty] = placement.tilt ?? [0, 0];
    placed = accessory.translate(placement.offset[0], placement.offset[1], 0);
    if (tx || ty) placed = placed.rotate([tx, ty, 0]);
    placed = placed.transform(standFrame(pt, placement.sink, placement.spin, placement.up) as any);
  }
  const volumeBefore = placed.volume();

  // 2. the goose round the accessory, grown by the clearance
  const grown = await grownGooseNear(goose, profile, placed.boundingBox());

  // 3. carve the goose out of the accessory
  const fitted = placed.subtract(grown);

  // 4. and 5. the magnet pocket, then the checks
  const result = await finishFit(fitted, volumeBefore, pt, profile, placement.pocket ?? {}, placement.sink + profile.clearance + 1, warnings);
  // a model off its plug is two bodies because it was moved apart, not because the goose split it
  if (warnings.some((w) => w.includes('does not reach the plug'))) result.warnings = result.warnings.filter((w) => !w.includes('the cut split the accessory'));
  return result;
}

/**
 * The goose cropped to a box (padded), its own magnet voids and slots filled
 * so an accessory is carved against the surface rather than growing plugs
 * down into them, then grown by the clearance.
 */
export async function grownGooseNear(goose: ManifoldT, profile: FitProfile, bb: { min: ArrayLike<number>; max: ArrayLike<number> }): Promise<ManifoldT> {
  const { Manifold } = await manifold();
  const pad = profile.clearance * 2 + 1;
  const size: V3 = [bb.max[0] - bb.min[0] + 2 * pad, bb.max[1] - bb.min[1] + 2 * pad, bb.max[2] - bb.min[2] + 2 * pad];
  const cropBox = Manifold.cube(size, false).translate(bb.min[0] - pad, bb.min[1] - pad, bb.min[2] - pad);
  const fillers = [...Object.values(profile.points), ...(profile.slots ?? [])]
    .map((p) => pocketSolid(Manifold, p, p.diameter / 2 + 0.05, p.size?.map((s) => s + 0.1) as [number, number] | undefined, 0, p.depth + 0.05, 0));
  const nearby = Manifold.union([goose, ...fillers]).intersect(cropBox);
  return offsetApprox(Manifold, nearby, profile.clearance);
}

/** The pocket's depth and radius at a point, from the accessory's pocket spec and the profile. */
export function pocketSize(pt: MagnetVoid, profile: FitProfile, spec: PocketSpec): { depth: number; radius: number } {
  return {
    depth: (spec.thickness ?? profile.magnetThickness ?? pt.depth) + (spec.axialClearance ?? profile.pocketAxialClearance),
    radius: (spec.diameter ?? pt.diameter) / 2 + (spec.radialClearance ?? profile.pocketRadialClearance),
  };
}

/**
 * Cuts the magnet pocket into a carved accessory, mirroring the goose void and
 * opening on the mating face (one clearance above the void mouth), reaching
 * `reach` mm back through anything below that face so the opening is clear;
 * then drops slivers and checks what is left.
 */
export async function finishFit(carved: ManifoldT, volumeBefore: number, pt: MagnetVoid, profile: FitProfile, spec: PocketSpec, reach: number, warnings: string[]): Promise<FitResult> {
  const { Manifold } = await manifold();
  let fitted = carved;
  let roof: FitResult['roof'];
  const { depth, radius } = pocketSize(pt, profile, spec);
  const boxSize = spec.diameter === undefined && pt.shape === 'box' && pt.size
    ? pt.size.map((s) => s + 2 * (spec.radialClearance ?? profile.pocketRadialClearance)) as [number, number]
    : undefined;
  if (!spec.none) {
    let pocket = pocketSolid(Manifold, pt, radius, boxSize, depth, reach, profile.clearance);
    if (spec.ribs && spec.ribs > 0) {
      // ribs stay behind when the pocket is cut: round ridges on the wall, led in from the mouth, whose tips sit
      // `ribCrush` inside the magnet so they squash as it goes in
      const clearance = spec.radialClearance ?? profile.pocketRadialClearance;
      const crush = spec.ribCrush ?? 0.15;
      const ribs = crushRibs(Manifold, pt, radius, boxSize, depth, clearance + crush, spec.ribs, profile.clearance);
      if (ribs) pocket = pocket.subtract(ribs);
    }
    const style = domeStyle(spec.dome);
    if (style) {
      // the roof goes on after the ribs, which stop at the floor; it is fitted to the part before the pocket is cut.
      // Its rise is asked from the magnet's top face, which sits the axial play below the pocket's end
      const shape: RoofShape = boxSize ? { box: boxSize } : { radius };
      const frame = pocketFrame(pt, profile.clearance);
      const rs: RoofSpec = { style, angle: spec.domeAngle, rise: riseFromMagnet(spec.domeRise, spec.axialClearance ?? profile.pocketAxialClearance) };
      const frac = rs.rise === 0 ? 0 : fitRoof(Manifold, carved, frame, depth, shape, rs, DOME.skin);
      roof = roofOf(shape, rs, frac);
      if (frac > 0) pocket = pocket.add(roofSolid(Manifold, shape, rs, frac).translate([0, 0, depth]).transform(frame as any));
    }
    fitted = fitted.subtract(pocket);
  }

  // drop slivers (under 1 mm³, from the offset approximation), then check; a sealed pocket inside the accessory
  // (a filled hat crown) is a body of negative volume and stays
  const parts = fitted.decompose();
  const kept = parts.filter((p) => Math.abs(p.volume()) >= 1);
  if (kept.length < parts.length) fitted = kept.length ? await rejoin(kept) : fitted;
  const bodies = kept.filter((p) => p.volume() > 0).length;
  if (bodies === 0) warnings.push('nothing left after the cut: the accessory sits entirely inside the goose');
  if (bodies > 1) warnings.push(`result is ${bodies} separate bodies; the cut split the accessory`);
  const volumeAfter = fitted.volume();
  if (volumeAfter < volumeBefore * 0.2) warnings.push('more than 80% of the accessory was carved away');
  // crude floor-thickness check: is there material just beyond the pocket floor?
  const probe = Manifold.cylinder(0.8, radius * 0.8, radius * 0.8, 32, false)
    .translate(0, 0, depth)
    .transform(frameAt(add(pt.center, scale(pt.axis, profile.clearance)), pt.axis) as any);
  // (a roof was only made where it keeps its skin, so with one the floor is known to hold)
  const floor = roof?.height ? Infinity : fitted.intersect(probe).volume();
  if (!spec.none && floor < probe.volume() * 0.9) warnings.push('pocket floor thinner than 0.8 mm; sink less or thicken the base');

  return { mesh: fromManifold(fitted), solid: fitted, volumeBefore, volumeAfter, bodies, warnings, roof };
}

/**
 * A pocket-shaped solid on a magnet point: a cylinder of `radius`, or a box of
 * `boxSize` when given (aligned to the point's side axis). It starts `lift`
 * above the point along the axis, reaches `reach` back below it and `depth`
 * forward from there, so it both clears the opening and cuts the pocket.
 */
export function pocketSolid(
  Manifold: ManifoldToplevel['Manifold'],
  pt: MagnetVoid,
  radius: number,
  boxSize: [number, number] | undefined,
  depth: number,
  reach: number,
  lift: number,
): ManifoldT {
  const body = boxSize
    ? Manifold.cube([boxSize[0], boxSize[1], depth + reach], true).translate(0, 0, (depth + reach) / 2 - reach)
    : Manifold.cylinder(depth + reach, radius, radius, 64, false).translate(0, 0, -reach);
  return body.transform(pocketFrame(pt, lift) as any);
}

/** A pocket's own frame (column-major 4x4): +Z along the magnet's axis into the part, origin `lift` above the point; a box pocket's +X along its side axis. */
export function pocketFrame(pt: MagnetVoid, lift: number): number[] {
  const origin = add(pt.center, scale(pt.axis, lift));
  return pt.sideAxis ? frameFromAxes(origin, pt.sideAxis, pt.axis) : frameAt(origin, pt.axis);
}

// ---------- domed roofs on magnet pockets ----------
// A pocket printed mouth down has its far end as a ceiling: a flat one is a bridge the whole width of the magnet,
// which sags or needs support. A cone (a pyramid on a box pocket) with 45-degree sides prints on its own, each layer
// a little smaller than the one under it, and the magnet still stops where the flat end was: the cone's foot is the
// pocket's own edge.

/** A round pocket's radius, or a box pocket's two sides, mm. */
export type RoofShape = { radius: number } | { box: [number, number] };

/** A rise asked from the magnet's top face, as a rise past the pocket's end (`play` mm above that face); undefined stays undefined. */
export function riseFromMagnet(rise: number | undefined, play: number): number | undefined {
  return rise === undefined || !Number.isFinite(rise) ? undefined : Math.max(0, rise - play);
}

/**
 * Where a roof peaks, in the pocket's own frame (its end on z = 0): straight along `up` from the end's centre. With a
 * `rise`, that far past the end (along the pocket's axis); without one, just far enough that no side of a pointed
 * roof is flatter than `angle` degrees off level. A box pocket's roof is a pyramid (on a box `up` is its axis).
 */
export function roofApex(shape: RoofShape, spec: RoofSpec = {}): V3 {
  const t = Math.tan((Math.max(1, Math.min(80, spec.angle ?? DOME.angle)) * Math.PI) / 180);
  const w = 'radius' in shape ? normalize(spec.up ?? [0, 0, 1]) : [0, 0, 1] as V3;
  let s = 0;
  if (!('radius' in shape)) s = (Math.max(shape.box[0], shape.box[1]) / 2) * t;
  // a point on the rim reaches the apex rising (s - q.w) over a run of |q - (q.w) w|: s must be at least q.w + t |...| for all of them
  else for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2, q: V3 = [shape.radius * Math.cos(a), shape.radius * Math.sin(a), 0];
    s = Math.max(s, dot(q, w) + t * norm(sub(q, scale(w, dot(q, w)))));
  }
  const apex = scale(w, s);
  return spec.rise !== undefined && spec.rise > 0 ? scale(apex, spec.rise / apex[2]) : apex;
}

/** How far a roof at its full height reaches past the pocket's end, mm (along the pocket's axis). */
export function roofHeight(shape: RoofShape, spec: RoofSpec = {}): number {
  return roofApex(shape, spec)[2];
}

/**
 * A pocket's roof in the pocket's own frame: standing on z = 0 (the pocket's end), its foot the pocket's outline,
 * peaking at `roofApex`: a cone (pointed) or a half ellipsoid (rounded, upright at its foot like the pocket's wall),
 * cut flat at `frac` of its height (1: whole). Its foot is let 0.05 mm down into the pocket and 0.02 mm in from its
 * wall, so the two overlap cleanly when they are joined: faces that nearly meet (the pocket's end and the roof's foot,
 * made in different frames) would leave slivers that break the part once it is saved as an STL. The magnet stops on
 * that hair of a ledge (0.02 to 0.05 mm), where the flat end was.
 */
export function roofSolid(Manifold: ManifoldToplevel['Manifold'], shape: RoofShape, spec: RoofSpec = {}, frac = 1): ManifoldT {
  // (inside a round pocket's wall however coarsely it is drawn: a 32-sided one is r cos(pi/32) across its flats)
  const half = 'radius' in shape ? shape.radius : 0;
  const f = Math.max(0.01, Math.min(1, frac)), apex = roofApex(shape, spec), z0 = -0.05, inset = 0.02 + half * (1 - Math.cos(Math.PI / 32));
  const foot: [number, number][] = 'radius' in shape
    ? Array.from({ length: 48 }, (_, i) => [(shape.radius - inset) * Math.cos(((i + 0.5) / 48) * Math.PI * 2), (shape.radius - inset) * Math.sin(((i + 0.5) / 48) * Math.PI * 2)])
    : [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [x * (shape.box[0] / 2 - inset), y * (shape.box[1] / 2 - inset)]);
  // rings up the roof: at each height (a fraction h of the way up) the foot shrunk to `across` of itself about a centre that slides toward the peak
  const rings: [number, number][] = spec.style === 'rounded'
    ? Array.from({ length: 13 }, (_, k) => [Math.sin((k / 12) * Math.PI / 2), Math.cos((k / 12) * Math.PI / 2)] as [number, number]).filter(([h]) => h < f - 1e-6)
    : [[0, 1]];
  rings.push([f, spec.style === 'rounded' ? Math.sqrt(Math.max(0, 1 - f * f)) : 1 - f]);
  const pts: V3[] = [];
  for (const [h, across] of rings) {
    if (across < 1e-4) { pts.push(scale(apex, h)); continue; }
    for (const [x, y] of foot) pts.push([apex[0] * h + x * across, apex[1] * h + y * across, h === 0 ? z0 : apex[2] * h]);
  }
  return Manifold.hull(pts);
}

/**
 * How much of a roof (a fraction of its full height, 0 = none) fits on a pocket whose end is `floor` mm along
 * `frame`'s +Z, keeping `skin` mm of `solid` over it (the part before the pocket is cut). The whole roof when it
 * fits, else the tallest that does, found by halving (to within 1/32); under a tenth of it is not worth having.
 */
export function fitRoof(Manifold: ManifoldToplevel['Manifold'], solid: ManifoldT, frame: number[], floor: number, shape: RoofShape, spec: RoofSpec, skin: number): number {
  // the roof grown by the skin over its top and its sides: its hull moved `skin` the way it points and every way
  // half-way between that and level (close enough to a true offset of a cone, a pyramid or a dome)
  const w = normalize(spec.up ?? [0, 0, 1]), e1 = normalize(cross(Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], w)), e2 = cross(w, e1);
  const moves: V3[] = [scale(w, skin)];
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    moves.push(scale(add(add(scale(e1, Math.cos(a) * Math.SQRT1_2), scale(e2, Math.sin(a) * Math.SQRT1_2)), scale(w, Math.SQRT1_2)), skin));
  }
  const envelope = (frac: number) => {
    const r = roofSolid(Manifold, shape, spec, frac);
    return Manifold.hull([r, ...moves.map((m) => r.translate(m))]).translate([0, 0, floor]).transform(frame as any);
  };
  // the part round the full roof only, so each try is a small sum
  const all = envelope(1), bb = all.boundingBox();
  const near = solid.intersect(Manifold.cube([bb.max[0] - bb.min[0] + 2, bb.max[1] - bb.min[1] + 2, bb.max[2] - bb.min[2] + 2], false).translate([bb.min[0] - 1, bb.min[1] - 1, bb.min[2] - 1]));
  const fits = (frac: number) => {
    const e = frac === 1 ? all : envelope(frac);
    return e.subtract(near).volume() <= 0.02;
  };
  if (fits(1)) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 5; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  return lo >= 0.1 ? lo : 0;
}

/**
 * The way up of a part that prints in its own frame (+Z up, as a character does), seen from a pocket's frame; null
 * when the pocket's end is no ceiling when it prints (the pocket opens upward or nearly sideways), so a roof would
 * do nothing.
 */
export function upInPocket(frame: number[]): V3 | null {
  // the frame's columns are the pocket's x, y, z in the world: world +Z in pocket terms is their z components
  const up: V3 = [frame[2], frame[6], frame[10]];
  return up[2] > 0.3 ? up : null;
}

/**
 * Crush ribs for a pocket: `count` round ridges of radius `rr` centred on the
 * pocket wall (spread round a cylinder, or along the sides of a box), running
 * from the mouth to the floor, tapered to nothing over the first millimetre
 * so the magnet finds its way in.
 */
function crushRibs(
  Manifold: ManifoldToplevel['Manifold'],
  pt: MagnetVoid,
  radius: number,
  boxSize: [number, number] | undefined,
  depth: number,
  rr: number,
  count: number,
  lift: number,
): ManifoldT | null {
  if (rr <= 0 || depth <= 0) return null;
  const lead = Math.min(1, depth / 2);
  const rib = Manifold.cylinder(lead, 0.01, rr, 24, false).add(Manifold.cylinder(depth - lead + 0.2, rr, rr, 24, false).translate(0, 0, lead));
  const placed: ManifoldT[] = [];
  if (boxSize) {
    const perSide = Math.max(1, Math.round(count / 4));
    for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const along = sx ? boxSize[1] : boxSize[0];
      for (let i = 0; i < perSide; i++) {
        const t = ((i + 1) / (perSide + 1) - 0.5) * along;
        placed.push(rib.translate(sx ? sx * boxSize[0] / 2 : t, sy ? sy * boxSize[1] / 2 : t, 0));
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      placed.push(rib.translate(Math.cos(a) * radius, Math.sin(a) * radius, 0));
    }
  }
  return Manifold.union(placed).transform(pocketFrame(pt, lift) as any);
}

/** Column-major 4x4 with local +X along `x` (made perpendicular to `z`) and +Z along `z`. */
export function frameFromAxes(origin: V3, x: V3, z: V3): number[] {
  const a = normalize(z);
  const xp = sub(x, scale(a, dot(x, a)));
  const u = normalize(norm(xp) < 1e-6 ? cross([0, 0, 1], a) : xp);
  const v = cross(a, u);
  return [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, a[0], a[1], a[2], 0, origin[0], origin[1], origin[2], 1];
}

/**
 * Approximate outward offset: union of the body shifted along 14 directions.
 * Good to within ~15% of `d` on smooth surfaces; to be replaced by an SDF
 * level set once the BVH is in (see docs/PLAN.md, risk "Clearance offset").
 */
export function offsetApprox(Manifold: ManifoldToplevel['Manifold'], body: ManifoldT, d: number): ManifoldT {
  if (d <= 0) return body;
  const dirs: V3[] = [];
  for (const s of [-1, 1]) dirs.push([s * d, 0, 0], [0, s * d, 0], [0, 0, s * d]);
  const k = d / Math.sqrt(3);
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) dirs.push([x * k, y * k, z * k]);
  return Manifold.union([body, ...dirs.map((v) => body.translate(v))]);
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// runs in a scope of its own, so the engine's memory for what it made on the way is given back
export function fitAccessory(...a: Parameters<typeof fitAccessoryWork>): ReturnType<typeof fitAccessoryWork> { return scoped(() => fitAccessoryWork(...a)) as ReturnType<typeof fitAccessoryWork>; }
