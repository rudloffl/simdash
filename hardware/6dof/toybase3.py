# toybase3 (parametric): builds toybase3.FCStd as PartDesign bodies with constrained sketches, every dimension
# driven by the spreadsheet "Params" in the file. After this first build, the FCStd is the source: edit it in
# FreeCAD (change a cell in Params, or a sketch). Re-running this script OVERWRITES the file.
#   QT_QPA_PLATFORM=offscreen freecad.cmd toybase3.py
# Frame as in toybase/toybase2: nose = +y, z = 0 at the servo shaft axes, lengths in mm, angles in degrees.
import math, os, re
import FreeCAD as App, Part, Sketcher
from FreeCAD import Vector as V

HERE = os.path.dirname(os.path.abspath(__file__))   # hardware/6dof

# ---------------------------------------------------------------- the spreadsheet
# (alias, value or formula, note). Formulas use the aliases above them. Inputs first, derived cells after.
PARAMS = [
    ("# simdash geometry (keep equal to simdash's motion.json; servo 0 = rear pair, left)", None, None),
    ("base_r", 70, "base centre -> rod-end centre on the horn (simdash base_r)"),
    ("base_angle", 46, "between the two servos of a pair, seen from the centre"),
    ("shaft_angle", 80, "shaft axis off the tangent (90 = radial shafts)"),
    ("horns_in", 1, "1: horns of a pair point at each other, 0: away"),
    ("horn", 25, "shaft -> rod-end bolt on the horn"),
    ("rod", 120, "rod-end centre to rod-end centre"),
    ("plat_r", 75, "platform centre -> rod-end centre"),
    ("plat_angle", 10, "between the two joints of a platform pair"),
    ("home_angle", 30, "horn angle at home, + = up"),
    ("# servo pocket (MG90, your measurements from toybase)", None, None),
    ("eye_off", 4, "rod-end centre outside the horn plane: half horn + washer + half eye"),
    ("face", 10.2, "arm end face behind the horn plane"),
    ("recess", 4.5, "tab recess depth"),
    ("slot", 26, "body slot depth beyond the recess"),
    ("slot_w", 14, ""), ("slot_h", 24, ""), ("rec_w", 14, ""), ("rec_h", 34, ""),
    ("screw_d", 1.5, "servo tab screw pilot"), ("screw_pitch", 27.6, ""), ("screw_depth", 8, ""),
    ("shaft_from_top", 5.9, "MG90 shaft centre from the body's end"), ("body_l", 22.8, "MG90 body length"),
    ("drop_w", 10, "servo lead + plug drop hole behind the body"), ("drop_l", 12, ""),
    ("# base body", None, None),
    ("arm_w", 22, ""), ("arm_len", 60, "arm block length inwards from the face"), ("hub_r", 49, ""),
    ("# LED ring on top (toybase2 Sketch013) + 1 mm diffuser", None, None),
    ("ring_id", 70, ""), ("ring_od", 87, ""), ("ring_depth", 4.5, "ring + gap + diffuser"),
    ("diff_t", 1, "diffuser thickness"), ("diff_step", 0.5, "diffuser seat wider than the ring groove, each side"),
    ("ring_wire_d", 5, ""), ("ring_wire_at", 270, "angle of the ring's wire hole"), ("skin", 2, "under the ring groove"),
    ("# electronics, hung from the bay ceiling (toybase2 Sketch001 space claims)", None, None),
    ("pca_l", 62, ""), ("pca_w", 26, ""), ("pca_hx", 27.7, "PCA hole positions"), ("pca_hy", 9.7, ""),
    ("pca_drop", 9, "PCA back below the ceiling"), ("boss_d", 6, ""), ("pilot_d", 2.2, "M2.5 self-tap"),
    ("pilot_depth", 7, ""),
    ("pyb_x0", -16.5, "pyboard claim"), ("pyb_x1", 16.5, ""), ("pyb_y0", -2, ""), ("pyb_y1", 40, ""),
    ("pyb_zone", 9, "pyboard + USB plug under the ceiling"), ("usb_w", 14, ""),
    ("clr", 1, "clearance around both boards"), ("cav_r", 40, "round cable space in the bay"),
    ("supply_d", 7, "5 V lead hole"), ("supply_at", -30, ""), ("supply_z", -12, ""),
    ("# bottom lid", None, None),
    ("blid_r", 46, "lid seat radius"), ("blid_t", 2, ""), ("lid_clr", 0.2, ""),
    ("m3_clear", 3.4, ""), ("m3_head", 6.4, "countersink diameter"), ("m3_pilot", 2.5, "M3 self-tap"),
    ("m3_depth", 7, ""), ("lid_screw_a0", 30, "first lid screw angle (then every 90)"),
    ("# platform", None, None),
    ("eye_r", 4.75, "rod end eye radius"), ("eye_w", 5, "rod end eye width"), ("spacer", 2.5, "eye -> lug"),
    ("tab_t", 5, "lug thickness"), ("tab_w", 12, "lug width"), ("plate_t", 5, ""), ("plate_gap", 1.5, ""),
    ("plate_r", 70, ""), ("road_w", 110, ""), ("line_w", 1.5, ""), ("line_in", 3, "edge line in from the road edge"),
    ("kerb_w", 6, ""), ("kerb_l", 8, ""), ("sink", 0.8, "road surface below the lines"),
    ("dash_l", 6, ""), ("dash_gap", 5, ""),
    ("# ---- derived: don't edit below ----", None, None),
    ("slot_top", "shaft_from_top + (slot_h - body_l) / 2", ""),
    ("slot_zc", "slot_top - slot_h / 2", ""),
    ("slot_bot", "slot_zc - slot_h / 2", ""),
    ("z_bot", "slot_zc - rec_h / 2 - 3", "base underside"),
    ("z_top", "slot_zc + rec_h / 2 + 3", "base top"),
    ("base_h", "z_top - z_bot", ""),
    ("ceil_z", "z_top - ring_depth - skin", "bay ceiling"),
    ("bay_h", "ceil_z - z_bot", ""),
    ("rec_top", "slot_zc + rec_h / 2", ""),
    ("screw_z1", "slot_zc - screw_pitch / 2", ""), ("screw_z2", "slot_zc + screw_pitch / 2", ""),
    ("x_face", "-(eye_off + face)", "servo frame: x along the shaft, 0 at the rod-end centre"),
    ("x_recess", "x_face - recess", ""), ("x_slot_in", "x_recess - slot", ""),
    ("x_arm_in", "x_face - arm_len", ""), ("x_drop_out", "x_slot_in + drop_l", ""),
    ("b0", "-90 - base_angle / 2", "servo 0 direction from the centre"),
    ("flip", "1 - 2 * horns_in", ""),
    ("ux0", "flip * (-sin(shaft_angle) * -sin(b0) - cos(shaft_angle) * cos(b0))", "servo 0 horn direction"),
    ("uy0", "flip * (-sin(shaft_angle) * cos(b0) - cos(shaft_angle) * sin(b0))", ""),
    ("bx0", "base_r * cos(b0)", "servo 0 rod-end centre"), ("by0", "base_r * sin(b0)", ""),
    ("adot", "-uy0 * bx0 + ux0 * by0", ""),
    ("ax0", "-uy0 * adot / abs(adot)", "servo 0 shaft axis, outwards"), ("ay0", "ux0 * adot / abs(adot)", ""),
    ("phi0", "atan2(ay0, ax0) / 1deg", "servo 0 frame rotation"),
    ("p0", "-150 + plat_angle / 2", "platform joint 0 direction"),
    ("px0", "plat_r * cos(p0)", ""), ("py0", "plat_r * sin(p0)", ""),
    ("hax", "bx0 + horn * cos(home_angle) * ux0", "horn tip at home"),
    ("hay", "by0 + horn * cos(home_angle) * uy0", ""),
    ("h0", "horn * sin(home_angle) + sqrt(rod ^ 2 - (px0 - hax) ^ 2 - (py0 - hay) ^ 2)", "joints above the shafts at home"),
    ("plate_z0", "h0 + eye_r + plate_gap", "platform underside at home"),
    ("plate_top", "plate_z0 + plate_t", ""), ("road_z", "plate_top - sink", ""),
    ("x_lug", "-(eye_w / 2 + spacer)", "lug face, joint frame"), ("lug_top", "plate_z0 + 0.5 - h0", ""),
    ("pca_hl", "pca_l / 2 + clr", ""), ("pca_hw", "pca_w / 2 + clr", ""),
    ("pyb_l", "pyb_x0 - clr", ""), ("pyb_r", "pyb_x1 + clr", ""), ("pyb_f", "pyb_y0 - clr", ""), ("pyb_b", "pyb_y1 + clr", ""),
    ("usb_z", "ceil_z - 1", ""), ("usb_h", "pyb_zone - 1", ""), ("usb_y0", "pyb_y1 - 2", ""), ("usb_y1", "pyb_y1 + 28", ""),
    ("r_in", "ring_id / 2 - 0.3", ""), ("r_out", "ring_od / 2 + 0.3", ""),
    ("seat_in", "r_in - diff_step", ""), ("seat_out", "r_out + diff_step", ""),
    ("groove_z", "z_top - ring_depth", ""), ("seat_z", "z_top - diff_t", ""),
    ("rw_x", "(ring_id + ring_od) / 4 * cos(ring_wire_at)", ""), ("rw_y", "(ring_id + ring_od) / 4 * sin(ring_wire_at)", ""),
    ("boss_z", "ceil_z - pca_drop", ""), ("lid_z", "z_bot + blid_t", "lid seat ceiling"),
    ("lid_screw_r", "(cav_r + blid_r) / 2 + 0.5", ""),
    ("hw", "road_w / 2", ""), ("line_x", "hw - line_in", ""),
    ("line_half", "sqrt(plate_r ^ 2 - line_x ^ 2) - 0.5", "edge lines stop inside the plate"),
    ("kerb_n", "trunc((2 * plate_r + 2) / (2 * kerb_l)) + 1", ""),
    ("dash_n", "trunc((2 * plate_r - 4 - dash_l) / (dash_l + dash_gap)) + 1", ""),
]

