"""tbsq606.asm (program 3: 303-lite square on L, 606 kit on R) on the TMS57002 simulator."""
import math

import numpy as np
import pytest

import gen_lite606 as G
import gen_sq606 as Q
import tms57002asm as H
import tms57002sim as sim
import tb303 as T
import tb606 as K
import test_tb303_sim as T3
import test_tb303x606_sim as TX
from tables import RATE

SRC = (H.TABLE.parent / 'tbsq606.asm').read_text()
IDLE = 0xFC4000


def consts():
    c = TX.consts()
    assert T.K_SQOFS in c
    return c


def make(over=None):
    c = consts()
    c.update(over or {})
    return sim.Sim(H.words(SRC), c)


def lite_saw(over=None):
    c = consts()
    c.update(over or {})
    return sim.Sim(H.words(TX.SRC), c)


def run(s, n):
    return np.array(list(s.run(n)), dtype=float) / 2 ** 23


def hit(s, voice):
    for slot, v in K.HIT[voice]:
        s.poke(slot + G.KIT_BASE, v)


def test_generated_file_is_current_and_fits():
    assert SRC == Q.build()
    w = H.words(SRC)                                     # raises past 256 instructions
    assert len(w) == 258
    prog = w[2:]
    idle = [i for i, x in enumerate(prog) if x == IDLE]
    assert len(idle) == 1 and idle[0] <= 255
    assert [x & 0xFF for x in prog if x & 0xFFFF00 == 0xFF8000] == idle      # bioz targets the idle
    assert not any(prog[idle[0] + 1:])


def test_slots_are_those_of_tb303x606_plus_the_square_offset():
    import build_fw303 as B
    assert B.reads(SRC) == B.reads(TX.SRC) | {T.K_SQOFS}


OVER = [{},
        {T.K_ACCG: T.FULL, T.K_ACC: T.FULL, T.K_ACCLEV: T.q31(0.4), T.K_KNEG: T.kneg_coef(3.5), T.K_ENVF: T.FULL,
         T.K_ENVMOD: T.q31(0.25), T.K_DECF: T.decay_coef(0.3), T.K_DECA: T.decay_coef(0.5), T.K_GS: 0}]


@pytest.mark.parametrize('over', OVER)
def test_the_trim_changes_no_sample(over):
    """The saw program with the 7 instructions taken out is bit for bit tb303x606, on both outputs, through every drum hit."""
    voice, kit = Q.trim(G.lite303(), G.kit())
    src = Q.assemble_body('st0 diri plri diro plro sel m=2\nst1 movm\n', voice[voice.index('raom'):], kit)
    w = H.words(src)
    assert max(i for i, x in enumerate(w[2:]) if x == IDLE) + 1 == 256 - 7
    c = consts()
    c.update(over)
    a, b = lite_saw(over), sim.Sim(w, c)
    for voice_name in (None, 'kick', 'snare', 'closed', 'open', 'kick'):
        if voice_name:
            hit(a, voice_name)
            hit(b, voice_name)
        assert a.run(1500) == b.run(1500), voice_name


@pytest.mark.parametrize('k,env', [(0, 0.0), (3.5, 0.25)])
def test_left_matches_the_full_303_in_square(k, env):
    over = {T.K_ACCG: T.FULL, T.K_ACC: T.FULL, T.K_ACCLEV: T.q31(0.4), T.K_KNEG: T.kneg_coef(k), T.K_ENVF: T.FULL,
            T.K_ENVMOD: T.q31(env), T.K_GS: T.FULL}
    lite = consts()
    full = dict(T3.BASE)
    full.update(T.constants())
    full[T.K_INC] = full[T.K_INCCUR] = lite[T.K_INC]
    full[T.K_G] = lite[T.K_G]
    full.update(over)
    full[T.K_ACCDEC] = full[T.K_DECF]                    # the lite voice does not shorten the decay on accents
    full[T.K_WAVE] = T.FULL
    a = run(make(over), 4000)[:, 0]
    b = run(sim.Sim(T.words(), full), 4000)[:, 0]
    assert abs(b).max() > 0.05 and np.abs(a - b).max() < 2e-3 * abs(b).max()


def partials(y, f):
    t = np.arange(len(y))
    return [abs((y * np.exp(-2j * np.pi * n * f / RATE * t)).sum()) * 2 / len(y) for n in (1, 2, 3, 4, 5)]


@pytest.mark.parametrize('hz', [55, 110, 440])
def test_pitch_and_square_spectrum(hz):
    n = 16384
    f = round(n * hz / RATE) * RATE / n                  # whole periods in the window
    inc = round(f / RATE * 2 ** 32)
    over = {T.K_INC: inc, T.K_INCCUR: inc, T.K_G: T.g_coef(8000)}
    sq = run(make(over), n + 4000)[4000:, 0]
    saw = run(lite_saw(over), n + 4000)[4000:, 0]
    freqs = np.fft.rfftfreq(n, 1 / RATE)
    assert freqs[abs(np.fft.rfft(sq)).argmax()] == pytest.approx(f, abs=RATE / n)
    s, w = partials(sq, f), partials(saw, f)
    assert s[1] < 0.06 * s[0] and s[3] < 0.06 * s[0]                        # no even harmonics
    assert 0.15 < s[2] / s[0] < 0.45 and 0.07 < s[4] / s[0] < 0.3           # the odd ones fall about as 1/n
    assert w[1] > 0.35 * w[0]


def test_right_is_silent_until_a_hit_and_the_gate_silences_the_left():
    y = run(make(), 6000)
    assert abs(y[:, 0]).max() > 0.05 and abs(y[:, 1]).max() < 1e-3
    y = run(make({T.K_GATE: 0, T.K_GS: 0}), 3000)
    assert not y[:, 0].any()


@pytest.mark.parametrize('voice', ['kick', 'snare', 'closed', 'open'])
def test_each_drum_voice_is_that_of_tb303x606_and_leaves_the_left_alone(voice):
    quiet = run(make(), 7000)
    a, b = make(), lite_saw()
    for s in (a, b):
        run(s, 200)
        hit(s, voice)
    ya, yb = run(a, 6800), run(b, 6800)
    assert abs(ya[:, 1]).max() > 0.2
    assert np.array_equal(ya[:, 1], yb[:, 1])
    assert np.array_equal(ya[:, 0], quiet[200:, 0])


def test_drum_voices_have_their_character():
    def sound(voice, n=12000):
        s = make()
        run(s, 200)
        hit(s, voice)
        return run(s, n)[:, 1]
    y = sound('kick')
    up = [i + y[i] / (y[i] - y[i + 1]) for i in range(len(y) - 1) if y[i] <= 0 < y[i + 1]]
    assert RATE / np.diff(up[1:8]).mean() == pytest.approx(50.2, rel=0.01)
    y = sound('snare', 2048)
    sp = abs(np.fft.rfft(y * np.hanning(2048)))
    assert abs(np.fft.rfftfreq(2048, 1 / RATE)[sp[:60].argmax()] - 190) < 40 and sp[300:].sum() > 0.2 * sp.sum()
    closed, opened = sound('closed'), sound('open')
    env = lambda y, i: abs(y[i:i + 500]).max()
    assert env(closed, 3000) < 0.15 * env(closed, 500)
    assert env(opened, 3000) > 0.4 * env(opened, 500) and env(opened, 9000) < 0.55 * env(opened, 500)
    db = 20 * math.log10(abs(opened).max() / abs(sound('kick')).max())
    assert db == pytest.approx(-5.5, abs=1.2)
