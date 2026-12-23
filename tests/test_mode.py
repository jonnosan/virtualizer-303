"""The five programs (Program Change 0-4: 303 + second oscillator, 303-lite saw + 606, 808, 303-lite square + 606, max 606):
loads, what may be written in each, drum notes and knobs on the drum channel, the drum patterns."""
import numpy as np
import pytest

import build_fw303
import tms57002sim as sim
import tb606 as K
import gen_lite606 as G
import gen_max606 as M
import tms57002asm as H
from tables import RATE
from test_fw303 import boot, built, eeprom, image, writes  # noqa: F401  (the image fixtures)

READ2 = build_fw303.reads(G.build())


def send(b, msg, ms=400):
    b.port.clear()
    b.midi_in(bytes(msg))
    b.run_ms(ms)
    return writes(b.port)


def words_of(load):
    return [int(x) for x in load] if load and isinstance(load[0], int) else load


def test_program_change_1_and_back(image):
    b = boot(image, ms=600)
    n = len(b.dsp.loads)
    ws = send(b, [0xC0, 1], 1500)
    assert len(b.dsp.loads) == n + 1
    want = b''.join(w.to_bytes(3, 'big') for w in H.words(G.build())).ljust(774, b'\0')
    got = b.dsp.loads[-1]
    assert bytes(got)[:774] == want if isinstance(got, (bytes, bytearray)) else list(got) == list(H.words(G.build()))
    assert ws and {s for s, _ in ws} <= READ2                        # nothing the program does not read
    assert ws and {s for s, _ in ws} >= set(build_fw303.vinit(1))    # and everything it does gets a value
    assert send(b, [0xC0, 1]) == [] and len(b.dsp.loads) == n + 1     # already loaded
    send(b, [0xC0, 0], 1500)
    assert len(b.dsp.loads) == n + 2
    for bad in (5, 11, 127):
        assert send(b, [0xC0, bad]) == [] and len(b.dsp.loads) == n + 2, bad     # 5: none stored


def test_in_program_1_panel_and_cc_writes_stay_in_what_it_reads(image):
    b = boot(image, ms=600)
    send(b, [0xC0, 1], 1500)
    for cc in range(70, 102):
        assert {s for s, _ in send(b, [0xB0, cc, 77], 40)} <= READ2, cc
    ws = send(b, [0x90, 45, 110], 60)
    assert ws and {s for s, _ in ws} <= READ2


def test_drum_notes_on_channel_10(image):
    b = boot(image, ms=600)
    assert send(b, [0x99, 36, 100], 60) == []                        # program 0 has no drums: channel 10 is just another channel
    send(b, [0xC0, 1], 1500)
    for note, voice in ((36, 'kick'), (38, 'snare'), (42, 'closed'), (46, 'open')):
        ws = send(b, [0x99, note, 100], 40)
        assert ws == [(s, v & 0xFFFFFFFF) for s, v in build_fw303.hits(voice)], voice
        assert send(b, [0x89, note, 0, 0x99, note, 0], 40) == []


def test_drum_pattern_plays_with_the_bass(image):
    b = boot(image, ms=600)
    send(b, [0xC0, 1], 1500)
    b.midi_in(bytes([0xB0, 103, 2]))
    b.run_ms(20)
    b.port.clear()
    b.midi_in(bytes([0xB0, 104, 127]))
    b.run_ms(16 * 120 - 40)
    ws = writes(b.port)
    kick = sum(1 for s, v in ws if s == build_fw303.hits('kick')[0][0] and v)
    snare = sum(1 for s, v in ws if s == build_fw303.hits('snare')[0][0] and v)
    pattern = build_fw303.DRUMS[2]
    assert kick == sum(x & 1 for x in pattern) and snare == sum(x >> 1 & 1 for x in pattern)
    assert any(s == 0x10 for s, _ in ws)                             # and the bass line too


def test_a_drum_note_sounds_on_the_right_output(image):
    b = boot(image, ms=600)
    send(b, [0xC0, 1], 1500)
    send(b, [0x99, 36, 100], 60)
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    y = np.array(list(sim.Sim(H.words(G.build()), coefs).run(3000)), dtype=float) / 2 ** 23
    assert abs(y[:, 1]).max() > 0.2 and abs(y[:, 0]).max() < 0.02    # kick right, the 303 silent
    f = np.fft.rfftfreq(1 << 14, 1 / RATE)[abs(np.fft.rfft(y[:, 1], 1 << 14)).argmax()]
    assert f == pytest.approx(50, abs=6)


