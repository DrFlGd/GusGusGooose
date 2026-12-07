// Region fills on a painted mesh, independent of the viewer: face adjacency,
// a bucket fill that spreads across edges until it meets another colour or a
// crease, and face normals for the tools that need to know which way a face
// looks.

import type { IndexedMesh } from './stl.ts';

/** For each face, the up to three faces across its edges (−1 where an edge has no neighbour). */
export function faceAdjacency(mesh: IndexedMesh): Int32Array {
  const T = mesh.triangles;
  const n = T.length / 3;
  const adj = new Int32Array(n * 3).fill(-1);
  const byEdge = new Map<number, number>(); // edge key → face*3+side of the first face seen
  const key = (u: number, v: number) => (u < v ? u * 4294967296 + v : v * 4294967296 + u);
  for (let f = 0; f < n; f++) {
    for (let k = 0; k < 3; k++) {
      const u = T[f * 3 + k], v = T[f * 3 + ((k + 1) % 3)];
      const e = key(u, v);
      const other = byEdge.get(e);
      if (other === undefined) { byEdge.set(e, f * 3 + k); continue; }
      adj[f * 3 + k] = other / 3 | 0;
      adj[other] = f;
      byEdge.delete(e);
    }
  }
  return adj;
}

/** Unit normal of every face, packed as xyz triples. */
export function faceNormals(mesh: IndexedMesh): Float32Array {
  const P = mesh.positions, T = mesh.triangles;
  const n = T.length / 3;
  const out = new Float32Array(n * 3);
  for (let f = 0; f < n; f++) {
    const a = T[f * 3] * 3, b = T[f * 3 + 1] * 3, c = T[f * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    out[f * 3] = x / l; out[f * 3 + 1] = y / l; out[f * 3 + 2] = z / l;
  }
  return out;
}

export interface FloodOptions {
  /** never across an edge that bends more than this (180: only colour stops the fill) */
  maxAngleDeg?: number;
  /**
   * Judge a bend against the surface around it: where every edge nearby
   * bends about as much (a rounded, organic surface in coarse triangles),
   * the fill goes on, and stops only at an edge that bends three times as
   * much as the surface on either side (a crease), or more than one and a
   * half times the angle. What it reaches that way counts only when it is
   * more than a speck.
   */
  smart?: boolean;
  /** take in the small patches of the seed's colour that the fill went round (needs `mesh`) */
  specks?: boolean;
  /** the mesh, for face sizes */
  mesh?: IndexedMesh;
}

/**
 * The faces a bucket fill from `seed` reaches: connected across edges, all in
 * the seed's current colour, never across a crease (see `FloodOptions`).
 * Faces too small to have a direction of their own never stop it.
 */
export function floodRegion(adj: Int32Array, normals: Float32Array, faceMaterial: Uint8Array, seed: number, options: number | FloodOptions = 40): Uint32Array {
  const o: FloodOptions = typeof options === 'number' ? { maxAngleDeg: options } : options;
  const maxAngle = Math.min(180, o.maxAngleDeg ?? 40);
  const colour = faceMaterial[seed];
  const n = faceMaterial.length;
  const cosMax = Math.cos((maxAngle * Math.PI) / 180);
  // a face too small for its direction to mean anything (float rounding on a sliver) does not stop the fill
  const tiny = o.mesh ? (f: number) => faceArea(o.mesh!, f) < 1e-6 : () => false;
  const valid = (f: number) => (normals[f * 3] !== 0 || normals[f * 3 + 1] !== 0 || normals[f * 3 + 2] !== 0) && !tiny(f);
  const dot = (f: number, g: number) => normals[f * 3] * normals[g * 3] + normals[f * 3 + 1] * normals[g * 3 + 1] + normals[f * 3 + 2] * normals[g * 3 + 2];
  /** the bend across an edge, in degrees (0 when a side has no direction) */
  const bend = (f: number, g: number) => (valid(f) && valid(g) ? (Math.acos(Math.max(-1, Math.min(1, dot(f, g)))) * 180) / Math.PI : 0);
  // how much the surface bends around a face: the median bend of the edges of it and its neighbours
  const typical = new Float32Array(n).fill(-1);
  const around = (f: number): number => {
    if (typical[f] >= 0) return typical[f];
    const bends: number[] = [];
    for (const h of [f, adj[f * 3], adj[f * 3 + 1], adj[f * 3 + 2]]) {
      if (h < 0) continue;
      for (let k = 0; k < 3; k++) { const g = adj[h * 3 + k]; if (g >= 0) bends.push(bend(h, g)); }
    }
    bends.sort((a, b) => a - b);
    return (typical[f] = bends.length ? bends[bends.length >> 1] : 0);
  };
  const hard = Math.min(180, 1.5 * maxAngle);
  /** whether the fill goes from f to g across their edge: no crease, or (`smart`) a bend like the surface around it */
  const crosses = (f: number, g: number, smart: boolean): boolean => {
    if (maxAngle >= 180 || !valid(f) || !valid(g)) return true;
    if (dot(f, g) >= cosMax) return true;
    if (!smart) return false;
    const a = bend(f, g);
    if (a >= hard) return false;
    // a crease bends much more than the surface on either side of it
    return a < 3 * Math.min(around(f), around(g));
  };
  const inRegion = new Uint8Array(n); // 1 in the fill, 2 left out
  const out: number[] = [];
  /** the faces of the colour reachable from `start`, marked 1, and the faces met across a bend that only `smart` crosses */
  const spread = (start: number, smart: boolean, across: number[] | null): number[] => {
    const got: number[] = [];
    const stack = [start];
    inRegion[start] = 1;
    while (stack.length) {
      const f = stack.pop()!;
      got.push(f);
      for (let k = 0; k < 3; k++) {
        const g = adj[f * 3 + k];
        if (g < 0 || inRegion[g] || faceMaterial[g] !== colour) continue;
        if (!crosses(f, g, smart)) { if (across && crosses(f, g, true)) across.push(g); continue; }
        inRegion[g] = 1;
        stack.push(g);
      }
    }
    return got;
  };
  if (!o.smart || maxAngle >= 180) out.push(...spread(seed, false, null));
  else {
    // first as far as plain creases allow; then on across the bends of rough, curved surfaces, keeping only what
    // that reaches beyond a speck (a sliver or crumpled spot past a crease is not worth a fleck of colour)
    const across: number[] = [];
    out.push(...spread(seed, false, across));
    const area = o.mesh ? (f: number) => faceArea(o.mesh!, f) : () => 1;
    let total = 0;
    for (const f of out) total += area(f);
    for (const g of across) {
      if (inRegion[g]) continue;
      const more = spread(g, true, null);
      let a = 0;
      for (const f of more) a += area(f);
      if (more.length > 64 || a > total * 0.01) { out.push(...more); total += a; } else for (const f of more) inRegion[f] = 2;
    }
    for (const f of out) inRegion[f] = 1;
    for (let f = 0; f < n; f++) if (inRegion[f] === 2) inRegion[f] = 0;
  }
  if (o.specks && o.mesh && maxAngle < 180) fillSpecks(o.mesh, adj, faceMaterial, colour, inRegion, out);
  return Uint32Array.from(out);
}

/** The area of face f. */
export function faceArea(mesh: IndexedMesh, f: number): number {
  const P = mesh.positions, T = mesh.triangles, a = T[f * 3] * 3, b = T[f * 3 + 1] * 3, c = T[f * 3 + 2] * 3;
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

/**
 * Adds to a fill the small patches of its colour it went round: each patch
 * of the colour, outside the fill, that only the fill borders (no other
 * colour, no open edge) and that is small (under 1 % of the fill's area,
 * and 64 faces or fewer). Noisy or crumpled spots of a surface come out as
 * such patches.
 */
function fillSpecks(mesh: IndexedMesh, adj: Int32Array, faceMaterial: Uint8Array, colour: number, inRegion: Uint8Array, out: number[]) {
  const area = (f: number) => faceArea(mesh, f);
  let total = 0;
  for (const f of out) total += area(f);
  const MAX_FACES = 64, maxArea = total * 0.01;
  const visited = new Uint8Array(faceMaterial.length);
  const regionSize = out.length;
  for (let i = 0; i < regionSize; i++) {
    const f = out[i];
    for (let k = 0; k < 3; k++) {
      const s = adj[f * 3 + k];
      if (s < 0 || inRegion[s] || visited[s] || faceMaterial[s] !== colour) continue;
      // the patch through s, as far as it stays small (visited: 1 in this patch, 2 in one left out before)
      const patch: number[] = [];
      const stack = [s];
      visited[s] = 1;
      let enclosed = true, a = 0;
      while (stack.length && enclosed) {
        const g = stack.pop()!;
        patch.push(g);
        a += area(g);
        if (patch.length > MAX_FACES || a > maxArea) { enclosed = false; break; }
        for (let j = 0; j < 3; j++) {
          const h = adj[g * 3 + j];
          if (h < 0 || faceMaterial[h] !== colour || visited[h] === 2) { enclosed = false; break; }
          if (inRegion[h] || visited[h]) continue;
          visited[h] = 1;
          stack.push(h);
        }
      }
      if (!enclosed) { for (const g of patch) visited[g] = 2; for (const g of stack) visited[g] = 2; continue; }
      for (const g of patch) { inRegion[g] = 1; out.push(g); }
    }
  }
}

/**
 * Faces more than half covered by a screen mask, from a per-pixel face map
 * (`ids[y * width + x]` = face index, or -1 for no face). `inMask(x, y)` says
 * which pixels the stamp or polygon covers. Faces with no pixel at all are too
 * small to see and are left alone.
 */
export function facesUnderMask(ids: Int32Array, width: number, height: number, inMask: (x: number, y: number) => boolean, faceCount: number): Uint32Array {
  const total = new Uint32Array(faceCount), hit = new Uint32Array(faceCount);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const f = ids[y * width + x];
      if (f < 0 || f >= faceCount) continue;
      total[f]++;
      if (inMask(x, y)) hit[f]++;
    }
  }
  const out: number[] = [];
  for (let f = 0; f < faceCount; f++) if (total[f] && hit[f] * 2 >= total[f]) out.push(f);
  return Uint32Array.from(out);
}

/** Point-in-polygon in screen space (even-odd rule). */
export function insidePolygon(poly: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