# python evaluation of the same formulas (initial sketch geometry close to the solution)
DEG = {"cos": lambda d: math.cos(math.radians(d)), "sin": lambda d: math.sin(math.radians(d)),
       "atan2": lambda y, x: math.degrees(math.atan2(y, x)), "sqrt": math.sqrt, "abs": abs, "trunc": math.trunc}
P = {}
for alias, val, _ in PARAMS:
    if val is None:
        continue
    if isinstance(val, str):
        P[alias] = eval(val.replace("^", "**").replace("/ 1deg", ""), dict(DEG), dict(P))
    else:
        P[alias] = val


def ex(e):
    """Expression for a property: aliases -> Params.alias."""
    if isinstance(e, (int, float)):
        return str(e)
    return re.sub(r"\b([a-z_][a-z0-9_]*)\b", lambda m: "Params." + m.group(1) if m.group(1) in P else m.group(1), e)


def ev(e):
    return e if isinstance(e, (int, float)) else eval(e.replace("^", "**"), dict(DEG), dict(P))


# ---------------------------------------------------------------- helpers
doc = App.newDocument("toybase3")
sheet = doc.addObject("Spreadsheet::Sheet", "Params")
row = 1
for alias, val, note in PARAMS:
    if val is None:
        sheet.set(f"A{row}", "'" + alias.lstrip("# ")); row += 1; continue
    sheet.set(f"A{row}", alias)
    sheet.set(f"B{row}", ("=" + val.replace(",", ";")) if isinstance(val, str) else str(val))
    sheet.setAlias(f"B{row}", alias)
    if note:
        sheet.set(f"C{row}", "'" + note)
    row += 1
