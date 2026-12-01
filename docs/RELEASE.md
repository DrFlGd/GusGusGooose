Gus Gus Goose 0.7.0: no more out-of-memory errors on large garments, neck settings that work on loaded models, and room for the head behind the neck.

**"Memory access out of bounds" is fixed.** Fitting a large garment a second or third time, or clearing it and loading another, stopped with *memory access out of bounds* or *table index is out of bounds*. The geometry engine was holding on to every intermediate solid until the app ran out of memory. Each step now gives its memory back as soon as it is done: a garment of a million triangles loaded four times and fitted eight times stays at the same memory level throughout.

**The neck settings reach loaded models.** *Extra gap at the neck* and *Spread the collar* only acted on shirts made in the app and on the wrap, so with the natural fit they did nothing. They now widen a loaded model's neck: the gap all round, the spread at its top edge, over the height set beside the spread (measured down from the model's top). The gap's default of 1 mm now applies to loaded models too; set it to 0 for the fit as it was in 0.6.

**Room for the head behind the neck.** The collar that clears the head and beak made its room by stretching the front out to the beak's tip. A third collar choice makes that room behind the neck instead and leaves the front as the model has it: the garment goes over the head held forward, then slides back onto the neck.

**Form fit with the natural fit.** With *Form fit* ticked, a loaded model fitted the natural way follows the body in under the tail and chest instead of hanging straight down from its widest part. It cannot slide on like that, so use it with the split into two halves.

**A model loaded on the Clothing tab is treated as a garment.** It no longer gets a magnet puck underneath (which was being fitted along with it), the message after loading says what to do next on that tab, and the Positions list is put away while the Clothing tab is open.

**Portable, no installer.** Download the file for your system, unzip it where you want the app to live, and run it. Saved builds go in `Gus Gus Goose Library` next to the app; Settings (the gear) can move the library.

- **Windows:** `…-windows-portable.zip`. SmartScreen will warn that the app is unrecognised because it isn't signed. Click *More info*, then *Run anyway*.
- **Linux:** `…-linux-x86_64.AppImage`. Run `chmod +x` on it, then start it.
