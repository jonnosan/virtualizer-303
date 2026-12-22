"""tbmax606.asm (the "max 606" kit, gen_max606.py) on the TMS57002 simulator, against the figures it was matched to."""
import math

import numpy as np
import pytest

import build_fw303 as B
import gen_max606 as K
import tms57002asm as H
import pans
import tms57002sim as sim
from tables import RATE

SRC = (H.TABLE.parent / 'tbmax606.asm').read_text()
WORDS = H.words(SRC)


def make(changes=None):
    c = K.settings()
    c.update({K.SLOTS[k]: v for k, v in (changes or {}).items()})
    c[0xFF] = 0xFB000000
    s = sim.Sim(WORDS, c)
    s.run(600)
    return s


def play(voices, accent=True, n=5000, comp=False, **changes):
    if not comp:
        changes.setdefault('CAMT', 0)
    s = make(changes)
    for v in ([voices] if isinstance(voices, str) else voices):
        for slot, value in K.hit(v, accent):
            s.poke(slot, value)
    return np.array(s.run(n), dtype=float) / 2 ** 23


def loud(y):
    """The louder side."""
    return y[:, int(abs(y[:, 1]).max() > abs(y[:, 0]).max())]


def test_generated_file_is_current_and_fits():
    text, idle = K.build()
    assert SRC == text and idle <= 255 and len(WORDS) == 258
    prog = WORDS[2:]
    assert prog[idle] == 0xFC4000
    assert [w & 0xFF for w in prog if w & 0xFFFF00 == 0xFF8000] == [idle]


def test_every_slot_the_8051_writes_is_read():
    """A host write lands only when the program reads the slot (fw303.asm, Slots); build_fw303.reads is what vwr gates on."""
    read = B.reads(SRC)
    written = set(K.settings()) | {s for v in K.VOICES for a in (False, True) for s, _ in K.hit(v, a)}
    written |= {K.SLOTS[name] for _, name, _ in K.CCS}
    assert written <= read
    states = {K.SLOTS[n] for n in ('T', 'SHP', 'SLP', 'KE', 'KS', 'KC', 'STE', 'SNE', 'SS', 'SC', 'LE', 'LS', 'LC', 'HE',
                                   'HS', 'HC', 'HCE', 'HOE', 'CF', 'CS', 'P1', 'P2', 'P3', 'CDET', 'CENV', 'CG')}
    assert read <= set(K.settings()) | states
    assert not read & set(range(0x20, 0x30))


def test_the_606_kits_slots_and_records_carry_over():
    import gen_lite606 as G
    import tb606
    kit = {n: (s if s in G.SHARED else s + G.KIT_BASE) for n, s in
           {'KK': 0x10, 'KAD': 0x18, 'KLV': 0x19, 'SK': 0x1E, 'STD': 0x1F, 'SND': 0x30, 'SLV': 0x31, 'SMX': 0x32,
            'HCD': 0x37, 'HOD': 0x38, 'HLV': 0x39, 'HHP': 0x3A, 'ONE': 0x45, 'ZERO': 0x16}.items()}
    assert all(K.SLOTS[n] == s for n, s in kit.items())
    for voice in tb606.HIT:
        old = {s for s, _ in B.hits(voice)}
        assert old <= {s for s, _ in K.hit(voice)}


def test_silent_until_hit():
    assert abs(np.array(make().run(3000))).max() == 0


@pytest.mark.parametrize('voice', K.VOICES)
@pytest.mark.parametrize('accent', [True, False])
def test_peaks_follow_the_recordings(voice, accent):
    want = K.PEAK_ACCENT * 10 ** ((K.REL_ACCENT_DB[voice] - (0 if accent else K.ACCENT_DB[voice])) / 20)
    y = play(voice, accent, 5000)
    assert 20 * math.log10(abs(y).max() / want) == pytest.approx(0, abs=1.5)


