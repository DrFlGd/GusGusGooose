Gus Gus Goose 0.11.1: move models apart from their plug, crop, better paint brushes and fill, and new clothing fit options.

**Move a model apart from its plug.** On the head, wings, beak and the otter's and bear's magnets, the plug or puck that holds the magnet now stays square on the magnet while the model moves on its own. A new *Move / Turn* block replaces Spin, Tilt and Slide there, with Right, Forward, Up, Turn, Tip forward and Lean right. Click the model for arrows or rings and drag. *Back onto the plug* resets the model, and *Put a spot on the plug* moves a clicked spot onto the plug's top. The fit warns when the model no longer reaches the plug. The neck band, face pieces and Prefitted keep the old controls.

**Crop.** Prepare has a *Crop* cut: level or upright, with a position, two leans and which side to keep. The view shows the cut as a blue sheet you can drag, with the part cut away in red.

**Paint brushes.** The brush now paints only the surface the camera sees, so the far side of a thin wall stays clean. Choose a *Circle*, *Square* or *Sphere* brush, down to 0.05 mm, with `[` and `]` to resize. There are new tools too: *Eraser* (E), *Pick* (I, or Alt-click), and Shift-click to draw a straight line. In Paint, pan with the middle button, Shift or Ctrl with the right button, or Space with the left.

**Smarter bucket.** Tiny slivers in a model no longer stop a fill. *Smart edges* lets a fill cross a coarse round surface while creases still stop it, and *Fill the small specks it skips* takes in small leftover patches.

**Where clothing touches.** After a fit, *Show where it touches* colours the garment red where it touches the goose and orange where it nearly does, with a summary.

**Height range.** *Sits from* is now a height range with two rings on the goose that you can drag.

**Back covered by default.** Garments now cover the back over the tail by default. Saved builds keep what they stored.

**Leg holes and straps.** An outfit can close under the belly with holes for the goose's legs. A model with legs of its own, like lederhosen, is sized and lined up with the goose's legs. Straps are laid on the shoulders and back when the outfit is split or has leg holes.

**Fixes.** *Split by colour* no longer fails with "Aborted()" on some painted parts. Paint carried across a move no longer spreads onto the hidden walls of a domed magnet pocket.

**0.11.1** is 0.11.0 with the Windows download, which the 0.10.0 and 0.11.0 builds missed.

**Portable, no installer.** Download the file for your system, unzip it where you want the app to live, and run it. Saved builds go in `Gus Gus Goose Library` next to the app; Settings (the gear) can move the library.

- **Windows:** `…-windows-portable.zip`. SmartScreen will warn that the app is unrecognised because it isn't signed. Click *More info*, then *Run anyway*.
- **Linux:** `…-linux-x86_64.AppImage`. Run `chmod +x` on it, then start it.
