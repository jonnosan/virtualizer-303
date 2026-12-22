"""tb303.asm's live input (IN L into the filter, c(4B)): off it changes nothing, on it goes through filter, VCA and drive."""
import numpy as np
import pytest

import tms57002asm as H
import tms57002sim as sim
import tb303 as V
from tables import RATE

SRC = (H.TABLE.parent / 'tb303.asm').read_text()


def run(inlev, tone_hz=1000, gate=True, cutoff=4000.0, n=6000, amp=0.3):
    c = V.constants()
    c.update({0x13: V.q31(1 / 16), 0x14: V.g_coef(cutoff), 0x18: V.FULL, 0x19: V.FULL, 0x1A: 0, 0x10: 0, 0x1D: 0,
              0x1B: V.FULL if gate else 0, 0x11: V.FULL if gate else 0, 0x2B: V.q31(0.5 / 16), 0x2C: V.FULL, 0x4B: inlev,
              0xFF: 0xFB000000})
    s = sim.Sim(H.words(SRC), c)
    out = []
    for i in range(n):
        x = int(amp * np.sin(2 * np.pi * tone_hz * i / RATE) * (2 ** 23 - 1))
        out += [l for l, _ in s.run(1, inl=x)]
    return np.array(out[n // 2:], dtype=float) / 2 ** 23


def level(y, hz):
    sp = abs(np.fft.rfft(y * np.hanning(len(y)))) * 4 / len(y)
    f = np.fft.rfftfreq(len(y), 1 / RATE)
    return sp[(f > hz * 0.9) & (f < hz * 1.1)].max()


def test_off_the_input_is_not_heard():
    assert np.array_equal(run(0, amp=0.9), run(0, amp=0.0))


def test_on_it_passes_and_the_filter_works_on_it():
    open_ = level(run(V.FULL, cutoff=6000), 1000)
    shut = level(run(V.FULL, cutoff=150), 1000)
    assert open_ > 0.02 and shut < open_ / 10
    assert level(run(V.q31(0.25), cutoff=6000), 1000) == pytest.approx(open_ / 4, rel=0.3)


def test_the_vca_gates_it():
    assert abs(run(V.FULL, gate=False)).max() < 1e-3
