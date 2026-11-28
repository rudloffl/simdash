"""The desk 6DOF's 2.42" OLED (SSD1309, 128x64, 1 bit): simdash draws each screen and sends it to the pyboard.

The board only copies bytes to the display (firmware 9, `D page base64`), so the layout, the fonts and the
race maths all live here. A screen is 8 pages of 128 bytes (a byte = 8 pixels down, lowest bit on top: the
SSD1309's page layout, and MicroPython's MONO_VLSB). Only the pages that changed are sent, plus all of them
every FULL_EVERY s (a board that restarted shows its own idle screen until then).

Screens: "race" (mockup 08: gear, position, lap, delta to your best lap) while AMS2 is on track, the same for
a course loaded in the 6DOF tab (Play a course) at its play head, marked "replay", "idle" (what simdash is
waiting for) otherwise. A loaded course wins over AMS2 (you asked for it), and a demo playing in the tab
(Centre, Demo, Envelope tour, Tilt tour) over both: its own screen, the "demo" one.
"""
import base64
import bisect
import logging
import math
import threading
import time

from . import oled_font, store

log = logging.getLogger("simdash.oled")

W, H = 128, 64
PAGES = H // 8
HZ = 10                 # screens a second at most
FULL_EVERY = 2.0        # s: every page again, changed or not
REF_RETRY = 3.0         # s: look for a new best lap again (it may reach the database just after the game says)

FONTS = {"tiny": oled_font.TINY, "small": oled_font.SMALL, "mid": oled_font.MID, "big": oled_font.BIG}


