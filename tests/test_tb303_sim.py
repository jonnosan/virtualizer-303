"""tb303.asm (program 0) on the TMS57002 simulator."""
import math

import numpy as np
import pytest

import tms57002sim as sim
import tb303 as T
from tables import RATE

BASE = {T.K_GATE: T.FULL, T.K_AMP: 0x01000000, T.K_KNEG: 0, T.K_GLIDE: T.FULL, T.K_DECA: T.FULL, T.K_DECF: T.FULL,
        T.K_ENVA: T.FULL, T.K_ENVF: 0, T.K_ENVMOD: 0, T.K_HOSTREAD: 0xFB000000, T.K_DRV: 0x08000000, T.K_OUT: T.FULL,
        T.K_GS: T.FULL, T.K_WAVE: 0}


def make(f, fc, k=0, over=None, consts=None):
    c = dict(BASE)
    c.update(consts or T.constants())
    c[T.K_INC] = c[T.K_INCCUR] = round(f / RATE * 2 ** 32)
    c[T.K_G] = T.g_coef(fc)
    c[T.K_KNEG] = T.kneg_coef(k)
    c.update(over or {})
    return sim.Sim(T.words(), c)


def out(s, n):
    return np.array([l for l, _ in s.run(n)], dtype=float) / 2 ** 23


def fundamental(y, f, n):
    t = np.arange(n)
    return abs((y * np.exp(-2j * np.pi * f / RATE * t)).sum()) * 2 / n


def test_shape():
    w = T.words()[2:]
    idle = max(i for i, x in enumerate(w) if x == 0xFC4000)
    assert [x & 0xFF for x in w if x & 0xFFFF00 == 0xFF8000] == [idle]
    assert idle < 0xF0


def test_cutoff_is_exponential_in_the_envelope():
    for y, octs in ((0.25, 1), (0.5, 2), (1.0, 4)):
        s = make(100, 300, 0, {T.K_ENVF: T.FULL, T.K_ENVMOD: T.q31(y), T.K_DECF: T.FULL})
        s.run(50)
        g0 = T.g_coef(300)
        assert s.c[T.K_GEFF] / g0 == pytest.approx(2 ** (4 * y), rel=0.01), y


def test_accent_adds_to_the_same_control_voltage():
    s = make(100, 300, 0, {T.K_ENVF: T.FULL, T.K_ENVMOD: T.q31(0.25), T.K_DECF: T.FULL, T.K_ACCG: T.FULL,
                           T.K_CHG: T.FULL, T.K_DISCH: 0, T.K_ACCMOD: T.q31(0.25)})
    s.run(30)
    assert s.c[T.K_GEFF] / T.g_coef(300) == pytest.approx(2 ** (4 * 0.5), rel=0.02)   # both fully up: y = 0.5


@pytest.mark.parametrize('tap,slope', [(0.0, 24), (1.0, 18)])
def test_output_tap_sets_the_slope(tap, slope):
    n = 8192
    fs = []
    for f in (4000, 8000):                                              # an octave apart, well above the cutoff
        periods = round(n * f / RATE)
        f = periods * RATE / n
        s = make(f, 300, 0, {T.K_AMP: 0x01000000}, T.constants(tap=tap))
        y = out(s, n + 4000)[4000:]
        fs.append(fundamental(y, f, n))
    assert 20 * math.log10(fs[0] / fs[1]) == pytest.approx(slope, abs=3.5)


def test_feedback_highpass_thins_the_low_resonance():
    peak = {}
    for hz in (150.0, 1.0):
        cons = T.constants(fbhp_hz=hz)
        s = make(100, 100, 3.0, {T.K_AMP: 0x00400000}, cons)
        y = out(s, 24000)[8000:]
        peak[hz] = abs(y).max()
    assert peak[150.0] < 0.8 * peak[1.0]            # the highpass in the loop weakens the resonance at a low cutoff


def test_gate_attacks_and_releases_smoothly():
    s = make(200, 8000, 0, {T.K_GS: 0, T.K_GATE: T.FULL})
    y = out(s, 1500)
    env = np.abs(y).max()
    t = np.array([abs(y[i:i + 47]).max() for i in range(0, 1400, 47)])
    k63 = int(np.argmax(t > 0.63 * t.max()))
    assert k63 * 47 / RATE == pytest.approx(0.002, abs=0.0015)         # attack time constant 2 ms
    s.poke(T.K_GATE, 0)
    y = out(s, 3000)
    t = np.array([abs(y[i:i + 47]).max() for i in range(0, 2900, 47)])
    assert t[0] > 0.5 * env and t[-1] < 0.02 * env                      # released, not cut
    assert np.abs(np.diff(y)).max() < 0.3 * env * 2                     # no click: no step across the range


def test_square_has_no_even_harmonics_and_the_saw_has():
    n = 8192
    f = round(n * 110 / RATE) * RATE / n
    res = {}
    for name, wave in (('saw', 0), ('sq', T.FULL)):
        s = make(f, 8000, 0, {T.K_WAVE: wave, T.K_AMP: 0x01000000})
        y = out(s, n + 4000)[4000:]
        res[name] = fundamental(y, 2 * f, n) / fundamental(y, f, n)
    assert res['saw'] > 0.35 and res['sq'] < 0.06


