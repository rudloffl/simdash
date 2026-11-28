"""Desk 6DOF OLED: a 2.42" SSD1309, 128x64, 1 bit, on SPI (software SPI: SCK Y6, data Y7; RES Y3, DC Y4, CS Y5).

simdash draws every screen on the PC and sends it a page at a time (fw.py, `D page base64`): this only copies
bytes to the display. A page is 128 bytes, a byte = 8 pixels down with the lowest bit on top (page
addressing mode). Without simdash, fw.py shows a few lines of text (idle(): MicroPython's own 8x8 font).

Plain Python, testable in CPython; main.py supplies spi.write(), the three pins (machine.Pin, or anything with a value method) and
utime.sleep_ms.
"""

W, H = 128, 64
PAGES = H // 8

# SSD1309 power-up, page addressing; same as the SSD1306 minus the charge pump (the module makes its own VCC)
INIT = (
    0xAE,              # display off
    0xD5, 0xA0,        # clock divide / oscillator
    0xA8, 0x3F,        # multiplex: 64 rows
    0xD3, 0x00,        # no display offset
    0x40,              # start line 0
    0xA1,              # columns mirrored (segment remap) ...
    0xC8,              # ... and rows scanned bottom-up: upright on the usual module (both flipped: 0xA0, 0xC0)
    0xDA, 0x12,        # COM pins: alternative
    0x81, 0xCF,        # contrast
    0xD9, 0xF1,        # pre-charge
    0xDB, 0x34,        # VCOMH deselect level
    0x20, 0x02,        # page addressing mode
    0xA4,              # show the RAM (not all-on)
    0xA6,              # not inverted
    0xAF,              # display on
)


class Oled:
    def __init__(self, spi_write, dc, cs, res, sleep_ms):
        self.write, self.dc, self.cs, self.res, self.sleep_ms = spi_write, dc, cs, res, sleep_ms
        self.buf = bytearray(W * PAGES)   # the idle screen's frame (simdash's pages go straight through)
        self.fb = None
        try:
            import framebuf
            self.fb = framebuf.FrameBuffer(self.buf, W, H, framebuf.MONO_VLSB)
        except ImportError:   # CPython (tests): no text, the rest works
            pass

    def init(self):
        self.cs.value(1)
        self.res.value(1)
        self.sleep_ms(1)
        self.res.value(0)     # the SSD1309 needs a reset pulse at power-up
        self.sleep_ms(10)
        self.res.value(1)
        self.sleep_ms(10)
        self.cmd(INIT)
        self.clear()

    def cmd(self, data):
        self.dc.value(0)
        self.cs.value(0)
        self.write(bytes(data))
        self.cs.value(1)

    def page(self, p, data):
        """One page (0-7): 128 bytes, column 0 first."""
        if not 0 <= p < PAGES or len(data) != W:
            raise ValueError("page %r of %d bytes" % (p, len(data)))
        self.cmd((0xB0 | p, 0x00, 0x10))   # page p, column 0
        self.dc.value(1)
        self.cs.value(0)
        self.write(data)
        self.cs.value(1)

    def show(self):
        mv = memoryview(self.buf)
        for p in range(PAGES):
            self.page(p, mv[p * W:(p + 1) * W])

    def clear(self):
        for i in range(len(self.buf)):
            self.buf[i] = 0
        self.show()

    def idle(self, lines):
        """Up to 8 lines of text (16 characters each), one per 8 pixel row: the board's own screen."""
        if self.fb is None:
            return
        self.fb.fill(0)
        for i, s in enumerate(lines[:PAGES]):
            self.fb.text(s[:W // 8], 0, i * 8, 1)
        self.show()