sheet.setColumnWidth("A", 130); sheet.setColumnWidth("C", 420)
doc.recompute()


def origin(body, role):
    return [f for f in body.Origin.OriginFeatures if f.Role == role][0]


def lcs(body, name, x, y, z, rot):
    c = body.newObject("PartDesign::CoordinateSystem", name)
    c.AttachmentSupport = [(origin(body, "XY_Plane"), "")]
    c.MapMode = "ObjectXY"
    for k, e in (("Base.x", x), ("Base.y", y), ("Base.z", z), ("Rotation.Angle", rot)):
        c.setExpression(".AttachmentOffset." + k, ex(e))
    c.Visibility = False
    return c


def sketch(body, name, support, mode="ObjectXY", offset=0, reverse=False):
    s = body.newObject("Sketcher::SketchObject", name)
    s.AttachmentSupport = [(support, "")]
    s.MapMode = mode
    s.MapReversed = reverse
    if offset != 0:
        s.setExpression(".AttachmentOffset.Base.z", ex(offset))
    return s


def dist(s, kind, geo, pos, e):
    i = s.addConstraint(Sketcher.Constraint(kind, geo, pos, ev(e)))
    if not isinstance(e, (int, float)):
        s.setExpression(f"Constraints[{i}]", ex(e))
    return i


