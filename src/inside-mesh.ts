// Which points lie inside a closed mesh: a ray up +z from each point,
// counting the crossings with the mesh (odd = inside). Triangles are
// bucketed on an xy grid so each ray only meets the few above its cell.
// Pure, for colouring a part's faces from a slicer's modifier volume.

import type { IndexedMesh } from './stl.ts';

export class InsideTest {
  private readonly cells: Uint32Array[];
  private readonly nx: number;
  private readonly ny: number;
  private readonly x0: number;
  private readonly y0: number;
  private readonly step: number;
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  private readonly mesh: IndexedMesh;

  constructor(mesh: IndexedMesh) {
    this.mesh = mesh;
    const P = mesh.positions, T = mesh.triangles;
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[i + k]); max[k] = Math.max(max[k], P[i + k]); }
    this.min = min; this.max = max;
    const nt = T.length / 3;
    // about a few triangles per cell
    const area = Math.max(1e-6, (max[0] - min[0]) * (max[1] - min[1]));
    this.step = Math.max(1e-3, Math.sqrt(area / Math.max(1, nt / 4)));
    this.nx = Math.max(1, Math.min(2048, Math.ceil((max[0] - min[0]) / this.step) + 1));
    this.ny = Math.max(1, Math.min(2048, Math.ceil((max[1] - min[1]) / this.step) + 1));
    this.step = Math.max((max[0] - min[0]) / (this.nx - 0.5 || 1), (max[1] - min[1]) / (this.ny - 0.5 || 1), 1e-3);
    this.x0 = min[0]; this.y0 = min[1];
    const lists: number[][] = Array.from({ length: this.nx * this.ny }, () => []);
    for (let t = 0; t < nt; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const i0 = this.ix(Math.min(P[a], P[b], P[c])), i1 = this.ix(Math.max(P[a], P[b], P[c]));
      const j0 = this.iy(Math.min(P[a + 1], P[b + 1], P[c + 1])), j1 = this.iy(Math.max(P[a + 1], P[b + 1], P[c + 1]));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) lists[j * this.nx + i].push(t);
    }
    this.cells = lists.map((l) => Uint32Array.from(l));
  }

  private ix(x: number) { return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / this.step))); }
  private iy(y: number) { return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.y0) / this.step))); }

  contains(x: number, y: number, z: number): boolean {
    if (x < this.min[0] || x > this.max[0] || y < this.min[1] || y > this.max[1] || z > this.max[2] || z < this.min[2]) return false;
    // a tiny fixed offset keeps the ray off shared edges and vertices of a regular mesh
    const px = x + 1.37e-5, py = y + 2.11e-5;
    const P = this.mesh.positions, T = this.mesh.triangles;
    let crossings = 0;
    for (const t of this.cells[this.iy(py) * this.nx + this.ix(px)]) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const ax = P[a] - px, ay = P[a + 1] - py, bx = P[b] - px, by = P[b + 1] - py, cx = P[c] - px, cy = P[c + 1] - py;
      const w0 = bx * cy - by * cx, w1 = cx * ay - cy * ax, w2 = ax * by - ay * bx;
      if (!((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0))) continue;
      const sum = w0 + w1 + w2;
      if (sum === 0) continue;
      const zHit = (w0 * P[a + 2] + w1 * P[b + 2] + w2 * P[c + 2]) / sum;
      if (zHit > z) crossings++;
    }
    return (crossings & 1) === 1;
  }
}
