"""tb303x606.asm (program 1: 303-lite on L, 606 kit on R) on the TMS57002 simulator."""
import numpy as np
import pytest

import gen_lite606 as G
import tms57002asm as H
import tms57002sim as sim
import tb303 as T
import test_tb303_sim as T3
import test_tb606_sim as T6
from tables import RATE

SRC = (H.TABLE.parent / 'tb303x606.asm').read_text()


def consts():
    c = dict(T3.BASE)
    c.update(T.constants())
    c[T.K_INC] = c[T.K_INCCUR] = round(110 / RATE * 2 ** 32)
    c[T.K_G] = T.g_coef(600)
    c.update({k if k in G.SHARED else k + G.KIT_BASE: v for k, v in T6.BASE.items() if k != 0xFF})
    return c


def run(s, n):
    return np.array(list(s.run(n)), dtype=float) / 2 ** 23


def test_generated_file_is_current_and_fits():
    assert SRC == G.build()
    w = H.words(SRC)[2:]
    idle = max(i for i, x in enumerate(w) if x == 0xFC4000)
    assert idle <= 255


def test_left_is_the_303_right_is_silent_until_a_hit():
    s = sim.Sim(H.words(SRC), consts())
    y = run(s, 12000)[4000:]
    n = len(y)
    f = np.fft.rfftfreq(n, 1 / RATE)[abs(np.fft.rfft(y[:, 0] * np.hanning(n))).argmax()]
    assert f == pytest.approx(110, abs=8) and abs(y[:, 0]).max() > 0.05 and abs(y[:, 1]).max() < 1e-3


def test_a_hit_sounds_on_the_right_without_changing_the_left():
    a = run(sim.Sim(H.words(SRC), consts()), 6000)
    s = sim.Sim(H.words(SRC), consts())
    k = G.KIT_BASE
    for slot, v in ((0x1B, T.FULL), (0x1D, T.q31(0.9)), (0x3C, T.FULL)):   # kick and open hat
        s.poke(slot + k, v)
    b = run(s, 6000)
    assert abs(b[:, 1]).max() > 0.3
    assert np.allclose(a[:, 0], b[:, 0], atol=1e-4)


@pytest.mark.parametrize('k,env', [(0, 0.0), (3.5, 0.25)])
def test_lite_303_matches_the_full_303(k, env):
    """What the lite voice keeps (saw, 18 dB tap, filter, envelope, accent with level boost, drive) is sample for sample the full voice's."""
    over = {T.K_ACCG: T.FULL, T.K_ACC: T.FULL, T.K_ACCLEV: T.q31(0.4), T.K_KNEG: T.kneg_coef(k), T.K_ENVF: T.FULL, T.K_ENVMOD: T.q31(env), T.K_GS: T.FULL}
    lite = consts()
    lite.update(over)
    full = dict(T3.BASE)
    full.update(T.constants())
    full[T.K_INC] = full[T.K_INCCUR] = lite[T.K_INC]
    full[T.K_G] = lite[T.K_G]
    full.update(over)
    full[T.K_ACCDEC] = full[T.K_DECF]            # the lite voice does not shorten the decay on accents
    a = run(sim.Sim(H.words(SRC), lite), 4000)[:, 0]
    b = run(sim.Sim(T.words(), full), 4000)[:, 0]
    assert np.abs(a - b).max() < 2e-3 * max(np.abs(b).max(), 0.05)