def rect(s, x0, y0, x1, y1):
    """Fully constrained rectangle, corners driven by expressions."""
    X0, Y0, X1, Y1 = ev(x0), ev(y0), ev(x1), ev(y1)
    pts = [V(X0, Y0, 0), V(X1, Y0, 0), V(X1, Y1, 0), V(X0, Y1, 0)]
    g = [s.addGeometry(Part.LineSegment(pts[i], pts[(i + 1) % 4])) for i in range(4)]
    for i in range(4):
        s.addConstraint(Sketcher.Constraint("Coincident", g[i], 2, g[(i + 1) % 4], 1))
    s.addConstraint(Sketcher.Constraint("Horizontal", g[0])); s.addConstraint(Sketcher.Constraint("Horizontal", g[2]))
    s.addConstraint(Sketcher.Constraint("Vertical", g[1])); s.addConstraint(Sketcher.Constraint("Vertical", g[3]))
    dist(s, "DistanceX", g[0], 1, x0); dist(s, "DistanceY", g[0], 1, y0)
    dist(s, "DistanceX", g[1], 2, x1); dist(s, "DistanceY", g[1], 2, y1)
    return g


def circle(s, cx, cy, d):
    g = s.addGeometry(Part.Circle(V(ev(cx), ev(cy), 0), V(0, 0, 1), ev(d) / 2))
    if cx == 0 and cy == 0:
        s.addConstraint(Sketcher.Constraint("Coincident", g, 3, -1, 1))
    else:
        dist(s, "DistanceX", g, 3, cx); dist(s, "DistanceY", g, 3, cy)
    i = s.addConstraint(Sketcher.Constraint("Diameter", g, ev(d)))
    if not isinstance(d, (int, float)):
        s.setExpression(f"Constraints[{i}]", ex(d))
    return g


def polygon(s, pts):
    """Closed polygon with every vertex fixed by expressions."""
    P_ = [V(ev(x), ev(y), 0) for x, y in pts]
    n = len(P_)
    g = [s.addGeometry(Part.LineSegment(P_[i], P_[(i + 1) % n])) for i in range(n)]
    for i in range(n):
        s.addConstraint(Sketcher.Constraint("Coincident", g[i], 2, g[(i + 1) % n], 1))
        dist(s, "DistanceX", g[i], 1, pts[i][0]); dist(s, "DistanceY", g[i], 1, pts[i][1])
    return g


def feature(body, kind, name, profile, length, reversed_=False, through=False, label=None):
    f = body.newObject("PartDesign::" + kind, name)
    f.Profile = profile
    if through:
        f.Type = "ThroughAll"
    else:
        f.Type = "Length"
        if isinstance(length, (int, float)):
            f.Length = length
        else:
            f.setExpression("Length", ex(length))
    f.Reversed = reversed_
    f.Refine = True
    profile.Visibility = False
    if label:
        f.Label = label
    return f


def mirror_polar(body, name, originals, with_polar=True):
    prev = body.Tip
    mt = body.newObject("PartDesign::MultiTransform", name)
    mt.Originals = originals
    mir = body.newObject("PartDesign::Mirrored", name + "Mirror")
    mir.MirrorPlane = (origin(body, "YZ_Plane"), [""])
    tr = [mir]
    if with_polar:
        pol = body.newObject("PartDesign::PolarPattern", name + "Polar")
        pol.Axis = (origin(body, "Z_Axis"), [""]); pol.Occurrences = 3; pol.Angle = 360
        tr.append(pol)
    mt.Transformations = tr
    mt.Refine = True
    chain(body, mt, prev)
    return mt