class Canvas:
    """128x64 pixels, on or off."""

    def __init__(self):
        self.px = bytearray(W * H)

    def set(self, x, y, on=1):
        if 0 <= x < W and 0 <= y < H:
            self.px[y * W + x] = on

    def get(self, x, y):
        return self.px[y * W + x]

    def hline(self, x0, x1, y):
        for x in range(x0, x1 + 1):
            self.set(x, y)

    def vline(self, x, y0, y1):
        for y in range(y0, y1 + 1):
            self.set(x, y)

    def rect(self, x0, y0, x1, y1, fill=False):
        if fill:
            for y in range(y0, y1 + 1):
                self.hline(x0, x1, y)
        else:
            self.hline(x0, x1, y0), self.hline(x0, x1, y1), self.vline(x0, y0, y1), self.vline(x1, y0, y1)

    def text_width(self, s, font):
        g = FONTS[font]["glyphs"]
        return sum(g.get(c, g["?"] if "?" in g else (0, 0, 0, 0, ()))[3] for c in s)

    def text(self, x, y, s, font, anchor="l"):
        """s with the top of its line at y; anchor l / m / r: x is its left end, middle or right end."""
        f = FONTS[font]["glyphs"]
        w = self.text_width(s, font)
        x = x - (w // 2 if anchor == "m" else w if anchor == "r" else 0)
        for c in s:
            ox, oy, gw, adv, rows = f.get(c) or f.get("?") or (0, 0, 0, 0, ())
            for r, bits in enumerate(rows):
                for i in range(gw):
                    if bits >> i & 1:
                        self.set(x + ox + i, y + oy + r)
            x += adv
        return w

    def pages(self):
        """The 8 SSD1309 pages, 128 bytes each."""
        out = []
        px = self.px
        for p in range(PAGES):
            page = bytearray(W)
            for x in range(W):
                v = 0
                for b in range(8):
                    if px[(p * 8 + b) * W + x]:
                        v |= 1 << b
                page[x] = v
            out.append(bytes(page))
        return out


def fit(c, x, y, s, fonts, width, anchor="m"):
    """s in the first font of fonts that fits width pixels (the last one regardless)."""
    for f in fonts:
        if c.text_width(s, f) <= width or f == fonts[-1]:
            return c.text(x, y, s, f, anchor)


def fmt_delta(d):
    if d is None:
        return "--.--"
    if abs(d) >= 100:
        return "%+.0f" % d
    return ("+" if d >= 0 else "-") + "%.2f" % abs(d)


def race_screen(live, delta):
    """Mockup 08: four corners split by two lines -- gear, position, lap, delta to your best lap. A course
    (status "course"): the lap corner says "replay lap", the delta corner "paused" while paused."""
    c = Canvas()
    c.vline(64, 0, 63)
    c.hline(0, 127, 32)
    car, lap, sess = live.get("car") or {}, live.get("lap") or {}, live.get("session") or {}
    fit(c, 32, 1, str(car.get("gear") or "N"), ("big", "mid"), 60)
    pos, n = lap.get("pos"), sess.get("num_cars")
    fit(c, 96, 3, "P%s" % pos if pos else "P-", ("mid", "small"), 60)
    if n:
        c.text(96, 19, "of %d" % n, "tiny", "m")
    laps, now = sess.get("laps_in_event") or 0, lap.get("lap")
    fit(c, 32, 36, ("%s/%d" % (now, laps) if laps else str(now)) if now else "-", ("mid", "small", "tiny"), 62)
    course = live.get("status") == "course"
    c.text(32, 53, "replay lap" if course else "lap", "tiny", "m")
    fit(c, 96, 36, fmt_delta(delta), ("mid", "small"), 62)
    c.text(96, 53, "paused" if course and not live.get("playing") else "delta", "tiny", "m")
    return c


def idle_screen(live):
    """Not on track: what simdash is waiting for."""
    c = Canvas()
    c.text(64, 2, "DESK 6DOF", "small", "m")
    c.hline(0, 127, 14)
    st, detail = live.get("status"), live.get("detail") or ""
    sess = live.get("session") or {}
    if st == "paused" and sess.get("track"):
        main, sub = "paused", detail
    elif st in ("recording", "mapping"):
        main, sub = "on track", ""
    else:
        main, sub = "no race", detail or "waiting for AMS2"
    fit(c, 64, 20, main, ("mid", "small"), 124)
    fit(c, 64, 40, sub[:30], ("small", "tiny"), 124)
    if sess.get("track"):
        fit(c, 64, 52, sess["track"][:30], ("tiny",), 124)
    return c


class Delta:
    """Your time against your best lap (any day, this track layout and car) at the same lap distance."""

    def __init__(self):
        self.key = None
        self.looked = 0.0
        self.dist, self.time = [], []

    def _load(self, track, variation, car):
        best = store.best_laps(track, variation, car, limit=1)
        if not best:
            return [], []
        day, sid = store.parse_ref(best[0]["ref"])
        con = store.read_day(day)
        with con:
            rows = con.execute("SELECT lap_dist, lap_time FROM v_samples WHERE session_id=? AND lap=? ORDER BY ts",
                               (sid, best[0]["lap"])).fetchall()
        con.close()
        dist, tm, last = [], [], -1.0
        for d, t in rows:
            if d is not None and t is not None and d > last:
                last = d
                dist.append(d), tm.append(t)
        return dist, tm

    def __call__(self, live):
        s, lap = live.get("session") or {}, live.get("lap") or {}
        if not s.get("track") or lap.get("current") is None or lap.get("dist") is None:
            return None
        key = (s["track"], s["variation"], s["car"], lap.get("best"))
        now = time.monotonic()
        if key != self.key or (not self.dist and now - self.looked > REF_RETRY):
            self.key, self.looked = key, now
            try:
                self.dist, self.time = self._load(s["track"], s["variation"], s["car"])
            except Exception:
                log.exception("best lap for the OLED's delta")
                self.dist, self.time = [], []
        d = lap["dist"]
        if len(self.dist) < 2 or not self.dist[0] <= d <= self.dist[-1]:
            return None
        j = min(max(bisect.bisect_right(self.dist, d) - 1, 0), len(self.dist) - 2)
        f = (d - self.dist[j]) / max(self.dist[j + 1] - self.dist[j], 1e-6)
        return lap["current"] - (self.time[j] + f * (self.time[j + 1] - self.time[j]))


DEMO_TITLES = {"centre": "CENTRE", "axes": "DEMO", "env": "ENVELOPE", "rot": "TILT TOUR"}
_ASCII = {"\u2191": "up ", "\u2193": "down ", "\u2192": "->", "\u2212": "-", "\u2026": "...", "\u00b0": ""}


def ascii_label(s):
    """The tab's labels in the OLED font's ASCII: arrows as words, a real minus as a hyphen."""
    for k, v in _ASCII.items():
        s = s.replace(k, v)
    return " ".join("".join(ch if 32 <= ord(ch) < 127 else "?" for ch in s).split())


def _line(c, x0, y0, x1, y1):
    n = max(abs(x1 - x0), abs(y1 - y0), 1)
    for i in range(n + 1):
        c.set(round(x0 + (x1 - x0) * i / n), round(y0 + (y1 - y0) * i / n))


def _circle(c, cx, cy, r):
    for i in range(64):
        a = 2 * math.pi * i / 64
        c.set(round(cx + r * math.cos(a)), round(cy + r * math.sin(a)))


def _reach(st, ax, v):
    """v against its reach that way (-1..1)."""
    r = (st.get("reach") or {}).get(ax) or [1, 1]
    return max(-1.0, min(1.0, v / (r[1] if v >= 0 else r[0] or 1)))


def demo_screen(st):
    """A demo playing in the tab: its name and speed, a picture of the pose (Tilt tour, and Demo on a tilt axis:
    a horizon that rolls, pitches and turns with the platform; otherwise the centre seen from above in its
    reach, nose up, and a bar for the height), the six numbers, and where it is (the tab's own label)."""
    c = Canvas()
    p = st.get("pose") or {}
    g = lambda k: float(p.get(k) or 0.0)   # noqa: E731
    c.text(0, 0, DEMO_TITLES.get(st.get("kind"), "DEMO") + (" servos" if st.get("servos") else ""), "small")
    c.text(127, 0, ("%.2f" % st.get("speed", 1)).rstrip("0").rstrip(".") + "x", "small", "r")
    c.hline(0, 127, 11)
    # the picture, in 0..62 x 13..52
    cx, cy = 30, 32
    tilt = st.get("kind") == "rot" or (st.get("kind") == "axes" and st.get("label") in ("roll", "pitch", "yaw"))
    if tilt:
        c.rect(1, 13, 60, 52)
        roll, pitch, yaw = _reach(st, "roll", g("roll")), _reach(st, "pitch", g("pitch")), _reach(st, "yaw", g("yaw"))
        # an attitude indicator: the horizon as seen from the platform. Leaning right (roll +) tilts it the
        # other way (its right end rises), nose up (pitch +) drops it. Twice the roll: a few degrees still reads
        a = -math.radians(g("roll") * 2)
        dy = pitch * 16
        dx, dyy = math.cos(a) * 26, math.sin(a) * 26
        _line(c, round(cx - dx), round(cy + dy - dyy), round(cx + dx), round(cy + dy + dyy))
        c.hline(cx - 4, cx - 2, cy), c.hline(cx + 2, cx + 4, cy), c.set(cx, cy)   # the platform's mark
        yx = round(cx - yaw * 26)                 # yaw: a tick on the top edge (+ = nose left)
        c.vline(yx, 14, 17)
    else:
        _circle(c, cx, cy, 19)
        c.set(cx, cy)
        px, py = round(cx - _reach(st, "y", g("y")) * 19), round(cy - _reach(st, "x", g("x")) * 19)   # nose up
        c.rect(px - 1, py - 1, px + 1, py + 1, fill=True)
        c.rect(55, 13, 59, 52)                    # height: a bar, home in the middle
        zy = round(32 - _reach(st, "z", g("z")) * 18)
        c.hline(54, 60, 32)
        c.rect(56, min(zy, 32), 58, max(zy, 32), fill=True)
    # the numbers, right column
    for i, (name, k, unit) in enumerate((("x", "x", ""), ("y", "y", ""), ("z", "z", ""),
                                         ("roll", "roll", ""), ("ptch", "pitch", ""), ("yaw", "yaw", ""))):
        c.text(67, 13 + 8 * i, "%-4s%+6.1f" % (name, g(k)), "tiny")
    c.text(0, 54, ascii_label(st.get("label") or "")[:12] or ("" if st.get("ok", True) else "held"), "tiny")
    if not st.get("ok", True):
        c.text(62, 54, "held", "tiny", "r")
    return c


def screen_for(live, delta, course=None, demo=None):
    if demo:
        return demo_screen(demo)
    if course:
        return race_screen(course, delta(course))
    if live.get("status") in ("recording", "mapping") and (live.get("lap") or {}).get("lap") is not None:
        return race_screen(live, delta(live))
    return idle_screen(live)


def page_lines(pages, sent, full):
    """`D page base64` lines for the pages that differ from sent (all of them when full)."""
    return [b"D %d %s\n" % (i, base64.b64encode(p)) for i, p in enumerate(pages) if full or sent[i] != p]


class Display:
    """A thread: the screen for the live state, HZ times a second, to the board when one with an OLED answers
    (motion.link.screen). Leaves the board alone while the 6DOF is off or simdash is copying files to it."""

    def __init__(self, rec, link, enabled, course=None, demo=None):
        self.rec, self.link, self.enabled = rec, link, enabled
        self.course = course or (lambda: None)   # the 6DOF tab's loaded course, live-shaped (motion.player)
        self.demo = demo or (lambda: None)       # a demo playing in the tab (motion.demo_screen_state)
        self.delta = Delta()
        self.sent = [None] * PAGES
        self.full_at = 0.0
        self.stop_event = threading.Event()
        self.thread = None
        self.on = False   # the 6DOF enabled (looked up once a second: it's a file read)
        self.on_at = 0.0

    def start(self):
        self.thread = threading.Thread(target=self._run, name="oled", daemon=True)
        self.thread.start()

    def stop(self):
        self.stop_event.set()

    def _run(self):
        while not self.stop_event.wait(1 / HZ):
            try:
                self.step()
            except Exception:
                log.exception("OLED update failed")
                self.stop_event.wait(2)

    def step(self):
        now = time.monotonic()
        if now - self.on_at > 1:
            self.on, self.on_at = bool(self.enabled()), now
        if not self.on:
            return
        pages = screen_for(self.rec.snapshot(), self.delta, self.course(), self.demo()).pages()
        full = now - self.full_at > FULL_EVERY
        lines = page_lines(pages, self.sent, full)
        if not lines:
            return
        ok = self.link.screen(lines)
        if ok:
            self.sent = pages
            if full:
                self.full_at = now
        else:                         # no board, no OLED, or the port went away: everything again next time
            self.sent, self.full_at = [None] * PAGES, 0.0
