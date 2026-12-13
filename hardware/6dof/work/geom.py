# Export simdash's 6DOF geometry (motion.json) for toybase3.py, in the sketch frame (nose = +y).
# Run from the simdash repo root:  .venv/bin/python hardware/6dof/work/geom.py
import json, sys
sys.path.insert(0, ".")
from simdash import motion as m
g = m._read()["geometry"]
rot = lambda v: (-v[1], v[0]) + tuple(v[2:])          # simdash x-forward -> sketch frame
Rz = ((0, -1, 0), (1, 0, 0), (0, 0, 1))
mul = lambda A, B: tuple(tuple(sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3)) for i in range(3))
T = lambda A: tuple(tuple(A[j][i] for j in range(3)) for i in range(3))
legs = [{"k": k, "B": rot(B), "u": rot(u), "P": rot(P)} for k, (B, u, P) in enumerate(m.legs(g))]
d = m.design(g)
H = m.h0(g)
# poses at the edge of the reach (each axis alone, 95 %) and a few combinations: for clearance checks
rc = d["reach"]
poses = [{}]
for ax, (neg, pos) in rc.items():
    poses += [{ax: -0.95 * neg}, {ax: 0.95 * pos}]
poses += [{"roll": 0.6 * rc["roll"][1], "pitch": 0.6 * rc["pitch"][1]},
          {"roll": -0.6 * rc["roll"][0], "pitch": -0.6 * rc["pitch"][0]},
          {"z": -0.9 * rc["z"][0], "roll": 0.5 * rc["roll"][1]}]
out_poses = []
for p in poses:
    res = m.ik(p, g)
    if not m.within(res, g, p):
        continue
    R = m.rotation(p.get("roll", 0), p.get("pitch", 0), p.get("yaw", 0))
    t = (p.get("x", 0), p.get("y", 0), H + p.get("z", 0))
    out_poses.append({"pose": p, "R": mul(mul(Rz, R), T(Rz)), "t": rot(t),
                      "A": [rot(r["A"]) for r in res], "P": [rot(r["P"]) for r in res]})
json.dump({"g": g, "h0": H, "legs": legs, "bolt_plat": [rot(v) for v in d["bolts"]["plat"]],
           "bolt_horn": [rot(v) for v in d["bolts"]["horn"]], "poses": out_poses},
          open("hardware/6dof/work/geom.json", "w"), indent=1)
print(len(out_poses), "poses;", [p["pose"] for p in out_poses])