def chain(body, feat, prev):
    """Creating a pattern's sub-steps moves the body's tip: put the pattern back right after prev."""
    feat.BaseFeature = prev
    body.Tip = feat


# ---------------------------------------------------------------- base
base = doc.addObject("PartDesign::Body", "Base")
XY = origin(base, "XY_Plane")
s = sketch(base, "HubSketch", XY, offset="z_bot")
circle(s, 0, 0, "2 * hub_r")
hub = feature(base, "Pad", "Hub", s, "base_h")

S0 = lcs(base, "Servo0Frame", "bx0", "by0", 0, "phi0")
s = sketch(base, "ArmSketch", S0, offset="z_bot"); rect(s, "x_arm_in", "-arm_w / 2", "x_face", "arm_w / 2")
arm = feature(base, "Pad", "Arm", s, "base_h")
s = sketch(base, "TabRecessSketch", S0, offset="rec_top"); rect(s, "x_recess", "-rec_w / 2", "x_face + 1", "rec_w / 2")
recess = feature(base, "Pocket", "TabRecess", s, "rec_h")
s = sketch(base, "SlotSketch", S0, offset="slot_top"); rect(s, "x_slot_in", "-slot_w / 2", "x_face + 1", "slot_w / 2")
slot = feature(base, "Pocket", "Slot", s, "slot_h")
s = sketch(base, "DropSketch", S0, offset="slot_bot"); rect(s, "x_slot_in", "-drop_w / 2", "x_drop_out", "drop_w / 2")
drop = feature(base, "Pocket", "LeadDrop", s, 0, through=True)
s = sketch(base, "TabScrewSketch", S0, mode="ObjectYZ", offset="x_recess")
circle(s, 0, "screw_z1", "screw_d"); circle(s, 0, "screw_z2", "screw_d")
screws = feature(base, "Pocket", "TabScrews", s, "screw_depth")
servos = mirror_polar(base, "SixServos", [arm, recess, slot, drop, screws])

s = sketch(base, "BayRoundSketch", XY, offset="z_bot"); circle(s, 0, 0, "2 * cav_r")
feature(base, "Pocket", "BayRound", s, "bay_h", reversed_=True)
s = sketch(base, "BayPCASketch", XY, offset="z_bot"); rect(s, "-pca_hl", "-pca_hw", "pca_hl", "pca_hw")
feature(base, "Pocket", "BayPCA", s, "bay_h", reversed_=True)
s = sketch(base, "BayPyboardSketch", XY, offset="z_bot"); rect(s, "pyb_l", "pyb_f", "pyb_r", "pyb_b")
feature(base, "Pocket", "BayPyboard", s, "bay_h", reversed_=True)
s = sketch(base, "USBSketch", XY, offset="usb_z"); rect(s, "-usb_w / 2", "usb_y0", "usb_w / 2", "usb_y1")
feature(base, "Pocket", "USB", s, "usb_h")
SUP = lcs(base, "SupplyFrame", 0, 0, 0, "supply_at")
s = sketch(base, "SupplySketch", SUP, mode="ObjectYZ", offset=25); circle(s, 0, "supply_z", "supply_d")
feature(base, "Pocket", "SupplyHole", s, 40, reversed_=True)
s = sketch(base, "RingGrooveSketch", XY, offset="z_top"); circle(s, 0, 0, "2 * r_in"); circle(s, 0, 0, "2 * r_out")
feature(base, "Pocket", "RingGroove", s, "ring_depth")
s = sketch(base, "DiffuserSeatSketch", XY, offset="z_top"); circle(s, 0, 0, "2 * seat_in"); circle(s, 0, 0, "2 * seat_out")
feature(base, "Pocket", "DiffuserSeat", s, "diff_t")
s = sketch(base, "RingWireSketch", XY, offset="groove_z"); circle(s, "rw_x", "rw_y", "ring_wire_d")
feature(base, "Pocket", "RingWire", s, "skin + 1")
s = sketch(base, "LidSeatSketch", XY, offset="z_bot"); circle(s, 0, 0, "2 * blid_r")
feature(base, "Pocket", "LidSeat", s, "blid_t", reversed_=True)
s = sketch(base, "PCABossSketch", XY, offset="ceil_z")
for sx in ("-", ""):
    for sy in ("-", ""):
        circle(s, sx + "pca_hx", sy + "pca_hy", "boss_d")
