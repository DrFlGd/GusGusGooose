# Goose accessory plan: direct design vs. fitting app

As of 2026-11-02. Living copy: https://claude.ai/artifact/3WQUf99taiT81J6bEGb799

## Summary and recommendation

Build Option B as a small tool, and use Option A inside it: once the app can fit any accessory to the goose, Claude can design new accessories as plain STLs and let the app do the mating and magnet pockets. The two options are not rivals; B is the fitting step that A needs anyway.

The core of B is a few hundred lines on top of the Manifold library, which does robust mesh booleans and solves the hardest problem (non-manifold STLs breaking the subtraction) for free. The first useful version is a command-line script; the point-and-click placement UI comes after, once the fitting pipeline prints well.

The risks that matter are tolerance and magnet fit, not the booleans. Both are settled by a calibration print in the first week.

Decisions so far (2026-11-02):

- Go with Option B, Option A rolls in later.
- The goose base model is bundled in the app, not loaded each time.
- The goose STL already has the magnet voids cut; the app derives the mating magnet locations from those voids.
- Accessories can be painted before export, which means 3MF export for multi-colour slicing.

## Option A: Claude designs accessories directly

This works, but only as parametric code, not by sculpting. Claude cannot model a sculpted shape like the goose itself, but can write CadQuery or OpenSCAD scripts for hats, glasses, scarves, bow ties, capes, crowns, and similar accessories, render them, look at the render, and iterate. The mating surface comes from the same boolean against the goose STL that Option B needs, so that fitting code gets written regardless.

**Workflow**

1. Jerred sends the goose STL plus the magnet size.
2. Claude reads the magnet points from the goose voids and records them once as a fit profile.
3. For each new accessory Claude writes a parametric script, subtracts the goose, cuts the pocket, and sends back an STL plus a render.
4. Jerred prints, says what is off, and the numbers get adjusted.

**Where it is strong**

- Geometric and stylised shapes come out clean and are easy to resize or restyle.
- Every accessory is a script, so a tolerance change regenerates all of them.
- No app to maintain.

**Where it is weak**

- Organic or character shapes (a tiny goose-sized teddy bear, a fish in the beak) are not something Claude can author convincingly; those still come from Jerred or from downloaded models.
- Each round trip goes through a print, so iteration is slow without the fitting tool to preview the mate.
- The magnet-point profile would live in scripts, which is the same data Option B stores in a config file. Doing B first means A reuses it.

## Option B: the fitting app

A browser app, no install: drop in an accessory STL (the goose is built in), drag the accessory onto one of the four magnet points, press Fit, download a print-ready STL. The whole pipeline runs locally in the page, so nothing is uploaded anywhere.

**Suggested stack**

