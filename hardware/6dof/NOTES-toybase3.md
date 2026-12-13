# toybase3: review notes (rev 4, parametric)

`toybase3.FCStd` is now a parametric FreeCAD design, edited like toybase: four PartDesign bodies built from
fully constrained sketches, every dimension driven by the **Params** spreadsheet in the file.

**The FCStd is the source from now on.** Edit it in FreeCAD. `toybase3.py` is only how it was first generated:
running it again overwrites the file (and your edits).

## How to edit
- **A size**: open `Params`, change the value in column B (each row has a note in column C), recompute (Ctrl+R).
  Everything that depends on it follows: the six servo pockets, both lids, the platform, the road.
- **simdash geometry** (top of Params: base_r, base_angle, shaft_angle, horns_in, horn, rod, plat_r,
  plat_angle, home_angle): keep them equal to simdash's 6DOF settings (motion.json); the home height (`h0`),
  servo frames and platform joints are computed from them. Rows under "derived" are formulas: don't type over them.
- **A shape**: double-click a sketch; its dimensions show the expression they come from (e.g. `Params.slot_w`).
  You can replace an expression by a number, or add features (fillets, text, holes) after the last one.
- Servo 0 (rear pair, left) is modelled once in its own frame (`Servo0Frame`, x along the shaft, 0 at the
  rod-end centre). `SixServos` mirrors it to servo 1 and turns the pair three times. Same for the platform's
  `Lug` / `LugHole` (`Joint0Frame`, `SixLugs`). Edit servo 0 and all six follow.

## Bodies and their features, in order
- **Base**: Hub, Arm, TabRecess, Slot, LeadDrop, TabScrews, SixServos (pattern), BayRound, BayPCA, BayPyboard, USB,
  SupplyHole, RingGroove, DiffuserSeat, RingWire, LidSeat, PCABosses, PCAPilots, LidPilots.
- **LidBottom**: Lid, LidScrews (countersunk M3 hole feature).
- **RingDiffuser**: Diffuser.
- **Platform** (at home height): Plate, Lug, LugHole, SixLugs, Road, Kerb, Kerbs (along + mirror), EdgeLines,
  Dash, Dashes, NoseMark.

## Design (unchanged from rev 3)
- Servos upright in slots from the arm end face (toybase's pocket); rod-end centres on simdash's r 70 points
  (servo 4 mm in from the horn plane, `eye_off`).
- Top closed with the LED ring groove Ø70 / Ø87 (assumed from toybase2 Sketch013: check your ring) and a 1 mm
  diffuser seat; ring wire hole at the back.
- Bay open from below: boards hang from the ceiling, pyboard on top (USB opening at the nose), PCA9685 under it
  on 4 bosses, headers facing down; servo leads drop through holes behind the servos; 5 V lead hole rear-right.
- Bottom lid Ø91.6, flush, 4 × M3 countersunk.
- Platform Ø140 with six lugs (2.5 mm spacer between each rod end and its lug) and the road on top: sunk 0.8 mm,
  edge lines, centre dashes, red/white kerbs, nose triangle on the right verge.

## Compared with rev 3
- Arm corners are square (the rounded outline isn't a sketch feature): add PartDesign fillets on the arm edges
  if you want them.
- The engraved servo numbers are gone (FreeCAD text isn't parametric in PartDesign): servo k is at
  `phi0`-based positions, 0/1 rear (0 left), 2/3 front right, 4/5 front left.

## Checked on the parametric file (`work/check.py`)
Params reproduce simdash (servo 0 at -27.35, -64.44; home height 115.3); all bodies valid single solids, no
feature errors, 29 sketches fully constrained; lid and diffuser don't overlap the base; each lid hole sits over a
pilot; ghost servos fit all six slots; in 15 poses at the edge of simdash's reach no horn, rod end or rod
touches the base, no rod touches the platform, no rods touch each other; platform rod ends clear the plate by
1.5 mm. Previews `work/toybase3_*.png` (`work/render_fcstd.py`), print files `work/toybase3-<part>.3mf`.

## Open
Pyboard mounting holes, LED ring size, car mount, OLED placement.
