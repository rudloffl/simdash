"""The standalone board demo: simdash's export, parsed by the board's own demo.py, and fw.py under CPython."""
import importlib.util
import io
import math
import os
import sys

import pytest

from simdash import motion

FW = os.path.join(os.path.dirname(__file__), "..", "firmware", "6dof")
sys.path.insert(0, FW)          # fw.py imports demo.py by name, as on the board
board6 = importlib.import_module("board")
demo6 = importlib.import_module("demo")
ring6 = importlib.import_module("ring")
fw6 = importlib.import_module("fw")


class FakeCourse:
    """A 10 s course: braking then a left corner, 20 Hz like a recording."""
    t0, t1 = 100.0, 110.0
    d = {"laps": [{"lap": 1, "ts": 100.0}, {"lap": 2, "ts": 105.0}]}

    def sample(self, t):
        u = t - self.t0
        return {"fwd": -9.0 if u < 4 else 0.0, "left": 11.0 if 4 <= u < 8 else 0.0, "up": 0.0, "yaw_rate": 0.0,
                "slip": 0.0, "slope": 0.0, "bank": 0.0, "susp": None}

    def skip_gap(self, t):
        return t


S = motion.DEFAULTS


def _export(course=None, t0=100.0, t1=110.0):
    frames, park = motion.demo_frames(course or FakeCourse(), t0, t1, S)
    data, clipped = motion.demo_encode(frames, S["servos"]["center_us"], park)
    return frames, park, data, clipped


def _player(data, out_rate=50):
    return demo6.DemoPlayer(lambda path, mode: io.BytesIO(data), "/flash/demo.bin", out_rate=out_rate, chunk=7)


def test_export_parse_round_trip():
    frames, park, data, clipped = _export()
    glide = int(motion.DEMO_GLIDE_S * motion.DEMO_RATE)
    assert len(frames) == 1 + glide + (10 * motion.DEMO_RATE + 1) + glide   # park, glide in, 0-10 s both ends, glide out
    assert frames[0] == park and frames[-1] == park                  # starts and ends at park
    assert len(data) == demo6.HEADER + 6 * len(frames) and clipped == 0
    p = _player(data, out_rate=25)                                    # no interpolation: frame by frame
    assert p.frames == len(frames) and p.center == S["servos"]["center_us"] and p.park == park and p.step == 4
    p.start()
    got = []
    while True:
        us = p.next()
        if us is None:
            break
        got.append(list(us))
    assert len(got) == len(frames)
    assert all(abs(a - b) <= 2 for f, g in zip(frames, got) for a, b in zip(f, g))   # within half a 4 µs step
    # the motion is in there: braking moved the servos
    assert max(abs(a - c) for f in got for a, c in zip(f, S["servos"]["center_us"])) > 50


def test_export_counts_clipped_frames():
    center = [1500] * 6
    frames = [[1500] * 6, [1500 + 600] + [1500] * 5, [1500] * 6]      # 600 µs > 127 x 4
    data, clipped = motion.demo_encode(frames, center, [1500] * 6)
    assert clipped == 1
    p = _player(data, out_rate=25)
    p.start()
    p.next()
    assert p.next()[0] == 1500 + 127 * 4


def test_demo_range_lap_and_time():
    c = FakeCourse()
    assert motion.demo_range(c, "lap", lap=1) == (100.0, 105.0)
    assert motion.demo_range(c, "lap", lap=2) == (105.0, 110.0)
    assert motion.demo_range(c, "time", from_s=2, to_s=4) == (102.0, 104.0)
    with pytest.raises(ValueError):
        motion.demo_range(c, "time", from_s=5, to_s=5)


def test_bad_files_are_refused():
    with pytest.raises(demo6.DemoError):
        _player(b"NOTADEMO" + bytes(40))
    _, _, data, _ = _export()
    with pytest.raises(demo6.DemoError):          # truncated: fails while playing, not silently
        p = _player(data[:demo6.HEADER + 6 * 3])
        p.start()
        for _ in range(20):
            p.next()


# ---- fw.py under CPython

class Out:
    def __init__(self):
        self.writes, self.offs = [], 0

    def write(self, us):
        self.writes.append(list(us))

    def off(self):
        self.offs += 1


class Led:
    def __init__(self):
        self.lit = False

    def on(self):
        self.lit = True

    def off(self):
        self.lit = False


class Switch:
    def __init__(self):
        self.down = False

    def __call__(self):
        return self.down


class FakeRing:
    def __init__(self, n=3):
        self.n = n
        self.shown = []

    def show(self, rgb, force=False):
        self.shown.append(list(rgb))


