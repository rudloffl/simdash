# Desk 6DOF: hardware

[← Desk 6DOF](README.md)

## Parts

| Part | Have | Notes |
|---|---|---|
| 6 × MG90 metal-gear micro servo | on order | ~2 kg·cm at 4.8 V, ~0.1 s/60°, ~180° travel, 3-pin plug (brown GND, red V+, orange signal). Analog: 50 Hz. Pulses kept within 800–2200 µs (end stops near 600 / 2400). Calibrated per servo in the tab: level, +45°, −45° against a printed 45° gauge. |
| PCA9685 16-channel PWM board | yes | I2C address 0x40 by default. Logic VCC 3.3 V from the pyboard, servo power on the V+ screw terminal. |
| pyboard v1.1 (MicroPython) | yes | USB serial to the PC; I2C 1 on X9/X10. |
| 2.42″ OLED, SSD1309, 128×64, SPI (7 pins) | wired | Race screen while driving (firmware 9: gear, position, lap, delta to your best lap; mockup 08), simdash draws it. Data on Y7 through software SPI (the SPI2 hardware can't send on Y7), 3.3 V logic. Shares Y6/Y7 with the status ring's SPI2: the firmware hands them over for each ring frame (version 10). |
| 6-axis IMU (gyro + accelerometer), I2C: MPU-6050 (GY-521) or ICM-42688 | to get | On the platform, to check its real motion against the commanded pose (lag, overshoot, backlash, roll or pitch that also shifts the platform's centre). Gyro for the rotation rates, accelerometer for the small linear moves (10 mm at 2 Hz ≈ 0.16 g). A few grams, mounted flat at the platform's centre with its axes along the platform's. On I2C 2 (Y9/Y10), its own bus: see the wiring. Not in the firmware yet. |
| micro-SD card | planned | In the pyboard's own slot. Firmware 6 mounts it at `/sd` (and `SKIPSD` keeps the board from booting off it): whole-race demos, later the track map for the display. |
| WS2812B RGB LED ring, 24 pixels, 5 V | wired | Status ring (`ring.py`, firmware 10+). While a course plays: a dot of at most 5 pixels pointing where you're thrown, green → yellow → red by g (the `ring_view` setting "position" shows where the platform is instead). During the tab's Envelope / Tilt tours: where the platform is, colour = height (blue low, green home, red high). Otherwise its own rainbow (or a red comet with the `red` palette, for the 1 mm red printed diffuser). Settings `ring_offset` (the pixel under the nose: 12 here) and `ring_reverse` (1: numbered clockwise from above) match it to how it's mounted. Works at the pyboard's 3.2 V data level (see below). |
| 330 Ω resistor | to get | In series on the ring's DIN, close to the ring: the usual WS2812 protection against a noisy first pixel. |
| 100–470 µF ≥ 10 V electrolytic | to get | Across the ring's 5 V/GND, close to the ring: smooths its own current spikes (separate from the PCA9685's own capacitor below). |
| 5 V 6 A supply | have | Feeds the servos (via the PCA9685's V+) and the ring. 6 A covers six MG90s stalling together (~4.5 A) plus the ring (~0.7 A worst case) with room to spare. 5 V also keeps the ring within its spec (WS2812B max ~5.3 V). |
| 1000 µF ≥ 10 V electrolytic | to get | Across V+/GND at the PCA9685: servo current comes in spikes. |
| 12 × M3 ball-joint rod ends | to get | RC car linkage ends (or ball studs + sockets). One per rod end. |
| 6 × rods | to get / print | M3 threaded rod cut to length, or printed rods with ball sockets; equal lengths matter more than the exact length. |
| Servo horns | with the servos | Single-arm horn, rod hole at the horn length (18 mm by default); drill / pick the hole that matches. |
| Base, platform, servo brackets, car mount | to print | From the 1:1 templates in the tab. |
| Dupont wires, screws M2/M3 | | |

Budget beyond what's on hand: roughly €20–30 (supply, capacitor, rod ends, rod).

## Wiring

![Wiring diagram](../../simdash/static/6dof-wiring.svg)

| From | To | Why |
|---|---|---|
| pyboard **X9** (SCL1) | PCA9685 **SCL** | I2C clock |
| pyboard **X10** (SDA1) | PCA9685 **SDA** | I2C data |
| pyboard **3V3** | PCA9685 **VCC** | PCA9685 logic only (a few mA) |
| pyboard **GND** | PCA9685 **GND** | common ground for the signals |
| pyboard **X8** | PCA9685 **OE** | optional: high = all outputs off (hardware kill). Leave it out and OE stays low (enabled) on most breakouts |
| supply **+** | PCA9685 **V+** terminal | servo power |
| supply **−** | PCA9685 **GND** terminal | servo ground (the board joins it to the logic GND) |
| PCA9685 channels **15–10** | servos **0–5** | servo k = PCA9685 channel 15 − k (servos numbered as in the tab); set by `CHANNELS` in main.py |

The status ring, on the pyboard's SPI2 (sharing Y6/Y7 with the OLED below: the firmware hands them over for each frame):

| From | To | Why |
|---|---|---|
| pyboard **Y8** (MOSI2) | 330 Ω resistor → ring **DIN** | the single data line (firmware 7, `ring.py`: WS2812 timing through the SPI hardware, not bit-banged in software); the resistor, right at the ring, is the usual protection against a noisy first pixel |
| supply **+** (5 V) | ring **5V** (+ the 100–470 µF capacitor, right at the ring) | power: up to ~60 mA a pixel at full white, 24 pixels could pull ~1.4 A (the dot lights 5 at most) — from the servo supply, not the pyboard; the capacitor smooths the ring's own current spikes, separately from the PCA9685's |
| supply **−** | ring **GND** | ground (joined to the rest, see below) |

**If the ring flickers or shows the wrong colours** (this ring works without either fix, tested 2026-12-02; it froze once, cause unknown): the pyboard's data pin is 3.3 V, and 0.7 × 5 V = 3.5 V is
the WS2812's usual logic-high threshold — 3.3 V is marginal, worse over a longer wire or with more pixels.
Two fixes, either is enough: a diode (or two) in the ring's own 5 V feed, dropping it to ~4.3 V (so 3.3 V
clears 0.7 × 4.3 V ≈ 3 V comfortably) — cheap, but the ring runs a little dim; or a 74AHCT125 (a 5 V buffer
that still reads 3.3 V as a clean high) between Y8 and the resistor, feeding it from the ring's own 5 V — no
brightness lost, one more part.

The OLED (firmware 9, `oled.py`), on the Y side, away from the PCA9685's pins:

| OLED pin | pyboard | Why |
|---|---|---|
| **GND** | **GND** | ground |
| **VCC** | **3V3** | power (~20–50 mA). Chosen over the servo supply's 5 V (the module's regulator would take it): the servos' current spikes can reset the display mid-race, the 3V3 is clean and the display goes on and off with the board |
| **SCK** (D0) | **Y6** (SCK2) | SPI clock |
| **SDA** (D1) | **Y7** | SPI data (the pin is called SDA on the module, but it is SPI here). Y7 is SPI2's MISO, an input for the SPI hardware, so the firmware drives the OLED through software SPI on Y6/Y7 (a full screen in a few ms; simdash only sends the rows that changed). Moving it to Y8 (MOSI2) would allow hardware SPI, but Y8 is the ring's data line |
| **RES** | **Y3** | reset (the SSD1309 needs a reset pulse at start-up) |
| **DC** | **Y4** | data / command |
| **CS** | **Y5** | chip select |

