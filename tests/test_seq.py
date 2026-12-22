"""The clock and the bass sequencer on the board emulator."""
import pytest

import build_fw303
from test_fw303 import boot, built, image, writes  # noqa: F401  (the image fixtures)


def notes(ws):
    """The sequence of gate events: ('on', increment) / ('off',) from a write list (slot 0x10 = increment, 0x11 = gate)."""
    out, inc = [], None
    for slot, word in ws:
        if slot == 0x10:
            inc = word
        elif slot == 0x11:
            out.append(('on', inc) if word else ('off',))
    return out


def inc_of(b, note):
    b.port.clear()
    b.midi_in(bytes([0x90, note, 90]))
    b.run_ms(20)
    w = dict(writes(b.port))[0x10]
    b.midi_in(bytes([0x80, note, 0]))
    b.run_ms(20)
    return w


def play(b, msg, ms):
    b.port.clear()
    b.midi_in(bytes(msg))
    b.run_ms(ms)
    return notes(writes(b.port))


def expected(b, pattern, steps):
    """The gate events of the first `steps` steps of a pattern."""
    inc = {n: inc_of(b, n) for n in {n for n, _ in build_fw303.parse_pattern(build_fw303.PATTERNS[pattern]) if n}}
    out, gate = [], False
    for note, flags in build_fw303.parse_pattern(build_fw303.PATTERNS[pattern])[:steps]:
        if note:
            out.append(('on', inc[note]))
            gate = True
            if not flags & 2:
                out.append(('off',))
                gate = False
        elif gate:
            out.append(('off',))
            gate = False
    return out


def test_the_patterns_parse():
    assert len(build_fw303.PATTERNS) == 8
    for p in build_fw303.PATTERNS:
        build_fw303.parse_pattern(p)


def test_internal_clock_plays_the_pattern(image):
    b = boot(image)
    want = expected(b, 0, 8)
    got = play(b, [0xB0, 104, 127], 8 * 120 - 20)
    assert got[:len(want)] == want
    n = len([e for e in play(b, [], 120 * 8) if e[0] == 'on'])
    assert 4 <= n <= 8                                                # it goes on
    assert play(b, [0xB0, 104, 0], 100)[-1:] in ([('off',)], [])
    assert play(b, [], 600) == []                                     # and stops


def test_tempo_cc_and_pattern_cc(image):
    b = boot(image)
    want = expected(b, 5, 16)
    b.midi_in(bytes([0xB0, 102, 5, 0xB0, 105, 127]))                  # pattern 5, 240 BPM: 62 ms a step
    got = play(b, [0xB0, 104, 127], 16 * 62 - 30)
    assert got[:len(want) - 2] == want[:-2]


def test_midi_clock_drives_the_steps(image):
    b = boot(image)
    want = expected(b, 0, 4)
    b.port.clear()
    b.midi_in(bytes([0xFA]))                                          # a master may send no clock while stopped
    b.run_ms(150)
    assert notes(writes(b.port)) == []                                # it waits for the first clock
    for _ in range(4 * 6):
        b.midi_in(bytes([0xF8]))
        b.run_ms(20)
    assert notes(writes(b.port))[:len(want)] == want
    b.port.clear()
    b.midi_in(bytes([0xFC]))
    for _ in range(12):
        b.midi_in(bytes([0xF8]))
        b.run_ms(20)
    assert [e for e in notes(writes(b.port)) if e[0] == 'on'] == []


def test_midi_parsing_survives_a_step_in_mid_message(image):
    b = boot(image)
    b.midi_in(bytes([0xB0, 104, 127]))
    b.run_ms(50)
    b.port.clear()
    b.midi_in(bytes([0xB0, 74]))                                      # the value comes after several steps
    b.run_ms(500)
    b.midi_in(bytes([33]))
    b.run_ms(20)
    assert (0x24, 33 << 24) in writes(b.port)


def test_stop_leaves_a_hand_played_note_sounding(image):
    b = boot(image)
    b.midi_in(bytes([0x90, 60, 100]))
    b.run_ms(20)
    b.port.clear()
    b.midi_in(bytes([0xFA, 0xFC, 0xB0, 104, 0]))
    b.run_ms(100)
    assert [e for e in notes(writes(b.port)) if e == ('off',)] == []