def make_fw(data, pca_ok=True, ring=None):
    out, sw, said = Out(), Switch(), []
    board = board6.Board(out)
    leds = (Led(), Led(), Led(), Led())
    files = {"/flash/demo.bin": data} if data is not None else {}
    fw = fw6.Firmware(board, said.append, leds, sw, lambda p, m: io.BytesIO(files[p]), lambda p: p in files, pca_ok,
                       ring=ring)
    drives = []
    real = board.drive
    board.drive = lambda us, now: (drives.append((now, list(us))), real(us, now))[1]
    return fw, board, out, sw, said, leds, drives


def run(fw, ms, step=1):
    for _ in range(int(ms / step)):
        fw.step(step)


def test_waits_for_the_pc_then_plays_every_frame_at_50_hz():
    frames, park, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    run(fw, 2990)
    assert fw.mode == "wait" and drives == []
    run(fw, 20)
    assert fw.mode == "demo" and leds[3].lit                           # blue
    run(fw, len(frames) * 40 + 100)
    last = 3000 + 20 * 2 * (len(frames) - 1)                          # the tick of the last frame
    clip = [d for d in drives if d[0] <= last]
    assert len(clip) == 2 * (len(frames) - 1) + 1                      # 25 Hz frames -> 50 Hz outputs
    assert clip[-1][1] == park and fw.mode == "park"                   # ends at park, then holds there
    gaps = {b[0] - a[0] for a, b in zip(clip, clip[1:])}
    assert gaps == {20}                                                # a fixed 20 ms tick
    assert all(800 <= us <= 2200 for _, f in drives for us in f)


def test_loops_through_park():
    frames, park, data, _ = _export(t1=102.0)
    fw, board, out, sw, said, leds, drives = make_fw(data)
    run(fw, 3000 + len(frames) * 40 + 200)
    assert fw.mode == "park" and fw.played == 1 and board.target == park
    run(fw, fw6.HOLD_MS + 100)
    assert fw.mode == "demo" and fw.played == 2                       # held 5 s at park, then again


def test_a_line_from_the_pc_takes_over():
    _, park, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    run(fw, 4000)
    assert fw.mode == "demo"
    fw.feed(b"H\n")
    assert fw.mode == "pc" and said == ["6DOF %s ch=6\n" % board6.VERSION]
    assert board.state == "glide" and board.target == park            # glides to park
    n = len(drives)
    run(fw, 500)
    assert len(drives) == n                                            # the demo stopped
    fw.feed(b"S 1600 1600 1600 1600 1600 1600\n")
    assert board.state == "drive" and board.target == [1600] * 6      # then the PC drives


def test_the_pc_before_3_s_means_no_demo():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    run(fw, 1000)
    fw.feed(b"H\n")
    run(fw, 5000)
    assert fw.mode == "pc" and fw.played == 0


def test_usr_short_press_latches_long_press_restarts():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    run(fw, 4000)
    sw.down = True
    run(fw, 200)
    sw.down = False
    run(fw, 20)
    assert fw.latched and board.state == "limp" and fw.mode == "pc" and leds[0].lit
    fw.feed(b"S 1600 1600 1600 1600 1600 1600\n")                    # latched: the PC can't move it ...
    assert board.state == "limp"
    fw.feed(b"H\n")
    assert said[-1].endswith(" latched\n")
    fw.feed(b"A\n")                                                    # ... until it says A
    fw.feed(b"S 1600 1600 1600 1600 1600 1600\n")
    assert board.state == "drive"
    sw.down = True                                                     # long press: the demo from the start
    run(fw, fw6.LONG_MS + 40)
    assert fw.mode == "demo" and fw.played == 2 and not fw.latched
    sw.down = False
    run(fw, 40)
    assert fw.mode == "demo"                                           # releasing a long press doesn't stop it


def test_a_read_error_lets_go_and_blinks_red():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data[:demo6.HEADER + 6 * 20])   # cut short
    run(fw, 4000)
    assert fw.error and board.state == "limp" and fw.mode == "pc"
    reds = set()
    for _ in range(20):
        run(fw, 20)
        reds.add(leds[0].lit)
    assert reds == {True, False}                                       # blinking


def test_no_file_or_no_pca_means_no_demo():
    _, _, data, _ = _export()
    for fw, *_ in (make_fw(None), make_fw(data, pca_ok=False)):
        run(fw, 4000)
        assert fw.mode == "pc" and fw.played == 0


def test_q_reports_the_state_and_changes_nothing():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    fw.stats = lambda: " loops=7 ms=123 reset=watchdog wdt=2000"
    run(fw, 4000)
    assert fw.mode == "demo"
    t0 = fw.ticks
    run(fw, 1000)
    assert fw.ticks - t0 == 50                                         # the timed part: 50 steps a second
    fw.feed(b"Q\n")
    assert fw.mode == "demo" and board.state == "drive"                # still playing: Q changes nothing
    line = said[-1]
    assert line.startswith("STATE ") and line.endswith(" loops=7 ms=123 reset=watchdog wdt=2000\n")
    kv = dict(x.split("=") for x in line.split()[1:])
    assert kv["mode"] == "demo" and kv["board"] == "drive" and kv["latched"] == "0" and kv["pca"] == "1"
    assert int(kv["ticks"]) == fw.ticks and int(kv["clock"]) == fw.clock and kv["ver"] == board6.VERSION


