// Prefitted accessories: a finished part (fitted already, here or elsewhere)
// that only needs painting, recolouring and saving. It is not carved against
// the character and has no magnet pocket cut; it stands on the plate beside
// the character, as it came, so the Paint tab and the export see it whole.

import type { Manifold as ManifoldT } from 'manifold-3d';
import { fromManifold, type FitResult } from './fit.ts';
import type { MagnetVoid } from './voids.ts';

/** The position's name, beside the magnet points and the neck band. */
export const PREFITTED = 'prefitted';

type V3 = [number, number, number];
interface Box { min: ArrayLike<number>; max: ArrayLike<number> }

/**
 * Where a prefitted part stands: on the plate (the character's lowest z), to
 * the +x side of the character (the viewer's right, seen from its front),
 * `gap` mm clear of it whichever way the part is spun. `model` is the part in
 * its own frame, centred on the origin with its base at z = 0, as prepare
 * leaves it. The point's axis is straight up, so the part stands upright.
 */
export function besidePoint(character: Box, model: Box | null, gap = 10): MagnetVoid {
  // the part's reach from its centre in the plane, so a spin never swings it into the character
  const reach = model ? Math.max(...[model.min[0], model.max[0]].flatMap((x) => [model.min[1], model.max[1]].map((y) => Math.hypot(x, y)))) : 30;
  const center: V3 = [character.max[0] + gap + reach, (character.min[1] + character.max[1]) / 2, character.min[2]];
  return { center, axis: [0, 0, 1], diameter: 0, depth: 0, floor: center, wallFaces: 0, mode: 'open' };
}

/**
 * The spin to add to a straight-up point's frame so that a spin of 0 keeps the
 * part turned as it came (frameAt's frame for +z maps x to -y).
 */
export const PREFITTED_SPIN = 90;

/** The part placed by `frame` (column-major 4x4, its own frame → world), whole: no carving, no pocket. */
export function placeAsIs(part: ManifoldT, frame: number[]): FitResult {
  const solid = part.transform(frame as unknown as Parameters<ManifoldT['transform']>[0]);
  const volume = solid.volume();
  const bodies = solid.decompose();
  const count = bodies.length;
  for (const b of bodies) b.delete();
  return { mesh: fromManifold(solid), solid, volumeBefore: volume, volumeAfter: volume, bodies: count, warnings: [] };
}
