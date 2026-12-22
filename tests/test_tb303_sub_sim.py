"""tb303.asm's second oscillator (OUT R, and c(51) into the filter) on the TMS57002 simulator."""
import math

import numpy as np
import pytest

import gen_lite606 as G
import tms57002asm as H
import tms57002sim as sim
import tb303 as T
import test_tb303_sim as T3
from tables import RATE

N = 8192
F = round(N * 440 / RATE) * RATE / N                            # a whole number of periods in N samples
O2 = (T.K_O2RATIO, T.K_O2SHAPE, T.K_O2LEV, T.K_O2MIX, T.K_O2LP, T.K_O2PHASE, T.K_O2LPST)


def make(over=None, f=F, fc=2000, k=0, words=None, glide=None):
    c = dict(T3.BASE)
    c.update(T.constants())
    c[T.K_INC] = c[T.K_INCCUR] = round(f / RATE * 2 ** 32)
    c[T.K_G], c[T.K_KNEG] = T.g_coef(fc), T.kneg_coef(k)
    c.update(over or {})
    if glide is not None:
        c[T.K_GLIDE] = glide
    return sim.Sim(words or T.words(), c)


def run(s, n, inl=0):
    return np.array(s.run(n, inl=inl), dtype=np.int64)


def amp(y, f):
    t = np.arange(len(y))
    return abs((y / 2 ** 23 * np.exp(-2j * np.pi * f / RATE * t)).sum()) * 2 / len(y)


def freq(y):
    """Mean frequency from the upward zero crossings."""
    up = np.flatnonzero((y[:-1] < 0) & (y[1:] >= 0))
    return (len(up) - 1) * RATE / (up[-1] - up[0])


def old_words():
    """The program without oscillator 2 (gen_lite606.plain303)."""
    return H.words(G.plain303())


def test_slots_and_size():
    w = T.words()[2:]
    idle = max(i for i, x in enumerate(w) if x == 0xFC4000)
    assert idle < 0xF0
    assert [x & 0xFF for x in w if x & 0xFFFF00 == 0xFF8000] == [idle]
    import build_fw303 as B
    new = B.reads(T.SOURCE.read_text())
    assert set(O2) <= new
    assert B.reads(G.plain303()) | set(O2) == new                  # its slots and no others
    assert not set(O2) & B.reads(G.build())                        # their constants() never land in the lite+606 program


@pytest.mark.parametrize('wave,k,fx', [(0, 3.5, False), (T.FULL, 16.0, False), (0, 2.0, True)])
def test_level_and_mix_zero_out_l_is_the_old_program_bit_for_bit_and_out_r_silent(wave, k, fx):
    over = {T.K_WAVE: wave, T.K_ENVF: T.FULL, T.K_ENVMOD: T.q31(0.4), T.K_DECF: T.decay_coef(0.1), T.K_DECA: T.decay_coef(0.5),
            T.K_GS: 0, T.K_ACCG: T.FULL, T.K_ACC: T.q31(0.5), T.K_CHG: T.q31(0.01), T.K_ACCMOD: T.q31(0.3), T.K_ACCLEV: T.q31(0.8),
            T.K_DRV: T.q31(0.3), T.K_DT: 500, T.K_DFB: T.q31(0.6), T.K_DMIX: T.q31(0.5), T.K_AMP: 0x04000000,
            T.K_O2RATIO: T.o2_ratio(7, 3)}
    if fx:
        over.update({0x4C: 0, 0x4B: T.FULL})
    inl = 0x200000 if fx else 0
    for lev in (0, T.FULL):                                        # with the level up too, as long as the mix is 0
        both = []
        for words in (old_words(), None):
            s = make({**over, T.K_O2LEV: lev}, k=k, words=words, glide=T.q31(0.001), f=55)
            y = run(s, 2000, inl)
            s.poke(T.K_GATE, 0)                                    # and through the release
            both.append(np.concatenate([y, run(s, 1000, inl)]))
        a, b = both
        assert np.array_equal(a[:, 0], b[:, 0]) and not a[:, 1].any()
        assert abs(b[:, 1]).max() > 1000 if lev and not fx else abs(b[:, 1]).max() <= 2
        assert abs(a[:, 0]).max() > 1000


@pytest.mark.parametrize('semis,cents', [(-24, 0), (-12, 0), (0, 7), (7, 0), (24, 0), (24, 50)])
def test_pitch_follows_oscillator_1(semis, cents):
    s = make({T.K_O2LEV: T.FULL, T.K_O2SHAPE: T.O2_SAW, T.K_O2RATIO: T.o2_ratio(semis, cents)})
    y = run(s, 48000)[100:, 1]
    assert freq(y) == pytest.approx(F * 2 ** ((semis + cents / 100) / 12), rel=2e-4)


