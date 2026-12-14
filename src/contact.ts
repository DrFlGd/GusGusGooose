// Where a garment touches the body: for each vertex of one mesh, the distance
// to the surface of another (exact closest point on its triangles), found
// through a uniform grid of the other's triangles and only out to a limit, past
// which nothing is of interest. Pure TS, so it runs in Node, in the page and in
// a worker (src/web/contact-worker.ts).

export interface Surface {
  /** xyz per vertex, flat */
  positions: ArrayLike<number>;
  /** 3 vertex indices per triangle, flat */
  triangles: ArrayLike<number>;
}

/** The triangles of a surface sorted into the cubes of a grid: cube c holds items[start[c] .. start[c + 1]]. */
export interface TriangleGrid {
  positions: ArrayLike<number>;
  triangles: ArrayLike<number>;
  cell: number;
  min: [number, number, number];
  dims: [number, number, number];
  start: Int32Array;
  items: Int32Array;
  /** per triangle, the last query that looked at it (so a triangle in several cubes is measured once a query) */
  stamp: Int32Array;
  query: number;
}

/** The most cubes a grid gets: a coarser cube is taken past it. */
const MAX_CELLS = 1 << 22;

/** Sorts a surface's triangles into cubes of `cell` mm (or larger, for a very large surface). */
export function triangleGrid(surface: Surface, cell = 2): TriangleGrid {
  const P = surface.positions, T = surface.triangles, nt = Math.floor(T.length / 3);
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < T.length; i++) {
    const v = T[i] * 3;
    for (let d = 0; d < 3; d++) { const x = P[v + d]; if (x < min[d]) min[d] = x; if (x > max[d]) max[d] = x; }
  }
  if (!nt) return { positions: P, triangles: T, cell, min: [0, 0, 0], dims: [1, 1, 1], start: new Int32Array(2), items: new Int32Array(0), stamp: new Int32Array(0), query: 0 };
  const span = [0, 1, 2].map((d) => max[d] - min[d]);
  while ((Math.floor(span[0] / cell) + 1) * (Math.floor(span[1] / cell) + 1) * (Math.floor(span[2] / cell) + 1) > MAX_CELLS) cell *= 1.25;
  const dims: [number, number, number] = [0, 1, 2].map((d) => Math.floor(span[d] / cell) + 1) as [number, number, number];
  const ncell = dims[0] * dims[1] * dims[2];
  const cellOf = (x: number, d: number) => Math.min(dims[d] - 1, Math.max(0, Math.floor((x - min[d]) / cell)));
  // two passes: count each cube's triangles, then lay them out
  const count = new Int32Array(ncell + 1);
  const lo = [0, 0, 0], hi = [0, 0, 0];
  const range = (t: number) => {
    for (let d = 0; d < 3; d++) {
      const a = P[T[t * 3] * 3 + d], b = P[T[t * 3 + 1] * 3 + d], c = P[T[t * 3 + 2] * 3 + d];
      lo[d] = cellOf(Math.min(a, b, c), d); hi[d] = cellOf(Math.max(a, b, c), d);
    }
  };
  for (let t = 0; t < nt; t++) {
    range(t);
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) count[(i * dims[1] + j) * dims[2] + k + 1]++;
  }
  for (let c = 0; c < ncell; c++) count[c + 1] += count[c];
  const start = count, fillAt = start.slice(0, ncell), items = new Int32Array(start[ncell]);
  for (let t = 0; t < nt; t++) {
    range(t);
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) items[fillAt[(i * dims[1] + j) * dims[2] + k]++] = t;
  }
  return { positions: P, triangles: T, cell, min, dims, start, items, stamp: new Int32Array(nt), query: 0 };
}

/**
 * The distance from (x, y, z) to the nearest point of the grid's surface, or Infinity when nothing of it is within
 * `maxDist`. The cube the point is in is searched first, and a cube farther than the nearest found so far is skipped.
 */
