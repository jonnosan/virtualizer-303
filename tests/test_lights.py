"""The lights, through the display write trace: the key LEDs and the sequencer's step on the level ladders (build_fw303.LED_BITS,
LADDER_ENDS)."""
import re

import pytest

import build_fw303 as B
from test_fw303 import CH, KC, LABEL, PAGE, boot, built, eeprom, image, shown, ticks  # noqa: F401
from test_ux import (
    BEATT, BSEED, DSEED, P, SEQF, SEQSP, STEPMS, goto, key, random_values, rom, send, turn, with_slots)

STEPL = 0x52


def lights(b, ms=9):
    """What is lit now, off the port writes: (the keys' LEDs, the ladder LEDs as 'L1' (bottom) .. 'R8' (top))."""
    b.dlog.clear()
    b.run_ms(ms)
    seg = {st.bit_length() - 1 + 0x44: v for st, v, _, _ in ticks(b.dlog)[-8:]}
    assert len(seg) == 8
    lit = {(bank, bit) for bank in range(0x47, 0x4C) for bit in range(8) if not seg[bank] >> bit & 1}
    keys = {k for k, at in B.LED_BITS.items() if at in lit}
    ladder = {'LR'[s >> 3] + str((s & 7) + 1) for s in range(16) if B.ladder_led(s) in lit}
    assert len(lit) == len(keys) + len(ladder), lit          # nothing else
    return keys, ladder


def test_ladder_table():
    """Bottom to top, left then right: every LED once."""
    assert [B.ladder_led(s) for s in range(16)] == [(0x4B, i) for i in range(8)] + [(0x4A, i) for i in range(8)]


def test_all_dark_when_stopped(image):
    b = rom(image, ms=2000)
    assert lights(b) == (set(), set())
    for page in ('tE', 'Ch', 'En'):
        goto(b, page)
        assert lights(b) == (set(), set())


@pytest.mark.parametrize('n', [0, 2])
def test_the_step_on_the_ladders_and_the_beat(image, n):
    b = rom(image, ms=2000)
    send(b, 0xC0, n, ms=300)
    send(b, 0xFA, ms=60)
    assert lights(b) == (set(), set())                       # armed: nothing until step 1
    order = [f'{side}{i}' for side in 'LR' for i in range(1, 9)]
    for i in range(33 * 6):
        b.midi_in(b'\xf8')
        b.run_ms(11)
        step = i // 6 % 16
        keys, ladder = lights(b)
        assert b.iram[SEQSP] & 15 == step and ladder == {order[step]}, i
        beat = keys == {'IN/OUT'}
        assert beat or keys == set()
        if i % 24 != 3:                                      # ~64 ms: into the 4th clock or not
            assert beat == (i % 24 < 3), i
    b.midi_in(b'\xfc')
    b.run_ms(20)
    assert lights(b) == (set(), set())
    b.midi_in(b'\xfb')                                       # Continue: dark until its next step
    b.run_ms(20)
    assert lights(b) == (set(), set())
    for _ in range(6):
        b.midi_in(b'\xf8')
        b.run_ms(20)
    assert lights(b)[1] == {'L2'}
    send(b, 0xB0, 104, 0)
    assert lights(b) == (set(), set())


def test_one_ladder_led_at_a_time_and_each_change_in_time(image):
    """At the fastest tempo, through the multiplex: every visit of a ladder bank shows one LED or none, never the wrong one
    for long: the LED follows the step within 17 ms (8 ms poll, 8 ms multiplex)."""
    b = rom(image, ms=2000)
    b.iram[STEPMS] = 63
    send(b, 0xB0, 107, 90, 0xB0, 108, 60, 0xB0, 111, 90, 0xB0, 112, 60)      # with the LFOs at work
    b.dlog.clear()
    b.midi_in(bytes([0xB0, 104, 127]))
    steps, was = [], None
    for _ in range(8800):
        b.run_ms(0.25)
        now = b.iram[SEQSP] & 15                             # seen twice: seq_step writes it in two instructions
        if now == was and (not steps or steps[-1][1] != now):
            steps.append((b.cycles, now))
        was = now
    seen = [(c, st, v) for st, v, c, _ in ticks(b.dlog) if st in (0x40, 0x80)]
    assert all(bin(v ^ 0xFF).count('1') <= 1 for _, _, v in seen)
    assert len(steps) > 30
    for (c, s), (c2, _) in zip(steps[1:], steps[2:]):
        bank, bit = B.ladder_led(s)
        mine = [v for t, st, v in seen if c + 17000 < t < c2 and st == 1 << bank - 0x44]
        other = [v for t, st, v in seen if c + 17000 < t < c2 and st == (0x40 if bank == 0x4B else 0x80)]
        assert mine and set(mine) == {0xFF & ~(1 << bit)} and set(other) == {0xFF}, s


