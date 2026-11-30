// Loads a downloaded model of any supported format into one Manifold solid.
// STL and OBJ are a single mesh; a 3MF may hold several parts, which are
// unioned (negative parts subtracted) so the whole print becomes one
// accessory. A 3MF's colours (each part's filament slot, and paint-on colour
// per triangle) are kept as material runs on the solid so they survive the
// booleans that fit the model and come out again on the painted export.
// Pure, shared by the CLI and the browser app.

import type { Manifold as ManifoldT } from 'manifold-3d';
import { parseStl, type IndexedMesh } from './stl.ts';
import { parseObj } from './obj.ts';
import { parse3mfProject, transformMesh, type Part, type Project, type Xf } from './threemf-parse.ts';
import { InsideTest } from './inside-mesh.ts';
import { bakePaint, cloneTree, forEachLeaf, type PaintNode } from './paint-tree.ts';
import { fromManifold, manifold, toManifold, toManifoldTagged } from './fit.ts';
import { voxelRebuild, type RepairOptions } from './repair.ts';
import type { Material } from './threemf-write.ts';

export const MODEL_EXTENSIONS = ['.stl', '.obj', '.3mf'];

/** stand-in colours for filament slots when the project file does not name any */
export const DEFAULT_SLOT_COLOURS = ['#e9dcc3', '#222222', '#f28c28', '#d03b2f', '#4f8bd6', '#6fbf73', '#f2d44b', '#9b6bd6'];

export interface LoadedModel {
  solid: ManifoldT;
  /** how many separate parts went into it (3MF) */
  parts: number;
  triangles: number;
  /** parts that were not valid solids and were rebuilt on a voxel grid, with the voxel size used */
  repaired?: { parts: number; voxel: number };
  /**
   * One material per filament slot the model uses, when the 3MF names any.
   * The solid's faces are tagged so `fromManifoldTagged(solid, firstID,
   * materials.length, fallback)` gives each face its material, before or after
   * booleans and transforms.
   */
  materials?: Material[];
  firstID?: number;
  /** the material covering most of the surface: what faces made by a cut should take */
  fallback?: number;
}

export interface LoadOptions {
  /** rebuild parts that are not valid solids on a voxel grid instead of failing (default true) */
  repair?: boolean;
  /** voxel size for that rebuild, mm; default from the part's size */
  voxel?: number;
  /** 3MF: only these top-level objects (build item ids, `Part.group`); default all */
  objects?: string[];
  /** 3MF: each object in its own frame (as designed) instead of where the slicer's plate put it (laid down for printing) */
  objectFrame?: boolean;
  /** simplify parts of more than 300,000 triangles to this tolerance, mm, before joining them (slicer exports run to millions) */
  simplify?: number;
}

/** One top-level object of a 3MF, for choosing which to use. */
export interface ObjectInfo {
  id: string;
  name: string;
  parts: number;
  triangles: number;
  /** size in its own frame, mm */
  size: [number, number, number];
  /** colours it prints in (#rrggbb), its own slot first */
  colours: string[];
}

/** The 3MF's top-level objects, in file order. */
export function objectsOf(project: Project): ObjectInfo[] {
  const out = new Map<string, ObjectInfo & { min: number[]; max: number[] }>();
  for (const p of project.parts) {
    let o = out.get(p.group);
    if (!o) { o = { id: p.group, name: p.objectName ?? p.name, parts: 0, triangles: 0, size: [0, 0, 0], colours: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }; out.set(p.group, o); }
    const slots: number[] = [];
    if (p.extruder) slots.push(p.extruder);
    if (p.faceExtruder) for (const s of new Set(p.faceExtruder)) if (s) slots.push(s);
    if (p.paintTrees) for (const tree of p.paintTrees.values()) forEachLeaf(tree, (l) => { if (l.material) slots.push(l.material); });
    for (const s of slots) { const c = project.colours[s - 1] ?? DEFAULT_SLOT_COLOURS[(s - 1) % DEFAULT_SLOT_COLOURS.length]; if (!o.colours.includes(c)) o.colours.push(c); }
    if (p.kind !== 'normal') continue;
    o.parts++;
    o.triangles += p.mesh.triangles.length / 3;
    const m = transformMesh(p.local, p.objectTransform);
    for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) { o.min[k] = Math.min(o.min[k], m.positions[i + k]); o.max[k] = Math.max(o.max[k], m.positions[i + k]); }
  }
  return [...out.values()].filter((o) => o.parts).map(({ min, max, ...o }) => ({ ...o, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as [number, number, number] }));
}