export function surfaceDistance(g: TriangleGrid, x: number, y: number, z: number, maxDist: number): number {
  const { cell, min, dims, start, items, stamp, positions: P, triangles: T } = g;
  let best = maxDist * maxDist;
  if (++g.query >= 0x7fffffff) { stamp.fill(0); g.query = 1; }
  const qq = g.query;
  const fx = (x - min[0]) / cell, fy = (y - min[1]) / cell, fz = (z - min[2]) / cell;
  const r = maxDist / cell;
  const i0 = Math.max(0, Math.floor(fx - r)), i1 = Math.min(dims[0] - 1, Math.floor(fx + r));
  const j0 = Math.max(0, Math.floor(fy - r)), j1 = Math.min(dims[1] - 1, Math.floor(fy + r));
  const k0 = Math.max(0, Math.floor(fz - r)), k1 = Math.min(dims[2] - 1, Math.floor(fz + r));
  if (i0 > i1 || j0 > j1 || k0 > k1) return Infinity;
  const ci = Math.floor(fx), cj = Math.floor(fy), ck = Math.floor(fz);
  const look = (c: number) => {
    for (let n = start[c], e = start[c + 1]; n < e; n++) {
      const t = items[n];
      if (stamp[t] === qq) continue;
      stamp[t] = qq;
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, cc = T[t * 3 + 2] * 3;
      const d = pointTriangle2(x, y, z, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[cc], P[cc + 1], P[cc + 2]);
      if (d < best) best = d;
    }
  };
  const inside = ci >= i0 && ci <= i1 && cj >= j0 && cj <= j1 && ck >= k0 && ck <= k1;
  if (inside) look((ci * dims[1] + cj) * dims[2] + ck);
  for (let i = i0; i <= i1; i++) {
    const dx = i > ci ? i - fx : i < ci ? fx - (i + 1) : 0;
    for (let j = j0; j <= j1; j++) {
      const dy = j > cj ? j - fy : j < cj ? fy - (j + 1) : 0;
      for (let k = k0; k <= k1; k++) {
        if (inside && i === ci && j === cj && k === ck) continue;
        const dz = k > ck ? k - fz : k < ck ? fz - (k + 1) : 0;
        // the cube's nearest point is farther than what was found already
        if ((dx * dx + dy * dy + dz * dz) * cell * cell >= best) continue;
        look((i * dims[1] + j) * dims[2] + k);
      }
    }
  }
  return best < maxDist * maxDist ? Math.sqrt(best) : Infinity;
}

/**
 * The distance from each point of `points` (xyz, flat) to the grid's surface, Infinity past `maxDist`. `from` and `to`
 * give a run of points, for doing a large mesh a piece at a time.
 */
export function surfaceDistances(points: ArrayLike<number>, g: TriangleGrid, maxDist: number, out = new Float32Array(Math.floor(points.length / 3)), from = 0, to = out.length): Float32Array {
  for (let v = from; v < to; v++) out[v] = surfaceDistance(g, points[v * 3], points[v * 3 + 1], points[v * 3 + 2], maxDist);
  return out;
}

/**
 * Carries each measured distance to the points within `reach` mm of it, keeping the least at each point: where the
 * inside of a wall touches, its outside shows it too. Only the points measured (finite) are carried.
 */
export function spreadNear(points: ArrayLike<number>, dist: Float32Array, reach: number): Float32Array {
  const n = dist.length, out = dist.slice();
  const src: number[] = [];
  for (let v = 0; v < n; v++) if (Number.isFinite(dist[v])) src.push(v);
  if (!src.length || !(reach > 0)) return out;
  // the measured points in cubes of `reach`
  const cells = new Map<string, number[]>();
  const key = (i: number, j: number, k: number) => `${i},${j},${k}`;
  for (const v of src) {
    const k = key(Math.floor(points[v * 3] / reach), Math.floor(points[v * 3 + 1] / reach), Math.floor(points[v * 3 + 2] / reach));
    let c = cells.get(k);
    if (!c) cells.set(k, (c = []));
    c.push(v);
  }
  const r2 = reach * reach;
  for (let v = 0; v < n; v++) {
    const x = points[v * 3], y = points[v * 3 + 1], z = points[v * 3 + 2];
    const ci = Math.floor(x / reach), cj = Math.floor(y / reach), ck = Math.floor(z / reach);
    let best = out[v];
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (let k = ck - 1; k <= ck + 1; k++) {
      const c = cells.get(key(i, j, k));
      if (!c) continue;
      for (const u of c) {
        if (dist[u] >= best) continue;
        const dx = points[u * 3] - x, dy = points[u * 3 + 1] - y, dz = points[u * 3 + 2] - z;
        if (dx * dx + dy * dy + dz * dz <= r2) best = dist[u];
      }
    }
    out[v] = best;
  }
  return out;
}