def test_gate_zero_silent_and_no_wrap_when_overdriven():
    s = make(300, 2000, 0, {T.K_GATE: 0, T.K_GS: 0})
    assert not out(s, 3000).any()
    for k in (5.0, 16.0):
        s = make(100, 6000, k, {T.K_AMP: T.FULL})
        y = out(s, 20000)
        assert abs(y).max() <= 1.0 + 1e-6 and abs(np.diff(y)).max() < 1.0


def test_accent_boosts_the_level_and_shortens_the_filter_decay():
    base = {T.K_ACCG: T.FULL, T.K_CHG: T.FULL, T.K_DISCH: 0, T.K_G: T.g_coef(2000)}
    y0 = out(make(110, 2000, 0, {**base, T.K_ACCLEV: 0}), 4000)
    y1 = out(make(110, 2000, 0, {**base, T.K_ACCLEV: T.q31(0.5)}), 4000)
    assert abs(y1[1000:]).max() / abs(y0[1000:]).max() == pytest.approx(1.5, rel=0.06)
    # the filter envelope's decay: DECF slow (0.5 s) vs accented (0.2 s via ACCDEC): ENV_F after 0.2 s
    def envf(acc):
        s = make(110, 300, 0, {T.K_ENVF: T.FULL, T.K_DECF: T.decay_coef(0.5), T.K_ACCG: T.FULL if acc else 0,
                               T.K_CHG: T.FULL, T.K_DISCH: 0})
        s.run(9375)
        return s.c[T.K_ENVF] / 2 ** 31
    assert envf(False) == pytest.approx(math.exp(-0.2 / 0.5), rel=0.04)
    assert envf(True) < 0.9 * envf(False)
    assert envf(True) == pytest.approx(math.exp(-0.2 / 0.2), rel=0.1)


def test_delay_echoes_after_dt_plus_one_samples_and_feeds_back():
    s = make(440, 8000, 0, {T.K_DT: 2000, T.K_DMIX: T.q31(0.5), T.K_DFB: T.q31(0.5), T.K_GS: 0, T.K_GATE: T.FULL, T.K_AMP: 0x02000000})
    a = out(s, 400)                                           # the burst (the gate smoothing opens it over ~2 ms)
    s.poke(T.K_GATE, 0)
    b = out(s, 9000)
    gs = np.concatenate([a, b])
    env = np.array([abs(gs[i:i + 100]).max() for i in range(0, len(gs) - 100, 100)])
    # dry burst ends about sample 400 + 8 ms release; the echo (0.5 x) starts 2001 samples after the burst's start
    first = int(np.argmax(env > 0.1 * env.max()))
    echo1 = [i for i in range(first + 8, len(env)) if env[i] > 0.1 * env.max() and env[i - 1] <= 0.1 * env.max()]
    assert echo1, env
    assert echo1[0] * 100 - first * 100 == pytest.approx(2001, abs=150)
    assert len(echo1) >= 2                                    # and the feedback repeats it
    assert env[echo1[0] + 2] == pytest.approx(0.5 * env[first + 3], rel=0.25)


@pytest.mark.parametrize('program', [0, 1, 3])
@pytest.mark.parametrize('res', [60, 127])
def test_high_cutoff_does_not_ring_at_half_the_sample_rate(program, res):
    """The ceiling on the pole gain (c(0A), c(0B)): without it the sign flips on every sample at high cutoffs."""
    import build_fw303 as B
    from tables import phinc
    curves, reads = B.voice_curves(), B.reads(B.source(program))
    worst = 0.0
    for cut, env in ((80, 70), (100, 70), (127, 70), (64, 127), (127, 127)):
        coefs = dict(B.vinit(program))
        for i, value in enumerate(B.UI_DEFAULTS[:16]):
            value = {0: cut, 1: res, 2: env}.get(i, value)
            if 0x20 + i in reads:
                coefs[0x20 + i] = value << 24
            if i in B.VMAP and B.VMAP[i][0] in reads:
                coefs[B.VMAP[i][0]] = curves[B.VMAP[i][1]][value]
        inc = phinc(45)
        note = {0x10: inc, 0x11: 0x7FFFFFFF, 0x1D: inc, 0x1B: 0x7FFFFFFF, 0x1C: 0x7FFFFFFF, 0x1F: 0x7FFFFFFF}
        coefs.update({k: v for k, v in note.items() if k in reads})
        words = B.program_words(program)
        y = np.array(sim.Sim(words + [0] * (258 - len(words)), coefs).run(5000), dtype=float)[200:, 0] / 2 ** 23
        assert np.abs(y).max() > 0.05                                   # it sounds
        flip = (np.sign(y[1:]) != np.sign(y[:-1])) & (np.abs(np.diff(y)) > 0.02)
        worst = max(worst, max(flip[i:i + 500].mean() for i in range(0, len(flip) - 499, 500)))
    assert worst < 0.3, worst
