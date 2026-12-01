// Stand-in face pieces for the tests and the smoke run, in the frame a
// downloaded relief usually comes in (front +Z, top +Y, back on z = 0). They
// only exercise the fit: real pieces are downloaded models.

import type { Manifold as ManifoldT } from 'manifold-3d';
import { manifold } from '../src/fit.ts';

const recentre = (m: ManifoldT): ManifoldT => { const bb = m.boundingBox(); return m.translate(-(bb.min[0] + bb.max[0]) / 2, -(bb.min[1] + bb.max[1]) / 2, -bb.min[2]); };

/** A shell like a hockey mask, 40 × 48 × 14 mm, open at the back, with two eye holes. */
export async function standInMask(): Promise<ManifoldT> {
  const { Manifold } = await manifold();
  const shell = Manifold.sphere(1, 96).scale([20, 24, 14]).subtract(Manifold.sphere(1, 96).scale([18.2, 22.2, 12.2]))
    .intersect(Manifold.cube([60, 60, 30], false).translate(-30, -30, 0));
  const eyes = [-8, 8].map((x) => Manifold.cylinder(40, 4, 4, 32, false).translate(x, 7, -5));
  return recentre(shell.subtract(Manifold.union(eyes)));
}

/** A handlebar mustache, 42 mm across and 3 mm thick. */
export async function standInMustache(): Promise<ManifoldT> {
  const { CrossSection } = await manifold();
  const c = (r: number, x: number, y: number) => CrossSection.circle(r, 32).translate([x, y]);
  const shape = CrossSection.hull([c(4, -4, 0), c(4, 4, 0)])
    .add(CrossSection.hull([c(3, -6, 0), c(1.5, -17, 4)]))
    .add(CrossSection.hull([c(3, 6, 0), c(1.5, 17, 4)]));
  return recentre(shape.extrude(3));
}

/** A spade beard, 26 mm across, 33 mm long and 4 mm thick, its top edge straight. */
export async function standInBeard(): Promise<ManifoldT> {
  const { CrossSection } = await manifold();
  const shape = CrossSection.hull([CrossSection.circle(9, 48).translate([0, -2]), CrossSection.circle(3, 32).translate([0, -22])])
    .add(CrossSection.square([26, 6], true).translate([0, 4]));
  return recentre(shape.extrude(4));
}