feature(base, "Pad", "PCABosses", s, "pca_drop", reversed_=True)
s = sketch(base, "PCAPilotSketch", XY, offset="boss_z")
for sx in ("-", ""):
    for sy in ("-", ""):
        circle(s, sx + "pca_hx", sy + "pca_hy", "pilot_d")
feature(base, "Pocket", "PCAPilots", s, "pilot_depth", reversed_=True)
s = sketch(base, "LidPilotSketch", XY, offset="lid_z")
for i in range(4):
    a = f"(lid_screw_a0 + {90 * i})"
    circle(s, f"lid_screw_r * cos{a}", f"lid_screw_r * sin{a}", "m3_pilot")
last = feature(base, "Pocket", "LidPilots", s, "m3_depth", reversed_=True)
base.Tip = last

# ---------------------------------------------------------------- bottom lid
lidb = doc.addObject("PartDesign::Body", "LidBottom")
s = sketch(lidb, "LidSketch", origin(lidb, "XY_Plane"), offset="z_bot"); circle(s, 0, 0, "2 * (blid_r - lid_clr)")
lpad = feature(lidb, "Pad", "Lid", s, "blid_t - 0.1")
s = sketch(lidb, "LidHoleSketch", origin(lidb, "XY_Plane"), offset="-z_bot", reverse=True)
for i in range(4):
    a = f"(lid_screw_a0 + {90 * i})"
    circle(s, f"lid_screw_r * cos{a}", f"-lid_screw_r * sin{a}", "m3_clear")   # reversed sketch: y mirrored
doc.recompute()            # the Hole feature reads its base shape while being set up
hole = lidb.newObject("PartDesign::Hole", "LidScrews")
hole.Profile = s; s.Visibility = False
hole.setExpression("Diameter", ex("m3_clear"))
hole.DepthType = "ThroughAll"
hole.HoleCutType = "Countersink"
hole.setExpression("HoleCutDiameter", ex("m3_head"))
hole.HoleCutCountersinkAngle = 90
hole.Threaded = False
hole.Refine = True
lidb.Tip = hole

# ---------------------------------------------------------------- diffuser
dif = doc.addObject("PartDesign::Body", "RingDiffuser")
s = sketch(dif, "DiffuserSketch", origin(dif, "XY_Plane"), offset="seat_z")
circle(s, 0, 0, "2 * (seat_in + 0.15)"); circle(s, 0, 0, "2 * (seat_out - 0.15)")
dif.Tip = feature(dif, "Pad", "Diffuser", s, "diff_t")

# ---------------------------------------------------------------- platform (at home)
plat = doc.addObject("PartDesign::Body", "Platform")
PXY = origin(plat, "XY_Plane")
s = sketch(plat, "PlateSketch", PXY, offset="plate_z0"); circle(s, 0, 0, "2 * plate_r")
feature(plat, "Pad", "Plate", s, "plate_t")
J0 = lcs(plat, "Joint0Frame", "px0", "py0", "h0", "phi0")
s = sketch(plat, "LugSketch", J0, mode="ObjectYZ", offset="x_lug")
r = P["tab_w"] / 2
top = P["lug_top"]
l1 = s.addGeometry(Part.LineSegment(V(-r, 0, 0), V(-r, top, 0)))
l2 = s.addGeometry(Part.LineSegment(V(-r, top, 0), V(r, top, 0)))
l3 = s.addGeometry(Part.LineSegment(V(r, top, 0), V(r, 0, 0)))
arc = s.addGeometry(Part.ArcOfCircle(Part.Circle(V(0, 0, 0), V(0, 0, 1), r), math.pi, 2 * math.pi))
for c in (("Coincident", l1, 2, l2, 1), ("Coincident", l2, 2, l3, 1), ("Coincident", l3, 2, arc, 2),
          ("Coincident", arc, 1, l1, 1), ("Coincident", arc, 3, -1, 1), ("Vertical", l1), ("Vertical", l3),
          ("Horizontal", l2)):
    s.addConstraint(Sketcher.Constraint(*c))
