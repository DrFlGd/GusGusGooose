Gus Gus Goose 0.8.0: split garments come out as two pieces, the cut can be placed by hand, and handles wait for Apply.

**Split garments are two pieces in the 3MF.** A garment split into halves got its magnet pockets but the *3MF with colours* file still held it as one fused object, in either split direction. The file now holds the two halves as separate objects. If your slicer asks whether to load it as a single object with several parts, answer no. The STL export already gave one file per half; on the desktop app its two save dialogs now come one after the other.

**Place the cut.** Under *Split in two with magnets* there are three new fields: *Move the cut* slides it toward the back (front and back halves) or toward the left (left and right halves), *Turn it* swings it about the upright, and *Lean it* tips its top, for a garment that does not sit straight up and down. The cut shows in the view as a sheet while you place it, and the magnets follow it.

**No more bridge across the bottom with form fit.** A model with a closed bottom has it cut off before fitting, but a thin film of it could be left behind, and form fit showed that film as a flat bridge under the body. The closed bottom is now found exactly and removed whole.

**Handles wait for Apply.** Dragging a handle no longer refits the garment each time you let go. The dot moves freely, the distance shows beside the cursor and on the handle's row, a line joins the part to where it will go, and the fit runs once when you press *Apply*.

**Handles no longer move each other.** Moving a second handle used to drag the first one's part along with it. Each handle's part now goes exactly where its own dot says, and a handle you leave where it is holds its part in place while the others pull.

**Portable, no installer.** Download the file for your system, unzip it where you want the app to live, and run it. Saved builds go in `Gus Gus Goose Library` next to the app; Settings (the gear) can move the library.

- **Windows:** `…-windows-portable.zip`. SmartScreen will warn that the app is unrecognised because it isn't signed. Click *More info*, then *Run anyway*.
- **Linux:** `…-linux-x86_64.AppImage`. Run `chmod +x` on it, then start it.
