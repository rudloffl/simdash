"""simdash/oled.py: the OLED's canvas, its page layout, the screens and the delta."""
import base64

from simdash import oled


def test_pages_are_vertical_bytes_lowest_bit_on_top():
    c = oled.Canvas()
    c.set(0, 0), c.set(5, 7), c.set(127, 63), c.set(200, 3)            # off-screen: ignored
    p = c.pages()
    assert len(p) == 8 and all(len(x) == 128 for x in p)
    assert p[0][0] == 0x01 and p[0][5] == 0x80 and p[7][127] == 0x80
    assert sum(map(sum, p)) == 0x01 + 0x80 + 0x80


def test_text_anchors():
    c = oled.Canvas()
    w = c.text_width("P4", "mid")
    assert w > 0
    for anchor, x0 in (("l", 10), ("m", 64 - w // 2), ("r", 120 - w)):
        c = oled.Canvas()
        c.text({"l": 10, "m": 64, "r": 120}[anchor], 0, "P4", "mid", anchor)
        xs = [x for x in range(128) for y in range(64) if c.get(x, y)]
        assert x0 <= min(xs) and max(xs) < x0 + w + 2


LIVE = {"status": "recording", "detail": "playing",
        "session": {"track": "Brands Hatch", "variation": "GP", "car": "MINI", "laps_in_event": 12, "num_cars": 12},
        "car": {"gear": "4"}, "lap": {"lap": 7, "pos": 4, "current": 72.4, "dist": 1200.0, "best": 108.9}}


def test_race_screen_draws_the_four_corners():
    c = oled.race_screen(LIVE, -0.27)
    lit = lambda x0, x1, y0, y1: sum(c.get(x, y) for x in range(x0, x1) for y in range(y0, y1))  # noqa: E731
    assert all(c.get(64, y) for y in range(64)) and all(c.get(x, 32) for x in range(128))   # the cross
    for quad in ((0, 63, 0, 31), (65, 128, 0, 31), (0, 63, 33, 64), (65, 128, 33, 64)):
        assert lit(*quad) > 20


def test_screen_for_picks_idle_off_track():
    class NoDelta:
        def __call__(self, live):
            raise AssertionError("no delta off track")
    idle = oled.screen_for({"status": "paused", "detail": "menu"}, NoDelta())
    assert idle.pages() == oled.idle_screen({"status": "paused", "detail": "menu"}).pages()


def test_fmt_delta():
    assert oled.fmt_delta(-0.274) == "-0.27" and oled.fmt_delta(1.5) == "+1.50" and oled.fmt_delta(None) == "--.--"
    assert oled.fmt_delta(-123.4) == "-123"


def test_page_lines_only_changed_pages_unless_full():
    a = [bytes(128)] * 8
    b = list(a)
    b[2] = bytes([1]) * 128
    assert oled.page_lines(b, a, False) == [b"D 2 " + base64.b64encode(b[2]) + b"\n"]
    assert len(oled.page_lines(b, a, True)) == 8
    assert oled.page_lines(a, a, False) == []


def test_delta_against_the_best_lap(monkeypatch):
    d = oled.Delta()
    monkeypatch.setattr(d, "_load", lambda *k: ([0.0, 1000.0, 2000.0], [0.0, 60.0, 120.0]))
    live = {**LIVE, "lap": {**LIVE["lap"], "dist": 1500.0, "current": 89.0}}
    assert abs(d(live) - (89.0 - 90.0)) < 1e-9
    assert d({**live, "lap": {**live["lap"], "dist": 2500.0}}) is None   # past the reference's end


class FakeLink:
    def __init__(self, answer=True):
        self.answer, self.sent = answer, []

    def screen(self, lines):
        self.sent.append(lines)
        return self.answer


class FakeRec:
    def snapshot(self):
        return LIVE


def test_display_sends_changes_only_and_everything_when_the_board_was_away(monkeypatch):
    link = FakeLink()
    disp = oled.Display(FakeRec(), link, lambda: True)
    monkeypatch.setattr(disp, "delta", lambda live: -0.27)
    disp.step()
    assert len(link.sent[-1]) == 8                                     # first: the whole screen
    disp.step()
    assert len(link.sent) == 1                                         # nothing changed: nothing sent
    link.answer = None                                                 # the board went away
    disp.full_at = 0
    disp.step()
    link.answer = True
    disp.step()
    assert len(link.sent[-1]) == 8                                     # back: the whole screen again


def test_display_leaves_the_board_alone_when_the_6dof_is_off():
    link = FakeLink()
    oled.Display(FakeRec(), link, lambda: False).step()
    assert link.sent == []


COURSE = {"status": "course", "playing": True,
          "session": {"track": "Brands Hatch", "variation": "GP", "car": "MINI", "laps_in_event": 0, "num_cars": 1},
          "car": {"gear": "3", "speed": 120}, "lap": {"lap": 2, "pos": 1, "current": 40.0, "dist": 900.0, "best": None}}


def test_a_loaded_course_wins_over_the_live_state_and_is_marked_replay():
    seen = []
    delta = lambda live: seen.append(live) or 0.5   # noqa: E731
    shown = oled.screen_for({"status": "paused", "detail": "menu"}, delta, COURSE)
    assert seen == [COURSE]                                             # the delta of the course, not of AMS2
    assert shown.pages() == oled.race_screen(COURSE, 0.5).pages()
    assert shown.pages() != oled.race_screen({**COURSE, "status": "recording"}, 0.5).pages()   # "replay lap"
    paused = oled.race_screen({**COURSE, "playing": False}, 0.5)
    assert paused.pages() != shown.pages()                              # "paused" under the delta


def test_display_shows_the_course(monkeypatch):
    link = FakeLink()
    disp = oled.Display(FakeRec(), link, lambda: True, lambda: COURSE)
    monkeypatch.setattr(disp, "delta", lambda live: 0.5)
    disp.step()
    expect = oled.race_screen(COURSE, 0.5).pages()
    assert link.sent[-1] == oled.page_lines(expect, [None] * 8, True)


REACH = {"x": [22.3, 32.1], "y": [24.2, 24.2], "z": [13.3, 12.8], "roll": [10.8, 10.8], "pitch": [10.1, 10.0],
         "yaw": [19.1, 19.1]}


def test_ascii_label_spells_out_the_tab_arrows():
    assert oled.ascii_label("↑ 42 %") == "up 42 %"
    assert oled.ascii_label("X+ → Y−") == "X+ -> Y-"


def test_demo_screen_horizon_tilts_against_the_roll_and_drops_nose_up():
    c = oled.demo_screen({"kind": "rot", "label": "home -> X+", "speed": 1, "pose": {"roll": 6, "pitch": 5},
                          "reach": REACH})
    left = [y for y in range(14, 52) if c.get(5, y)]
    right = [y for y in range(14, 52) if c.get(55, y)]
    assert left and right and right[0] < left[0]          # leaning right: the horizon's right end rises
    assert (left[0] + right[0]) / 2 > 32                   # nose up: below the middle


def test_demo_screen_top_view_puts_the_centre_where_it_went():
    def dot(st):
        c = oled.demo_screen(st)
        pts = [(x, y) for x in range(2, 52) for y in range(14, 51)
               if all(c.get(x + i, y + j) for i in (-1, 0, 1) for j in (-1, 0, 1))]
        return pts[0]
    home = dot({"kind": "env", "pose": {}, "reach": REACH})
    fwd_left = dot({"kind": "env", "pose": {"x": 15, "y": 12}, "reach": REACH})
    assert fwd_left[1] < home[1] and fwd_left[0] < home[0]    # forward = up, left = left


def test_a_playing_demo_wins_over_a_course_and_the_live_state():
    st = {"status": "demo", "kind": "centre", "label": "home", "speed": 2, "pose": {}, "reach": REACH}
    shown = oled.screen_for({"status": "recording", "lap": {"lap": 3}}, lambda live: 0.1, COURSE, st)
    assert shown.pages() == oled.demo_screen(st).pages()


def test_note_demo_is_kept_a_moment_and_checked():
    from simdash import motion
    motion.note_demo({"kind": "bogus"}, {"pose": {}})
    motion.note_demo({"kind": "rot", "label": "X+ → Y+", "speed": "2.5"}, {"pose": {"roll": 1.0}, "ok": True})
    st = motion.demo_screen_state()
    assert st["kind"] == "rot" and st["speed"] == 2.5 and st["pose"] == {"roll": 1.0} and "roll" in st["reach"]
    motion._demo["at"] -= motion.DEMO_FRESH + 0.1                         # no pose for a second: over
    assert motion.demo_screen_state() is None
