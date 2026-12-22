"""tb808.asm (program 2, the 808 kit) on the TMS57002 simulator, voice by voice against the figures in tb808.py."""
import math

import numpy as np
import pytest

import gen_808 as G
import tms57002asm as H
import pans
import tms57002sim as sim
import tb808 as K
from tables import RATE

SRC = (H.TABLE.parent / 'tb808.asm').read_text()


def play(voice, n=6000, both=False, changes=None):
    """The louder side (or both): the panned voices have full gain there."""
    c = K.settings()
    c.update({G.SLOTS[k]: v for k, v in (changes or {}).items()})
    if voice in K.TUNED:                                        # the firmware writes the tuned voice's pan at each hit
        c[G.SLOTS['PTL']], c[G.SLOTS['PTR']] = pans.words(pans.DEFAULT[voice])
    c[0xFF] = 0xFB000000
    s = sim.Sim(H.words(SRC), c)
    s.run(300)
    if voice:
        for slot, v in K.hit(voice):
            s.poke(slot, v)
    out = np.array(list(s.run(n)), dtype=float) / 2 ** 23
    if both:
        return out
    return out[:, int(abs(out[:, 1]).max() > abs(out[:, 0]).max())]


def peak_hz(y):
    sp = abs(np.fft.rfft(y * np.hanning(len(y)), 1 << 16))
    return np.fft.rfftfreq(1 << 16, 1 / RATE)[sp.argmax()]


def band(y, lo, hi):
    sp = abs(np.fft.rfft(y * np.hanning(len(y)), 1 << 15)) ** 2
    f = np.fft.rfftfreq(1 << 15, 1 / RATE)
    return sp[(f >= lo) & (f < hi)].sum() / sp.sum()


def test_generated_file_is_current_and_fits():
    text, idle = G.build()
    assert SRC == text and idle <= 255


def test_silent_until_hit():
    assert abs(play(None, 3000)).max() < 2e-3


@pytest.mark.parametrize('voice', K.VOICES)
def test_levels_follow_the_recorded_peaks(voice):
    want = K.KICK_PEAK * 10 ** (K.REL_DB[voice] / 20)
    assert 20 * math.log10(abs(play(voice, 3000)).max() / want) == pytest.approx(0, abs=1.5)


@pytest.mark.parametrize('voice', list(K.TUNED))
def test_tuned_voices_pitch_and_decay(voice):
    hz, tau = K.TUNED[voice]
    n = int(RATE * min(4 * tau, 0.2)) + 1000
    y = play(voice, n)
    assert peak_hz(y[:int(RATE * max(2 * tau, 0.01))]) == pytest.approx(hz, rel=0.08)
    a, b = int(RATE * tau * 0.5), int(RATE * tau * 1.5)
    w = max(int(RATE / hz) + 1, 48)
    measured = tau / math.log(abs(y[a:a + w]).max() / abs(y[b:b + w]).max())
    assert measured == pytest.approx(tau, rel=0.2)


def test_kick_slides_down():
    y = play('kick', 20000)
    up = [i + y[i] / (y[i] - y[i + 1]) for i in range(len(y) - 1) if y[i] <= 0 < y[i + 1]]
    hz = RATE / np.diff(up)
    assert hz[0] == pytest.approx(51, abs=2) and hz[10] == pytest.approx(45, abs=1.5)


def test_noise_voices_sit_where_the_recordings_do():
    assert band(play('clap', 3000), 500, 2500) > 0.5
    assert band(play('closed', 1500), 5000, 24000) > 0.6
    assert band(play('open', 6000), 5000, 24000) > 0.6
    snare = play('snare', 3000)
    assert 0.15 < band(snare, 100, 300) < 0.6 and band(snare, 1500, 20000) > 0.3
    cow = play('cowbell', 6000)
    assert band(cow, 400, 1100) > 0.5


@pytest.mark.parametrize('voice', K.VOICES)
def test_each_voice_sits_where_its_pan_says(voice):
    y = play(voice, 3000, both=True)
    left, right = pans.words(pans.DEFAULT['hats' if voice in ('closed', 'open') else voice])
    peak = abs(y).max(axis=0)
    assert peak[0] / peak[1] == pytest.approx(left / right, rel=0.01)


def test_all_at_once_and_loud_clips_but_never_wraps():
    levels = {k: pans.FULL for k in ('KLV', 'SLV', 'CLV', 'HLV', 'BLV', 'TLV')}
    full = {p + side: pans.FULL for p in ('PK', 'PT', 'PS', 'PC', 'PH', 'PB') for side in 'LR'}

    def everything(gain):
        c = K.settings()
        c.update({G.SLOTS[k]: v for k, v in {**levels, **{k: gain for k in full}}.items()})
        c[0xFF] = 0xFB000000
        s = sim.Sim(H.words(SRC), c)
        s.run(300)
        for v in ('kick', 'snare', 'clap', 'open', 'cowbell', 'lt'):
            for slot, value in K.hit(v):
                s.poke(slot, value)
        s.poke(G.SLOTS['TLV'], pans.FULL)
        return np.array(list(s.run(3000)), dtype=float) / 2 ** 23

    loud, quarter = everything(pans.FULL), everything(pans.FULL // 4)
    assert abs(quarter).max() < 1 and abs(loud).max() > 0.99
    assert abs(loud - np.clip(4 * quarter, -1, 1)).max() < 1e-3