def test_stereo_placement():
    ratio = {v: 20 * math.log10(abs((y := play(v, n=3000))[:, 0]).max() / abs(y[:, 1]).max()) for v in K.VOICES}
    assert ratio['kick'] == pytest.approx(0, abs=0.01)
    # the drummer's view (pans.py): hats left, high tom left of centre, snare slightly left, low tom and cymbal right
    for voice, pan in (('snare', 'snare'), ('lt', 'lt'), ('ht', 'ht'), ('closed', 'hats'), ('open', 'hats'),
                       ('cymbal', 'cymbal')):
        left, right = pans.words(pans.DEFAULT[pan])
        assert ratio[voice] == pytest.approx(20 * math.log10(left / right), abs=0.1), voice


def pitch(y, cycles=8):
    sp = np.fft.rfft(y, 1 << 16)
    sp[np.fft.rfftfreq(1 << 16, 1 / RATE) > 500] = 0
    z = np.fft.irfft(sp)[:len(y)]
    up = [i + z[i] / (z[i] - z[i + 1]) for i in range(len(z) - 1) if z[i] <= 0 < z[i + 1]]
    return (RATE / np.diff(up))[:cycles]


def tau(y, start, end):
    w = int(RATE * 0.008)
    e = [math.sqrt((y[i:i + w] ** 2).mean()) for i in range(start, end - w + 1, w)]
    return -1 / np.polyfit(np.arange(len(e)) * w / RATE, np.log(e), 1)[0]


@pytest.mark.parametrize('voice,first,later,decay', [('kick', 50.2, 50.2, 0.065), ('lt', 129, 122, 0.045),
                                                     ('ht', 188, 182, 0.039)])
def test_pitch_and_decay(voice, first, later, decay):
    y = loud(play(voice, n=12000))
    hz = pitch(y)
    assert hz[1] == pytest.approx(first, rel=0.03) and hz[7] == pytest.approx(later, rel=0.03)
    assert tau(y, 0, 7000) == pytest.approx(decay, rel=0.1)


def test_snare_falls_in_pitch_and_accent_brings_noise():
    share = {}
    for accent in (True, False):
        y = loud(play('snare', accent))
        sp = abs(np.fft.rfft(y, 1 << 16)) ** 2
        f = np.fft.rfftfreq(1 << 16, 1 / RATE)
        share[accent] = sp[(f > 150) & (f < 400)].sum() / sp.sum()
    assert share[True] == pytest.approx(0.21, abs=0.07) and share[False] == pytest.approx(0.55, abs=0.1)
    hz = pitch(loud(play('snare')))
    assert hz[0] > 230 and hz[7] < hz[0] - 25


@pytest.mark.parametrize('voice,n,start,decay', [('closed', 3500, 0, 0.024), ('open', 16000, 0, 0.17),
                                                 ('cymbal', 40000, 8000, 0.40)])
def test_metal_decays(voice, n, start, decay):
    assert tau(loud(play(voice, n=n)), start, n) == pytest.approx(decay, rel=0.12)


def test_a_closed_hit_chokes_the_open_hat():
    s = make({'CAMT': 0})
    for slot, v in K.hit('open', True):
        s.poke(slot, v)
    s.run(3000)
    for slot, v in K.hit('closed', True):
        s.poke(slot, v)
    y = np.array(s.run(12000), dtype=float) / 2 ** 23
    assert abs(y[8000:]).max() < 0.005


def test_compressor_turns_the_loud_down_and_stays_linked():
    dry, wet = play('kick', n=4000), play('kick', n=4000, comp=True)
    assert 0.8 < abs(wet).max() / abs(dry).max() < 0.95
    assert abs(play('lt', n=2000, comp=True)).max() < abs(play('lt', n=2000)).max()
    y = play('lt', n=2000, comp=True)
    d = play('lt', n=2000)
    big = abs(d[:, 1]) > 0.02
    assert np.allclose((y[:, 0] / d[:, 0])[big & (abs(d[:, 0]) > 0.05)],
                       (y[:, 1] / d[:, 1])[big & (abs(d[:, 0]) > 0.05)], rtol=0.01)


