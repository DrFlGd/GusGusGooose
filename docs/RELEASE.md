Gus Gus Goose 0.9.0: a split garment is always cut, magnets go only where the wall holds them, and you can place the cut and the magnets by hand.

**The cut always cuts.** In 0.8.0 a garment whose wall was too thin for the magnets was not cut at all: it came out as one STL and one object in the 3MF. The cut no longer depends on the magnets. A split garment is always two halves, the result line says so, and it says *NOT split* in plain words in the one case left, a cut that misses the garment.

**Two files, plainly two pieces.** On the desktop app the two STL halves now come from one Save dialog: pick the place for the first and the second is written beside it. In the 3MF the halves sit 12 mm apart, so a slicer shows two pieces. In the view a blue line marks the cut on the garment, rings mark the magnets, and *Show the two halves pulled apart* shows them as two.

**Magnets only where the wall holds them.** A magnet goes in only where the disc has 0.6 mm of wall round it and behind it in both halves, so a 3 mm disc needs 4.2 mm of wall. *Magnets per seam* is now an upper limit: a thin garment gets fewer, or none, and the result says how many fit and what a disc would need. Tick *Add a round pad outside the wall* to give a thin wall a boss for the magnet instead.

**Place the magnets yourself.** *Show the cut flat* lays the cut out as a drawing: the wall, and in green where a magnet fits. Click the green to add a magnet, click a magnet to take it away, drag one to move it, then *Cut with these magnets*. *Place them for me* goes back to the automatic ones.

**Drag the cut, and cut when you say.** The cut's sheet stays in the view and has three knobs: drag the middle one to slide the cut, the top one to lean it, the side one to turn it. Moving it is instant and cuts nothing. *Cut again* cuts the garment shown where the sheet is in a second or two, without fitting it again; *Fit* does it too.

**No more plate under a thick hoodie with form fit.** A thick-walled model whose inside ends in a rounded closed bottom kept a thin leftover of that bottom, which printed as a flat bridge under the chest. That leftover is now carved away.

**Portable, no installer.** Download the file for your system, unzip it where you want the app to live, and run it. Saved builds go in `Gus Gus Goose Library` next to the app; Settings (the gear) can move the library.

- **Windows:** `…-windows-portable.zip`. SmartScreen will warn that the app is unrecognised because it isn't signed. Click *More info*, then *Run anyway*.
- **Linux:** `…-linux-x86_64.AppImage`. Run `chmod +x` on it, then start it.
