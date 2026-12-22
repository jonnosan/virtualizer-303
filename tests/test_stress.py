"""Random MIDI, program switches, keys and the wheel while the sequencer runs: no lock-up, no stack overrun, no write to a
slot the loaded program does not read, no note left sounding after Stop."""
import random

import pytest

import build_fw303
import gen_lite606 as G
from test_fw303 import PAGE, PAGES, boot, built, image, writes  # noqa: F401

READ2 = build_fw303.reads(G.build())


def message(r):
    k = r.random()
    if k < 0.3:
        return [r.choice([0x90, 0x99, 0x80, 0x89, 0x93]), r.randrange(128), r.choice([0, 1, 64, 100, 127])]
    if k < 0.55:
        return [0xB0, r.choice(list(range(70, 119)) + list(range(106, 114)) * 2 + [123, 1, 7]), r.randrange(128)]
    if k < 0.65:
        return [r.choice([0xF8, 0xFA, 0xFB, 0xFC, 0xFE])]
    if k < 0.72:
        return [0xC0, r.choice([0, 1, 2, 3, 4, 0, 7])]
    if k < 0.8:
        return [0xF0, 0x00, 0x20, 0x32, 0x00, 0x07, 0x48, 0x00, 0xF7]                    # the monitor's ping
    if k < 0.9:
        return [r.randrange(256) for _ in range(r.randrange(1, 6))]                        # junk
    return [r.randrange(0xF8, 0x100)] * r.randrange(1, 4)


@pytest.mark.parametrize('seed', [1, 2, 3])
def test_random_traffic(image, seed):
    r = random.Random(seed)
    b = boot(image, ms=2500)                                          # past the auto load
    b.midi_in(bytes([0xB0, 104, 127]))
    for i in range(250):
        msg = message(r)
        b.midi_in(bytes(msg))
        if r.random() < 0.03:
            b.press(r.choice(list(build_fw303.KEYCODES.values())), ms=30, after_ms=30)
        if r.random() < 0.05:
            b.wheel(r.choice([-3, -1, 1, 3]))
        b.run_ms(r.choice([1, 2, 5, 20, 60]))
        b.take_tx()
    assert b.max_sp < 0xFF, hex(b.max_sp)
    # still alive: answers a ping, takes a note, stops
    b.run_ms(1500)
    b.midi_in(bytes([0xFC, 0xB0, 104, 0, 0xB0, 123, 0, 0xC0, 0]))
    b.run_ms(1500)
    b.take_tx()
    b.midi_in(bytes([0xF0, 0x00, 0x20, 0x32, 0x00, 0x07, 0x48, 0x00, 0xF7]))
    b.run_ms(100)
    assert b.take_tx()[:1] == b'\xf0'
    b.port.clear()
    b.midi_in(bytes([0x90, 48, 100]))
    b.run_ms(50)
    assert any(s == 0x10 for s, _ in writes(b.port))
    b.midi_in(bytes([0x80, 48, 0]))
    b.run_ms(50)
    assert [v for s, v in writes(b.port) if s == 0x11][-1] == 0


def test_program_1_never_writes_outside_what_it_reads_under_traffic(image):
    r = random.Random(9)
    b = boot(image, ms=2500)
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(1500)
    b.midi_in(bytes([0xB0, 104, 127]))
    b.port.clear()
    for _ in range(200):
        msg = message(r)
        if msg[0] == 0xC0 or msg[0] == 0xF0 or msg[0] >= 0xF0 and msg[0] < 0xF8 or any(x == 0xC0 for x in msg):
            continue
        b.midi_in(bytes(msg))
        if r.random() < 0.05:
            b.wheel(r.choice([-2, 2]))
        if r.random() < 0.03:
            b.press(r.choice(list(build_fw303.KEYCODES.values())), ms=30, after_ms=30)
        b.run_ms(r.choice([2, 10, 40]))
    bad = sorted({s for s, _ in writes(b.port)} - READ2)
    assert not bad, [hex(x) for x in bad]


@pytest.mark.parametrize('program,seed', [(1, 4), (2, 5), (2, 6), (3, 10), (4, 11), (4, 12)])
def test_no_stray_write_in_the_drum_programs(image, program, seed):
    r = random.Random(seed)
    read = build_fw303.reads(build_fw303.source(program))
    b = boot(image, ms=2500)
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(1500)
    b.iram[PAGE] = [p.label for p in PAGES].index('dP')               # (the wheel on the Pr page would change the program)
    b.midi_in(bytes([0xB0, 104, 127]))
    b.port.clear()
    for _ in range(200):
        msg = message(r)
        if any(x >= 0xC0 and x < 0xF8 and x & 0xF0 in (0xC0, 0xF0) for x in msg):
            continue
        if r.random() < 0.3:
            msg = [r.choice([0x99, 0xB9]), r.randrange(20, 80), r.randrange(128)]
        b.midi_in(bytes(msg))
        if r.random() < 0.05:
            b.wheel(r.choice([-2, 2]))
        b.run_ms(r.choice([2, 10, 40]))
    bad = sorted({s for s, _ in writes(b.port)} - read)
    assert not bad, [hex(x) for x in bad]


@pytest.mark.parametrize('program,seed', [(0, 7), (1, 8), (2, 9), (3, 13), (4, 14)])
def test_stack_with_both_lfos_busy(image, program, seed):
    """The deepest paths: both LFOs moving targets (drum decays in the drum programs) under notes, clock and panel use."""
    r = random.Random(seed)
    b = boot(image, ms=2500)
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(1500)
    t1, t2 = (0, 3) if program == 0 else (66, 124)
    b.midi_in(bytes([0xB0, 108, 60, 0xB0, 109, t1, 0xB0, 112, 60, 0xB0, 113, t2, 0xB0, 104, 127]))
    for _ in range(250):
        b.midi_in(bytes(message(r) if r.random() < 0.3 else [0x99, 36, 100, 0xB9, 22, 9, 0x90, 40, 100, 0xF8, 0xF8]))
        if r.random() < 0.1:
            b.wheel(2)
        if r.random() < 0.08:
            b.press(r.choice(list(build_fw303.KEYCODES.values())), ms=30, after_ms=20)
        b.run_ms(r.choice([1, 3, 9]))
        b.take_tx()
    assert b.max_sp <= 0xFB, hex(b.max_sp)
