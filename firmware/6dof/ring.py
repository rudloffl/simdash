"""Desk 6DOF status ring: a WS2812B ring (24 pixels) on SPI2 MOSI (Y8).

No precision bit-banging: each WS2812 bit becomes 3 SPI bits (0 = 0b100, 1 = 0b110), and the SPI
peripheral's own clock does the timing, not the interpreter. Asked for 3.2 MHz, the pyboard gives 2.625 MHz
(42 MHz / 16): 381 ns a bit, so a 0 is high 381 ns and a 1 762 ns in a 1.14 µs cell, inside the WS2812B's
spec. Each colour byte (sent MSB first, GRB order: WS2812B wants green first) becomes 3 SPI bytes, so one
pixel is 9 bytes.

Each frame starts AND ends with a run of zero bytes (the line held low): the end one latches the frame, and
the leading one is there because the OLED shares SPI2's pins (main.py hands Y6/Y7/Y8 to the SPI hardware
for each frame and back afterwards). Switching Y8 over leaves a glitch the ring takes as the start of a bit;
without a reset gap after it the whole frame is shifted and ignored (measured on the real ring 2026-12-02:
single frames did nothing until the leading pad was added).

Plain buffer logic, testable in CPython; main.py supplies the spi.write().
"""

N = 24               # pixels on the ring
RESET_BYTES = 120     # ~370 µs low at 2.625 MHz, before and after the pixels: over the newer WS2812B's
                      # 280 µs reset gap (the old spec was 50 µs)

# byte -> 3 SPI bytes (24 bits: one 0b100/0b110 triple per input bit, MSB first)
_LUT = bytearray(256 * 3)
for _v in range(256):
    _bits = 0
    for _i in range(8):
        _bits = (_bits << 3) | (0b110 if _v & (0x80 >> _i) else 0b100)
    _LUT[_v * 3] = (_bits >> 16) & 0xFF
    _LUT[_v * 3 + 1] = (_bits >> 8) & 0xFF
    _LUT[_v * 3 + 2] = _bits & 0xFF


class Ring:
    """n pixels; show() takes a flat [r, g, b, r, g, b, ...] list (0-255 each, n * 3 long)."""

    def __init__(self, spi_write, n=N):
        self.spi_write = spi_write
        self.n = n
        self.buf = bytearray(RESET_BYTES + n * 9 + RESET_BYTES)   # both pads stay zero: bytearray() starts zeroed
        self.last = None

    def show(self, rgb, force=False):
        """Send the frame, unless it's the one already showing (a frame takes a few ms on the pyboard).
        force: send it anyway (a ring powered up after the board shows noise until it gets a frame)."""
        if rgb == self.last and not force:
            return
        self.last = list(rgb)
        buf = self.buf
        for i in range(self.n):
            r, g, b = rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]
            o = RESET_BYTES + i * 9
            buf[o:o + 3] = _LUT[g * 3:g * 3 + 3]       # WS2812B order: green, red, blue
            buf[o + 3:o + 6] = _LUT[r * 3:r * 3 + 3]
            buf[o + 6:o + 9] = _LUT[b * 3:b * 3 + 3]
        self.spi_write(buf)

    def off(self):
        self.show([0] * (3 * self.n), force=True)


ROT_DEG_PER_MS = 360 / 4000   # one full turn every 4 s


def rainbow(t_ms, n=N, v=160):
    """A rotating rainbow for when nothing is driving the ring (no PC, or simdash hasn't sent one lately):
    needs nothing but the clock, so it runs standalone like the servo demo does."""
    out = []
    for i in range(n):
        out.extend(_hsv((t_ms * ROT_DEG_PER_MS + i * 360 / n) % 360, v))
    return out


COMET_TAIL = 4   # pixels behind the head, each dimmer


def red_comet(t_ms, n=N, v=200, tail=COMET_TAIL):
    """A bright red pixel rotating with a fading tail: the red-palette equivalent of rainbow(), for a ring
    behind a red diffuser (other colours would just look muddy through it). Same rotation speed as
    rainbow(), so switching palette doesn't change how fast it goes round."""
    head = int((t_ms * ROT_DEG_PER_MS) % 360 / 360 * n)
    out = [0] * (3 * n)
    for k in range(tail + 1):
        out[3 * ((head - k) % n)] = round(v * (1 - k / (tail + 1)))
    return out


def _hsv(hue, v):
    """Hue 0-360, full saturation, value 0-255 (int) -> (r, g, b)."""
    h = hue / 60.0
    i = int(h) % 6
    f = h - int(h)
    q, t = round(v * (1 - f)), round(v * f)
    if i == 0:
        return (v, t, 0)
    if i == 1:
        return (q, v, 0)
    if i == 2:
        return (0, v, t)
    if i == 3:
        return (0, q, v)
    if i == 4:
        return (t, 0, v)
    return (v, 0, q)
