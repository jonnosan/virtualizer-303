"""The max 606 kit (gen_max606.py) on the simulator."""
import pathlib

import numpy as np
import pytest

import build_fw303 as B
import fastsim
import gen_max606 as K
import pans
import tms57002asm as H
import tms57002sim as sim
from common import RATE, bands, db, hit, loud, make, take

SRC = (pathlib.Path(K.__file__).parent / 'tbmax606.asm').read_text()
WORDS = H.words(SRC)


def play(voices, accent=True, n=5000, **changes):
    s = make(K, changes)
    for v in ([voices] if isinstance(voices, str) else voices):
        hit(s, K.hit(v, accent))
    return take(s, n)


def code(src):
    return [x for x in (line.split('#')[0].strip() for line in src.split('\n')) if x]


def test_file_is_current_fits_and_ends_as_the_others():
    text, idle = K.build()
    prog = WORDS[2:]
    assert SRC == text and idle == 255 and prog[idle] == 0xFC4000
    assert [w & 0xFF for w in prog if w & 0xFFFF00 == 0xFF8000] == [idle]
    assert code(SRC)[-5:] == [f'bioz {idle:02x}', 'lacc c(ff)', 'lcaa', 'lpc c*', 'idle']


def test_no_store_to_a_coefficient_next_to_a_multiply():
    """The simulator would not mind; no program that has run on the chip does it."""
    new = code(SRC)[2:]
    for a, b in zip(new, new[1:]):
        assert not (a.startswith(('mpy', 'mac')) and b.startswith('sacc')), (a, b)


def test_every_slot_the_8051_writes_is_read_and_none_is_left_over():
    read = B.reads(SRC)
    written = set(K.settings()) | {s for v in K.VOICES for a in (False, True) for s, _ in K.hit(v, a)}
    written |= {K.SLOTS[name] for _, name, _ in K.CCS}
    assert written <= read
    states = {K.SLOTS[n] for n in ('T', 'SHP', 'SLP', 'KE', 'KS', 'KC', 'STE', 'SNE', 'SS', 'SC', 'LE', 'LS', 'LC', 'HE', 'HS',
                                   'HC', 'HCE', 'HOE', 'CF', 'CS', 'P1', 'P2', 'P3', 'CPQ', 'CPP', 'CPE', 'CPA')}
    assert read <= set(K.settings()) | states and max(read) < 0xC0
    assert not read & (set(range(0x20, 0x30)) | set(range(0xAA, 0xB0)))


def test_the_fast_simulator_is_the_simulator():
    a, b = sim.Sim(WORDS, K.settings()), fastsim.Fast(SRC, K.settings())
    for v in K.VOICES:
        for slot, value in K.hit(v, True):
            a.poke(slot, value)
            b.poke(slot, value)
        assert a.run(500) == b.run(500), v
    assert a.run(3000) == b.run(3000)


def test_silent_until_hit_and_again_after():
    assert abs(take(make(K), 3000)).max() == 0
    s = make(K)
    hit(s, K.hit('clap', True))
    s.run(40000)
    assert abs(take(s, 2000)).max() == 0                        # the envelope ends at exactly 0


@pytest.mark.parametrize('voice', K.VOICES)
@pytest.mark.parametrize('accent', [True, False])
def test_peaks(voice, accent):
    want = K.PEAK_ACCENT * 10 ** ((K.REL_ACCENT_DB[voice] - (0 if accent else K.ACCENT_DB[voice])) / 20)
    peaks = []
    for settle in (600, 1500, 2700, 4100, 5300, 6100) if voice == 'clap' else (600,):
        s = make(K, settle=settle)
        hit(s, K.hit(voice, accent))
        peaks.append(db(abs(take(s, 5000)).max() / want))
    assert np.mean(peaks) == pytest.approx(0, abs=1.5)


@pytest.mark.parametrize('voice', K.VOICES)
def test_pan(voice):
    left, right = pans.words(pans.DEFAULT[{'closed': 'hats', 'open': 'hats'}.get(voice, voice)])
    y = play(voice, n=3000)
    assert db(abs(y[:, 0]).max() / abs(y[:, 1]).max()) == pytest.approx(db(left / right), abs=0.1)


def test_clap_pan_ends():
    for pan, silent in ((0, 1), (127, 0)):
        left, right = pans.words(pan)
        y = play('clap', n=3000, CPL=left, CPR=right)
        assert abs(y[:, silent]).max() < 1e-6 < 0.1 < abs(y[:, 1 - silent]).max()


def clap_level(**changes):
    """RMS per ms, over 12 hits on different noise."""
    s, e = make(K, changes), 0
    for _ in range(12):
        hit(s, K.hit('clap', True))
        y = loud(take(s, 7000))
        e = e + np.array([(y[int(k * 46.875):int((k + 1) * 46.875)] ** 2).mean() for k in range(149)])
        s.run(1711)
    return np.sqrt(e / 12)


