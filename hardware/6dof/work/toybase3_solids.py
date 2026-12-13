# toybase3: Desk 6DOF base + platform, generated from simdash's geometry (motion.json) and the toybase2 sketches.
# Rebuild: from the simdash repo root  .venv/bin/python hardware/6dof/work/geom.py
#          then here                   QT_QPA_PLATFORM=offscreen freecad.cmd toybase3.py
# Frame as in toybase/toybase2: nose = +y, z = 0 at the servo shaft axes. All lengths mm. Every number you may
# want to change is in the PARAMETERS block; the rest follows from them and from geom.json (simdash).
import json, math, glob, os, sys
import FreeCAD as App, Part, Mesh
from FreeCAD import Vector as V

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # hardware/6dof
sys.path.insert(0, HERE + "/work")
G = json.load(open(HERE + "/work/geom.json"))
g, H0 = G["g"], G["h0"]

# ============================== PARAMETERS ==============================
# --- servo pocket (toybase Sketch003/004/005: your measurements) ---
EYE_OFF = 4.0      # rod-end centre (the point simdash computes, B) outside the horn plane, along the shaft:
                   # half the horn (1) + washer (0.5) + half the rod end's eye (2.5)
FACE = 10.2        # arm end face, behind the horn plane
RECESS = 4.5       # tab recess depth
SLOT = 26.0        # body slot depth beyond the recess
SLOT_W, SLOT_H = 14.0, 24.0
REC_W, REC_H = 14.0, 34.0
SCREW_D, SCREW_PITCH, SCREW_DEPTH = 1.5, 27.6, 8.0
SHAFT_FROM_TOP, BODY_L = 5.9, 22.8     # MG90: shaft centre from the body's end, body length
# --- base body ---
ARM_W = 22.0
HUB_R = 49.0                    # bottom lid Ø92 + 3 mm wall
R_CONVEX, R_CONCAVE = 3.0, 8.0
# --- LED ring on top (toybase2 Sketch013: Ø70 / Ø87), with a 1 mm diffuser flush on top ---
RING_ID, RING_OD = 70.0, 87.0
RING_DEPTH = 4.5                # ring (1.6 PCB + 1.6 LEDs) + air gap + 1 mm diffuser
DIFF_T, DIFF_STEP = 1.0, 0.5    # diffuser thickness; its seat steps out 0.5 mm each side so it can't drop in
RING_WIRE_D, RING_WIRE_AT = 5.0, 270.0    # 3-wire lead hole down into the bay, angle (deg) on the ring
SKIN = 2.0                      # material under the ring groove = bay ceiling
# --- electronics (toybase2 Sketch001 space claims), hung from the bay ceiling, wired from below ---
PCA = (62.0, 26.0)
PCA_HOLES = [(sx * 27.7, sy * 9.7) for sx in (-1, 1) for sy in (-1, 1)]
PCA_DROP = 9.0                  # PCA back face below the ceiling (the pyboard sits above it, between)
PYB = (-16.5, 16.5, -2.0, 40.0)  # x0, x1, y0, y1
PYB_ZONE = 9.0                  # pyboard + its USB plug, under the ceiling
CLR = 1.0
BOSS_D, PILOT_D, PILOT_DEPTH = 6.0, 2.2, 7.0      # M2.5 self-tappers
CAV_R = 40.0                    # open cable space under the ceiling (plus the board claims)
# --- bottom lid: closes everything, flush, M3 countersunk ---
BLID_R, BLID_T = 46.0, 2.0
LID_SCREW = (3.4, 6.4, 1.8, 2.5, 7.0)   # clearance, head Ø, countersink depth, pilot Ø, pilot depth
DROP_W, DROP_L = 10.0, 12.0     # servo lead + Dupont plug, behind each servo, down into the bay
# --- platform ---
EYE_R, EYE_W = 4.75, 5.0        # M3 rod end (heim) eye: radius, width along the bolt
TAB_T, TAB_W = 5.0, 12.0        # lug beside each rod end (the M3 bolt self-taps into it)
SPACER = 2.5                    # washers / printed spacer between the rod end and its lug: room to tilt
PLATE_T = 5.0
PLATE_GAP = 1.5                 # plate underside above the eye
PLATE_R = 70.0                  # inside the joints (r 75): the lugs reach out to them
ROAD_W, LINE_W, KERB_W, KERB_L, SINK = 110.0, 1.5, 6.0, 8.0, 0.8
ROD_D = 6.0                     # rod + rod-end bodies, for the clearance checks
# ========================================================================