def test_pitch_follows_the_glide():
    s = make({T.K_O2LEV: T.FULL, T.K_O2SHAPE: T.O2_SAW}, f=110, glide=T.glide_coef(0.05))
    s.poke(T.K_INC, round(440 / RATE * 2 ** 32))
    seen = []
    for _ in range(6):
        p0 = s.c[T.K_O2PHASE]
        s.run(1)
        seen.append(((s.c[T.K_O2PHASE] - p0) & 0xFFFFFFFF) / s.c[T.K_INCCUR])
        s.run(1000)
    assert seen == pytest.approx([0.5] * 6, rel=1e-5)
    assert s.c[T.K_INCCUR] > round(300 / RATE * 2 ** 32)          # it did glide


def test_shapes():
    res = {}
    for name, shape in (('saw', T.O2_SAW), ('sq', T.O2_SQUARE)):
        y = run(make({T.K_O2LEV: T.FULL, T.K_O2SHAPE: shape, T.K_O2RATIO: T.o2_ratio(-12)}), N + 100)[100:, 1]
        res[name] = (amp(y, F) / amp(y, F / 2), amp(y, F / 2), abs(y).max() / 2 ** 23)
    assert res['saw'][0] == pytest.approx(0.5, abs=0.03) and res['sq'][0] < 0.05
    assert res['saw'][1] == pytest.approx(2 / math.pi, rel=0.03) and res['sq'][1] == pytest.approx(4 / math.pi, rel=0.08)
    assert res['saw'][2] == pytest.approx(1, abs=0.02) and res['sq'][2] == pytest.approx(1, abs=0.02)


def test_level_scales_and_does_not_touch_out_l():
    a = run(make({T.K_O2LEV: T.FULL}), 3000)
    b = run(make({T.K_O2LEV: T.q31(0.25)}), 3000)
    assert np.array_equal(a[:, 0], b[:, 0])
    assert abs(b[1000:, 1]).max() / abs(a[1000:, 1]).max() == pytest.approx(0.25, rel=0.01)


def test_it_follows_the_gate_the_envelope_and_the_accent():
    s = make({T.K_O2LEV: T.q31(0.5), T.K_GATE: 0, T.K_GS: 0})
    assert not run(s, 2000)[:, 1].any()
    s.poke(T.K_GATE, T.FULL)
    y = run(s, 2000)[:, 1]
    assert abs(y[:20]).max() < 0.25 * abs(y[1000:]).max()           # attacks smoothly
    s.poke(T.K_GATE, 0)
    y = run(s, 4000)[:, 1]
    assert abs(y[:100]).max() > 100000 and abs(y[-500:]).max() < 2000
    y = run(make({T.K_O2LEV: T.FULL, T.K_DECA: T.decay_coef(0.02)}), 4000)[:, 1]
    assert abs(y[2800:]).max() < 0.1 * abs(y[:300]).max()           # the amplitude envelope
    acc = {T.K_O2LEV: T.q31(0.5), T.K_ACCG: T.FULL, T.K_CHG: T.FULL, T.K_DISCH: 0}
    a = run(make({**acc, T.K_ACCLEV: 0}), 3000)[1000:, 1]
    b = run(make({**acc, T.K_ACCLEV: T.q31(0.5)}), 3000)[1000:, 1]
    assert abs(b).max() / abs(a).max() == pytest.approx(1.5, rel=0.05)


def test_the_lowpass_on_out_r():
    lev = {}
    for hz in (None, 200):
        over = {T.K_O2LEV: T.FULL, T.K_O2RATIO: T.o2_ratio(0)}
        if hz:
            over[T.K_O2LP] = T.g_coef(hz)
        lev[hz] = amp(run(make(over), N + 2000)[2000:, 1], F)
    assert lev[200] / lev[None] == pytest.approx(1 / math.hypot(1, F / 200), rel=0.1)


def test_mix_puts_it_ahead_of_the_filter_as_a_sub():
    def l(fc, mix, over=None):
        return run(make({T.K_O2MIX: mix, **(over or {})}, fc=fc), N + 3000)[3000:, 0]
    amp13 = T3.BASE[T.K_AMP]
    dry, sub = l(6000, 0), l(6000, amp13)
    assert amp(sub, F / 2) > 20 * amp(dry, F / 2)
    assert amp(sub, F) == pytest.approx(amp(dry, F), rel=0.15)
    assert amp(l(100, amp13), 3 * F / 2) < amp(sub, 3 * F / 2) / 10                       # filtered with the voice
    assert not run(make({T.K_O2MIX: amp13}), 500)[:, 1].any()                             # the mix alone: nothing on R
    alone = l(6000, amp13, {T.K_AMP: 0})
    assert amp(alone, F / 2) == pytest.approx(amp(sub, F / 2), rel=0.05)


def test_fx_mode_silences_it():
    s = make({0x4C: 0, T.K_O2LEV: T.FULL, T.K_O2MIX: T.FULL})
    y = run(s, 3000)
    assert abs(y).max() <= 2