K8_READ = build_fw303.reads(build_fw303.source(2))


def test_program_2_is_the_808(image):
    b = boot(image, ms=600)
    n = len(b.dsp.loads)
    ws = send(b, [0xC0, 2], 1500)
    assert len(b.dsp.loads) == n + 1
    assert {s for s, _ in ws} <= K8_READ and {s for s, _ in ws} >= set(build_fw303.vinit(2))
    import gen_808
    import pans
    import tb808
    for note, voice in zip(build_fw303.DRUM_NOTES, ('kick', 'snare', 'clap', 'closed', 'open', 'cowbell', 'lt', 'mt', 'ht',
                                                   'claves', 'rim')):
        pan = list(zip((gen_808.SLOTS['PTL'], gen_808.SLOTS['PTR']), pans.words(pans.DEFAULT[voice]))) \
            if voice in tb808.TUNED else []
        assert send(b, [0x99, note, 100], 40) == pan + [(s, v & 0xFFFFFFFF) for s, v in tb808.hit(voice)], voice
    for cc in range(0, 128):
        assert {s for s, _ in send(b, [0xB0, cc, 90], 15)} <= K8_READ, cc
    ws = send(b, [0xB0, 104, 127, 0x90, 45, 127], 2500)                              # the sequencer and a held note
    assert ws and {s for s, _ in ws} <= K8_READ