def test_everything_at_once_and_full_drive_clip_but_never_wrap():
    """The output is the mix times the drive, hard clipped: at any drive it equals the clipped multiple of a quiet run."""
    quiet = play(K.VOICES, n=6000, DRV=K.q31(1 / 64))                       # gain 1/4: nothing reaches full scale
    assert abs(quiet).max() < 0.5
    for drv, times in ((0.125, 8), (0.5, 32), (0.999, 63.936)):
        y = play(K.VOICES, n=6000, DRV=K.q31(drv))
        assert abs(y - np.clip(times * quiet, -1, 1)).max() < 1e-3


def test_controls_at_their_ends_stay_sane():
    """Every drum-channel control at CC 0 and 127 (build_fw303.drum_table's laws)."""
    settings = K.settings()
    for end in (0, 63):
        changes = {name: B.drum_table(law, settings[K.SLOTS[name]] if settings[K.SLOTS[name]] < 2 ** 31
                                      else settings[K.SLOTS[name]] - 2 ** 32)[end] for _, name, law in K.CCS}
        y = play(K.VOICES, n=12000, comp=True, **changes)
        assert abs(y).max() <= 1.0 and abs(y[-1000:]).max() < 0.9


class Watch(sim.Sim):
    """Counts the accumulator results that leave 32 bits: wrapped (AOVM off) by program address."""

    def __init__(self, *args):
        super().__init__(*args)
        self.wrapped, self._pc = {}, 0

    def exec_word(self, pc, word):
        self._pc = pc
        return super().exec_word(pc, word)

    def wa(self, r):
        if not self.aovm and not -2 ** 31 <= r < 2 ** 31:
            self.wrapped[self._pc] = self.wrapped.get(self._pc, 0) + 1
        super().wa(r)


def signed(word):
    return word - (1 << 32) if word >> 31 else word


@pytest.mark.parametrize('cc,voices', [({20: 127, 24: 127}, ['kick', 'snare']),
                                       ({20: 127, 24: 127, 57: 127, 58: 127}, K.VOICES)])
def test_compressor_gain_never_turns_negative(cc, voices):
    """abs leaves -full scale negative; the TINY offset keeps the detector, and so the gain, above 0."""
    settings, c = K.settings(), K.settings()
    for num, name, law in K.CCS:
        if num in cc:
            c[K.SLOTS[name]] = B.drum_table(law, signed(settings[K.SLOTS[name]]))[cc[num] >> 1]
    c[0xFF] = 0xFB000000
    s = sim.Sim(WORDS, c)
    s.run(100)
    for v in voices:
        for slot, value in K.hit(v, True):
            s.poke(slot, value)
    lowest, clipped = 1, False
    for _ in range(3000):
        clipped |= abs(s.run(1)[0][0]) >= 0x7FFF00
        lowest = min(lowest, signed(s.c[K.SLOTS['CG']]), signed(s.c[K.SLOTS['CDET']]))
    assert clipped and lowest >= 0


def test_only_the_saw_phases_wrap():
    """The program sets AOVM itself (not left to the ST1 load): off for the phases, on for everything after them, so the
    noise highpass and the envelope sums (an accented cymbal: 0.5 + 0.5) saturate."""
    text = [line for line in SRC.split('\n') if line and not line.startswith('#')]
    phases = [i for i, line in enumerate(text) if line in ('add c(9a),a', 'add c(9b),a', 'add c(9c),a')]
    assert text.index('raom') < phases[0] and phases[-1] < text.index('saom')
    c = K.settings()
    c[0xFF] = 0xFB000000
    s = Watch(WORDS, c)
    s.run(3000)
    for _ in range(3):
        for v in K.VOICES:
            for slot, value in K.hit(v, True):
                s.poke(slot, value)
        s.run(1500)
    words = [w for w in H.words(SRC)[2:]]
    adds = {H.words(f'st0 diri plri diro plro sel m=2\nst1 movm\nadd c({n:02x}),a')[2] for n in (0x9a, 0x9b, 0x9c)}
    assert s.wrapped and all(words[pc] in adds for pc in s.wrapped)
