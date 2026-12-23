"""Program Changes and page Pr beyond the DSP programs: 7 and 8 are 1 and 3 with the 808 kit, 9 is 0 in FX mode with the input up,
10 is 0 with the input in place of the oscillators, gated by the notes."""
import random

import numpy as np
import pytest

import build_fw303 as B
import mon
import tms57002sim as sim
from test_fw303 import VALUE, ask, boot, built, eeprom, image, shown, traced, writes  # noqa: F401
from test_kit import is_kit
from test_ux import PROG, SEQF, SEQSP, goto, key, rom, send, settle, slot, turn, values

INLEV = 0x7F
STATE = {0: (0, None, 0), 1: (1, 0, 0), 2: (2, None, 0), 3: (3, 0, 0), 4: (4, None, 0), 6: (6, None, 0), 7: (1, 1, 0), 8: (3, 1, 0), 9: (0, None, 1), 10: (0, None, 0)}


def is_pick(b, n):
    prog, kit, fx = STATE[n]
    assert b.iram[PROG] == prog and b.iram[SEQSP] >> 7 == fx and b.iram[INLEV] == 127 * (n >= 9), n
    if kit is not None:
        assert b.iram[SEQF] >> 7 == kit and is_kit(b, bool(kit))
    if n in (0, 9, 10):
        assert b.dsp.coef[0x4B] == (127 << 24) * (n > 0) and b.dsp.coef[0x4C] == (0 if n else 0x7FFFFFFF), n
        assert b.iram[0xCA] == (0 if n == 10 else 64)
        assert (b.dsp.coef[0x11], b.dsp.coef[0x19]) == (0x7FFFFFFF, 0x7FFFFFFF) if fx else b.dsp.coef[0x11] == 0
    return True


def test_every_change_from_every_one(image):
    b = rom(image)
    r = random.Random(1)
    pairs = [(x, y) for x in STATE for y in STATE]
    r.shuffle(pairs)
    for x, y in pairs:
        send(b, 0xC0, x, ms=90)
        assert is_pick(b, x)
        send(b, 0xC0, y, ms=90)
        assert is_pick(b, y)


def test_the_page_shows_and_sets_them(image):
    b = rom(image, ms=2000)
    goto(b, 'Pr')
    b.run_ms(900)
    order = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10]
    for n in order[1:] + [10] + order[-2::-1] + [0]:
        turn(b, (1 if n > now else -1) if (now := getattr(b, 'at', 0)) != n else (1 if n else -1))
        b.at = n
        assert shown(b) == VALUE(n), n
        assert is_pick(b, n)


def test_the_page_follows_the_other_ways(image):
    b = rom(image, ms=2000)
    goto(b, 'Pr')
    b.run_ms(900)
    for msg, n in (((0xC0, 1), 1), ((0xB0, 119, 127), 7), ((0xB0, 119, 0), 1), ((0xC0, 3), 3), ((0xB0, 119, 64), 8), ((0xC0, 0), 0),
                   ((0xB0, 88, 127), 9), ((0xB0, 88, 0), 0), ((0xC0, 10), 10), ((0xB0, 88, 127), 9), ((0xB0, 88, 0), 0), ((0xC0, 10), 10), ((0xB0, 88, 0), 0), ((0xC0, 2), 2), ((0xB0, 119, 0), 2)):
        send(b, *msg, ms=120)
        assert shown(b) == VALUE(n), msg


@pytest.mark.parametrize('n', [7, 8])
def test_a_setup_keeps_them(image, n):
    b = rom(image)
    send(b, 0xC0, n, ms=100)
    send(b, 0xB0, 117, 4, ms=700)
    settle(b)
    assert slot(b, 4) == values(b)
    send(b, 0xC0, STATE[n][0], ms=100)
    assert is_pick(b, STATE[n][0])
    send(b, 0xB0, 118, 4, ms=300)
    settle(b)
    assert is_pick(b, n)


def test_notes_do_not_disturb_the_effect(image):
    b = rom(image)
    send(b, 0xC0, 9, ms=100)
    send(b, 0x90, 40, 127, 0x80, 40, 0)
    assert b.dsp.coef[0x11] == 0x7FFFFFFF and b.dsp.coef[0x4C] == 0
    send(b, 0xC0, 0, ms=100)
    assert send(b, 0x90, 45, 100)[-1][0] is not None and is_playing(b)


def is_playing(b):
    return b.dsp.coef[0x11] > 0 and b.dsp.coef[0x4B] == 0


def test_a_setup_ends_the_gate(image):
    b = rom(image)
    send(b, 0xB0, 117, 5, ms=700)
    settle(b)
    send(b, 0xC0, 10, ms=100)
    assert is_pick(b, 10)
    send(b, 0xB0, 118, 5, ms=300)
    settle(b)
    assert is_pick(b, 0)


def test_a_program_by_sysex_is_not_gated(image):
    b = rom(image)
    send(b, 0xC0, 10, ms=100)
    b.iram[0x53] = 0
    assert ask(b, mon.frame(0x08), ms=200) == b'\x48' and is_pick(b, 0)


def test_notes_gate_the_input_and_no_oscillator_is_heard(image):
    """Through both chips' models: the input is heard while a note is on, silence between, and nothing without an input."""
    b = rom(image)
    send(b, 0xC0, 10, 0xB0, 70, 127, 0xB0, 72, 0, ms=100)

    def play(level, n=3000):
        s = sim.Sim(b.dsp.loads[-1], {k: v for k, v in enumerate(b.dsp.coef) if k != 0xFF})
        out = [y for i in range(n) for y in s.run(1, inl=int(level * np.sin(2 * np.pi * 500 * i / 46875) * (2 ** 23 - 1)))]
        return abs(np.array(out[n // 2:], dtype=float)).max(axis=0) / 2 ** 23
    assert play(0.3).max() < 1e-3
    send(b, 0x90, 33, 100)
    left, right = play(0.3)
    assert left > 0.05 and right < 1e-3
    assert play(0).max() < 1e-3
    send(b, 0x80, 33, 0)
    assert play(0.3).max() < 1e-3
    send(b, 0xB0, 104, 127, ms=1)                                           # and the sequencer's
    ws = send(b, 0xFE, ms=2100)
    gates = [v for s, v in ws if s == 0x11]
    assert sum(1 for v in gates if v) > 5 and gates.count(0) > 3 and not any(s == 0x4C for s, _ in ws)


@pytest.mark.parametrize('n', [7, 8, 9, 10])
def test_the_same_again_changes_nothing(image, n):
    """Also when the wheel is turned on at the end of the page."""
    b = rom(image, ms=2000)
    send(b, 0xC0, n, ms=100)
    send(b, 0x90, 45, 100)
    gate, loads = b.dsp.coef[0x11], len(b.dsp.loads)
    assert gate and send(b, 0xC0, n, ms=100) == []
    if n == 10:
        goto(b, 'Pr')
        b.run_ms(900)
        b.port.clear()
        turn(b, 3)
        assert writes(b.port) == []
    assert len(b.dsp.loads) == loads and b.dsp.coef[0x11] == gate


@pytest.mark.parametrize('n', [1, 2, 3, 4, 6])
def test_a_drum_knob_is_not_taken_for_the_gate(image, n):
    b = rom(image)
    send(b, 0xC0, n, ms=100)
    b.iram[0xCA] = 0                                                        # (CC 53's)
    send(b, 0x90, 33, 100)
    assert send(b, 0xB0, 88, 0) == [] and b.iram[0xCA] == 0
    send(b, 0xC0, 0, ms=100)
    assert is_pick(b, 0)
