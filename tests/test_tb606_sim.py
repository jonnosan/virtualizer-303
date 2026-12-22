"""tb606.asm (the source of the 606 kit) on the TMS57002 simulator."""
import math

import numpy as np
import pytest

import tms57002asm as H
import tms57002sim as sim
from tables import RATE
from coefs import FULL, q31

SRC = (H.TABLE.parent / 'tb606.asm').read_text()
ONE = FULL


import tb606 as K

BASE = {**K.settings(), 0xFF: 0xFB000000}


def make():
    return sim.Sim(H.words(SRC), dict(BASE))


def run(s, n):
    return np.array([l for l, _ in s.run(n)], dtype=float) / 2 ** 23


def test_shape():
    w = H.words(SRC)[2:]
    idle = max(i for i, x in enumerate(w) if x == 0xFC4000)
    assert [x & 0xFF for x in w if x & 0xFFFF00 == 0xFF8000] == [idle]
    assert len(w) <= 256


def test_silent_until_hit_but_noise_runs_inaudibly():
    assert abs(run(make(), 2000)).max() < 1e-3


def test_kick_pitch_and_decay():
    """A 50.2 Hz sine, tau 65 ms, from zero."""
    s = make()
    for k, v in ((0x1B, ONE), (0x1C, 0), (0x1D, q31(0.9))):
        s.poke(k, v)
    y = run(s, 12000)
    up = [i + y[i] / (y[i] - y[i + 1]) for i in range(len(y) - 1) if y[i] <= 0 < y[i + 1]]
    assert RATE / np.diff(up[1:8]).mean() == pytest.approx(50.2, rel=0.01)
    pk = [abs(y[int(a):int(b)]).max() for a, b in zip(up[:8], up[1:9])]
    tau = -(up[7] - up[1]) / RATE / math.log(pk[7] / pk[1])
    assert tau == pytest.approx(0.065, rel=0.06)


def test_noise_is_wide_and_does_not_get_stuck():
    s = make()
    for k, v in ((0x3B, ONE),):
        s.poke(k, v)
    s.poke(0x37, ONE)                                     # closed hat that does not decay: steady noise
    y = run(s, 40000)[2000:]
    assert len(set(np.round(y * 2 ** 20))) > 20000       # not a short cycle
    sp = abs(np.fft.rfft(y[:32768] * np.hanning(32768))) ** 2
    bands = [sp[a:b].mean() for a, b in ((3000, 5000), (6000, 9000), (10000, 14000))]
    assert max(bands) / min(bands) < 4 and 10 * math.log10(bands[0] / (sp[100:300].mean())) > 6   # highpassed, otherwise flat above


def test_hat_envelopes_closed_short_open_long():
    s = make(); s.poke(0x3B, ONE); yc = run(s, 20000)
    s = make(); s.poke(0x3C, ONE); yo = run(s, 20000)
    ec = [abs(yc[i:i + 500]).max() for i in (500, 3000)]
    eo = [abs(yo[i:i + 500]).max() for i in (500, 3000, 9000)]
    assert ec[1] < 0.15 * ec[0] and eo[1] > 0.4 * eo[0] and eo[2] < 0.55 * eo[0]


def test_snare_has_tone_then_noise():
    s = make()
    for k, v in ((0x33, ONE), (0x34, ONE), (0x35, 0), (0x36, q31(0.5))):
        s.poke(k, v)
    y = run(s, 8000)
    sp = abs(np.fft.rfft(y[:2048] * np.hanning(2048)))
    fr = np.fft.rfftfreq(2048, 1 / RATE)
    assert abs(fr[sp[:60].argmax()] - 190) < 40 and sp[300:].sum() > 0.2 * sp.sum() and abs(y).max() > 0.2


def test_relative_levels():
    peak = {}
    for voice in K.HIT:
        s = make()
        run(s, 200)
        for slot, v in K.HIT[voice]:
            s.poke(slot, v)
        peak[voice] = abs(run(s, 5000)).max()
    db = {v: 20 * math.log10(peak[v] / peak['kick']) for v in peak}
    assert db['snare'] == pytest.approx(0, abs=1) and db['closed'] == pytest.approx(-2, abs=1.2) and db['open'] == pytest.approx(-5.5, abs=1.2)
