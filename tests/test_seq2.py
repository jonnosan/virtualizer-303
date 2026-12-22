"""Tempo-tied delay (CC 114), random patterns (CC 115, 116), saved setups (117, 118), transpose by a held key, and the panel
keys for start / stop and the random patterns."""
import pytest

import build_fw303
from test_fw303 import KC, boot, built, image, writes  # noqa: F401

DT, INC, GATE = 0x48, 0x10, 0x11


def cc(b, num, value, ms=30, channel=0):
    b.midi_in(bytes([0xB0 | channel, num, value]))
    b.run_ms(ms)


def division(n):
    return int((n + 0.5) * 256 / 18)


def dt_writes(b):
    return [v for s, v in writes(b.port) if s == DT]


@pytest.fixture
def b(image):
    return boot(image, ms=800)


@pytest.mark.parametrize('n,sixths', list(enumerate((3, 6, 8, 9, 12, 16, 18, 24), 1)))
def test_delay_divisions_at_125(b, n, sixths):
    b.port.clear()
    cc(b, 114, division(n))
    assert dt_writes(b) == [120 * sixths * 125 // 16]          # STEPMS 120 ms; 46.875 samples a ms


def test_delay_follows_tempo_and_frees_again(b):
    cc(b, 74, 40)
    free = dt_writes(b)[-1]
    b.port.clear()
    cc(b, 114, division(5))
    cc(b, 105, 0)                                               # 60 BPM: 250 ms a 16th
    assert dt_writes(b) == [11250, 250 * 12 * 125 // 16]
    b.port.clear()
    cc(b, 74, 90)                                               # synced: CC 74 and the LFO leave it alone
    cc(b, 106, 0)
    cc(b, 109, 46)
    cc(b, 108, 50, 300)
    assert dt_writes(b) == []
    cc(b, 108, 0)
    cc(b, 74, 40)
    b.port.clear()
    cc(b, 114, 0)
    assert dt_writes(b) == [free]
    b.port.clear()
    b.run_ms(300)
    assert writes(b.port) == []


def test_delay_follows_midi_clock(b):
    cc(b, 114, division(5))
    b.port.clear()
    for i in range(40):
        b.midi_in(bytes([0xF8]))
        b.run_ms(15)                                            # 6 clocks = 90 ms a 16th
    got = dt_writes(b)
    assert len(got) == 1 and got[0] == pytest.approx(90 * 12 * 125 // 16, abs=100)


def bar(b, ms=1900):
    """The notes of one bar from a fresh start: the INC values written, repeats dropped, and the gates."""
    cc(b, 104, 0)
    b.run_ms(100)
    b.port.clear()
    b.midi_in(bytes([0xB0, 104, 127]))
    b.run_ms(ms)
    return note_ons(writes(b.port))


def note_ons(ws):
    """The increments of the notes started: an INC write with an open gate after it and a higher gate than before."""
    inc, gate, out = 0, 0, []
    for s, v in ws:
        if s == INC:
            inc = v
        elif s == GATE:
            if v:
                out.append(inc)
            gate = v
    return out


def test_random_bass_is_a_numbered_pattern(b):
    built_in = bar(b)
    cc(b, 115, 7)
    seven = bar(b)
    cc(b, 115, 99)
    other = bar(b)
    cc(b, 115, 7)
    assert bar(b) == seven and len({tuple(built_in), tuple(seven), tuple(other)}) == 3
    assert seven[0] == other[0]                                 # every one starts on the root
    cc(b, 102, 0)                                               # picking a built-in one again
    assert bar(b) == built_in


def test_random_drums_keep_the_first_kick(b):
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(1500)
    kick = build_fw303.hits('kick')[0][0]

    def drums():
        cc(b, 104, 0)
        b.run_ms(100)
        b.port.clear()
        b.midi_in(bytes([0xB0, 104, 127]))
        b.run_ms(30)
        first = [s for s, _ in writes(b.port)]
        b.run_ms(1870)
        return first, [(s, v) for s, v in writes(b.port) if s >= 0x40 and v]
    seen = set()
    for seed in (1, 50, 127):
        cc(b, 116, seed)
        first, hits = drums()
        assert kick in first and len(hits) > 8
        assert drums()[1] == hits
        seen.add(tuple(hits))
    assert len(seen) == 3


def test_save_and_recall(b):
    cc(b, 102, 3)
    cc(b, 103, 5)
    cc(b, 115, 77)
    mine = bar(b)
    cc(b, 117, 2, 400)
    slot = bytes(b.ee.mem[96:96 + len(build_fw303.SOUND) + 2])
    assert slot == build_fw303.slot_bytes(list(slot[1:-1])) and list(slot[-15:-13]) == [77, 0]
    cc(b, 115, 3)
    cc(b, 102, 0)
    cc(b, 118, 2, 80)
    assert bar(b) == mine
    cc(b, 118, 6, 80)                                           # an empty slot changes nothing
    assert bar(b) == mine
    for blank in (0x66, 0x00):                                  # a never-written byte on a real unit, and zeroed
        b.ee.mem[6 * 48:7 * 48] = bytes([blank] * 48)
        cc(b, 118, 6, 80)
        assert bar(b) == mine, blank


def test_a_held_key_transposes(b):
    plain = bar(b)
    cc(b, 104, 0)
    b.run_ms(100)
    b.port.clear()
    b.midi_in(bytes([0xB0, 104, 127]))
    b.run_ms(20)
    b.midi_in(bytes([0x90, 45, 100]))                           # an octave over the pattern's A1
    b.run_ms(1880)
    up = note_ons(writes(b.port))
    assert up[1:] == [pytest.approx(2 * v, abs=2) for v in plain[1:]]
    b.midi_in(bytes([0x80, 45, 0]))
    b.run_ms(30)
    assert bar(b) == plain
    cc(b, 104, 0)
    b.port.clear()
    b.midi_in(bytes([0x90, 45, 100]))                           # stopped: the key plays
    b.run_ms(40)
    assert any(s == GATE and v for s, v in writes(b.port))


def test_panel_keys(b):
    b.press(KC['IN/OUT'])
    b.port.clear()
    b.run_ms(600)
    assert any(s == GATE and v for s, v in writes(b.port))
    b.press(KC['IN/OUT'])
    b.run_ms(100)
    b.port.clear()
    b.run_ms(600)
    assert writes(b.port) == []
    built_in = bar(b)
    b.press(KC['EFFECT'])
    one = bar(b)
    b.press(KC['EFFECT'])
    assert len({tuple(built_in), tuple(one), tuple(bar(b))}) == 3
    before = b.iram[0xC5]
    b.press(KC['VARIATION'])                                     # program 0 has no drums: nothing
    assert b.iram[0xC5] == before
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(1000)
    b.press(KC['VARIATION'])
    assert b.iram[0xC5] not in (0, before) and b.iram[0xC5] < 128