- Keep the module in SPI mode (as sold for SPI: the BS1/BS2 resistors on the back). The I2C mode would also
  work on X9/X10, but a full screen takes ~25 ms at 400 kHz there, longer than a servo tick.

The IMU (planned, not in the firmware yet), on the platform, on the pyboard's second I2C bus:

| IMU pin | pyboard | Why |
|---|---|---|
| **SCL** | **Y9** (SCL2) | I2C clock |
| **SDA** | **Y10** (SDA2) | I2C data |
| **VCC** | **3V3** | a few mA; a GY-521 also takes 3.3 V on VCC (its regulator passes it) |
| **GND** | **GND** | ground |

- I2C 2 rather than sharing X9/X10 with the PCA9685: these wires flex with the platform, and a bad contact
  that hangs the bus would then lose the measurement, not stall the servos. Address 0x68 (AD0 low).
- The pyboard has no pull-ups on Y9/Y10; most IMU breakouts carry their own 4.7 kΩ, which is enough.
- Light, soft wires (silicone) up through the middle, with a little slack: they shouldn't pull on the platform.
- Reading it costs ~0.5 ms per 20 ms tick at 400 kHz; a sensor with a FIFO (ICM-42688) can sample at a few
  hundred Hz and be emptied once a tick, stamped with the pyboard's clock next to the pulses sent.

- **Never power the servos (or the ring) from the pyboard or USB.** Six MG90s can pull 3–4.5 A when they
  stall or start together, and a bright ring adds up to ~0.7 A more; USB gives 0.5 A and the pyboard's
  regulator far less.
- The grounds must be joined (pyboard GND ↔ PCA9685 GND ↔ supply −), or the signals have no reference.
- The pyboard's I2C 1 also has the on-board accelerometer (address 0x4C); no clash with the PCA9685 (0x40).
  The pyboard has pull-ups on X9/X10, so do most PCA9685 breakouts: fine together.
- Servo numbering follows the geometry: pairs go anticlockwise from the nose seen from above
  (0–1 under the nose, 2–3 rear left, 4–5 rear right with the defaults). See the base template.

## Power numbers

- MG90 at rest holding: ~10–150 mA each depending on load; moving: ~250–400 mA; stall ~700–800 mA.
- A small model car (100–400 g) on an ~100 mm platform is light work for six MG90s; most current goes into
  accelerating the servos themselves.
- Supply: 5 V 6 A. MG90s are rated 4.8–6 V; the WS2812B ring tops out around 5.3 V, so 5 V suits both.
- The ring is small next to that: ~20 mA a pixel typical (a couple of pixels lit for the G-meter, or the
  rainbow, both well under full white on every pixel), ~60 mA a pixel worst case, so well under 1 A for 12.