/**
 * The area of a mesh within `within` mm of the other surface: each triangle counts with the share of its corners that
 * are (a third for each), sorted into `bins` by `binOf` (given the triangle's middle) when asked for.
 */
export function touchingArea(mesh: Surface, dist: ArrayLike<number>, within: number, binOf?: (x: number, y: number, z: number) => number, bins = 0): { area: number; bins: Float64Array } {
  const P = mesh.positions, T = mesh.triangles, out = new Float64Array(bins);
  let area = 0;
  for (let t = 0; t + 2 < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    const share = ((dist[a] <= within ? 1 : 0) + (dist[b] <= within ? 1 : 0) + (dist[c] <= within ? 1 : 0)) / 3;
    if (!share) continue;
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az, vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
    const s = (share * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)) / 2;
    area += s;
    if (binOf) {
      const k = binOf(ax + (ux + vx) / 3, ay + (uy + vy) / 3, az + (uz + vz) / 3);
      if (k >= 0 && k < bins) out[k] += s;
    }
  }
  return { area, bins: out };
}

/** Squared distance from p to the triangle abc (Ericson, Real-Time Collision Detection 5.1.5). */
export function pointTriangle2(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let s = 0, t = 0;
  if (d1 <= 0 && d2 <= 0) { s = 0; t = 0; } else {
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) { s = 1; t = 0; }
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) { s = d1 / (d1 - d3); t = 0; }
    else if (d6 >= 0 && d5 <= d6) { s = 0; t = 1; }
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) { s = 0; t = d2 / (d2 - d6); }
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); s = 1 - w; t = w; }
    else { const denom = 1 / (va + vb + vc); s = vb * denom; t = vc * denom; }
  }
  const qx = ax + abx * s + acx * t - px, qy = ay + aby * s + acy * t - py, qz = az + abz * s + acz * t - pz;
  return qx * qx + qy * qy + qz * qz;
}

/** What the contact map shows: where the garment touches, where it is close, and past which nothing is measured. */
export interface ContactLevels { touch: number; close: number }
/**
 * Touching is within the clearance and ¾ mm; close fades out 1.5 mm past that. A fitted garment's inside follows a
 * smoothed, sampled seat, so where it rests on the body it is the clearance plus a fraction of a millimetre off it.
 */
export function contactLevels(clearance: number): ContactLevels {
  const touch = Math.max(0, clearance) + 0.75;
  return { touch, close: touch + 1.5 };
}

/**
 * The contact map's colour for a distance, blended over `base` (rgb 0..1): strong red where it touches, orange to
 * yellow fading into the base where it is close, the base past that.
 */
export function contactColour(d: number, levels: ContactLevels, base: [number, number, number], out: number[] = [0, 0, 0]): number[] {
  if (d <= levels.touch) { out[0] = 0.86; out[1] = 0.08; out[2] = 0.06; return out; }
  if (!(d < levels.close)) { out[0] = base[0]; out[1] = base[1]; out[2] = base[2]; return out; }
  const t = (d - levels.touch) / (levels.close - levels.touch);
  // orange (1, 0.5, 0) to yellow (1, 0.85, 0.2), then into the base over the last part
  const r = 1, g = 0.5 + 0.35 * t, b = 0.2 * t;
  const f = t < 0.55 ? 0 : (t - 0.55) / 0.45, k = f * f * (3 - 2 * f);
  out[0] = r + (base[0] - r) * k; out[1] = g + (base[1] - g) * k; out[2] = b + (base[2] - b) * k;
  return out;
}