/**
 * Faces of a part that lie inside one of its object's colouring modifiers
 * (a slicer modifier volume with its own filament) take that filament, as
 * the slicer prints them; painted faces keep their paint. Later modifiers
 * win where they overlap, as in the slicer.
 */
function modifierColours(mesh: IndexedMesh, faceMaterial: Uint8Array, painted: Uint8Array | undefined, modifiers: { mesh: IndexedMesh; material: number }[]) {
  const P = mesh.positions, T = mesh.triangles;
  for (const m of modifiers) {
    const test = new InsideTest(m.mesh);
    for (let t = 0; t < faceMaterial.length; t++) {
      if (painted?.[t]) continue;
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      if (test.contains((P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3)) faceMaterial[t] = m.material;
    }
  }
}

/**
 * A mesh as a solid, rebuilt on a voxel grid if it is not one and repair is
 * allowed. With `tags`, its faces carry those materials; a rebuilt part is
 * one material throughout (the part's own).
 */
async function solidOf(mesh: IndexedMesh, opts: LoadOptions, repaired: { parts: number; voxel: number }, tags?: { faceMaterial: Uint8Array; firstID: number; whole: number }): Promise<ManifoldT> {
  try {
    return tags ? await toManifoldTagged(mesh, tags.faceMaterial, tags.firstID) : await toManifold(mesh);
  } catch (err) {
    if (opts.repair === false) throw err;
    const r = await voxelRebuild(mesh, { voxel: opts.voxel } as RepairOptions);
    repaired.parts++;
    repaired.voxel = r.voxel;
    if (!tags) return r.solid;
    const m = fromManifold(r.solid);
    return toManifoldTagged(m, new Uint8Array(m.triangles.length / 3).fill(tags.whole), tags.firstID);
  }
}

export async function loadModel(name: string, data: ArrayBuffer | Uint8Array, opts: LoadOptions = {}): Promise<LoadedModel> {
  const ext = name.toLowerCase().slice(name.lastIndexOf('.'));
  const repaired = { parts: 0, voxel: 0 };
  if (ext === '.3mf') return loadProject(await parse3mfProject(data), opts);
  let mesh: IndexedMesh;
  if (ext === '.obj') mesh = parseObj(new TextDecoder().decode(data instanceof Uint8Array ? data : new Uint8Array(data)));
  else if (ext === '.stl') mesh = parseStl(data);
  else throw new Error(`unsupported model format ${ext || name}; use STL, OBJ or 3MF`);
  const solid = await solidOf(mesh, opts, repaired);
  return { solid, parts: 1, triangles: mesh.triangles.length / 3, repaired: repaired.parts ? repaired : undefined };
}

/** A parsed 3MF as one solid (see `loadModel`), so a file read once can be loaded object by object. */
export async function loadProject(project: Project, opts: LoadOptions = {}): Promise<LoadedModel> {
  const repaired = { parts: 0, voxel: 0 };
  {
    const { colours, names } = project;
    const parts = opts.objects ? project.parts.filter((p) => opts.objects!.includes(p.group)) : project.parts;
    const xfOf = (p: Part): Xf => (opts.objectFrame ? p.objectTransform : p.transform);
    const { Manifold } = await manifold();
    // a part listed twice (same mesh, same place) is one part
    const seen = new Map<IndexedMesh, Set<string>>();
    const printed = parts.filter((p) => {
      if (p.kind === 'modifier') return false;
      const key = p.transform.join(',');
      const s = seen.get(p.local) ?? new Set<string>();
      seen.set(p.local, s);
      if (s.has(key)) return false;
      s.add(key);
      return true;
    });
    const colouring = parts.filter((p) => p.kind === 'modifier' && p.extruder);
    const slots = usedSlots([...printed, ...colouring.map((p) => ({ ...p, kind: 'normal' as const, faceExtruder: undefined, paintTrees: undefined }))]);
    const materials = slots.length ? slots.map((s) => ({ name: names[s - 1] || `Filament ${s}`, color: colours[s - 1] ?? DEFAULT_SLOT_COLOURS[(s - 1) % DEFAULT_SLOT_COLOURS.length] })) : undefined;
    const firstID = materials ? Manifold.reserveIDs(materials.length) : 0;
    const faceCounts = new Array<number>(slots.length).fill(0);
    const solids: ManifoldT[] = [];
    const holes: ManifoldT[] = [];
    let triangles = 0;
    for (const p of printed) {
      const n = p.mesh.triangles.length / 3;
      triangles += n;
      if (p.kind === 'negative') { holes.push(await solidOf(transformMesh(p.local, xfOf(p)), opts, repaired)); continue; }
      let tags: Parameters<typeof solidOf>[3];
      let mesh = transformMesh(p.local, xfOf(p));
      if (materials) {
        const own = slots.indexOf(p.extruder ?? 1);
        let faceMaterial = new Uint8Array(n).fill(own);
        if (p.faceExtruder) for (let t = 0; t < n; t++) if (p.faceExtruder[t]) faceMaterial[t] = slots.indexOf(p.faceExtruder[t]);
        if (p.paintTrees?.size) {
          // paint inside triangles: the leaves become real triangles (on the part's own mesh, whose
          // vertex order the codes refer to, then moved into place), so none of the detail is lost
          const trees = new Map<number, PaintNode>();
          for (const [t, tree] of p.paintTrees) {
            const c = cloneTree(tree);
            forEachLeaf(c, (l) => { l.material = l.material ? slots.indexOf(l.material) : own; });
            trees.set(t, c);
          }
          const baked = bakePaint(p.local, faceMaterial, trees);
          mesh = transformMesh(baked.mesh, xfOf(p));
          faceMaterial = baked.faceMaterial;
        }
        const mods = colouring.filter((m) => m.group === p.group);
        if (mods.length) modifierColours(mesh, faceMaterial, p.paintTrees?.size ? undefined : p.faceExtruder, mods.map((m) => ({ mesh: transformMesh(m.local, xfOf(m)), material: slots.indexOf(m.extruder!) })));
        // weigh by area, so paint split into many small faces does not outvote the part's own colour
        const P = mesh.positions, T = mesh.triangles;
        for (let t = 0; t < faceMaterial.length; t++) {
          const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
          const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
          faceCounts[faceMaterial[t]] += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        }
        tags = { faceMaterial, firstID, whole: own };
      }
      let solid = await solidOf(mesh, opts, repaired, tags);
      if (opts.simplify && solid.numTri() > 300_000) { const s2 = solid.simplify(opts.simplify); solid.delete(); solid = s2; }
      solids.push(solid);
    }
    if (!solids.length) throw new Error('the 3MF has no printable parts');
    let solid = solids.length === 1 ? solids[0] : Manifold.union(solids);
    if (holes.length) solid = solid.subtract(Manifold.union(holes));
    const fallback = materials ? faceCounts.indexOf(Math.max(...faceCounts)) : undefined;
    return { solid, parts: solids.length, triangles, repaired: repaired.parts ? repaired : undefined, materials, firstID: materials ? firstID : undefined, fallback };
  }
}

/**
 * The filament slots the printed parts use, ascending: each part's own slot
 * and every slot painted on it. Empty when the file names no slot at all, in
 * which case the model has no colours worth keeping.
 */
function usedSlots(parts: Part[]): number[] {
  const slots = new Set<number>();
  let any = false;
  for (const p of parts) {
    if (p.kind === 'negative') continue;
    if (p.extruder) { slots.add(p.extruder); any = true; }
    if (p.faceExtruder) { any = true; for (const s of p.faceExtruder) if (s) slots.add(s); }
    if (p.paintTrees) for (const tree of p.paintTrees.values()) forEachLeaf(tree, (l) => { if (l.material) slots.add(l.material); });
  }
  if (!any) return [];
  for (const p of parts) if (p.kind === 'normal' && !p.extruder) slots.add(1);
  return [...slots].sort((a, b) => a - b);
}