i = s.addConstraint(Sketcher.Constraint("Radius", arc, r)); s.setExpression(f"Constraints[{i}]", ex("tab_w / 2"))
dist(s, "DistanceY", arc, 1, 0); dist(s, "DistanceY", arc, 2, 0); dist(s, "DistanceY", l2, 1, "lug_top")
lugpad = feature(plat, "Pad", "Lug", s, "tab_t", reversed_=True)
s = sketch(plat, "LugHoleSketch", J0, mode="ObjectYZ", offset="x_lug"); circle(s, 0, 0, "m3_pilot")
lughole = feature(plat, "Pocket", "LugHole", s, "tab_t + 1")
mirror_polar(plat, "SixLugs", [lugpad, lughole])
s = sketch(plat, "RoadSketch", PXY, offset="plate_top"); rect(s, "-hw", "-plate_r - 1", "hw", "plate_r + 1")
feature(plat, "Pocket", "Road", s, "sink")
s = sketch(plat, "KerbSketch", PXY, offset="plate_top"); rect(s, "hw", "-plate_r - 1", "hw + kerb_w", "-plate_r - 1 + kerb_l")
kerb = feature(plat, "Pocket", "Kerb", s, "sink")
prev = plat.Tip
kt = plat.newObject("PartDesign::MultiTransform", "Kerbs"); kt.Originals = [kerb]
lin = plat.newObject("PartDesign::LinearPattern", "KerbsAlong"); lin.Direction = (origin(plat, "Y_Axis"), [""])
lin.setExpression("Occurrences", ex("kerb_n")); lin.setExpression("Length", ex("(kerb_n - 1) * 2 * kerb_l"))
km = plat.newObject("PartDesign::Mirrored", "KerbsMirror"); km.MirrorPlane = (origin(plat, "YZ_Plane"), [""])
kt.Transformations = [lin, km]; kt.Refine = True
chain(plat, kt, prev)
s = sketch(plat, "EdgeLineSketch", PXY, offset="road_z")
rect(s, "line_x - line_w", "-line_half", "line_x", "line_half")
rect(s, "-line_x", "-line_half", "-line_x + line_w", "line_half")
feature(plat, "Pad", "EdgeLines", s, "sink")
s = sketch(plat, "DashSketch", PXY, offset="road_z")
rect(s, "-line_w / 2", "-plate_r + 2", "line_w / 2", "-plate_r + 2 + dash_l")
dash = feature(plat, "Pad", "Dash", s, "sink")
dl = plat.newObject("PartDesign::LinearPattern", "Dashes"); dl.Originals = [dash]
dl.Direction = (origin(plat, "Y_Axis"), [""])
dl.setExpression("Occurrences", ex("dash_n")); dl.setExpression("Length", ex("(dash_n - 1) * (dash_l + dash_gap)"))
dl.Refine = True
s = sketch(plat, "NoseSketch", PXY, offset="plate_top")
polygon(s, [("hw + kerb_w + 1.5", -4), ("hw + kerb_w + 7.5", -4), ("hw + kerb_w + 4.5", 4)])
plat.Tip = feature(plat, "Pocket", "NoseMark", s, 0.6)

doc.recompute()
bad = [o.Name for o in doc.Objects if "Invalid" in o.State or "Error" in o.State]
print("BAD", bad)
for b in (base, lidb, dif, plat):
    sh = b.Shape
    print("BODY", b.Name, "valid", sh.isValid(), "solids", len(sh.Solids), "vol cm3", round(sh.Volume / 1000, 1))
for o in doc.Objects:
    if o.TypeId == "Sketcher::SketchObject":
        try:
            dof = o.solve()
        except Exception:
            dof = "?"
        if o.MalformedConstraints or o.ConflictingConstraints or o.RedundantConstraints:
            print("SKETCH PROBLEM", o.Name, o.ConflictingConstraints, o.RedundantConstraints, o.MalformedConstraints)
print("h0", round(sheet.get("h0"), 2), "phi0", sheet.get("phi0"))
doc.saveAs(HERE + "/toybase3.FCStd")
print("SAVED")
