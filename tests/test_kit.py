"""The kit of programs 1 and 3: the 606's settings or the 808's (page bo, CC 119, setups), against kit808small.py."""
import random

import pytest

import build_fw303 as B
import kit808small as S
import mon
from test_board import lost, traffic
from test_fw303 import LABEL, VALUE, ask, boot, built, eeprom, image, shown, traced, writes  # noqa: F401
from test_ux import N, P, PROG, SEQF, goto, index, key, random_values, rom, send, settle, slot, turn, values, with_slots

KIT, KITD = 0x80, 0x08
TOP = 0xFFFFFF00
KNOBS = 0xC8
VOICES = {36: 'kick', 38: 'snare', 42: 'closed', 46: 'open'}


def want(kit8):
    return S.settings() if kit8 else S.settings_606()


def settings_of(b):
    return {k: b.dsp.coef[k] & TOP for k in S.settings()}


def is_kit(b, kit8):
    """The DSP has that kit's settings, every control at 64, and its hits."""
    assert settings_of(b) == {k: want(kit8)[k] & TOP for k in S.settings()}
    for note, voice in VOICES.items():
        for velocity in (1, 127):
            assert send(b, 0x99, note, velocity) == [(s, v & 0xFFFFFFFF) for s, v in (S.hit(voice) if kit8 else B.hits(voice))], voice
    return True


def with_program(image, n):
    b = rom(image)
    send(b, 0xC0, n, ms=100)
    return b


def test_kit_and_the_rest_of_the_image_agree():
    """kit808small.py says what it should be; the build has the few values of its own again."""
    assert (B.SLOT_KK, B.SLOT_HHP) == (S.KK, S.HHP) and S.KK_ENTRY == 32 + B.KIT8_KK // 2
    assert [B.hits808(v) for v in ('closed', 'open')] == [S.hit(v) for v in ('closed', 'open')]
    assert S.HHP_808 == 0x7999999A and S.settings_606()[S.HHP] == 0x3999999A
    assert B.page_programs(B.PAGES[P['bo']]) == 0b01010


@pytest.mark.parametrize('program', [1, 3])
def test_there_and_back(image, program):
    b = with_program(image, program)
    assert is_kit(b, False)
    for v, kit8 in ((64, True), (127, True), (63, False), (0, False), (100, True), (1, False)):
        send(b, 0xB0, 119, v)
        assert is_kit(b, kit8) and bool(b.iram[SEQF] & KIT) == kit8
    ref = with_program(image, program)
    assert {k: b.dsp.coef[k] & TOP for k in S.settings()} == {k: ref.dsp.coef[k] & TOP for k in S.settings()}


@pytest.mark.parametrize('program', [1, 3])
def test_only_the_changed_settings_and_nothing_twice(image, program):
    b = with_program(image, program)
    voice = {k: v for k, v in enumerate(b.dsp.coef) if k < 0x50 or 0x60 <= k < 0x70}
    ws = send(b, 0xB0, 119, 127)
    assert {s for s, _ in ws} == set(S.settings()) and len(ws) == len(S.settings())
    assert {k: b.dsp.coef[k] for k in voice} == voice                       # the 303 side
    assert send(b, 0xB0, 119, 127) == []


