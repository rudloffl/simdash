# Preview renderer for FreeCAD shapes: orthographic numpy z-buffer rasteriser.
# Used by truck.py because the snap's offscreen GUI has no OpenGL for screenshots.
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

# (title, elevation deg, azimuth deg) - azimuth measured from +X towards +Y.
# Truck front is at x=0 (faces -X), driver side is +Y.
VIEWS = [
    ("3/4 front-left", 35, 30),
    ("3/4 rear-right", 35, -150),
    ("Top", 89.9, -90),
    ("Bottom", -89.9, -90),
    ("Side (from +y)", 0, 90),
    ("Front (from +x)", 0, 0),
]
W, H, SS = 900, 560, 2  # panel size and supersampling factor
BG = np.array([1.0, 1.0, 1.0])


def _triangles(parts, tol=0.3):
    tris, cols = [], []
    for _, shape, color in parts:
        pts, idx = shape.tessellate(tol)
        if not idx:
            continue
        p = np.array([[v.x, v.y, v.z] for v in pts])
        tris.append(p[np.array(idx)])
        cols.append(np.tile(color, (len(idx), 1)))
    return np.concatenate(tris), np.concatenate(cols)


def _camera(elev, azim):
    e, a = np.radians(elev), np.radians(azim)
    fwd = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])  # towards camera
    right = np.cross([0, 0, 1], fwd)
    right /= np.linalg.norm(right)
    up = np.cross(fwd, right)
    return fwd, right, up


def render_view(tris, cols, elev, azim):
    fwd, right, up = _camera(elev, azim)
    w, h = W * SS, H * SS
    u = tris @ right
    v = tris @ up
    d = tris @ fwd
    umin, umax, vmin, vmax = u.min(), u.max(), v.min(), v.max()
    scale = 0.92 * min(w / (umax - umin), h / (vmax - vmin))
    px = (u - (umin + umax) / 2) * scale + w / 2
    py = h / 2 - (v - (vmin + vmax) / 2) * scale

    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    n[(n @ fwd) < 0] *= -1  # face normals towards camera
    key = fwd + 0.6 * up + 0.4 * right
    key /= np.linalg.norm(key)
    diff = np.clip(n @ key, 0, 1)
    rim = np.clip(n @ np.array([0, 0, 1.0]), 0, 1)
    shade = cols * (0.30 + 0.62 * diff + 0.15 * rim)[:, None]
    # small specular highlight
    hvec = (key + fwd) / np.linalg.norm(key + fwd)
    shade += 0.25 * (np.clip(n @ hvec, 0, 1) ** 30)[:, None]
    shade = np.clip(shade, 0, 1)

    zbuf = np.full((h, w), -np.inf)
    img = np.tile(BG, (h, w, 1))
    for t in range(len(tris)):
        x0, x1, x2 = px[t]
        y0, y1, y2 = py[t]
        xmin, xmax = int(max(np.floor(min(x0, x1, x2)), 0)), int(min(np.ceil(max(x0, x1, x2)), w - 1))
        ymin, ymax = int(max(np.floor(min(y0, y1, y2)), 0)), int(min(np.ceil(max(y0, y1, y2)), h - 1))
        if xmax < xmin or ymax < ymin:
            continue
        den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(den) < 1e-9:
            continue
        gx, gy = np.meshgrid(np.arange(xmin, xmax + 1) + 0.5, np.arange(ymin, ymax + 1) + 0.5)
        l0 = ((y1 - y2) * (gx - x2) + (x2 - x1) * (gy - y2)) / den
        l1 = ((y2 - y0) * (gx - x2) + (x0 - x2) * (gy - y2)) / den
        l2 = 1 - l0 - l1
        inside = (l0 >= -1e-6) & (l1 >= -1e-6) & (l2 >= -1e-6)
        if not inside.any():
            continue
        dz = l0 * d[t, 0] + l1 * d[t, 1] + l2 * d[t, 2]
        sub = zbuf[ymin:ymax + 1, xmin:xmax + 1]
        win = inside & (dz > sub)
        sub[win] = dz[win]
        img[ymin:ymax + 1, xmin:xmax + 1][win] = shade[t]
    # edge darkening: outline where depth jumps (silhouettes and creases)
    z = np.where(np.isfinite(zbuf), zbuf, zbuf[np.isfinite(zbuf)].min() - 500)
    jump = np.zeros_like(z, dtype=bool)
    jump[:, 1:] |= np.abs(np.diff(z, axis=1)) > 4
    jump[1:, :] |= np.abs(np.diff(z, axis=0)) > 4
    img[jump] *= 0.35
    return img.reshape(H, SS, W, SS, 3).mean(axis=(1, 3))


def render_all(parts, out_base):
    tris, cols = _triangles(parts)
    print("triangles:", len(tris))
    fig, axes = plt.subplots(3, 2, figsize=(W * 2 / 100, H * 3 / 100 + 0.6), dpi=100)
    for ax, (title, elev, azim) in zip(axes.flat, VIEWS):
        ax.imshow(render_view(tris, cols, elev, azim))
        ax.set_title(title, fontsize=11)
        ax.set_axis_off()
    fig.subplots_adjust(left=0, right=1, bottom=0, top=0.97, wspace=0.01, hspace=0.08)
    fig.savefig(out_base + ".png")
    plt.close(fig)
    print("RENDERED", out_base + ".png")


def render_single(parts, path, title, view=0):
    tris, cols = _triangles(parts)
    _, elev, azim = VIEWS[view]
    fig, ax = plt.subplots(figsize=(W / 100, H / 100 + 0.4), dpi=100)
    ax.imshow(render_view(tris, cols, elev, azim))
    ax.set_title(title, fontsize=11)
    ax.set_axis_off()
    fig.subplots_adjust(left=0, right=1, bottom=0, top=0.93)
    fig.savefig(path)
    plt.close(fig)