Z_SLOT_TOP = SHAFT_FROM_TOP + (SLOT_H - BODY_L) / 2
SLOT_ZC = Z_SLOT_TOP - SLOT_H / 2
Z_BOT = SLOT_ZC - REC_H / 2 - 3.0
Z_TOP = SLOT_ZC + REC_H / 2 + 3.0
CEIL = Z_TOP - RING_DEPTH - SKIN
PLATE_Z0 = H0 + EYE_R + PLATE_GAP          # platform underside at home


def frame(L):
    B, u = V(*L["B"], 0), V(*L["u"], 0)
    a = V(-u.y, u.x, 0)
    if a.dot(B) < 0:
        a = -a
    return B, u, a                         # a: shaft axis, pointing out (towards the horn)


def box(B, u, a, s0, s1, w, z0, z1):
    """Box in a servo frame: s0..s1 along a (from B), w wide across u, z0..z1."""
    c = B + a * s0 - u * (w / 2)
    pts = [c, c + a * (s1 - s0), c + a * (s1 - s0) + u * w, c + u * w]
    pts = [p + V(0, 0, z0) for p in pts]
    return Part.Face(Part.makePolygon(pts + [pts[0]])).extrude(V(0, 0, z1 - z0))


def hp(B, a):
    """Horn plane origin: the shaft at the horn, EYE_OFF behind the rod-end centre."""
    return B - a * EYE_OFF


def rounded_outline():
    solids = [Part.makeCylinder(HUB_R, 1)]
    for L in G["legs"]:
        B, u, a = frame(L)
        c = hp(B, a) - a * FACE
        p0, p1 = c - u * (ARM_W / 2), c + u * (ARM_W / 2)
        q0, q1 = p0 - a * 60, p1 - a * 60
        solids.append(Part.Face(Part.makePolygon([p0, p1, q1, q0, p0])).extrude(V(0, 0, 1)))
    sol = solids[0].multiFuse(solids[1:]).removeSplitter()
    bottom = [f for f in sol.Faces if abs(f.normalAt(0, 0).z + 1) < 1e-6 and abs(f.BoundBox.ZMax) < 1e-6]
    assert len(bottom) == 1, len(bottom)
    f = Part.Face(bottom[0].OuterWire)
    f = f.makeOffset2D(R_CONCAVE, join=0).makeOffset2D(-R_CONCAVE, join=0)
    f = f.makeOffset2D(-R_CONVEX, join=0).makeOffset2D(R_CONVEX, join=0)
    return f


def annulus(r0, r1, z0, h):
    return Part.makeCylinder(r1, h, V(0, 0, z0)).cut(Part.makeCylinder(r0, h, V(0, 0, z0)))