def test_the_keys_start_and_stop_it(image):
    b = rom(image, ms=2000)
    key(b, 'IN/OUT', 30)
    keys, ladder = lights(b)
    assert keys == {'IN/OUT'} and ladder == {'L1'}
    key(b, 'IN/OUT', 30)
    assert lights(b) == (set(), set())
    send(b, 0xB0, 104, 127, ms=700)
    assert lights(b)[1] == {'L6'}
    send(b, 0xB0, 104, 127, ms=20)                           # started again: from step 1
    assert lights(b)[1] == {'L1'}


@pytest.mark.parametrize('n', [0, 1, 2, 3, 4, 6])
def test_random_pattern_lights(image, n):
    """Lit while one is selected, in the programs that have that part."""
    b = rom(image, ms=2000)
    send(b, 0xC0, n, ms=300)
    bass, drums = n in (0, 1, 3, 6), n != 0                                 # (6: a drum pattern for its 808)
    send(b, 0xB0, 115, 5)
    assert lights(b)[0] == ({'EFFECT'} if bass else set())
    send(b, 0xB0, 116, 9)
    assert lights(b)[0] == ({'EFFECT'} if bass else set()) | ({'VARIATION'} if drums else set())
    send(b, 0xB0, 102, 0)
    assert lights(b)[0] == ({'VARIATION'} if drums else set())
    send(b, 0xB0, 103, 0)
    assert lights(b)[0] == set()
    for name, seed, has in (('EFFECT', BSEED, bass), ('VARIATION', DSEED, drums)):
        key(b, name, 30)
        assert (b.iram[seed] != 0) == has and lights(b)[0] == ({name} if has else set())
        b.iram[seed] = 0


def test_store_light_is_a_used_slot_on_show(image):
    b = rom(image, with_slots({2: random_values(__import__('random').Random(1), 0)}), ms=2000)
    key(b, 'STORE', 40)
    assert lights(b)[0] == set()
    turn(b, 2)
    assert lights(b)[0] == {'STORE'}
    turn(b, 1)
    assert lights(b)[0] == set()
    key(b, 'STORE', 450)                                     # saved: "SA", then the slot again
    assert lights(b)[0] == set()
    b.run_ms(1900)
    assert shown(b)[1] == CH('P') and lights(b)[0] == {'STORE'}
    key(b, 'EDIT B')
    assert lights(b)[0] == set()


def test_page_lights(image):
    b = rom(image, ms=2000)
    for name, page in (('ENGINE L', 'Pr'), ('EQ LO', 'CU'), ('EQ HI', 'rE')):
        key(b, name, 30)
        assert b.iram[PAGE] == P[page] and shown(b) == LABEL(P[page]) and lights(b)[0] == {name}
        b.run_ms(900)
        assert lights(b)[0] == {name}
        key(b, 'EDIT B', 30)
        assert lights(b)[0] == ({'EQ HI'} if page == 'CU' else set())
        key(b, name, 30)
        send(b, 0xFA, ms=900)
        b.iram[0x67], b.iram[0x1D] = 0, 1                    # nobody there for 10 s, the sequencer started: the steps
        b.run_ms(20)
        assert lights(b)[0] == set() and b.iram[PAGE] == P[page]
        b.wheel(1)
        b.run_ms(20)
        assert lights(b)[0] == {name}
        send(b, 0xFC, ms=20)
        key(b, 'EDIT B', 30)


def test_a_light_pass_is_cheap(image, built):
    """In cycles (= us), interrupts included: under 0.4 ms every 8 ms."""
    from test_fw303 import S
    b = rom(image, ms=2000)
    send(b, 0xC0, 1, ms=300)
    send(b, 0xB0, 115, 5, 0xB0, 116, 9, 0xB0, 104, 127, ms=300)
    key(b, 'EQ HI', 30)
    at, worst = S(built[1], 'led_poll'), 0
    for _ in range(20):
        assert b.run_until(at, 50)
        c, sp = b.cycles, b.sfr[0x81]
        back = b.iram[sp] << 8 | b.iram[sp - 1]
        assert b.run_until(back, 50)
        worst = max(worst, b.cycles - c)
    assert 100 < worst < 400, worst
    assert BEATT and SEQF
