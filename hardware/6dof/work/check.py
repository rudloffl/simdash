# Clearance checks on toybase3.FCStd (the parametric file), with the poses simdash allows (work/geom.json).
#   QT_QPA_PLATFORM=offscreen freecad.cmd work/check.py
import json, math, os, sys
import FreeCAD as App, Part
from FreeCAD import Vector as V
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # hardware/6dof
sys.path.insert(0, HERE + "/work")
G = json.load(open(HERE + "/work/geom.json"))
doc = App.openDocument(HERE + "/toybase3.FCStd")
S = doc.getObject("Params")
q = lambda a: float(S.get(a))
H0 = q("h0")
EYE_OFF, FACE, RECESS = q("eye_off"), q("face"), q("recess")
SHAFT_FROM_TOP, BODY_L, SLOT_ZC = q("shaft_from_top"), q("body_l"), q("slot_zc")
EYE_R, EYE_W, ROD_D = q("eye_r"), q("eye_w"), 6.0


def frame(L):
    B, u = V(*L["B"], 0), V(*L["u"], 0)
    a = V(-u.y, u.x, 0)
    if a.dot(B) < 0:
        a = -a
    return B, u, a


def box(B, u, a, s0, s1, w, z0, z1):
    c = B + a * s0 - u * (w / 2)
    pts = [c, c + a * (s1 - s0), c + a * (s1 - s0) + u * w, c + u * w]
    pts = [p + V(0, 0, z0) for p in pts]
    return Part.Face(Part.makePolygon(pts + [pts[0]])).extrude(V(0, 0, z1 - z0))


def hp(B, a):
    return B - a * EYE_OFF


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



base = doc.getObject("Base").Shape
plat = doc.getObject("Platform").Shape
lid = doc.getObject("LidBottom").Shape
dif = doc.getObject("RingDiffuser").Shape
L0 = G["legs"][0]
print("CHECK servo 0 from Params", round(q("bx0"), 3), round(q("by0"), 3), "simdash", [round(c, 3) for c in L0["B"]])
print("CHECK home height Params", round(H0, 3), "simdash", round(G["h0"], 3))
for nm, s in (("lid", lid), ("diffuser", dif)):
    print("CHECK", nm, "overlaps base by", round(base.common(s).Volume, 3), "mm3")
# lid holes line up with the pilots: a thin pin through each lid hole must enter a pilot (no base material)
holes = [e for e in lid.Edges if e.Curve.TypeId == "Part::GeomCircle" and abs(e.Curve.Radius - q("m3_clear") / 2) < 0.01
         and abs(e.BoundBox.ZMax - (q("z_bot") + q("blid_t") - 0.1)) < 0.01]
for e in holes:
    c = e.Curve.Center
    pin = Part.makeCylinder(0.9, 5, V(c.x, c.y, q("lid_z") + 0.1))
    print("CHECK lid hole at", round(c.x, 1), round(c.y, 1), "pilot below it:", base.common(pin).Volume < 0.01)
# free-standing slivers in the base
for z in (q("ceil_z") - 1, 0.0, -10.0):
    small = [round(Part.Face(w).Area, 1) for w in base.slice(V(0, 0, 1), z) if 0 < Part.Face(w).Area < 30]
    print("CHECK small sections at z", round(z, 1), small)
problems = check(base, plat)
print("CHECK poses:", len(G["poses"]), "problems:", len(problems))
for p in problems:
    print("CLASH", p)
for k, L in enumerate(G["legs"]):
    P = V(*G["poses"][0]["P"][k]); B, u, a = frame(L)
    eye = Part.makeCylinder(EYE_R, EYE_W, P - a * (EYE_W / 2), a)
    print("CHECK platform eye", k, "overlap", round(plat.common(eye).Volume, 3), "gap", round(plat.distToShape(eye)[0], 2))