def build_base():
    f = rounded_outline()
    f.translate(V(0, 0, Z_BOT))
    base = f.extrude(V(0, 0, Z_TOP - Z_BOT))
    cuts = []
    for L in G["legs"]:
        B, u, a = frame(L)
        H = hp(B, a)
        cuts.append(box(H, u, a, -FACE, 30, 60, Z_BOT - 1, Z_TOP + 1))      # flat end face
        cuts.append(box(H, u, a, -FACE - RECESS, -FACE + 1, REC_W, SLOT_ZC - REC_H / 2, SLOT_ZC + REC_H / 2))
        s_in = -FACE - RECESS - SLOT
        cuts.append(box(H, u, a, s_in, -FACE, SLOT_W, SLOT_ZC - SLOT_H / 2, SLOT_ZC + SLOT_H / 2))
        for dz in (-SCREW_PITCH / 2, SCREW_PITCH / 2):
            p = H - a * (FACE + RECESS) + V(0, 0, SLOT_ZC + dz)
            cuts.append(Part.makeCylinder(SCREW_D / 2, SCREW_DEPTH, p, -a))
        cuts.append(box(H, u, a, s_in, s_in + DROP_L, DROP_W, Z_BOT - 1, SLOT_ZC))   # lead drops to the bay
    # bay, open from below up to the ceiling: cable space + the two board claims
    cuts.append(Part.makeCylinder(CAV_R, CEIL - Z_BOT + 1, V(0, 0, Z_BOT - 1)))
    w, h = PCA[0] + 2 * CLR, PCA[1] + 2 * CLR
    cuts.append(Part.makeBox(w, h, CEIL - Z_BOT + 1, V(-w / 2, -h / 2, Z_BOT - 1)))
    x0, x1, y0, y1 = PYB
    cuts.append(Part.makeBox(x1 - x0 + 2 * CLR, y1 - y0 + 2 * CLR, CEIL - Z_BOT + 1, V(x0 - CLR, y0 - CLR, Z_BOT - 1)))
    # USB plug through the hub at the nose (the pyboard hangs upside down: its USB faces down)
    cuts.append(Part.makeBox(14, 30, PYB_ZONE - 1, V(-7, y1 - 2, CEIL - PYB_ZONE)))
    # 5 V supply lead, rear-right gap
    d = V(math.cos(math.radians(-30)), math.sin(math.radians(-30)), 0)
    cuts.append(Part.makeCylinder(3.5, 40, V(0, 0, -12) + d * 25, d))
    # LED ring groove + diffuser seat, and the ring's lead down into the bay
    cuts.append(annulus(RING_ID / 2 - 0.3, RING_OD / 2 + 0.3, Z_TOP - RING_DEPTH, RING_DEPTH + 1))
    cuts.append(annulus(RING_ID / 2 - 0.3 - DIFF_STEP, RING_OD / 2 + 0.3 + DIFF_STEP, Z_TOP - DIFF_T, DIFF_T + 1))
    rw, rr = math.radians(RING_WIRE_AT), (RING_ID + RING_OD) / 4
    cuts.append(Part.makeCylinder(RING_WIRE_D / 2, SKIN + 2, V(rr * math.cos(rw), rr * math.sin(rw), CEIL - 1)))
    # bottom lid seat
    cuts.append(Part.makeCylinder(BLID_R, BLID_T + 0.01, V(0, 0, Z_BOT - 0.01)))
    base = base.cut(Part.makeCompound(cuts))
    # free-standing slivers between slots and the bay: remove (section just under the ceiling)
    for wire in base.slice(V(0, 0, 1), CEIL - 1):
        f = Part.Face(wire)
        if 0 < f.Area < 30:
            f = f.makeOffset2D(0.3)
            f.translate(V(0, 0, Z_BOT - 1 - (CEIL - 1)))
            base = base.cut(f.extrude(V(0, 0, CEIL - Z_BOT + 1)))
    # PCA bosses hanging from the ceiling, pilot holes from below
    for x, y in PCA_HOLES:
        z0 = CEIL - PCA_DROP
        b = Part.makeCylinder(BOSS_D / 2, PCA_DROP + 0.5, V(x, y, z0))
        b = b.cut(Part.makeCylinder(PILOT_D / 2, PILOT_DEPTH, V(x, y, z0 - 0.01)))
        base = base.fuse(b)
    # servo numbers (= simdash servo index = PCA channel) on the arm tops
    fonts = glob.glob("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
    marks = []
    for L in (G["legs"] if fonts else []):
        B, u, a = frame(L)
        p = hp(B, a) - a * (FACE + 7)
        fs = [Part.Face(Part.Wire(w)) for ch in Part.makeWireString(str(L["k"]), fonts[0], 7.0) for w in ch]
        fs.sort(key=lambda f: -f.Area)
        txt = fs[0]
        for f2 in fs[1:]:
            txt = txt.cut(f2) if txt.common(f2).Area > 1e-6 else txt.fuse(f2)
        txt.translate(V(-txt.BoundBox.Center.x, -txt.BoundBox.Center.y, 0))
        txt.rotate(V(0, 0, 0), V(0, 0, 1), math.degrees(math.atan2(-a.y, -a.x)) - 90)
        txt.translate(V(p.x, p.y, Z_TOP - 0.6))
        marks.append(txt.extrude(V(0, 0, 1)))
    if marks:
        base = base.cut(Part.makeCompound(marks))
    return base.removeSplitter()


def solid_spots(base, r, z0, depth, rt):
    ok = []
    for deg in range(0, 360, 3):
        p = V(r * math.cos(math.radians(deg)), r * math.sin(math.radians(deg)), z0)
        c = Part.makeCylinder(rt, depth, p)
        if abs(base.common(c).Volume - c.Volume) < 0.05:
            ok.append(deg)
    return ok


def spread(angles, n):
    best, best_gap = None, -1
    for start in angles:
        pick = [min(angles, key=lambda a: abs((a - (start + i * 360 / n) % 360 + 180) % 360 - 180)) for i in range(n)]
        if len(set(pick)) < n:
            continue
        gap = min(abs((a - b + 180) % 360 - 180) for a in pick for b in pick if a != b)
        if gap > best_gap:
            best, best_gap = pick, gap
    return best


def build_bottom_lid(base):
    lid = Part.makeCylinder(BLID_R - 0.2, BLID_T - 0.1, V(0, 0, Z_BOT))
    clr, head, csk, pilot, pdepth = LID_SCREW
    r = (CAV_R + BLID_R) / 2 + 0.5
    angs = spread(solid_spots(base, r, Z_BOT + BLID_T, pdepth, 1.9), 4)
    print("bottom lid screws at", angs)
    for d in angs:
        x, y = r * math.cos(math.radians(d)), r * math.sin(math.radians(d))
        lid = lid.cut(Part.makeCylinder(clr / 2, 10, V(x, y, Z_BOT - 5)))
        lid = lid.cut(Part.makeCone(head / 2, clr / 2, csk, V(x, y, Z_BOT - 0.001)))
        base = base.cut(Part.makeCylinder(pilot / 2, pdepth, V(x, y, Z_BOT + BLID_T - 0.01)))
    return base, lid


def build_diffuser():
    r0, r1 = RING_ID / 2 - 0.3 - DIFF_STEP + 0.15, RING_OD / 2 + 0.3 + DIFF_STEP - 0.15
    return annulus(r0, r1, Z_TOP - DIFF_T, DIFF_T)


# ---------------- platform (built at home: joints at z = H0) ----------------

def plat_frame(k):
    P = V(*G["legs"][k]["P"], H0)
    b = V(*G["bolt_plat"][k]); b.normalize()
    if b.dot(V(P.x, P.y, 0)) > 0:       # lug on the inner side of the eye: b points from the eye to the lug
        b = -b
    return P, b


def lug(k):
    """A tab square to the bolt, beside the rod end's eye, from the plate down round the bolt hole."""
    P, b = plat_frame(k)
    c = P + b * (EYE_W / 2 + SPACER + TAB_T / 2)          # tab centre on the bolt line
    s = b.cross(V(0, 0, 1)); s.normalize()             # across the tab
    top = PLATE_Z0 + 0.5
    q = [c - s * (TAB_W / 2), c + s * (TAB_W / 2)]
    q += [V(q[1].x, q[1].y, top), V(q[0].x, q[0].y, top)]
    body = Part.Face(Part.makePolygon(q + [q[0]])).extrude(b * TAB_T)
    body.translate(-b * (TAB_T / 2))
    body = body.fuse(Part.makeCylinder(TAB_W / 2, TAB_T, c - b * (TAB_T / 2), b))
    hole = Part.makeCylinder(LID_SCREW[3] / 2, TAB_T + 2, c - b * (TAB_T / 2 + 1), b)
    return body.cut(hole), (P, b)


def road_top(plate):
    z = PLATE_Z0 + PLATE_T
    R = PLATE_R + 0.1
    disc = Part.makeCylinder(PLATE_R, PLATE_T, V(0, 0, PLATE_Z0))
    rect = lambda x0, x1, y0, y1: Part.Face(Part.makePolygon(
        [V(x0, y0, 0), V(x1, y0, 0), V(x1, y1, 0), V(x0, y1, 0), V(x0, y0, 0)]))
    hw = ROAD_W / 2
    sunk = [rect(-hw, hw, -R, R)]
    keep = [rect(-hw + 3, -hw + 3 + LINE_W, -R, R), rect(hw - 3 - LINE_W, hw - 3, -R, R)]
    y = -R
    while y < R:                                  # centre dashes
        keep.append(rect(-LINE_W / 2, LINE_W / 2, y, y + 6)); y += 11
    y, i = -R, 0
    while y < R:                                  # kerbs beside the road: every other block sunk
        if i % 2:
            sunk += [rect(hw, hw + KERB_W, y, y + KERB_L), rect(-hw - KERB_W, -hw, y, y + KERB_L)]
        y += KERB_L; i += 1
    cut = Part.makeCompound([f.extrude(V(0, 0, SINK + 1)) for f in sunk])
    cut.translate(V(0, 0, z - SINK))
    plate = plate.cut(cut)
    lines = Part.makeCompound([f.extrude(V(0, 0, SINK)) for f in keep])
    lines.translate(V(0, 0, z - SINK))
    plate = plate.fuse(lines.common(disc))
    # nose mark: engraved triangle on the right verge, at the front
    tri = Part.Face(Part.makePolygon([V(-3, -4, 0), V(3, -4, 0), V(0, 4, 0), V(-3, -4, 0)]))
    tri.translate(V(hw + KERB_W + 3.5, 25, z - 0.6))
    return plate.cut(tri.extrude(V(0, 0, 1)))


def build_platform():
    plate = Part.makeCylinder(PLATE_R, PLATE_T, V(0, 0, PLATE_Z0))
    joints = []
    for k in range(6):
        l, j = lug(k)
        plate = plate.fuse(l)
        joints.append(j)
    plain = plate.removeSplitter()
    return road_top(plain).removeSplitter(), plain, joints


# ---------------- ghosts and clearance checks ----------------

def place(shape, pose):
    """Platform shape built at home -> where the pose puts it."""
    R, t = pose["R"], pose["t"]
    M = App.Matrix(R[0][0], R[0][1], R[0][2], t[0], R[1][0], R[1][1], R[1][2], t[1],
                   R[2][0], R[2][1], R[2][2], t[2], 0, 0, 0, 1)
    s = shape.copy()
    s.translate(V(0, 0, -H0))
    s.transformShape(M)
    return s


def leg_ghosts(L, A, P):
    """Horn (in its plane, EYE_OFF behind the rod-end centre A), the rod end on the horn, the rod to P."""
    B, u, a = frame(L)
    H = hp(B, a)
    T = A - a * EYE_OFF
    n = (T - H).cross(a); n.normalize()
    pts = [H + n * 3, T + n * 2.5, T - n * 2.5, H - n * 3]
    horn = Part.Face(Part.makePolygon(pts + [pts[0]])).extrude(a * 2)
    horn.translate(-a * 1)
    horn = horn.fuse(Part.makeCylinder(3.5, 2, H - a, a))
    eye = Part.makeCylinder(EYE_R, EYE_W, A - a * (EYE_W / 2), a)
    r = P - A; Lr = r.Length; r.normalize()
    rod = Part.makeCylinder(ROD_D / 2, Lr - 2 * (EYE_R + 1), A + r * (EYE_R + 1), r)
    return horn, eye, rod


def servo_ghost(L):
    B, u, a = frame(L)
    H = hp(B, a)
    z0, z1 = SHAFT_FROM_TOP - BODY_L, SHAFT_FROM_TOP
    s = box(H, u, a, -27.2, -4.5, 12.2, z0, z1)
    s = s.fuse(box(H, u, a, -FACE - RECESS + 0.05, -FACE - RECESS + 2.5, 12.2, SLOT_ZC - 16.25, SLOT_ZC + 16.25))
    return s.fuse(Part.makeCylinder(3, 3.5, H - a * 4.5, a))


def check(base, plat_plain):
    found = []
    for k, L in enumerate(G["legs"]):
        v = base.common(servo_ghost(L)).Volume
        if v > 0.01:
            found.append(("servo", k, "overlaps the base", round(v, 2)))
    for pose in G["poses"]:
        pl = place(plat_plain, pose)
        parts = [leg_ghosts(L, V(*pose["A"][k]), V(*pose["P"][k])) for k, L in enumerate(G["legs"])]
        for k, (horn, eye, rod) in enumerate(parts):
            for nm, s in (("horn", horn), ("horn rod end", eye), ("rod", rod)):
                v = base.common(s).Volume
                if v > 0.01:
                    found.append((pose["pose"], f"{nm} {k} hits the base", round(v, 1)))
            cm = pl.common(rod)
            if cm.Volume > 0.01:
                P = V(*pose["P"][k])
                found.append((pose["pose"], f"rod {k} hits the platform", round(cm.Volume, 1),
                              "at", round((cm.Solids[0].CenterOfMass - P).Length, 1), "mm from its joint"))
            for j in range(k + 1, 6):
                if rod.distToShape(parts[j][2])[0] < 0.5:
                    found.append((pose["pose"], f"rods {k} and {j} touch"))
        if pl.distToShape(base)[0] < 1:
            found.append((pose["pose"], "platform within 1 mm of the base"))
    return found


if True:
    base = build_base()
    base, lid = build_bottom_lid(base)
    diff = build_diffuser()
    plat, plat_plain, joints = build_platform()
    for nm, s in (("BASE", base), ("LID", lid), ("DIFFUSER", diff), ("PLATFORM", plat)):
        print(nm, "valid", s.isValid(), "vol cm3", round(s.Volume / 1000, 1), "bbox", s.BoundBox)
    for nm, s in (("lid", lid), ("diffuser", diff)):
        if base.common(s).Volume > 0.01:
            print("CLASH", nm, "overlaps the base")
    problems = check(base, plat_plain)
    print("poses checked:", len(G["poses"]), "problems:", len(problems))
    for p in problems:
        print("CLASH", p)
    doc = App.newDocument("toybase3")
    objs = {}
    for nm, s in (("Base", base), ("LidBottom", lid), ("RingDiffuser", diff), ("Platform", plat)):
        o = doc.addObject("Part::Feature", nm); o.Shape = s; objs[nm] = o
    grp = doc.addObject("App::DocumentObjectGroup", "Ghosts_not_printed")
    home = G["poses"][0]
    servos, horns, rods = [], [], []
    for k, L in enumerate(G["legs"]):
        hn, ey, rd = leg_ghosts(L, V(*home["A"][k]), V(*home["P"][k]))
        servos.append(servo_ghost(L)); horns += [hn, ey]; rods.append(rd)
        P, b = joints[k]
        horns.append(Part.makeCylinder(EYE_R, EYE_W, P - b * (EYE_W / 2), b))
    for nm, shapes in (("Servos", servos), ("HornsRodEnds", horns), ("Rods", rods)):
        o = doc.addObject("Part::Feature", nm); o.Shape = Part.makeCompound(shapes); grp.addObject(o)
    doc.recompute()
    doc.saveAs(HERE + "/toybase3.FCStd")
    for nm in objs:
        Mesh.export([objs[nm]], HERE + "/work/toybase3-" + nm.lower() + ".3mf")
    import render
    C = {"base": (0.85, 0.55, 0.3), "lid": (0.5, 0.6, 0.45), "diff": (0.85, 0.2, 0.2), "plat": (0.45, 0.45, 0.5),
         "ghost": (0.6, 0.6, 0.65), "horn": (0.35, 0.5, 0.85)}
    render.render_all([("b", base, C["base"]), ("d", diff, C["diff"])], HERE + "/work/toybase3_base")
    render.render_all([("p", plat, C["plat"])], HERE + "/work/toybase3_platform")
    render.render_all([("b", base, C["base"]), ("d", diff, C["diff"]), ("p", plat, C["plat"]),
                       ("s", Part.makeCompound(servos), C["ghost"]), ("h", Part.makeCompound(horns), C["horn"]),
                       ("r", Part.makeCompound(rods), C["ghost"])], HERE + "/work/toybase3_assembly")
    lift = lambda s, dz: s.copy().translate(V(0, 0, dz))
    render.render_all([("b", base, C["base"]), ("d", lift(diff, 25), C["diff"]), ("l", lift(lid, -30), C["lid"])],
                      HERE + "/work/toybase3_exploded")
    print("DONE")