def test_no_demo_after_a_watchdog_reset_but_a_long_press_plays():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    fw.autoplay = False
    run(fw, 5000)
    assert fw.mode == "pc" and fw.played == 0 and board.state == "limp" and drives == []
    sw.down = True
    run(fw, fw6.LONG_MS + 50)
    sw.down = False
    run(fw, 100)
    assert fw.mode == "demo" and fw.played == 1


def test_on_a_pc_no_demo_only_what_simdash_sends():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    fw.host = lambda: True
    run(fw, 5000)
    assert fw.mode == "pc" and fw.played == 0 and board.state == "limp" and drives == []
    fw.feed(b"Q\n")
    assert " host=1" in said[-1]
    fw.feed(b"S 1600 1600 1600 1600 1600 1600\n")
    assert board.state == "drive"


def test_leds_red_only_for_a_problem():
    _, _, data, _ = _export()
    fw, board, out, sw, said, leds, drives = make_fw(data)
    red, green = leds[0], leds[1]
    fw.host = lambda: True
    seen = set()
    for _ in range(4000):                                              # past the 3 s wait: on a PC, limp
        fw.step(1)
        if fw.clock > 3100:
            seen.add((red.lit, green.lit))
    assert (True, False) not in seen and (False, True) in seen and (False, False) in seen   # green heartbeat
    fw.host = lambda: False
    seen = set()
    for _ in range(2000):
        fw.step(1)
        seen.add(red.lit)
    assert seen == {True, False}                                       # no PC, limp: red blinks
    fw.feed(b"S 1500 1500 1500 1500 1500 1500\n")
    run(fw, 100)
    assert green.lit and not red.lit                                   # driven: steady green


def test_ring_shows_what_the_pc_sends_then_falls_back_to_rainbow():
    _, _, data, _ = _export()
    ring = FakeRing(n=3)
    fw, board, out, sw, said, leds, drives = make_fw(data, ring=ring)
    fw.host = lambda: True
    run(fw, 10)   # past the first tick, still in "wait": an L shouldn't need "pc" mode or touch the demo
    rgb = [9, 0, 0] * ring.n
    fw.feed(b"L " + " ".join(str(v) for v in rgb).encode() + b"\n")
    run(fw, 20)
    assert ring.shown[-1] == rgb                       # fresh L: shown as sent
    run(fw, fw6.RING_TIMEOUT_MS + 100)                 # quiet for a while: the ring's own timeout, not fw's
    assert ring.shown[-1] != rgb
    assert ring.shown[-1] != [0] * (ring.n * 3)         # (the rainbow, not blank)
    assert fw.mode == "wait"                            # an L alone never left "wait" (no demo interrupted)


def test_ring_frames_are_rate_limited():
    _, _, data, _ = _export()
    ring = FakeRing(n=3)
    fw, *_ = make_fw(data, ring=ring)
    run(fw, 1000)
    # one tick every TICK_MS, but a ring frame (~6 ms on the pyboard) at most every RING_EVERY_MS
    assert len(ring.shown) <= 1000 // fw6.RING_EVERY_MS + 1
    assert len(ring.shown) >= 1000 // fw6.RING_EVERY_MS // 2


def test_bad_or_wrong_sized_L_is_ignored():
    _, _, data, _ = _export()
    ring = FakeRing(n=3)
    fw, *_ = make_fw(data, ring=ring)
    fw.feed(b"L 1 2 3\n")                   # too few values for 3 pixels (needs 9)
    assert fw.ring_rgb is None
    fw.feed(("L " + " ".join(["x"] * (ring.n * 3)) + "\n").encode())   # not integers
    assert fw.ring_rgb is None


def test_hello_reports_leds_when_a_ring_is_wired():
    _, _, data, _ = _export()
    fw_no_ring, *_ = make_fw(data)
    fw_with_ring, *_ = make_fw(data, ring=FakeRing(n=3))
    said, said2 = [], []
    fw_no_ring.write, fw_with_ring.write = said.append, said2.append
    fw_no_ring.command("H")
    fw_with_ring.command("H")
    assert "leds=" not in said[-1]
    assert "leds=3" in said2[-1]


