// The contact map's measuring, off the page's thread: how far each vertex of the
// garment is from the body, and each vertex of the body from the garment.

import { spreadNear, surfaceDistances, triangleGrid } from '../contact.ts';

export interface ContactJob {
  id: number;
  garment: { positions: Float32Array; triangles: Uint32Array };
  body: { positions: Float32Array; triangles: Uint32Array };
  /** nothing farther than this is measured (Infinity is given for it) */
  maxDist: number;
  /** how far through the garment's wall its inside's distances are carried, for the outside to show them */
  through: number;
}
/** `garment`: each garment vertex's distance to the body; `shown`: the same carried through the wall; `body`: each body vertex's distance to the garment */
export interface ContactAnswer { id: number; garment: Float32Array; shown: Float32Array; body: Float32Array; ms: number; error?: string }

self.onmessage = (e: MessageEvent<ContactJob>) => {
  const { id, garment, body, maxDist, through } = e.data;
  const t0 = performance.now();
  try {
    // each garment vertex's distance to the body, and each body vertex's to the garment
    const garmentOff = surfaceDistances(garment.positions, triangleGrid(body, 2), maxDist);
    const bodyOff = surfaceDistances(body.positions, triangleGrid(garment, 2), maxDist);
    const shown = spreadNear(garment.positions, garmentOff, through);
    const answer: ContactAnswer = { id, garment: garmentOff, shown, body: bodyOff, ms: performance.now() - t0 };
    (self as unknown as Worker).postMessage(answer, [garmentOff.buffer, shown.buffer, bodyOff.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, garment: new Float32Array(0), shown: new Float32Array(0), body: new Float32Array(0), ms: 0, error: (err as Error).message } satisfies ContactAnswer);
  }
};
