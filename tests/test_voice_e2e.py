"""The 8051 and the DSP together: the firmware's own coefficient writes (the board emulator, program 0 loaded at boot, then
MIDI notes and CCs) drive tb303.asm on the TMS57002 simulator; the audio has the pitch, the decay and the filter that the
CC values ask for."""
import numpy as np
import pytest

import build_fw303
import tms57002sim as sim
import tb303 as V
from emu51 import Board
from tables import RATE

SETTINGS = bytes([1, 0, 3, 3])


@pytest.fixture(scope='module')
def image():
    return build_fw303.build()[0]


def board(image):
    ee = bytearray([0xFF]) * 1024
    ee[0x3E8:0x3EC] = SETTINGS                     # marker 0xFF: program 0 at boot
    b = Board(image, bytes(ee))
    b.run_ms(2600)
    return b


def synth(b, n):
    """tb303.asm on the simulator with the coefficients the firmware wrote so far."""
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[V.K_HOSTREAD] = 0xFB000000
    s = sim.Sim(V.words(), coefs)
    return np.array([l for l, _ in s.run(n)], dtype=float) / 2 ** 23


def fundamental(y, lo=60, hi=400):
    sp = abs(np.fft.rfft(y * np.hanning(len(y)), len(y) * 4))
    fr = np.fft.rfftfreq(len(y) * 4, 1 / RATE)
    m = (fr > lo) & (fr < hi)
    return fr[m][np.argmax(sp[m])]


def test_note_on_sounds_at_the_right_pitch_and_the_filter_envelope_closes(image):
    b = board(image)
    assert len(b.dsp.loads) == 2                                   # the boot program, then program 0
    b.midi_in(bytes([0x90, 45, 100]))                              # A2 = 110 Hz
    b.run_ms(60)
    y = synth(b, 40000)
    assert fundamental(y[2000:10000]) == pytest.approx(110, rel=0.02)
    assert abs(y[2000:6000]).max() > 0.02
    cent = []
    for i in (2000, 14000, 30000):                                 # the default filter decay (about 0.3 s) closes the cutoff
        s = y[i:i + 8000]
        sp = abs(np.fft.rfft(s * np.hanning(len(s))))
        fr = np.fft.rfftfreq(len(s), 1 / RATE)
        cent.append((fr * sp).sum() / sp.sum())
    assert cent[0] > cent[1] * 1.15 > cent[2] * 1.15 or cent[0] > cent[2] * 1.4
    e = [abs(y[i:i + 2000]).max() for i in (3000, 30000)]
    assert e[1] > 0.5 * e[0]                                       # the 303's VCA holds while the gate is on


def test_velocity_scales_the_level(image):
    lvl = []
    for vel in (30, 120):
        b = board(image)
        b.midi_in(bytes([0x90, 45, vel]))
        b.run_ms(60)
        y = synth(b, 6000)
        lvl.append(abs(y[500:5500]).max())
    assert lvl[1] / lvl[0] == pytest.approx(120 / 30, rel=0.15)


def test_cutoff_cc_moves_the_filter(image):
    cent = []
    for cut in (20, 110):
        b = board(image)
        b.midi_in(bytes([0xB0, 70, cut, 0x90, 33, 100]))           # A1 = 55 Hz: many harmonics
        b.run_ms(80)
        y = synth(b, 12000)[2000:]
        sp = abs(np.fft.rfft(y * np.hanning(len(y))))
        fr = np.fft.rfftfreq(len(y), 1 / RATE)
        cent.append((fr * sp).sum() / sp.sum())
    assert cent[1] > 3 * cent[0]


def test_legato_note_glides_and_a_new_note_jumps(image):
    b = board(image)
    b.midi_in(bytes([0xB0, 77, 90]))                               # slide time long
    b.midi_in(bytes([0x90, 45, 100]))
    b.run_ms(60)
    b.midi_in(bytes([0x90, 57, 100]))                              # held: legato to A3 = 220 Hz
    b.run_ms(60)
    assert b.dsp.coef[V.K_INCCUR] != b.dsp.coef[V.K_INC]
    b.midi_in(bytes([0x80, 57, 0]))
    b.run_ms(30)
    b.midi_in(bytes([0x90, 69, 100]))                              # a new note: the pitch jumps
    b.run_ms(60)
    assert b.dsp.coef[V.K_INCCUR] == b.dsp.coef[V.K_INC]


def test_accent_velocity_charges_the_capacitor_and_lifts_the_cutoff(image):
    g = []
    for vel in (90, 120):
        b = board(image)
        b.midi_in(bytes([0x90, 45, vel]))
        b.run_ms(60)
        assert b.dsp.coef[V.K_ACCG] == (0x7FFFFFFF if vel >= 100 else 0)
        s = sim.Sim(V.words(), {k: v for k, v in enumerate(b.dsp.coef[:0x100])} | {V.K_HOSTREAD: 0xFB000000})
        s.run(10000)
        g.append(s.c[V.K_GEFF])
    assert g[1] > g[0] * 1.3                                      # the accented note's cutoff is higher
    b.midi_in(bytes([0x80, 45, 0]))
    b.run_ms(40)
    assert b.dsp.coef[V.K_ACCG] == 0                              # and the accent gate closes with the note