def test_c_switches_the_idle_animation_and_brightness():
    _, _, data, _ = _export()
    ring = FakeRing(n=ring6.N)
    fw, *_ = make_fw(data, ring=ring)
    run(fw, 10)
    assert fw.ring_palette == "color" and fw.ring_bright == 100       # default: the rainbow, full brightness
    run(fw, fw6.RING_TIMEOUT_MS + 50)
    rainbow_frame = ring.shown[-1]
    assert rainbow_frame != [0] * (ring.n * 3)
    assert any(rainbow_frame[3 * i + 1] or rainbow_frame[3 * i + 2] for i in range(ring.n))   # not red-only

    fw.feed(b"C red 40\n")
    assert fw.ring_palette == "red" and fw.ring_bright == 40
    run(fw, fw6.RING_TIMEOUT_MS + 50)
    comet_frame = ring.shown[-1]
    assert comet_frame != [0] * (ring.n * 3)
    assert all(comet_frame[3 * i + 1] == 0 and comet_frame[3 * i + 2] == 0 for i in range(ring.n))   # red only
    assert max(comet_frame) < max(rainbow_frame)                      # dimmer: 40 % against the rainbow's 100 %


def test_bad_c_is_ignored():
    _, _, data, _ = _export()
    fw, *_ = make_fw(data, ring=FakeRing(n=3))
    fw.feed(b"C purple 40\n")                # not a known palette
    assert fw.ring_palette == "color" and fw.ring_bright == 100
    fw.feed(b"C red\n")                      # missing the brightness
    assert fw.ring_palette == "color" and fw.ring_bright == 100
    fw.feed(b"C red x\n")                    # not a number
    assert fw.ring_palette == "color" and fw.ring_bright == 100


class FakeOled:
    def __init__(self):
        self.pages, self.idles = {}, []

    def page(self, p, data):
        if not 0 <= p < 8 or len(data) != 128:
            raise ValueError("bad page")
        self.pages[p] = bytes(data)

    def idle(self, lines):
        self.idles.append(list(lines))


def make_fw_oled(data=None):
    fw, board, *rest = make_fw(data)
    fw.oled = FakeOled()
    return fw, board


def test_d_copies_a_page_to_the_oled_and_moves_nothing():
    import base64
    _, _, data, _ = _export()
    fw, board = make_fw_oled(data)
    run(fw, 4000)
    assert fw.mode == "demo"
    page = bytes(range(128))
    fw.feed(b"D 3 " + base64.b64encode(page) + b"\n")
    assert fw.oled.pages == {3: page}
    assert fw.mode == "demo"                                           # a display update, like L: the demo plays on
    fw.feed(b"D 9 " + base64.b64encode(page) + b"\n")                 # out of range, short, not base64: ignored
    fw.feed(b"D 1 " + base64.b64encode(page[:10]) + b"\n")
    fw.feed(b"D 2 !!!\n")
    assert list(fw.oled.pages) == [3]


def test_a_whole_screen_of_d_lines_fits_the_line_buffer():
    import base64
    fw, board = make_fw_oled()
    blob = b"".join(b"D %d %s\n" % (p, base64.b64encode(bytes([p]) * 128)) for p in range(8))
    for i in range(0, len(blob), 256):                                 # main.py reads 256 bytes at a time
        fw.feed(blob[i:i + 256])
    assert sorted(fw.oled.pages) == list(range(8)) and fw.oled.pages[7] == bytes([7]) * 128


def test_hello_says_oled_when_one_is_wired():
    fw, board = make_fw_oled()
    said = []
    fw.write = said.append
    fw.command("H")
    assert said[-1] == "6DOF %s ch=6 oled=128x64\n" % board6.VERSION


def test_oled_shows_the_board_idle_text_until_simdash_draws_then_again_when_quiet():
    import base64
    fw, board = make_fw_oled()
    run(fw, 100)
    assert fw.oled.idles and "waiting for" in fw.oled.idles[-1]
    n = len(fw.oled.idles)
    run(fw, 2500)
    assert len(fw.oled.idles) in (n + 2, n + 3)                        # redrawn about once a second
    fw.feed(b"D 0 " + base64.b64encode(bytes(128)) + b"\n")
    n = len(fw.oled.idles)
    run(fw, fw6.DISPLAY_TIMEOUT_MS - 100)
    assert len(fw.oled.idles) == n                                     # simdash's screen stays up
    run(fw, 300)
    assert "simdash quiet" in fw.oled.idles[-1]


def test_ring_counters_in_the_state_report():
    _, _, data, _ = _export()
    ring = FakeRing(n=3)
    fw, *_ = make_fw(data, ring=ring)
    said = []
    fw.write = said.append
    fw.feed(b"L 1 2 3 4 5 6 7 8 9\n")          # good
    fw.feed(b"L 1 2 3 4 5 6 7 89\n")           # a space lost on the way: one value short
    run(fw, 20)
    run(fw, fw6.RING_TIMEOUT_MS + 200)          # the stream stops: idle frames counted as a gap
    fw.feed(b"Q\n")
    assert " rl=1 rbad=1 " in said[-1]
    assert " ridle=0 " not in said[-1]