| Layer | Choice | Why |
| --- | --- | --- |
| Booleans | [Manifold](https://github.com/elalish/manifold) (manifold-3d, WASM) | Guaranteed-manifold output, fast, official JS and Python bindings; the same engine OpenSCAD now uses |
| 3D view and placement | [three.js](https://threejs.org/) + TransformControls | Free orbit camera, drag/rotate gizmos, STL loader and exporter |
| Surface snapping, offsets | [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | Fast closest-point and raycast queries on the goose, used for snap-to-surface and the clearance offset |
| Mesh repair fallback | Python: trimesh + pymeshfix | Only for STLs Manifold refuses; run once offline, not in the app |
| Language and build | TypeScript, Vite, single static page | Deploys as one folder; testable headlessly with Playwright |

The alternative is a Blender add-on. It gets the viewport and gizmos for free, but Blender's exact boolean is slower and less robust than Manifold on messy STLs, and every user needs Blender installed. Only worth it if Jerred already lives in Blender.

**Workflow in the app**

1. The goose ships inside the app with its magnet voids already cut. On first run the app finds the four cylindrical voids (beak, head, left wing, right wing) and reads off each one's centre, axis, diameter and depth; Jerred only adds polarity. Saved as a small JSON fit profile, rebuilt only when the goose model changes.
2. Load an accessory STL. Pick a magnet point; the accessory snaps there with its local down axis aligned to the goose normal, sunk 1 to 3 mm into the goose surface.
3. Nudge with the gizmos (slide along the surface, spin about the normal, adjust sink depth). The app shows the overlap in red so you can see what will be carved.
4. Press Fit. The app offsets the goose outward by the clearance, subtracts it from the accessory, then subtracts a magnet pocket cylinder centred on the magnet point along the normal.
5. Check the result (overlap preview goes away, pocket visible), export the STL. Optionally export the goose-side pocket too for a new goose print.

**What Fit does, step by step**

1. Convert both STLs to Manifold objects. If the accessory is not manifold, try Manifold's merge and, failing that, flag it for the offline repair step.
2. Build the clearance offset of the goose: a signed-distance field from three-mesh-bvh, then Manifold `levelSet` at distance = clearance. Only the region near the accessory needs to be sampled, which keeps it under a second. (The Phase 1 script approximates this with a union of 14 shifted copies; the SDF version replaces it with the BVH.)
3. `accessory.subtract(gooseOffset)`.
4. Pocket: a cylinder mirroring the goose void (same axis and diameter, plus the radial and axial clearance from the profile), open to the mating face so the two magnets sit face to face. Subtract it. Optionally add a 0.3 mm chamfer on the pocket mouth so the magnet starts straight.
5. Sanity checks: result is one connected body, pocket floor thickness is above 0.8 mm, bounding box did not collapse. Export binary STL.

## Option B: key technical risks

The booleans are the least risky part. Fit and tolerance are what will decide whether the first print snaps on or rattles.

| Risk | What goes wrong | Plan |
| --- | --- | --- |
| Non-manifold STLs | Sculpted or downloaded models have holes, self-intersections or flipped normals; a boolean on them produces garbage or fails | Manifold refuses bad input instead of guessing, so failures are visible. Repair path: Manifold merge first, then an offline pass with pymeshfix. The goose export from the slicer-ready STL is likely already clean |
| Clearance offset | Subtracting the raw goose gives a zero-clearance fit that will not seat after printing; naive vertex-normal offsets tear at sharp creases (beak edge, wing tips) | SDF level-set offset, which handles creases correctly. Clearance is one number in the fit profile, calibrated by print, starting at 0.2 mm |
| Clearance vs. grip | Too much clearance and the accessory wobbles on the magnet; too little and it rocks on a high spot | Calibration print: one small test puck per magnet point at 0.1, 0.2, 0.3 mm. Pick per point, since the beak and head curvatures differ |
| Magnet pocket sizing | Pockets print undersize (first-layer squish, elephant foot) or oversize (glue needed, magnet proud) | Mirror the goose void, which already fits the magnet, plus 0.1 mm axial clearance as the starting guess, tuned by the same calibration print. Pocket opens on the mating face so the magnet is captured by the goose surface once seated |
| Polarity | A new accessory repels instead of attracts | Fit profile stores each goose magnet's outward pole; the app labels the pocket face with an embossed N or S so you orient the magnet before gluing |
| Thin walls after the cut | A small accessory loses most of its base to the subtraction, leaving a shell too thin to hold the pocket | Sanity check after Fit: minimum thickness around the pocket, warn under 0.8 mm. Fix is to sink the accessory less, or add a base plinth before fitting |
| Printability of the cut face | The carved surface is concave and cannot be the build-plate face without supports | Export with the mating face down anyway for most pieces; the concavity is shallow. For deep cuts the app can also add a flat skirt around the pocket for the first layers |
| Mesh resolution | Goose STL at slicer resolution is 100k+ triangles; an SDF over the whole thing is slow in a browser | Sample the SDF only in the accessory's bounding box plus margin, and crop the goose to that region with a box intersection before the boolean |
| Paint resolution | Fine paint regions need enough triangles to follow; a flat face painted half red and half blue is only two triangles | The brush splits faces as it goes, or the model is refined before painting, otherwise the colour boundary snaps to the nearest existing edge |

## Option B: phased milestones

Each phase ends with a print, not a demo: the gate on each phase is what has to seat on the real goose before the next phase starts. Phase 1 is the first thing you can use; phases 1 and 2 are the same code, the UI just drives it.

| Phase | When | Work | Gate |
| --- | --- | --- | --- |
| 0. Calibrate | Week 1 | Test pucks per point; pick clearance and polarity | A puck seats at all 4 points |
| 1. Headless fit | Weeks 1 to 2 | Script: goose + accessory STL + point in, fitted STL out | A refitted accessory prints and seats |
| 2. Placement UI | Weeks 3 to 4 | Browser viewer, snap to point, gizmos, Fit, export, first paint brush and 3MF export | A new accessory fitted with no code changes |
| 3. Polish | Week 5 on | Import and prepare downloaded models, clothing, coloured goose, polarity marks, batch fitting, thickness check, repair path | Jerred's call per feature |

- **Phase 0, calibrate.** Generate a set of small test pucks (one per magnet point, three clearances each, pocket sizes stepped by 0.1 mm). Jerred prints them and says which seats and grips best. The four points, axes and pocket dimensions come from the goose voids automatically; the print only settles clearances and polarity. Output: the fit profile JSON.
- **Phase 1, headless fit.** A script that takes the goose, an accessory STL, a magnet point name and a transform, and writes the fitted STL. Tested first by re-fitting an existing accessory and checking it matches the original within the clearance. Output: a fitted print that seats.
- **Phase 2, placement UI.** The browser app around that script: load, snap to a point, nudge with gizmos, overlap preview, Fit, export. Output: a brand-new accessory fitted without touching code.
- **Phase 3, polish.** Whatever the first real uses ask for: embossed polarity marks, batch fitting of several accessories, minimum-thickness warnings, goose-side pocket export, the offline repair path for messy downloads.

**Painting before export.** After Fit, a brush tool colours faces of the accessory in the viewer, with a palette of filament colours and a bucket fill bounded by sharp edges. STL cannot carry colour, so painted models export as 3MF, which Bambu Studio, PrusaSlicer and OrcaSlicer read as paint-on colour regions for multi-material printing (plain STL export stays for single-colour parts). Painting happens after Fit so the cut and pocket faces exist to be painted, and the brush uses the same BVH as snapping. Landing: a first brush and 3MF export in Phase 2, fill and edge-aware tools in Phase 3. Done 2026-11-03 (later): tilt as well as spin, set by rotation rings on the model or sliders, and a fill of a hollow underside that finds the cavity's floor (a hat's crown opening) and fills it to a set depth under the walls. Done 2026-11-03: a 3MF's own colours (filament slots, slicer paint, material groups) are kept as Manifold material runs through fit and wrap and come out on the export; a focus view hides the goose while painting; Split by colour turns the paint into one body per colour (a skin under each colour's faces, the rest the base colour) in one 3MF, for slicers that want parts. Done 2026-11-03 (later still): the bucket fill (connected faces of one colour, bounded by creases over a set angle), a corners tool and a text stamp, both of which work in screen space: the part is drawn once more off screen with each face's index as its colour, so the faces under the polygon or the letters are exactly the ones in view, a face counting as covered when more than half its pixels are; the eye pin channel through the head is plugged flush in the eye colour in the bundled goose (the printed eyes sit flush, so no domes are modelled; Jerred, 2026-11-03), so a hat over the eyes no longer opens the holes; and the panel was reworked into numbered steps with a number box beside every slider.

## Accessory models: downloaded, not generated

Accessories built from primitives (cones, spheres, tori) look crude next to
the goose, so the library is made of downloaded models: hats, scarves,
glasses, holiday items from Printables, Thingiverse, MakerWorld, Thangs or
Cults3D, kept with their licence in `accessories/<name>/`. The app's job is
to make any such model fit fast:

1. **Import** STL, OBJ or 3MF (several parts are joined), by file picker or drag and drop.
2. **Prepare**: choose the side that meets the goose, scale to a width (or a factor, for models in inches), centre on the whole model or its bottom face, and add a plug of solid material under hollow models so there is something to carve and to hold the magnet.
3. **Place and fit** at a magnet point as before, then paint and export.

**Clothing.** Shirts, sweaters and coats follow the body instead of a
magnet point and need no magnets. The goose is sampled as a radial profile
around a vertical axis through the body; sweeping that profile downward
(each section grows to contain everything above it) gives the smallest
shape a rigid garment can slide down over, with no undercuts near the hem.
The garment is that shape offset by a clearance (inside) and by clearance
plus wall thickness (outside), lofted into one shell between a hem and a
neck height. The collar has two modes: *tilt* (default) follows the body
below the neck and opens at the front where the head and beak pass, so the
garment goes on tilted, beak first; *drop* makes every section clear the
head and beak so it drops straight on, at the cost of a front wall that
stands about 25 mm off the chest. A downloaded garment is handled the same
way: its vertices keep their height fraction, angle and distance from the
garment's own inner surface and are re-seated on the goose's profile, then
the drop-on solid is subtracted so it is hollow and slides over the head.
Ribs, buttons and collars survive the stretch; sleeves come along as bumps.
Closed bottoms (pen-pot garments) are cut off, and the top of the model can
keep its proportions while the rest stretches to the hem.

The generated shirt is the base design with options layered on it, as
Jerred suggested on 2026-11-03: neckline (V, scoop or crew, depth and
width, at the front, which is found automatically from where the head is),
a collar tube, fabric (ribbed knit or quilted puffer rows), buttons and a
placket, a ribbed hem band, and painted stripes. Each is a small bump on
the garment's radial profile or a cut, so they are cheap and never break
the drop-on shape.

**A leaning axis.** The goose's neck sits well forward of the body's
centre, so a garment built around a vertical axis through the body has its
collar behind the neck. The garment is now built in a sheared frame in
which the line from the body's centre at the hem to the neck's centre at
the collar is vertical, and sheared back afterwards: the collar is centred
on the neck and the garment slides on along that lean (the `axisToNeck`
option, 0 to 1). Horizontal sections are unchanged by the shear, so the
profile, clearance and collar all work as before.

**Lining up a wrap.** The loaded model is shown as a ghost where the wrap
will put it (turned to face the front, scaled to the body's mean radius,
leaned), and can be turned about its axis, shifted, limited to a band of
its height and cropped on each side before wrapping; the rest is cut away.
A *liner* puts a smooth shell of the body's drop-on shape under the model,
moving it out by the same amount, so a thin or noisy mesh (the polo's fine
knit) has solid material behind it instead of slivers where the carve
grazes it. The front is oriented by the lean itself, not by where the head
sits in the sheared frame, where it can end up behind the axis. The
model's reference radii (its own inner and outer surface per angle and
height band) are measured on exact sections through each band's centre
and read with bilinear interpolation, so the seat does not step from band
to band (horizontal stripes) or crumple where a band had few vertices
(the polo's chest). Coarse parts of a model (sleeves, collars) are
refined before mapping so their long triangles do not kink. Whether a
model is a shell or a solid is read from its sections too: a shell has
rings through most of its height. A pen pot's closed bottom is cut off
where its cavity starts (the first section with a hole), not where the
section falls below a share of its hull, which on the thick-walled hoodie
cut 9 mm into the sleeves and left them ragged; and the inner reference
is floored at half the band's median outer radius rather than a share of
the bin's own, so a sleeve or pocket standing out from the body no longer
steps the wall along its outline (Jerred, 2026-11-03 04:05). A *neck
spread* opens the collar out from the neck and chest by a set amount,
blended in over the top of the garment, for shirts and wraps alike.

**The natural fit (Jerred, 2026-12-01).** The wrap moves every vertex of
the model: it scales width and height apart (a hoodie x0.92 by x0.61),
leans it 29 degrees to the neck and re-seats it on the body's radius for
each angle and height, which is 30 mm at the chest and 80 mm at the tail.
Sleeves, pockets and folds are stretched with it, and the radii read from
tables show as bands. The natural fit (`src/natural-fit.ts`) keeps the
model as its designer made it and changes only what the goose needs:

1. Place. One scale for all three axes, upright, its axis through the
   centre of the neck, its front to the goose's front, its bottom edge at
   a set height (40 mm) and the largest size that keeps its top under
   another (124 mm), or a size typed in. A plain band of its height can be
   squeezed (a shirt's torso), with eased ends, so the rest keeps its
   proportions.
2. Carve. The drop-on shape of the body about that axis (every section
   swept down, plus the clearance) is cut out of the model, so it slides
   on from above.
3. Ease out. Where that shape plus the least wall passes the model's own
   outside, the wall is moved outward along its radius by just the
   shortfall, blurred over about 5 mm so nothing steps, and read with a
   cubic spline. On the sample garments this touches about a third of the
   surface; the front, the sleeves and the collar do not move.
4. Open. Past a limit (4 mm by default) the wall is cut away instead, with
   a rounded outline, so the back and tail come through: *back open*. With
   no limit the wall is carried out over the tail: *cover the back and
   tail*, which keeps the garment closed but stretches the back.

Grab handles (Jerred, 2026-12-01: "grab an area and slide it up or down
the goose model, like literally pulling the fabric around the model", and
"click a section to keep more or less in place and stretch areas more
around it"). A handle is a place on the garment as it stands before
fitting (angle from the front, height, patch size) with two things it can
do:

- Pull. Before anything is measured, the patch is slid in angle and
  height by the set millimetres; the fabric round it follows with a
  smooth falloff that is wider for a longer pull, the side it moves toward
  bunches up without folding, and the top and bottom edges stay. The carve
  and ease then run on the moved model, so the fit holds.
- Keep its shape. After the ease, the patch is put back in the shape it
  had and laid on the body as one rigid piece (the rotation between the
  planes through it before and after), blended into the wall round it; the
  moved model is then measured again and eased where the wall came out
  short. It is off by default: on plain stretched fabric it shows as a
  slight island, so it is for features (a hood's lip, a pocket, a badge).

In the app a handle is made with *Grab a part* and a click, and its dot is
dragged over the garment to set the pull. Handles are saved with the build.
Not done: the fabric does not move live under the pointer, and handles
belong to the natural fit only.

Apply, and handles that hold (Jerred, 2026-12-01: "the lag between moving
and seeing the outcome is too long ... select an area, move the point and
show the distance it moves and then click apply", and "when the second is
moved it moves the position of the first"). Nothing is fitted while handles
are set: a ring stays on the part held, the dot goes where the part is to
go with a line between them, the distance shows beside the cursor and on the
handle's row, and *Apply* runs the one fit. Pulls are no longer simply
added. A pull's ring reaches well past its patch (2.2 times the slide), so a
second pull dragged the first handle's fabric along; now every pull gives
way round the other handles, down to nothing on their patches, so each
handle's patch goes exactly where that handle says and the fabric between
two handles takes the difference (`pullOf`; a note warns when two handles
are slid closer than the fabric between them can gather). A handle that is
not slid therefore holds its part while the others pull, and a handle put
on fabric the others have already slid starts with that slide, so it holds
the fabric where it is now. (Weighing the plain pulls so they add up right
at each handle was tried first: the rings grow with the weights and it does
not settle.)

The model's colours ride through as they do in the wrap, the halves split
the same way, and the ghost shows the placement before fitting. A build
saved before this opens with the wrap it was made with. The collar hole is
the neck's, so the garment goes on tilted, beak first, as shirts do; the
*drop* collar or split halves avoid that. The same three steps along
another direction are the plan for other clothing: forward for aprons and
masks, none for shoes.

**The neck, the head's way in, and form fit (Jerred, 2026-12-01).** Three
things the natural fit did not take from the settings above it, which made
them look broken:

- *Extra gap at the neck* and *Spread the collar* now act on the seat: its
  top rows (the spread's height, measured down from the model's top edge)
  grow all round by the gap, and open out to the spread at the very top.
  Room made this way is always eased, never cut open, so the collar stays.
- The collar that clears the head has a second form, *room behind the
  neck*. Dropping straight on needs the head's and beak's whole outline
  round the neck, which pushes the front out to the beak's tip. Instead the
  garment is held forward by the head's overhang (28 mm on the goose) while
  it comes down over the head, then slides back onto the neck: the seat is
  the union of the head moved back by that much, the neck ring swept along
  the slide, and the body below, so all the extra room is behind the neck
  and the front is the model's own. Checked by moving the fitted garment
  along that path against the goose (`passage` in the result says how far
  forward and how high the slide is).
- *Form fit* follows the body as it is at each height instead of the
  swept-down seat, so the wall is eased only where the body is at that
  height and tucks in under the tail; with the split it comes in halves.

**The split: halves in the 3MF, the bridge, and placing the cut (Jerred,
2026-12-01).**

- "It does embed magnets but it still remains a single piece." The cut and
  the two STL files were right, but the garment shown, painted and written
  to the 3MF was the uncut solid with the pockets shut inside it. The
  garment's mesh is now the two halves side by side (`meshOfHalves`; the
  engine cannot hold that as one solid, it joins halves that touch), the cut
  plane travels with it (`splitPlane`), and the 3MF export divides the
  painted mesh at the cut into two objects (`halvesOfMesh`: whole bodies by
  the side they lie on, so paint and faces stay together). If a slicer asks
  whether to load the file as one object with several parts, the answer is
  no.
- "Sometimes when form fitting there is a bridge across the bottom." A
  model with a closed bottom has it cut off, but the cut was made a fixed
  step past the last section found filled, which left a film of the floor
  for a floor of 0.8 or 1.2 mm, or any floor once the model was scaled. The
  drop-on fit carves everything under the body, so the film never showed;
  form fit carves only the body's own outline at each height and left the
  rest of it as a flat bridge under the body. The floor's top is now found
  to a hundredth of a millimetre (`floorHeight`) and the whole floor goes.
- "I should also be able to choose the placement of the split in case it
  doesn't fit straight up and down ... both position and angle." The cut
  (`splitCut`) can be moved across itself, turned about the upright and
  leaned, about the garment's axis at mid height: *Move the cut*, *Turn it*
  and *Lean it* under *Split in two with magnets*, for shirts, the wrap and
  the natural fit alike. The magnets are placed where the wall crosses the
  cut as placed. The cut shows in the view as a sheet until the garment is
  made with it, and again whenever one of the three is changed.
  The axis runs through the neck, which low down is outside the body's
  section, so directions that meet no body stay empty (`bodyEnvelope`).

**The cut on its own, magnets where they fit, and placing both by hand
(Jerred, 2026-12-01, evening; 0.9.0).** After 0.8.0: "I get a single stl no
matter what ... despite showing the cut plane it doesn't cut", "magnets
should only be placed when the model has thick enough sections", "the count
should be a target, perhaps a view that shows the cross section and I can
place the magnets manually", "grab and drag the plane using controls on the
goose", "the cut is being applied every move".

- **The cut does not depend on the magnets.** `splitGarment` used to give
  up, and hand back the whole garment, when it found no place for a magnet.
  It now always trims the garment into two parts; only a cut that misses the
  garment (an empty section, or a half of no volume) leaves it whole, and
  says "NOT split". The result carries the cut's frame (`SplitCut`: `pivot`,
  `across`, `rise`, `normal`), the section (`CutSection`) and the magnets as
  placed (`SplitSite[]`).
- **Where a magnet fits.** The section is taken flat: `u` along the level
  line of the cut, `v` up it, from the cut's pivot (`cutPoint` goes back to
  the world). `outline` is the wall where the cut goes through it. `room` is
  where a disc's centre may be: the wall as it is at the cut and at the
  pocket's depth plus 0.8 mm either side, drawn in by the disc's radius plus
  0.6 mm. So a 3 mm disc needs 4.2 mm of wall (`magnetWall`), and a pocket
  never breaks out of a face. `planSites` puts up to the count asked for on
  each seam, spread along it and at least a disc and 2 mm apart, and drops a
  place that would be far from its turn on the seam; the note says how many
  were wanted and how many fit, and what a disc needs when none did.
  *Add a round pad outside the wall* (`splitPads`) gives a thin wall a boss
  to hold the magnet, as before but asked for.
- **Magnets by hand.** `splitSites` is a list of `[u, v]` on the cut; each
  is kept where it has room (or as a pad, with pads on) and the note counts
  those left out. The app's *Show the cut flat* (`src/web/cut-view.ts`) draws
  the wall, the room in green and the magnets: a click adds one, a click on
  one takes it away, a drag moves it. A change of split direction clears
  them; they are saved with a build.
- **Cut again.** Every garment result holds a `CutKit` (`recut`): the whole
  garment before the cut, the frame it was cut in, its hem and neck. The app
  keeps it and cuts the garment shown again in a second or two, without
  fitting it again (*Cut again*, the flat view's *Cut with these magnets*).
  Moving the cut only moves the sheet: the loaded model's standing place is
  measured once and remembered (`frameNow`), not on every change.
- **In the view.** The sheet stays while the garment is split, with three
  knobs: the middle slides the cut, the top leans it, the side turns it
  (signs: Move grows along minus the normal, Lean takes the top that way,
  Turn takes the side knob that way). On the garment a blue line marks the
  cut and rings the magnets; *Show the two halves pulled apart* draws them
  18 mm apart in two shades.
- **Files.** The 3MF's two objects are set 12 mm apart along the level part
  of the cut's normal, so a slicer shows two pieces. On the desktop the two
  STL files come from one Save dialog (`export_file` remembers the folder,
  `export_beside` writes the second there; the second dialog used to open
  with no parent window and could sit behind the app).
- **The film under a thick model in form fit.** A model whose inside is a
  bore with a closed bottom that is not flat kept a sliver of that bottom
  after the floor was cut off (the 100 mm hoodie's flat plate under the
  chest). The natural fit now walks each direction top down and takes what
  is left of an inner floor back to the wall line (to the body's outline in
  form fit, right through in the lowest 3 mm), in both fits.

**A coat cut for another body (Jerred, 2026-12-01).** The raincoat stands
18 to 26 mm off the chest: it is made for a chest 30 mm in front of its
neck, the goose's is 8 to 15 mm, and the natural fit keeps the model's shape
and never draws a wall in. *Shift its axis* y -22 puts its front on the
chest by hand.

**Drawing loose fabric in (Jerred, 2026-12-01, night).** `drawIn` (mm, 0 =
never), `drawWhere` (`front`, fading out between 70 and 120 degrees off the
way the goose faces, or `all`) and `drawEase` (1 mm) in the natural fit. The
push field becomes signed: where the model's inside stands off the seat, the
wall moves in by what is free there (inside to the ease off the seat, outside
to a wall's thickness off it), capped at the limit, zero wherever the body
needs room or no body lies that way. The field is the least over the blur's
reach and then blurred, so it never exceeds what is free; places with no
garment take the value of the nearest garment above or below, so the hem and
collar edges come in with their wall. A move inward is eased over a reach
longer than itself, so nothing crosses the axis. The seat is the one that
drops on, so a drawn-in garment still goes on, except that with the collar
that tilts on nothing has checked the head against the smaller neck hole: the
notes say so unless the garment is split. On the raincoat the front goes from
18 to 26 mm off the chest to 2 to 5 mm.
With form fit the wall is drawn in to the greater of form fit's seat and the
seat that drops on (0.9.1): form fit's seat is the body at each height alone,
empty toward the front under the chest, which left the hem standing out below
a front that had come in (Jerred's puffer, 2026-12-02).

**The Clothing tab in groups (Jerred, 2026-12-01, night).** "Can you make
the UI more intuitive? Potentially adding tabs with settings grouped to help
with the wall of settings ... we may add more settings/features."

- Step 1 chooses what is made (`clothMode`: a shirt made here, or the loaded
  model; loading a model chooses the second, clearing it the first, and
  `makeGarment` sets it, so a saved build opens in its own). Step 2 shows one
  group of settings at a time (`clothGroup`): Shape or Fit, Neck, Fabric
  (shirt), Adjust (model), Split.
- A field says what it is for with `data-for="shirt natural wrap"` (any of
  the three); `updateClothPanel` hides the rest (`.not-for`). A new setting
  goes into the group it belongs to with its `data-for`, and a new group is
  one more button in `#cloth-groups` and one `.cloth-group`.
- Explanations live in `details.help` at the foot of a group, closed. Option
  texts are short; what they left out is in the help.
- The make bar (`.make-bar`) is sticky at the bottom of the column, with the
  one button for what is being made and the result.
- Every input kept its id, so saved builds read and write the same fields.
  The hem and neck rings hide for a naturally fitted model, which does not
  use them; the split's fields hide until a split is chosen.
- The run-throughs reach a control through its group's tab, as by hand
  (`GROUPS` in `scripts/natural-smoke.mjs`).
- Not done: the Accessory tab keeps its numbered steps; the same pattern
  fits it if it grows.

A model loaded on the Clothing tab is a garment: no puck is added under it
(the puck was being fitted along with it), the status says what to do next
there, and the Positions list and magnet markers are hidden on that tab.
Opening the Accessory tab with nothing fitted turns it back into an
accessory.

**The engine's memory (2026-12-01).** Manifold's solids live in the WASM
heap and are only given back when their handle is deleted; left to the
garbage collector that comes far too late for a million-triangle garment,
whose second or third fit hit the 4 GB limit ("memory access out of
bounds", "table index is out of bounds"). Every pipeline now runs in a
scope (`scoped`, `scopedNow` in `src/fit.ts`) that deletes whatever it made
on the way and keeps only the solids its result holds; the app releases a
solid when it replaces it (`retire`). Rules: a scope must wait on nothing
but the engine (no timers, no files), and a result that is only looked at
(a cropped copy for a preview) is released by whoever asked for it.
`window.engineHandles()` in the app's console counts solids made, given
back, and made outside any scope.

**Split halves (Jerred, 2026-11-03).** Any garment can be cut in two along
a plane through the leaned axis, left/right or front/back, with disc-magnet
pockets (3 x 1 mm by default, 0.3 mm of play) facing each other across each
seam. Where the wall is thinner than the magnet needs, a small round pad is
added on the outside of the seam first. Because the halves clip on, the
drop-on constraint can be dropped: the *form fit* option follows the body
as it is, into the chest and under the tail, with only the clearance
around it.

**Repair on import (Jerred, 2026-11-03).** A model that Manifold refuses
(the old puffer: edges shared by three faces) is rasterised into a voxel
grid by ray winding, blurred once, and its surface re-extracted with
Manifold's level-set marcher, then simplified by a third of a voxel so the
rebuilt mesh is not ten times heavier than it needs to be. The pitch
defaults to about 1/160 of the model's size (0.4 to 1.5 mm) and can be set
down to 0.3 mm for more detail (about 40 s for the puffer). Hollowing the
stretched rebuild then crashed inside manifold-3d 3.1.1 ("memory access out
of bounds" in the boolean, erratically, depending on the exact meshes);
3.5.4 does the same boolean in under a second, so the dependency was
bumped. The shear is applied as an affine transform rather than a
per-vertex warp callback, which is cheaper on large meshes.

## Pictures, the neck and small models (Jerred, 2026-11-03)

Prompting an AI for accessory models gave low-fidelity meshes, so the
richer route is 2D: a picture or a vector drawing, which image models and
clip-art sites do well, turned into a flat accessory. The image pipeline
is vendored from Print Factory (`src/vendor/`, MIT): decode, drop the
background by the border colour, k-means in OKLab to a few colours, clean
the labels, trace each colour and the silhouette with marching squares,
simplify. An SVG is parsed without the DOM and keeps one region per fill.
`buildFlat` scales the silhouette to a width, extrudes it to a plate, and
lets each colour into the face as an inlay (smallest regions last so
details win), tagging each with its material so the result goes through
fit, paint and export like an imported 3MF. The mount is a puck behind the
plate (flat) or, standing (rotated so the picture is vertical with its
front away from the goose), behind it or under its bottom edge (see the
next section), or the plate itself; the
model slides so the mount is at the origin, where the fit cuts the pocket.
Defaults follow the point: standing on the head and facing the beak (the
spin is set from the head-to-beak direction), flat elsewhere with the puck
at the pole of inaccessibility of the outline; the puck's diameter is the
magnet's plus 4 mm and its height the magnet's thickness plus 2.

**The neck band.** The head is wider than the neck, so a ring cannot
slide on; the band is a C: the neck's outline at three heights across the
band's height, unioned, offset by the clearance and again by the wall,
extruded, with a slot cut at the back whose width is a share of the neck's
width (0.85 by default; the arms flex apart to snap it on). The accessory
sits at the band's front, a synthetic magnet point whose axis is the
forward direction, with no pocket; it is carved against the goose and the
band as one solid, then two tabs on the band (found where the outline
crosses the lines either side of centre, since the front is round) get
matching slots in the accessory's back. The band is returned untouched and
exported as its own part (a second STL, or a second part in the 3MF).

**A puck for small models.** `prepareAccessory` can add a puck under the
model at the deepest point of its outline from above (a sword's guard) and
slide the model so that point is the origin; `holdsMagnet` probes a
cylinder of the magnet's size plus walls at the origin and the app adds the
puck only when that probe is not solid, unless told always or never. The
accessory view lets any mount be moved by clicking the model: the click is
taken into the model's frame and becomes the puck's or the picture's mount
offset, or, for a plain model, a slide of the model over the magnet.

## Print Factory's shell, Prepare image, and mounts per position (Jerred, 2026-11-03, evening)

Jerred asked for four things after trying the picture accessories: adopt
the Print Factory GUI (it is built for exporting print models), bring
over its image editing, let each position choose how the puck meets the
model, and fix the eyes, which still sat a few mm proud. What changed:

- **Layout.** The page is Print Factory's shell: a top bar (title, mode
  tabs, light/dark), then three columns: settings, the view, export. The
  app is exactly the window's height with overflow hidden, and each side
  column scrolls on its own. The old double scroll came from the canvas:
  `setPixelRatio` plus `setSize(w, h, false)` left its CSS size at its
  buffer size (w × the pixel ratio), so the view could scroll and push
  the settings off. Now the canvas is sized by CSS to fill the view and a
  `ResizeObserver` sets the buffer. The view has buttons for iso, front,
  side and top views (taken from the goose's own forward direction, since
  it is turned on its base), Fit, and Hide goose, which replaces the two
  tick boxes. Export (3MF with colours, STL, split by colour) is always on
  the right and says what it will give.
- **Prepare image.** Print Factory's dialog, ported to plain DOM
  (`src/web/prepare-image.ts`): original and result side by side, remove
  background with a tolerance, colours, a chip per colour to drop it,
  one colour only, smoothing, specks, exposure, contrast, saturation, and
  Ctrl + scroll zoom. Confirm traces with exactly those settings; Adjust
  reopens it on the same picture. One change to the vendored `quantize`:
  it learns the palette from flat pixels only (four neighbours opaque and
  within 0.04 in OKLab), falling back to all pixels for noisy photos.
  Without it, asking for two colours on a smooth-edged red heart with a
  black centre spent one colour on the pink blend along the edge and
  merged the black into the red.
- **SVG orientation.** `parseSvg` already turns the page's y-down into
  y-up; the app flipped it again, so every SVG came out upside down (the
  candy cane's hook at the bottom). Fixed, and the smoke test now checks
  the hook is at the top.
- **Mounts per position.** A picture's puck is parallel (the picture lies
  on the goose, puck under its back) or perpendicular (the picture
  stands); a standing picture's puck joins its back (it rests on the goose
  behind the picture, let 1.5 mm into it at its bottom, and the picture
  stands just in front) or its bottom edge. A model's puck joins its
  underside or its back (measured on a strip of the model's lowest slab at
  the puck's x, so the puck meets material). The head starts with a
  standing picture and its puck behind, turned to face the beak.
- **Placement per position.** Sink, spin, tilts, slides, the mount and a
  moved magnet are kept per position: going to another position starts it
  from its own defaults (sink 0 and no magnet on the neck) and coming back
  restores what was set; a new model clears them all.
- **Blind slots.** The tab slots no longer go through: each stops 0.8 mm
  short of the accessory's front, measured with a probe along each tab,
  and the tabs are shortened to the room left (both the same), or left off
  with a note to glue when even 1 mm will not fit. The fit carves against
  the band without its tabs and returns the band with the tabs at the
  length used; the view shows that band after the fit.
- **Eyes.** The plug was cut flat 0.3 mm past each mouth, but the channel
  meets the head at a slant: one side of the rim is 2.3 to 2.7 mm higher
  than the other, so the flat end stood proud of the low side. Each half
  of the plug is now capped to the head itself: 48 rays along the channel
  just outside its wall find the rim, a plane is fitted, and the cap
  follows that plane plus each ray's difference from it, 0.03 mm out.
  Sections through both eyes show the caps running rim to rim.

## Paint inside faces and image stamps (Jerred, 2026-11-03, night)

Jerred asked for "the mid-triangle painting method" (how Bambu Studio paints:
colours inside a triangle, without remeshing) and for placing images on the
model in paint mode.

- **The slicers' format.** Bambu Studio, OrcaSlicer and PrusaSlicer keep
  paint as a tree per triangle (TriangleSelector): a triangle is split at
  the midpoints of one, two or three of its sides, each child the same way,
  each leaf one state (0 = the object's filament, n = filament n). It is
  stored per triangle as a hex string: 2 bits of split sides, then a leaf's
  2-bit state (3 means 4 more bits, state − 3) or a split's 2-bit special
  side and its children last first; bits run least significant first within
  a nibble, nibbles last first. `src/paint-tree.ts` splits, encodes and
  decodes exactly that, with the child order of PrusaSlicer's
  `perform_split`.
- **Import.** A split code used to be coarsened to its majority colour.
  Now the tree is kept and baked into real faces before the part becomes a
  solid: each leaf a face, T-junctions with finer neighbours closed by fans,
  so the solid stays closed (tested on a sphere with neighbours split to
  different depths). On the part's own mesh, since the codes refer to its
  vertex order, then moved into place.
- **The tools.** `src/paint-model.ts` keeps a colour per face plus the
  trees. A face is split only across its long sides, as the slicers do,
  so a sliver does not shatter into ever thinner slivers (a stroke over a
  fan of 64 thin faces went from 85,000 baked faces to 26,000, and its split
  by colour from 6.5 s to 1.7 s). The brush splits faces its edge crosses
  down to 4 % of its radius (0.03 to 0.4 mm); the corners, text and image
  stamps render a label per
  screen pixel and split each visible face until a piece lies under one
  label (a summed table answers that for any box) or is about 1.5 px
  across; the bucket floods the baked faces and writes back to leaves.
  Undo shares trees with the live paint and copies one the first time it
  changes. The viewer (`src/web/paint.ts`) draws leaves in blocks after the
  mesh's own faces and uploads only the ranges a stroke touched.
- **Image stamp.** A picture goes through Prepare image (an SVG keeps its
  fills and paint order); width in mm at the depth under the cursor, angle,
  a preview over the view, click to paint. Each colour becomes the palette
  entry of that colour, added as "Image n" when missing, or all of it the
  highlighted colour.
- **Export.** The 3MF keeps the mesh and writes each painted face's code as
  `paint_color` and `slic3rpe:mmu_segmentation`, with the majority colour as
  its material too; palette colour n is filament n (state 0 for the base).
  Unticking "Paint inside faces stays slicer paint" bakes it into faces
  instead. Refine and Split by colour use the baked faces; the split's base
  colour (and an import's colour for cut faces) is now the one covering the
  most surface, not the most faces.
- **Checked in Bambu Studio.** No real Bambu file with split paint was at
  hand, so the split geometry follows PrusaSlicer's source. A test cube
  with discs crossing its triangles' diagonals (`scripts/paint-test-cube.ts`,
  with `scripts/paint-test-view.mjs` drawing how it should look) has 3-way
  splits and 1-side splits on every special side; Jerred opened it in Bambu
  Studio and it matched (2026-11-03). 2-side splits were not in it.

## Paint after a move, and leaning with the head (Jerred, 2026-11-03, late)

Jerred found the Paint tab closed once he moved a painted accessory (it
came back only with Fit, and the paint was gone then), and asked for an
option to stand the hat on the head's own tilt: "Sometimes I would like the
hat to fit straight up but sometimes following the head tilt is ideal."

- **Paint stays open.** The Paint tab is open whenever an accessory is
  loaded. Opening it with nothing fitted fits the accessory where it is.
  Moving an accessory keeps the last fit's paint and where the accessory's
  own frame sat (`placementMatrix`, the same placement the fit makes); the
  next fit of the same accessory maps each face back into that frame and
  takes the colour of the old surface under it, split where the colour
  changes (`PaintModel.transferFrom`). Manifold triangulates the part
  afresh on every fit (only 5 to 25 % of faces come back the same), so the
  paint is resampled: a piece is split only while a colour edge of the old
  paint (a side between two colours, `ColourEdges`) comes within 0.01 mm
  of it, down to 0.06 mm, and takes the colour of the old triangle under
  its middle; only old faces facing the same way count, so a thin wall's
  far side does not bleed through. On a puck with 84,000 baked paint
  triangles that takes 2 to 3 s (a first version that tested every old
  triangle took 20 to 30 s), and each colour's area on the unchanged top
  stays the same to 0.1 mm². A changed accessory (a new puck, a rebuilt
  picture) starts its paint afresh, and the status line says so.
- **Stands.** "Straight up from the magnet" is the old behaviour.
  "Leaning with the surface round it" fits a plane through 48 rays on two
  rings just outside the magnet's mouth (`surfaceUp`; rings further out
  than about 8 mm from the head's centre land on its sides) and turns the
  frame by the smallest rotation onto its normal, so the spin keeps facing
  the same way. Measured on the goose: head 15.9°, left wing 6.5°, right
  wing 8.2°, beak 3.3°. The magnet pocket stays square to the magnet. The
  neck band has no such choice.

## Slide-in magnets (Jerred, 2026-11-09)

Pausing the print to drop magnets into the voids is a nuisance, so the goose
gets a channel from each magnet seat to a mouth on the surface that another
part covers. The seats themselves are untouched, so every fitted accessory
still aligns: `goose/goose.stl` and `goose/profile.json` do not change, and
`test/slots.test.ts` checks the seats' outer faces stay where the profile
has them, in every version. `npm run build-slots` (src/build-slots.ts, the
geometry in src/slots.ts and src/slots-build.ts) writes
`goose/goose-slots.3mf`: the body, base and legs as one object (pins and
channels already cut), and the loose parts laid flat beside it. The app's
Goose tab builds the same thing in the browser from goose.3mf and
goose-voids.3mf, with the version and the tolerances as controls, and
exports the 3MF or a zip of STLs.

Which seat can be reached from where (scanned over the body with the mouth
required to open once, with nothing of the channel within 0.8 mm of the skin
elsewhere):

- **Head**: from the face, where the beak sits. The seat's own rim is only
  0.5 mm under the skin on the goose's right, so a channel leaving at the
  seat's height breaks the forehead; the channel first drops 3 mm straight
  down (a snug 10.5 mm bore, the magnet's final travel), then runs 16 mm
  forward and down to the face. The mouth is about 10.7 x 6.7 mm, within the
  beak's footprint except for slivers at the sides. The eye pins' seats are
  clear. A white key fills the channel behind the magnet; the beak glues
  over it.
- **Wings**: not from the legs. A leg is 4 mm across where it meets the body,
  the mouth is 14 x 7.7 mm, and the body narrows so fast below a wing that a
  channel straight down in the seat's plane breaks out of the side 10 mm
  down. The channel instead runs from the seat down and inward, 49 mm, to the
  belly just behind and inboard of that leg (left (123, 155), right (95,
  144)), where the stance hides it and the leg pins are missed. The bore is
  7.7 mm through the seat's thickness because the magnet travels obliquely
  to its own faces; it only becomes snug at the seat. A white key fills each
  channel and sits flush.
- **Wing keys carry their magnets** (Jerred, 2026-11-29: a loose magnet up
  49 mm of channel was fiddly). Each wing key reaches up to 1.5 mm short of
  where the bore starts at the seat, and its end is a pocket: the magnet
  void, 0.05 mm/side wider across the magnet's face, from the magnet's inner
  face out through the seat's outer face, so the magnet drops in from the
  outside and its face stands proud of the key. The key's outer side stays
  0.4 mm under the seat's outer-face plane. Pushed home, the magnet's face
  meets the seat's outer face first; the key alone has 1.5 mm more travel
  (0.65 mm for the swept style), so the magnet sits flat on the skin wall.
  The pocket holds the magnet's lower corner (about 40% of it, the part
  past the seat's centre plane: the bore starts there). Feather-edged fins
  where the pocket meets the bore's side walls are trimmed below 0.8 mm.
  These keys always print lying down, pocket up (no level end). The head key
  is unchanged (Jerred: the head is fine). `SlotOptions.cradle` (null for
  the old keys), `ChannelSpec.cradle`, `--no-cradle`, and a switch in the
  Goose tab.
- **Beak**: nothing to do. Its magnet already slides in from the back face
  along a slot (`slots` in the profile); the beak is printed on its own in
  orange, loaded, and glued to the face over the head key.
- Legs and base stay printed in place with the body, so the print still
  stands on its base. The beak and eyes come off the body and print loose.

Three versions (Jerred asked for flat-sided keys that print easily, in a
side-lying and an upright form, 2026-11-09 afternoon), `SlotOptions.style`
and `keyEnd`:

- **Swept**: the seat's own shape swept along the path, so the channel is
  only as big as the magnet needs; the key has six sloping sides and lies on
  the seat's face plane to print.
- **Flat, on its side** (default): a rectangular bore square to the channel,
  just big enough for the seat's silhouette, clipped so it never passes the
  seat's outer face; the magnet leaves the seat along a swept transition,
  the bore takes over from the seat's centre plane. The key is a flat bar
  cut square at the magnet end, printed lying on its wide side. A bore
  reaching back over the seat opened the wing's top, which is why the
  transition exists.
- **Flat, upright**: the same bore, the belly keys' inner end cut level with
  the goose's layers, so each prints standing on that end upside down (38
  mm tall, leaning about 30 degrees) and its outer face has the belly's own
  layer lines. The head channel runs nearly level, so its key keeps the
  square end and lies on its side.

**Beak registration** (Jerred, same message): the head key carries a 6 x 2
mm tongue, 1.5 mm proud of the face, 2.1 mm above the channel's centre line,
and the beak gets a matching pocket (0.15 mm clearance) in its back face, so
the beak locates on the key rather than being glued on by eye. The tongue is
smaller than the key's face because the beak's back is barely wider than the
mouth (a full-face recess would open the beak's sides) and because the
beak's own magnet slot opens on that back face just below the mouth: at a
1.2 mm offset the pocket cut into that slot by 6.7 mm3, at 2.1 mm it is
clear (`buildSlots` reports it as a note if the tongue is moved into it).

**Head mouth walls** (Jerred, 2026-11-19): his print showed the head
channel through the white face just above the beak, on both sides. The
rectangular bore's upper corners left 0.2-0.4 mm of wall in the first 2 mm
in from the mouth (0.6-0.9 mm by 3-4 mm in). The disc goes down the channel
tilted about 13 degrees, so its outline seen down the channel has rounded
ends, not square corners: the head bore (and its key) now follows that
outline (`ChannelSpec.fitBore`), keeping a 7 mm flat strip on top for the
tongue and for the key to lie on to print, and the mouth moved 0.26 mm
toward the goose's left, which evened the two sides. Walls behind the mouth:
0.45 / 1.06 / 1.26 / 1.49 mm at 1 / 2 / 3 / 4 mm in (before 0.20 / 0.39 /
0.62 / 0.87). The bore can't get narrower (the magnet is 10.2 mm across) and
lowering it pushes the tongue's pocket into the beak's own magnet slot, so
the first millimetre at the beak's edge stays thin; the beak's back covers
most of it. The wings keep the plain rectangle.

Assembly: slide each magnet up its channel (an accessory or a spare magnet
held on the outside pulls it into the seat; a dab of glue on its outer face
first), push the key in behind it, glue the beak on over the tongue with its
own magnet in, pins through the base and legs as before. Tolerances to tune
from a print: channel over the magnet (0.15 mm a side), key under the
channel (0.2), key short of the magnet's travel (1), pocket clearance (0.15).

## The sea otter (Jerred, 2026-11-09)

Jerred sent his "Otter Solid Eyes - sized" model (68 x 101 x 125 mm, 191,724
triangles, standing on z, facing -y) with the concept art sheet for a
"Collectible Desk Animal Series: Sea Otter", and asked for it painted from
the art as a 3MF, magnets of the goose's size in the top of the head and
the chest between the paws with slide-in channels from the bottom and keys
as on the goose, the base cropped flat, and the otter in the app as a
second character to make accessories for. The source is
`characters/otter/otter-source.stl`; `npm run build-otter` (src/build-character.ts,
geometry in src/otter.ts) makes `goose/otter.stl`, `otter-colors.json` and
`otter-profile.json`, which the app serves beside the goose.

**Paint.** Three colours sampled from the art's palette swatches: dark
brown `#65321c` (filament 1, the object's own), light brown `#e99c60` (2),
black (3). The model is one smooth shell with no separate parts, so the
colours come from its sculpt: a watershed over the surface from seed rays
(face, belly, back of the head light; back, sides, paws, feet, tail, ears
dark; eyes and nose black), flooding in order of curvature so the regions
meet on the creases the sculpt has there (the tufted neckline and belly
edge, the eye and nose rims). The freckles are the small sharp bumps on the
cheeks, painted as round dots; the smile is the groove under the nose,
widened by one ring of triangles so it reads in print; a two-pass mode
filter takes the spikes off every border. Whole-triangle paint, written as
`paint_color` codes like the goose app's exports (filament 2 = "8", 3 = "0C").

**Base.** The otter stood on its tail tip (z 0.05), its feet (0.6) and its
belly (1.5), 931 mm2 at 0.5 mm. It is upright already (centre of mass over
the footing), so no rotation: 2.5 mm comes off the bottom, which gives
2,951 mm2 of flat footing in two pieces (body with feet, and tail) and
keeps the feet round. Cutting at 4 mm would join them but flattens half the
feet. The cut faces are dark brown.

**Seats.** The goose's 10.2 x 4.2 mm disc seats, with at least 1.2 mm of
plastic over the magnet everywhere (rays across the face): the head's under
the highest point of the head (34, 42.5), axis up, 1.87 mm at the centre;
the chest's at x 34, 62 mm up after the trim, axis square to the chest
there (forward and 23 degrees up, a least-squares plane), 1.75 mm at the
centre. The chest between the paws is only about 12 mm wide, so a chest
accessory sits between or over the paws (the fit carves it round them).

**Channels** (`OTTER_MOUTHS`, scanned the way the goose's were: one
opening, nothing else within 1.2 mm of the skin, the channels never meet):
- chest: from the seat down and back (17 degrees) to the body's footing at
  (34, 45), behind the gap between the feet. Straight down it broke out of
  the belly between the feet, which curves up to 4 mm above the desk.
- head: down the middle of the body to the root of the tail at (34, 70.5),
  13 degrees back, so it passes behind the chest channel (they stay more
  than 5 mm apart). At 70 the bore's corner nicked the groove between body
  and tail; at 71 the wall behind it at the tail's root went under 1.6 mm.
- Both use `buildChannel` from the goose (flat or swept bore, the same
  clearances), with no drop and no tongue: nothing covers these mouths but
  the desk. The keys are trimmed flush with the base.
- Keys: flat bars lying on a side by default (head 114 mm long, 12.7 cm3;
  chest 55 mm, 5.6 cm3). "Upright" and "swept" keys stand on the end that is
  part of the base, so it has the plate finish, leaning like their channels:
  the head key wants a brim.

**App.** A Character picker in the top bar (remembered per browser) loads
the goose or the otter: the STL, colours and profile from
`src/characters.ts`. Positions, the fit and the slide-in build belong to the
character; a loaded accessory stays and is made again for the new first
position. The otter has no clothing or neck band (both are shaped for the
goose's long neck): the Clothing tab is disabled and the neck position
hidden. The print tab is named after the character; for the otter it builds
the otter's channels (`OTTER_PLANS`) from the otter in the view and exports
the painted print.
The profile carries `forward` (-y) for the otter, which the neck code and
the default spin use where the goose has a beak. Library builds record their
character and reopen on it.

## The bear (Jerred, 2026-11-14)

Jerred sent "Bear V1" (a curly bear sitting up with its paws raised, 65 x
80 x 118 mm, 37 MB) and asked for it as a third character, with magnets in
the mouth, the top of the head and the wrists, "so it looks like he is
holding things under his paws". There was no concept art this time. After
the first version (2026-11-15) he changed how they go in: keep the head's
slide-in channel, drop the mouth magnet, and put the paw magnets in from
the bottom in open pockets, glued, with no channel; 10 x 4 mm at most, 8 x
3 or 8 x 4 in the paws.

**Model.** Simplified with Manifold to 0.02 mm (191,350 triangles, 9.6 MB;
nothing visible changes) as `characters/bear/bear-source.stl`. `npm run
build-bear` (src/build-character.ts, geometry in src/bear.ts) makes
`goose/bear.stl`, `bear-colors.json` and `bear-profile.json`.

**Paint.** Brown `#8b5a2b` (filament 1) with black (2) for the eyes and
nose, chosen without art. The same curvature watershed as the otter's (now
in src/desk-character.ts) from seed rays, so the black stops on the crease
round the nose and round each eyeball; a mode filter and a 0.5 mm
area-majority smoothing (`smoothBorders`) take the teeth off the borders.

**Base.** 2.5 mm off the bottom gives one flat footing of 2,221 mm2; the
cut is brown.

**Head.** The goose's 10.2 x 4.2 seat in the middle of the top of the
head (`HEAD_TOP`, (34, 38): the centroid of the head's section 104 to 110
mm up; the head leans, so the face is centred on x 37.3 instead), axis up,
under at least 1.2 mm of plastic (3.7 mm at the centre, which is on a
curl). Jerred asked for it there (2026-11-15) after the first version put
it 2 mm to the side and 4 mm forward, on the flattest spot of the crown.
Its channel (`BEAR_PLANS`) runs straight down through the middle of the
head and body to the base under it: one opening, 1.2 mm of wall
everywhere, and the magnet slides the whole way (the test sweeps it). The
key is about 109 mm long (11 cm3); brim it when it prints upright.

**Paws.** Open pockets, 8.2 x 4.2 for 8 x 4 mm magnets, pushed in from
below and glued. Each pocket's axis is square to the underside there (a
plane fitted across the magnet, 20 degrees or so off straight down), and
its mouth is level with the underside's highest point across the magnet,
so the magnet sits wholly inside the paw and the pocket opens through the
lower curls round it (up to 1.8 mm on the left, 3.6 on the right). The
spots (`PAWS`: left (48.5, 14.5), right (25.5, 12)) come from a scan of the
undersides for at least 1.2 mm of plastic round and over the pocket and
the most even underside. The forearms are only about 13 mm across: 10 x 4
keeps 1.2 mm in a handful of spots, 5.8 mm up inside the paw, so 8 x 4 it
is (8 x 3 gains no wall, only depth). The fit fills the pocket from its
mouth inward, so an accessory there grows a short boss up into the opening
and its magnet meets the paw's across the clearance. The pockets face
down: the slicer's support under the paws will reach into them.

**App.** `bear` in `CHARACTERS`; the otter and the bear share the print tab
code through `SLIDE_IN_CHARACTERS` (plans, materials, title). The paw
points are `mode: 'open'`, so they have no channel and stay open in the
print; the accessory pockets follow each point's own seat, so a paw
accessory gets an 8 mm pocket by default.

## Masks, mustaches and beards on the bill (Jerred, 2026-12-01)

Jerred dropped the other-goose importer (PR #8) for two kinds of face piece
made from downloaded models, both held by the bill's magnet, which faces
down from its underside:

- **Masks** cover the face round the bill. Either the bill stays inside
  ("covered", the mask's inside a chosen gap in front of the tip) or the
  mask's front is cut out in the bill's outline ("through") and it slides
  over the bill, its back a chosen distance in front of the face.
- **Facial hair**: a mustache rests on top of the bill and a band round the
  bill carries it down to the magnet; a beard hangs under the bill from it.

**How it works** (`src/face.ts`). `billOf` reads the bill from the goose's
orange faces within 30 mm of the beak magnet: its base is the middle of
the seam with the white faces, the tip its farthest point (bill 17 mm long,
pointing 16 degrees down). Masks and beards stand upright, facing level
along the bill; a mustache lies on the bill's top, its top towards the
head. A downloaded relief (front +Z, top +Y) goes on as it is; Prepare's
side that meets the goose is the back (mask, beard) or underside
(mustache). `faceMatrix` places the piece (a covered mask by rays along
the bill through a 3 mm disc round the tip). `fitFace` adds the holder
(a puck under the bill round the pocket, joined by a bar along the bill to
the nearest of the piece, kept inside the piece's hull; for a mustache the
band plus the puck), then carves the goose grown by the clearance and
swept along the way the piece goes on (back along the bill for masks and
mustaches, up the magnet axis for beards; 0.5 mm steps unioned by doubling),
so nothing hooks; a "through" mask also loses the bill's outline straight
out of its front. Then the usual pocket and checks (`finishFit`, shared
with `fitAccessory`). Fits take 5 to 15 s.

**App.** Three positions after the neck, for a character with a bill:
`mask`, `mustache`, `beard`, each with its own placement; the face panel
holds the bill choice, the gap and the holder. The rotation rings and the
Prepare puck are off there (the holder replaces it). Pictures work too:
their mount is turned off and the holder takes over.

Tests: `test/face.test.ts` (stand-in shapes in `test/face-standins.ts`, only
for the tests); `node scripts/face-smoke.ts` after `npx vite build`.

## Backlog

- **Retire the old wrap (Jerred, 2026-12-01).** The natural fit may replace
  the wrap completely. Before it goes: move what only the wrap has (the
  liner, *Keep the top in proportion*) to the natural fit or drop it, decide
  what a build saved with the wrap does when opened (it opens with the wrap
  today), and take the wrap's fields and the *Fit* choice out of the Clothing
  tab. Shirts made in the app share the wrap's cavity code and stay.
- **Hem and neck heights for the natural fit (Jerred, 2026-12-01).** The
  natural fit seats a model by its own *Sits from ... up to* fields; the hem
  and neck heights (and their two rings on the goose) only act on shirts and
  the wrap. Letting them set where a loaded model's hem and neck land would
  make the rings mean the same thing for every garment.

## Still needed from Jerred

- [ ] The goose base STL with the magnet voids in it, the exact file sliced from. It gets bundled into the app at `goose/goose.stl`.
- [ ] Optional: one or two existing accessory STLs, as the Phase 1 regression test.
- [ ] Magnet dimensions: diameter and thickness (for example 6 x 3 mm disc), and whether they are glued, press-fit, or embedded mid-print.
- [ ] Which pole faces outward at each goose point, if known. If not, Phase 0 pucks will find out.
- [ ] Printer, nozzle and layer height, so the clearance guesses start in the right place.
- [ ] Browser app (recommended) or Blender add-on.

## Domed ends on magnet pockets (Jerred, 2026-12-07 and 2026-12-14)

Jerred asked for an option, on by default, for slightly domed magnet holes so
no supports are needed; then (12-14) for the dome's rise to be variable,
measured from the magnet's top face to the dome's peak, for a rounded shape
beside the pointed one, both in the magnet settings, and for domes to be off
by default in the characters' own magnets. A pocket that prints mouth down has
its far end as a ceiling: a flat one is a bridge the width of the magnet.

- Shapes: *pointed* (a cone, a pyramid on a box pocket; 45-degree sides by
  default, the steepest overhang slicers print without support; Bambu Studio's
  default support threshold is 30 degrees) and *rounded* (a half ellipsoid,
  upright at its foot like the pocket wall; it flattens near its top, so only
  pointed needs no support at all).
- Rise: from the magnet's top face to the peak (the pocket's end sits the axial
  play above that face: 0.1 mm on accessories and holes, 0.2 in garment
  halves). Empty: the magnet's radius past the pocket's end.
- The dome's foot is a hair (0.02 to 0.05 mm) inside the pocket wall and 0.05
  mm down into the pocket: near-coincident faces made zero-volume slivers that
  broke the bear after an STL round trip. The magnet still stops where the
  flat end was.
- `fit.ts`: `DOME` (45 degrees, 0.8 mm skin), `DomeStyle`, `RoofSpec` (style,
  rise, angle, up), `roofApex` / `roofSolid` / `fitRoof` / `roofOf` /
  `riseFromMagnet` / `upInPocket`. `fitRoof` tries the whole dome, then halves
  its way down to the tallest that keeps the skin (the dome moved the skin up
  and every way half-way to level, inside the part); under a tenth of it, the
  end stays flat. A cut-short dome leaves a smaller flat top.
- Accessories (`finishFit`: hats, pictures, face pieces): `PocketSpec.dome`
  ('pointed' default, 'rounded', false) and `domeRise`; *Pocket end* and
  *Dome rise* under Pocket and clearance. `FitResult.roof` says what was made.
- Garment halves: `splitDome` / `splitDomeRise` (pointed by default), a dome on
  each pocket end in both halves (for halves printed on their cut faces), 0.6
  mm behind it; *Pocket ends* and *Dome rise* under the split's Magnets.
- Characters' own magnets: off by default. Hole tool: *Hole end* Flat unless
  chosen (open holes only, peaking straight up as the model prints; none on a
  hole that opens upward). Bear paws: `build-character bear --dome
  pointed|rounded` (peaking straight up, 1.2 mm over them); the shipped
  goose/bear.stl is flat-ended. Goose and otter seats untouched.
- Not done: slide-in channel ceilings and horizontal holes (teardrops). Thin
  parts get only a short dome (an 8 mm puck at the head: 0.6 mm).
- CLI: `fit --dome pointed|rounded|flat --dome-rise 3`, `hole --dome
  pointed|rounded --dome-rise 3`, `natural`/`wrap --split-dome
  pointed|rounded|flat --split-dome-rise 1`.