@pytest.mark.parametrize('program', [1, 3])
def test_every_control_in_the_808_kit(image, program):
    """The 808 program's laws; 64 is the kit's own setting for each, the kick's tune included."""
    b = with_program(image, program)
    send(b, 0xB0, 119, 127)
    for cc, at, law, mid in S.ccs():
        for value in (0, 40, 127, 64):
            got = dict(send(b, 0xB9, cc, value))[at]
            assert got == B.drum_table(law, mid)[(min(value + 6, 127) if at == S.KK else value) // 2], (cc, value)
        assert got == S.settings()[at] & TOP
    plain = send(b, 0x99, 46, 100)
    send(b, 0xB9, 30, 20)
    soft = send(b, 0x99, 46, 100)
    mid = S.hit('open')[0][1]
    assert soft == plain + [(0x7C, B.drum_table('level', mid)[10])]
    assert send(b, 0xB9, 23, 5) == send(b, 0xB9, 46, 5) == send(b, 0xB9, 77, 5) == []


def test_a_change_puts_the_controls_back(image):
    b = with_program(image, 1)
    send(b, 0xB9, 20, 5, 0xB9, 22, 100, 0xB9, 29, 3, 0xB9, 30, 9)
    send(b, 0xB0, 119, 127)
    assert is_kit(b, True) and b.iram[KNOBS] == 64
    send(b, 0xB9, 21, 5, 0xB9, 28, 100, 0xB9, 30, 9)
    send(b, 0xB0, 119, 0)
    assert is_kit(b, False)


def test_next_to_other_messages(image):
    """CCs right behind the change, in running status, act on the new kit."""
    b = with_program(image, 1)
    send(b, 0xB0, 119, 127, 0xB9, 20, 90, 21, 10, 0x99, 42, 100, ms=60)
    law = {(cc, s): B.drum_table(x, m) for cc, s, x, m in S.ccs()}
    assert b.dsp.coef[0x59] == law[20, 0x59][45] and b.dsp.coef[0x50] == law[21, 0x50][8] and b.dsp.coef[0x7B] == S.hit('closed')[0][1]


def test_remembered_in_the_other_programs(image):
    b = rom(image)
    assert send(b, 0xB0, 119, 127) == [] and b.iram[SEQF] & KIT
    for n in (2, 4):
        send(b, 0xC0, n, ms=100)
        ref = with_program(image, n)
        assert all(b.dsp.coef[k] == ref.dsp.coef[k] for k in B.program_reads(n)) and send(b, 0x99, 42, 100) == send(ref, 0x99, 42, 100)
        assert send(b, 0xB0, 119, 0) == send(b, 0xB0, 119, 127) == [] and send(b, 0xB9, 20, 9) == send(ref, 0xB9, 20, 9)
    send(b, 0xC0, 3, ms=100)                                                # (1 and 3 mean the 606; test_picks.py)
    assert is_kit(b, False)
    send(b, 0xC0, 8, ms=100)
    assert is_kit(b, True)
    assert ask(b, mon.frame(0x08), ms=100) == b'\x48' and is_kit(b, False)  # the whole power-on sound


def test_the_page(image):
    b = with_program(image, 1)
    goto(b, 'bo')
    b.run_ms(900)
    assert shown(b) == VALUE(0) and LABEL(P['bo'])[1:] == (B.char_seg('b'), B.char_seg('o'))
    turn(b, 1)
    assert shown(b) == VALUE(1) and is_kit(b, True)
    turn(b, 3)
    assert shown(b) == VALUE(1)
    send(b, 0xB0, 119, 0)
    assert shown(b) == VALUE(0)                                             # the CC shows at once
    turn(b, 1)
    turn(b, -1)
    assert is_kit(b, False)
    seen = [LABEL(P[k]) for k in ('dP', 'bo')]
    assert seen[0] != seen[1] and len({LABEL(i) for i in range(len(B.PAGES))}) == len(B.PAGES)
    for n, there in ((0, False), (2, False), (3, True), (4, False)):
        assert bool(B.page_programs(B.PAGES[P['bo']]) >> n & 1) == there


def test_the_pattern_goes_on_through_changes(image):
    """The sequencer keeps its place and tempo; every step plays the kit in force, and the envelopes all fall (no voice hangs)."""
    b = with_program(image, 1)
    send(b, 0xB0, 103, 1, 0xB0, 104, 127, ms=1)
    r = random.Random(1)
    kit, steps, last = False, 0, None
    for _ in range(40):
        kit = r.random() < 0.5
        ws = send(b, 0xB0, 119, 127 * kit, ms=r.choice([12, 40, 130]))
        ws = send(b, 0xFE, ms=250)
        closed = {v for s, v in ws if s == 0x7B and v}
        assert closed <= {(S.hit('closed') if kit else B.hits('closed'))[0][1] & 0xFFFFFFFF}, kit
        assert closed
    assert b.iram[SEQF] & 0x71 == 0x11
    send(b, 0xB0, 104, 0)
    assert is_kit(b, kit) and b.max_sp <= 0xFC and all(0 < b.dsp.coef[k] < 0x7FFFFFFF for k in (0x58, 0x5F, 0x70, 0x77, 0x78))


def test_timing_of_a_change(image, built):
    """How long the main loop is away: a third of what the receive ring holds."""
    b = with_program(image, 1)
    log = []
    b.hooks[built[1]['main']] = lambda b: log.append(b.cycles)
    send(b, 0xB0, 119, 127, ms=60)
    worst = max(y - x for x, y in zip(log, log[1:]))
    print(worst)
    assert worst < 6000


def test_a_flood_of_changes_loses_nothing(image):
    b = with_program(image, 3)
    r = random.Random(2)
    send(b, 0xB0, 104, 127, 0xB0, 108, 60, 0xB0, 109, 66)
    for _ in range(40):
        b.midi_in(traffic(r, 40) + bytes([0xB0, 119, r.choice([0, 127])]))
        b.run_ms(60)
    b.run_ms(100)
    assert lost(b) == 0 and b.max_sp <= 0xFC


def test_lfo_on_a_drum_decay(image):
    """It moves the decay by the kit's own table, from 64 after a change."""
    b = with_program(image, 1)
    send(b, 0xB0, 106, 90, 0xB0, 107, 80, 0xB0, 109, 68, 0xB0, 108, 30)     # square, kick decay
    send(b, 0xB9, 22, 90, ms=300)
    laws = {k: [c for c in (S.ccs() if k else [c[1:] for c in B.drum_ccs() if c[0] == 1]) if c[0] == 22][0] for k in (False, True)}
    for kit8 in (True, False, True):
        send(b, 0xB0, 119, 127 * kit8, ms=20)
        got = {v for s, v in send(b, 0xFE, ms=900) if s == 0x58}
        t = B.drum_table(laws[kit8][2], laws[kit8][3])
        assert got == {t[(64 - 30) // 2], t[(64 + 29) // 2]}, kit8


# ---- setups ------------------------------------------------------------------------------------------------------------------------------

def test_setups_keep_it_and_old_ones_mean_606(image):
    r = random.Random(3)
    old = {k: random_values(r, n) for k, n in enumerate((1, 3, 0, 2))}      # as earlier builds wrote them: bit 7 of the pattern byte 0
    assert all(v[index(SEQF)] < 0x80 for v in old.values())
    b = rom(image, with_slots(old))
    assert b.iram[PROG] == 1 and not b.iram[SEQF] & KIT and settings_of(b)[0x7A] == 0x39999900
    send(b, 0xB0, 108, 0, 0xB0, 112, 0)
    send(b, 0xB0, 119, 127)
    v = values(b)
    send(b, 0xB0, 117, 5)
    settle(b)
    v[index(SEQF)] |= KIT
    assert slot(b, 5) == v and N == 38
    for k in (1, 5, 0, 5, 2, 5, 3, 5):
        send(b, 0xB0, 118, k)
        settle(b)
        b.run_ms(60)
        send(b, 0xB0, 108, 0, 0xB0, 112, 0)
        assert bool(b.iram[SEQF] & KIT) == (k == 5), k
        if b.iram[PROG] in (1, 3):
            assert settings_of(b)[0x7A] == (0x79999900 if k == 5 else 0x39999900) and bool(b.iram[SEQF] & KITD) == (k == 5)


def test_same_program_other_kit(image):
    """A setup of the program that runs is loaded without the DSP program: the kit still changes; the same kit leaves the controls."""
    v = random_values(random.Random(4), 1)
    v[index(0xD3)] = v[index(0xDA)] = 0
    w = [*v]
    w[index(SEQF)] = v[index(SEQF)] | KIT
    b = rom(image, with_slots({0: v, 1: v, 2: w}))
    n = len(b.dsp.loads)
    send(b, 0xB9, 20, 5)
    level = b.dsp.coef[0x59]
    send(b, 0xB0, 118, 1)
    settle(b)
    assert b.dsp.coef[0x59] == level
    for k in (2, 1, 2):
        send(b, 0xB0, 118, k)
        settle(b)
        assert is_kit(b, k == 2)
    assert len(b.dsp.loads) == n


def test_from_power_on(image):
    v = random_values(random.Random(5), 3)
    v[index(0xD3)] = v[index(0xDA)] = 0
    v[index(SEQF)] = 0xB0
    b = rom(image, with_slots({0: v}))
    assert b.iram[PROG] == 3 and is_kit(b, True) and b.iram[SEQF] >> 4 == 0xB


def test_after_a_program_from_sysex(image):
    from test_sysex_load import load, words
    b = with_program(image, 1)
    send(b, 0xB0, 119, 127)
    for m in mon.load_program(words())[:40]:
        b.midi_in(m)
        b.run_ms(8)
    b.midi_in(bytes([0xB0, 119, 0, 0xB0, 119, 127, 0xB9, 22, 3, 0x99, 42, 100]))
    b.run_ms(2200)                                                          # broken off: program 1 again
    assert is_kit(b, True)
    b.take_tx()
    load(b, words(7))
    send(b, 0xB0, 119, 0)
    send(b, 0xC0, 1, ms=100)
    assert is_kit(b, False)


def test_a_random_or_built_in_drum_pattern_leaves_the_kit(image):
    b = traced(with_program(image, 1))
    send(b, 0xB0, 119, 127)
    for m in ([0xB0, 103, 5], [0xB0, 116, 9], [0xB0, 104, 127], [0xFA], [0xF8], [0xFC], [0xB0, 104, 0]):
        send(b, *m)
        assert b.iram[SEQF] & 0x88 == 0x88
    key(b, 'VARIATION')
    assert b.iram[SEQF] & 0x88 == 0x88 and is_kit(b, True)