def test_clap_has_three_bursts_and_a_tail():
    e = clap_level()
    for start in (0, 10.2, 20.4):                               # each starts high and falls away
        a = int(start + 0.99)
        assert e[a:a + 2].max() > 6 * e[int(start) + 8:int(start) + 10].min(), start
    assert np.polyfit(np.arange(35, 85), np.log(e[35:85]), 1)[0] == pytest.approx(-1 / 14, rel=0.15)
    assert 0.8 < e[31:34].mean() / np.mean([e[1], e[11], e[21]]) < 1.7


def test_clap_decay_moves_the_tail_only():
    mid = clap_level()
    for cc, factor in ((0, 0.25), (126, 3.8)):
        e = clap_level(CPD=B.drum_table('decay', K.settings()[K.SLOTS['CPD']])[cc >> 1])
        assert np.allclose(e[:30], mid[:30], rtol=0.02)
        b = 41 if cc == 0 else 140
        assert -1 / np.polyfit(np.arange(33, b), np.log(e[33:b]), 1)[0] == pytest.approx(14 * factor, rel=0.25)


def test_clap_spectrum():
    """The recorded 606 clap's share of the energy (dB) per half octave from 504 Hz, middle of normal and accented."""
    recorded = np.array([-20.8, -12.3, -6.3, -6.7, -8.6, -9.2, -10.3, -12.2, -14.6])
    s, p = make(K), 0
    for _ in range(8):
        hit(s, K.hit('clap', True))
        p = p + bands(loud(take(s, 7100)), 0.15, [504 * 2 ** (k / 2) for k in range(10)]) / 8
    diff = 10 * np.log10(p) - recorded
    assert np.sqrt((diff ** 2).mean()) < 2.5 and abs(diff).max() < 4.5


def test_clap_level_against_time():
    """The recorded accented 606 clap, dB per 10 ms from 0 to 80, relative to the first 40."""
    recorded = np.array([-0.2, -0.3, 0.4, 0.3, -2.9, -8.1, -14.5, -20.0])
    e = clap_level() ** 2
    y = 10 * np.log10(e[:80].reshape(8, 10).mean(axis=1) / e[:40].mean())
    assert abs(y - recorded).max() < 5.5 and np.sqrt(((y - recorded) ** 2).mean()) < 3.2


def test_the_808_clap_is_within_the_controls():
    """CC 57 at 104 and CC 59 at 90: 2.4 dB under the kick, a 25 ms tail, as in the 808 kit."""
    v = K.settings()
    level = B.drum_table('level', v[K.SLOTS['CPV']])[104 >> 1] / v[K.SLOTS['CPV']]
    assert db(level) == pytest.approx(-2.4 - K.REL_ACCENT_DB['clap'], abs=0.4)
    tau = -1 / (RATE * np.log(B.drum_table('decay', v[K.SLOTS['CPD']])[90 >> 1] / 2 ** 31))
    assert tau == pytest.approx(0.025, rel=0.05)


def test_clap_retriggers():
    s = make(K)
    hit(s, K.hit('clap', True))
    s.run(1000)
    hit(s, K.hit('clap', True))
    assert s.run(1) and s.c[K.SLOTS['CPE']] == 2 ** 31 - 1 and s.c[K.SLOTS['CPQ']] < -2 ** 31 + 2 ** 23


def test_a_closed_hit_chokes_the_open_hat():
    s = make(K)
    hit(s, K.hit('open', True))
    s.run(3000)
    hit(s, K.hit('closed', True))
    assert abs(take(s, 12000)[8000:]).max() < 0.005


def test_everything_at_once_clips_but_never_wraps():
    quiet = play(K.VOICES, n=6000, DRV=K.q31(1 / 64))
    assert abs(quiet).max() < 0.6
    for drv, times in ((0.125, 8), (0.5, 32), (0.999, 63.936)):
        assert abs(play(K.VOICES, n=6000, DRV=K.q31(drv)) - np.clip(times * quiet, -1, 1)).max() < 1e-3


def test_controls_at_their_ends_stay_sane():
    settings = K.settings()
    signed = lambda v: v - (1 << 32) if v >> 31 else v
    for end in (0, 63):
        changes = {name: B.drum_table(law, signed(settings[K.SLOTS[name]]))[end] for _, name, law in K.CCS}
        assert abs(play(K.VOICES, n=12000, **changes)).max() <= 1.0
        assert abs(play('clap', n=90000, **changes)[-1000:]).max() < 1e-3


def test_only_the_phases_wrap():
    """Between raom and saom: the noise map's product, the clap's 3 x ramp and the three saws; after saom all saturates."""
    text = code(SRC)[2:]
    a, b = text.index('raom'), text.index('saom')
    wrapping = [x for x in text[a:b] if x.startswith(('add', 'sub'))]
    assert wrapping == ['sub c(45),m', 'sub c(81),m', 'add c(b3),a', 'add c(b3),a', 'add c(b1),a',
                        'sub c(16),a', 'add c(9a),a', 'add c(9b),a', 'add c(9c),a']