@pytest.mark.parametrize('program', [1, 2, 3, 4])
def test_drum_knobs(image, program):
    b = boot(image, ms=600)
    send(b, [0xC0, program], 1500)
    start = build_fw303.vinit(program)
    mine = [c for c in build_fw303.drum_ccs() if c[0] == build_fw303.KIT_OF[program]]
    assert mine
    top = 0xFFFFFF00                                                  # the tables keep the top 3 bytes
    for _, cc, slot, law, mid in mine:
        for value in (0, 127, 64):
            got = dict(send(b, [0xB9, cc, value], 30))
            want = build_fw303.drum_table(law, mid)[value // 2]
            assert got[slot] == want & 0xFFFFFFFF, (cc, value)
        assert got[slot] == mid & top == start[slot] & top, cc        # 64 is the kit's own setting
    if program == 4:
        return
    note = 46
    at = 0 if program in (1, 3) else -1
    plain = send(b, [0x99, note, 100], 40)
    send(b, [0xB9, 30, 20], 30)
    soft = send(b, [0x99, note, 100], 40)
    assert soft[:len(plain)] == plain and len(soft) == len(plain) + 1
    assert soft[-1][0] == plain[at][0] and soft[-1][1] < plain[at][1]
    assert send(b, [0x99, 36, 100], 40) == send(b, [0x99, 36, 100], 40)                # other voices untouched


def test_tom_knobs_apply_to_the_tom_hit(image):
    b = boot(image, ms=600)
    send(b, [0xC0, 2], 1500)
    plain = send(b, [0x99, 41, 100], 40)
    for cc, v in ((52, 30), (53, 100), (54, 110)):
        send(b, [0xB9, cc, v], 30)
    turned = send(b, [0x99, 41, 100], 40)
    assert turned[:len(plain)] == plain and len(turned) == len(plain) + 3
    k = dict(plain), dict(turned)
    import gen_808
    assert k[1][gen_808.SLOTS['TLV']] < k[0][gen_808.SLOTS['TLV']]
    assert k[1][gen_808.SLOTS['TK']] > k[0][gen_808.SLOTS['TK']]
    assert k[1][gen_808.SLOTS['TAD']] > k[0][gen_808.SLOTS['TAD']]
    send(b, [0xC0, 0, 0xC0, 2], 3000)                                                 # a reload puts the knobs back
    assert send(b, [0x99, 41, 100], 40) == plain


def test_808_kick_sounds(image):
    import tb808
    b = boot(image, ms=600)
    send(b, [0xC0, 2], 1500)
    send(b, [0x99, 36, 100], 60)
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    y = np.array(list(sim.Sim(H.words((H.TABLE.parent / 'tb808.asm').read_text()), coefs).run(3000)), dtype=float) / 2 ** 23
    assert abs(y[:, 0]).max() == pytest.approx(tb808.KICK_PEAK, rel=0.25) and np.array_equal(y[:, 0], y[:, 1])


@pytest.mark.parametrize('program', [0, 1, 2, 3, 4, 6])
def test_reads_is_what_the_program_really_reads(program):
    """build_fw303.reads drives what the 8051 may write; it is checked against the simulator, indirect reads included."""
    src = build_fw303.source(program)
    words = build_fw303.program_words(program)
    seen = set()

    class Watched(list):
        def __getitem__(self, i):
            seen.add(i)
            return super().__getitem__(i)
    s = sim.Sim(words + [0] * (258 - len(words)), {**build_fw303.vinit(program), 0xFF: 0xFB000000})
    s.c = Watched(s.c)
    s.run(400)
    assert seen - {0xFF, 0xFB} <= build_fw303.reads(src), sorted(hex(k) for k in seen - build_fw303.reads(src))   # 0xFF, 0xFB: the host-read tail
    assert build_fw303.reads(src) <= seen | {0xFF}                    # and nothing is listed that is never read


@pytest.mark.parametrize('program', [0, 1, 2, 3, 4, 6])
def test_every_cc_and_note_stays_in_what_the_program_reads(image, program):
    b = boot(image, ms=2500)
    send(b, [0xC0, program], 1500)
    read = build_fw303.reads(build_fw303.source(program))
    for channel in (0, 9):
        for cc in range(128):
            bad = {s for s, _ in send(b, [0xB0 | channel, cc, 100], 12)} - read
            assert not bad, (channel, cc, [hex(x) for x in bad])
            send(b, [0xB0 | channel, cc, 0], 12)
    for note in range(0, 128, 1):
        for channel, velocity in ((0, 127), (9, 127), (9, 60)):
            bad = {s for s, _ in send(b, [0x90 | channel, note, velocity, note, 0], 12)} - read
            assert not bad, (channel, note, [hex(x) for x in bad])
    ws = send(b, [0xB0, 104, 127], 2200) + send(b, [0x90, 57, 127], 1000)     # the sequencer and a transposing key
    assert ws and {s for s, _ in ws} <= read
    voice = {s for s, _ in ws} & {0x10, 0x11, 0x1D, 0x1B, 0x1C}
    assert bool(voice) == (program in (0, 1, 3))                     # no 303 note writes in the drum-only programs
    assert b.iram[0x35] == 0 and b.max_sp <= 0xFB


def records(voice, accent=False):
    return [(s, v & 0xFFFFFFFF) for s, v in M.hit(voice, accent)]


def test_max_606_notes_and_accent(image):
    b = boot(image, ms=600)
    n = len(b.dsp.loads)
    ws = send(b, [0xC0, 4], 1500)
    assert len(b.dsp.loads) == n + 1
    assert b.dsp.loads[-1] == H.words(build_fw303.source(4))
    start = build_fw303.vinit(4)
    assert dict(ws) == {k: v & 0xFFFFFFFF for k, v in start.items()}
    for note, voice in M.NOTES.items():
        for velocity, accent in ((1, False), (111, False), (112, True), (127, True)):
            assert send(b, [0x99, note, velocity], 30) == records(voice, accent), (note, velocity)
    for note in (37, 45, 56, 75, 35, 0, 127):
        assert send(b, [0x99, note, 127], 30) == [], note
    assert send(b, [0x89, 36, 0, 0x99, 36, 0], 40) == []


def test_max_606_pattern_accents_the_beats(image):
    b = boot(image, ms=600)
    send(b, [0xC0, 4], 1500)
    send(b, [0xB0, 103, 0], 30)
    ws = send(b, [0xB0, 104, 127], 16 * 120 - 40)
    ke = M.SLOTS['KE']
    kicks = [v for s, v in ws if s == ke]
    assert kicks == [0x7FFFFFFF] * 4                                  # pattern 0: a kick on each beat, accented
    hats = [v for s, v in ws if s == M.SLOTS['HCE'] and v]
    assert len(set(hats)) == 2 and hats.count(0x7FFFFFFF) == 4        # the hats on the beats louder than between
    assert not {s for s, _ in ws} & {0x10, 0x11}


@pytest.mark.parametrize('program', [1, 2, 4])
@pytest.mark.parametrize('pattern', range(8))
def test_every_step_of_the_patterns(image, program, pattern):
    """One bar, hit by hit. The clap is the max 606's only, and only where it is written: patterns 1 and 3, steps 5 and 13."""
    import tb808
    b = boot(image, eeprom(marker=0xFF), ms=600)
    send(b, [0xC0, program], 200)
    want = []
    for i, mask in enumerate(build_fw303.DRUMS[pattern]):
        assert bool(mask & 16) == (pattern in (1, 3) and i in (4, 12))
        for bit, voice in enumerate(('kick', 'snare', 'closed', 'open', 'clap')):
            if mask >> bit & 1 and (voice != 'clap' or program == 4):
                want += records(voice, i % 4 == 0) if program == 4 else \
                    build_fw303.hits(voice) if program == 1 else tb808.hit(voice)
    ws = send(b, [0xB0, 103, pattern, 0xB0, 105, 127, 0xB0, 104, 127], 16 * 62 - 20)
    slots = {s for s, _ in want}
    assert [w for w in ws if w[0] in slots and w[0] >= 0x50 or program == 2] == [(s, v & 0xFFFFFFFF) for s, v in want]


def sound(b, program, n=3000):
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    w = build_fw303.program_words(program)
    return np.array(list(sim.Sim(w + [0] * (258 - len(w)), coefs).run(n)), dtype=float) / 2 ** 23


def test_max_606_sounds_from_the_firmwares_writes(image):
    b = boot(image, ms=600)
    send(b, [0xC0, 4], 1500)
    assert abs(sound(b, 4)).max() < 0.02                              # silent before a hit
    send(b, [0x99, 36, 127], 60)
    y = sound(b, 4)
    assert abs(y[:, 0]).max() > 0.2 and abs(y[:, 1]).max() > 0.2


def test_square_program_sounds_square_from_the_firmwares_writes(image):
    b = boot(image, ee=eeprom(marker=0xFF), ms=1000)                  # the panel values in place (level, cutoff)
    send(b, [0xC0, 3], 1500)
    send(b, [0xB0, 70, 80, 0x90, 45, 100], 100)
    y = sound(b, 3, 20000)[4000:, 0]
    t = np.arange(len(y)) / RATE
    h = [abs((y * np.exp(-2j * np.pi * k * 110 * t)).sum()) for k in (1, 2, 3)]
    assert abs(y).max() > 0.02 and h[1] < 0.1 * h[0] < h[2]           # odd harmonics only


def test_resonance_reaches_both_303_programs(image):
    b = boot(image, ms=2500)
    for program in (0, 1):
        send(b, [0xC0, program], 1500)
        assert 0x15 in {s for s, _ in send(b, [0xB0, 71, 100], 40)}, program


def test_nothing_is_written_to_the_voice_before_a_program_is_loaded(image):
    b = boot(image, eeprom(marker=0xFF), ms=100)
    ws = send(b, [0x90, 45, 127, 0xB0, 74, 50, 0xB0, 71, 90, 0xB0, 114, 100, 0x80, 45, 0], 100)
    assert ws == []
    b.run_ms(2500)
    assert send(b, [0x90, 45, 127], 40)


@pytest.mark.parametrize('bpm', [40, 48, 30])
def test_a_slow_midi_clock_does_not_read_as_a_fast_one(image, bpm):
    b = boot(image, ms=2500)
    send(b, [0xB0, 114, 71], 40)
    before = b.iram[0x12]
    for _ in range(20):
        b.midi_in(bytes([0xF8]))
        b.run_ms(2500 / bpm)
    assert b.iram[0x12] == before


@pytest.mark.parametrize('ms', [50, 150])
@pytest.mark.parametrize('programs', [(1,), (1, 0), (4, 0)])
def test_a_program_change_before_the_auto_load_keeps_the_panel_defaults(image, ms, programs):
    b = boot(image, ms=ms)
    for p in programs:
        send(b, [0xC0, p], 200)
    b.run_ms(1000)
    assert list(b.iram[0x24:0x34]) == list(build_fw303.UI_DEFAULTS[:16])
