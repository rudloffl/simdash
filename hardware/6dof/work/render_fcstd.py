# Previews of toybase3.FCStd:  QT_QPA_PLATFORM=offscreen freecad.cmd work/render_fcstd.py
import sys
sys.path.insert(0, "/home/laurent/monocoqueclaude/simdash/hardware/6dof/work")
import FreeCAD as App, render
from FreeCAD import Vector as V
W = "/home/laurent/monocoqueclaude/simdash/hardware/6dof/work/"
doc = App.openDocument(W + "../toybase3.FCStd")
loose = [o.Name for o in doc.Objects if o.TypeId == "Sketcher::SketchObject" and not o.FullyConstrained]
print("SKETCHES", len([o for o in doc.Objects if o.TypeId == "Sketcher::SketchObject"]), "not fully constrained:", loose)
sh = lambda n: doc.getObject(n).Shape
C = {"Base": (0.85, 0.55, 0.3), "LidBottom": (0.5, 0.6, 0.45), "RingDiffuser": (0.85, 0.2, 0.2), "Platform": (0.45, 0.45, 0.5)}
render.render_all([(n, sh(n), C[n]) for n in ("Base", "RingDiffuser", "Platform")], W + "toybase3_assembly")
render.render_all([("Base", sh("Base"), C["Base"])], W + "toybase3_base")
render.render_all([("Platform", sh("Platform"), C["Platform"])], W + "toybase3_platform")
lift = lambda s, dz: s.copy().translate(V(0, 0, dz))
render.render_all([("Base", sh("Base"), C["Base"]), ("d", lift(sh("RingDiffuser"), 25), C["RingDiffuser"]),
                   ("l", lift(sh("LidBottom"), -30), C["LidBottom"])], W + "toybase3_exploded")
import Mesh
for n in C:
    Mesh.export([doc.getObject(n)], W + "toybase3-" + n.lower() + ".3mf")
print("RENDERED")
