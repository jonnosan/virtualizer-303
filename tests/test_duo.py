"""Program 6: the 808 kit on OUT L (the 303's channel, the bass pattern's number) and the 606 kit on OUT R (the drum channel)."""
import random

import numpy as np
import pytest

import build_fw303 as B
import gen_duo606 as D
import gen_lite606 as G
import kit808small as S
import mon
import tms57002asm as H
import tms57002sim as sim
from test_board import lost, traffic
from test_fw303 import LABEL, VALUE, ask, boot, built, eeprom, image, shown, traced, visible, writes  # noqa: F401
from test_ux import N, P, PAGE, PAGES, PROG, SEQF, SEQSP, goto, index, key, random_values, rom, send, settle, slot, turn, values, with_slots

UP, TOP, HIT = 0x40, 0xFFFFFF00, 0xFFFFFFFF
OWN = {k: v for k, v in S.settings().items() if k >= 0x50}
OLD = {k: v for k, v in S.settings_606().items() if k >= 0x50 and k != 0x7E}
VOICES = {36: 'kick', 38: 'snare', 42: 'closed', 46: 'open'}
LEFT = {n: [(s + UP, v & HIT) for s, v in S.hit(x)] for n, x in VOICES.items()}
RIGHT = {n: [(s, v & HIT) for s, v in B.hits(x)] for n, x in VOICES.items()}


def duo(image, **k):
    b = rom(image, **k)
    send(b, 0xC0, 6, ms=150)
    assert b.iram[PROG] == 6
    return b


def right_settings(b):
    return {k: b.dsp.coef[k] & TOP for k in OLD}


def left_settings(b):
    return {k: b.dsp.coef[k + UP] & TOP for k in OLD}


def as_new(b):
    want = {**OLD, **OWN}
    return left_settings(b) == {k: want[k] & TOP for k in OLD} and right_settings(b) == {k: OLD[k] & TOP for k in OLD}


def test_the_program_and_its_start(image):
    b = duo(image)
    assert b.dsp.loads[-1] == H.words(D.build())
    assert as_new(b) and b.dsp.coef[0x16] == 0 and b.dsp.coef[0x45] == 0x7FFFFFFF
    for up in (0, UP):
        assert not any(b.dsp.coef[k + up] for k in (0x5B, 0x5C, 0x5D, 0x73, 0x74, 0x75, 0x76, 0x7B, 0x7C))
    assert 0 < b.dsp.coef[0x7E] != b.dsp.coef[0xBE] > 0
    b2 = rom(image, ee=eeprom(marker=0xFF))
    for n in (3, 6, 2, 6, 4, 6, 0, 6):
        send(b2, 0xC0, n, ms=150)
    assert as_new(b2) and len(b2.dsp.loads) == 2 + 8


def test_each_channel_its_kit(image):
    b = duo(image)
    for note in range(128):
        for v in (1, 127):
            assert send(b, 0x90, note, v, ms=8) == LEFT.get(note, []), note
            assert send(b, 0x99, note, v, ms=8) == RIGHT.get(note, []), note
        assert send(b, 0x80, note, 0, 0x90, note, 0, 0x89, note, 0, ms=8) == []
    assert not b.iram[SEQF] & 8


def test_controls(image):
    b = duo(image)
    theirs = [c[1:] for c in B.drum_ccs() if c[0] == 1]
    for cc in range(0, 70):
        for value in (0, 77, 127, 64):
            l, r = send(b, 0xB0, cc, value, ms=8), send(b, 0xB9, cc, value, ms=8)
            assert r == [(at, B.drum_table(law, mid)[value // 2]) for c, at, law, mid in theirs if c == cc], cc
            assert l == [(at + UP, B.drum_table(law, mid)[(min(value + 6, 127) if at == S.KK else value) // 2])
                         for c, at, law, mid in S.ccs() if c == cc], cc
    assert as_new(b)


def test_the_open_hats_have_a_level_each(image):
    b = duo(image)
    ref = {'l': send(b, 0x90, 46, 100), 'r': send(b, 0x99, 46, 100)}
    send(b, 0xB0, 30, 10)
    assert send(b, 0x99, 46, 100) == ref['r']
    assert send(b, 0x90, 46, 100) == ref['l'] + [(0x7C + UP, B.drum_table('level', S.hit('open')[0][1])[5])]
    send(b, 0xB0, 30, 64, 0xB9, 30, 100, 0xB9, 52, 0, 0xB0, 53, 0)
    assert send(b, 0x90, 46, 100) == ref['l']
    assert send(b, 0x99, 46, 100) == ref['r'] + [(0x7C, B.drum_table('level', B.hits('open')[0][1])[50])]


def test_the_other_ccs_do_what_they_do(image):
    b = duo(image)
    assert send(b, *[x for cc in range(70, 102) for x in (0xB0, cc, 99)], ms=200) == []
    send(b, 0xB0, 102, 3, 0xB0, 103, 5, 0xB0, 105, 90)
    assert b.iram[SEQSP] & 0x70 == 0x30 and b.iram[SEQF] & 0x70 == 0x50 and b.iram[0x12] == B.step_ms(90)
    assert send(b, 0xB0, 119, 127) == [] == send(b, 0xB0, 119, 0) and as_new(b)
    assert send(b, 0xB9, 70, 0) == send(b, 0xB9, 77, 5) == []


def test_receive_switches_and_channels(image):
    ee = eeprom(settings=bytes((3, 0, 1, 0)), marker=0xFF, at={0x3F9: b'\x05'})
    b = rom(image, ee=ee)
    send(b, 0xC2, 6, ms=150)
    assert b.iram[PROG] == 6
    assert send(b, 0x92, 36, 100) == LEFT[36] and send(b, 0x94, 36, 100) == RIGHT[36]
    assert send(b, 0x90, 36, 100) == send(b, 0x99, 36, 100) == [] == send(b, 0xB2, 20, 5) == send(b, 0xB4, 20, 5)
    ee = eeprom(settings=bytes((4, 0, 1, 1)), marker=0xFF, at={0x3F9: b'\x04'})             # one channel for both: the 606
    b = rom(image, ee=ee)
    send(b, 0xC3, 6, ms=150)
    assert send(b, 0x93, 36, 100) == RIGHT[36]


def steps(b, n=16, ms=130):
    """The hits of n steps by MIDI clock: [(left mask, right mask)]."""
    out = []
    marks = [({0x5B}, 1), ({0x73}, 2), ({0x7B}, 4), ({0x7C}, 8)]
    send(b, 0xFA)
    for _ in range(n):
        ws = []
        for _ in range(6):
            ws += send(b, 0xF8, ms=15)
        got = []
        for up in (UP, 0):
            hit = {s - up for s, v in ws if v}
            got.append(sum(bit for slots, bit in marks if slots & hit))
        out.append(tuple(got))
    send(b, 0xFC)
    return out


def test_two_patterns(image):
    b = duo(image)
    for l, r in ((0, 0), (3, 5), (7, 2)):
        send(b, 0xB0, 102, l, 0xB0, 103, r)
        assert steps(b) == [(B.DRUMS[l][i] & 15, B.DRUMS[r][i] & 15) for i in range(16)]
    send(b, 0xB0, 115, 44, 0xB0, 116, 9)
    both = steps(b)
    send(b, 0xB0, 115, 9, 0xB0, 116, 44)
    assert steps(b) == [(y, x) for x, y in both] and len(set(both)) > 3
    send(b, 0xB0, 115, 0, 0xB0, 102, 0, 0xB0, 103, 0)
    assert not b.iram[SEQF] & 8 and as_new(b) is True


def test_random_patterns_by_key(image):
    b = duo(image)
    key(b, 'EFFECT')
    assert b.iram[0xC4] and not b.iram[0xC5]
    key(b, 'VARIATION')
    assert b.iram[0xC5]


def test_pages(image):
    assert {PAGES[i].label for i in visible(6)} == {'Pr', 'bP', 'dP', 'tE', 'rc', 'Ch', 'dC'}
    b = duo(image)
    seen = set()
    for _ in range(9):
        key(b, 'EDIT B')
        seen.add(PAGES[b.iram[PAGE]].label)
    assert seen == {'Pr', 'bP', 'dP', 'tE', 'rc', 'Ch', 'dC'}
    goto(b, 'Pr')
    b.run_ms(900)
    assert shown(b) == VALUE(6)
    turn(b, 1)
    assert b.iram[PROG] == 1 and shown(b) == VALUE(7)
    turn(b, -1)
    assert b.iram[PROG] == 6 and shown(b) == VALUE(6)
    turn(b, -1)                                                             # none stored: 5 is passed over
    assert b.iram[PROG] == 4 and shown(b) == VALUE(4)
    turn(b, 1)
    assert b.iram[PROG] == 6 and as_new(b)
    for name in ('EQ LO', 'EQ HI', 'ENGINE R'):
        key(b, name)
        assert b.iram[PROG] == 6


def test_the_digits_show_left_and_right(image):
    """While it plays and nobody touches it: the left digit's middle bar an 808 hit, the right one's a 606 hit."""
    b = duo(image)
    send(b, 0xB0, 102, 3, 0xB0, 103, 7)
    flags = {}
    send(b, 0xFA)
    for i in range(16):
        send(b, *[0xF8] * 1, ms=10)
        flags[i] = (b.iram[0x23] >> 3 & 1, b.iram[0x23] >> 4 & 1)
        send(b, *[0xF8] * 5, ms=60)
    want = {i: (int(B.DRUMS[3][i] & 15 != 0), int(B.DRUMS[7][i] & 15 != 0)) for i in range(16)}
    assert flags == want


def test_setups(image):
    r = random.Random(4)
    v = random_values(r, 6)
    for i, (at, _) in enumerate(B.SOUND):
        if at in (0xD3, 0xDA):                                              # (no LFO on a drum decay)
            v[i] = 0
    b = rom(image, ee=with_slots({0: v}))
    assert b.iram[PROG] == 6 and as_new(b) and values(b)[1:] == v[1:]
    send(b, 0xB0, 20, 5)
    send(b, 0xB0, 117, 2, ms=600)
    settle(b)
    assert slot(b, 2) == values(b)
    before = left_settings(b)
    send(b, 0xB0, 118, 2, ms=300)
    settle(b)
    assert left_settings(b) == before                                       # the program that runs: a setup leaves its drum controls
    send(b, 0xC0, 1, ms=200)
    send(b, 0xB0, 118, 2, ms=600)
    settle(b)
    assert b.iram[PROG] == 6 and as_new(b)


def test_lfo_moves_the_606(image):
    b = duo(image)
    send(b, 0xB0, 106, 90, 0xB0, 107, 80, 0xB0, 109, 68, 0xB0, 108, 30)
    got = {s for s, v in send(b, 0xFE, ms=900)}
    assert got <= {0x58} and got


def test_another_programs_kit_choice_leaves_it_alone(image):
    b = duo(image)
    send(b, 0xB0, 106, 90, 0xB0, 107, 80, 0xB0, 109, 68, 0xB9, 22, 100)
    base = bytes(b.iram[0xD1:0xDF])
    assert base[6] == 100
    send(b, 0xB0, 119, 127)
    assert b.iram[0xD7] == 100


def test_a_flood_loses_nothing(image, built):
    b = duo(image)
    r = random.Random(2)
    send(b, 0xB0, 104, 127, 0xB0, 105, 127)
    log = []
    b.hooks[built[1]['main']] = lambda b: log.append(b.cycles)
    for _ in range(60):
        b.midi_in(traffic(r, 30) + bytes([0x90, r.choice(list(VOICES)), 100, 0x99, r.choice(list(VOICES)), 100, 0xB0, r.randrange(20, 60), r.randrange(128)]))
        b.run_ms(60)
    b.run_ms(100)
    assert lost(b) == 0 and b.max_sp <= 0xFC and not b.iram[SEQF] & 8
    print('longest pass', max(y - x for x, y in zip(log, log[1:])), 'sp', hex(b.max_sp))


def test_time_of_a_load(image, built):
    b = rom(image)
    log = []
    b.hooks[built[1]['main']] = lambda b: log.append(b.cycles)
    send(b, 0xC0, 6, ms=200)
    worst = max(y - x for x, y in zip(log, log[1:]))
    print(worst)
    assert worst < 24000


def depth(b, sym):
    """The deepest the main loop's stack gets from here on, in bytes, at the ends of its paths (no interrupt calls these)."""
    seen = [0]
    for name in ('dsp_wwai', 'i2c_dly', 'bitmask', 'duo_left', 'dsp_word', 'hash'):
        b.hooks[next(v for k, v in sym.items() if k.startswith(name))] = lambda b: seen.__setitem__(0, max(seen[0], b.sfr[0x81] - 0xDE))
    return seen


@pytest.mark.parametrize('n', [0, 1, 3, 4, 6, 7, 8, 9, 10])
def test_the_stack_has_room_for_both_interrupts(image, built, n):
    """33 bytes, of which the interrupts need 10. Loads by wheel, Program Change and setup, both patterns, controls."""
    b = rom(image, ee=with_slots({3: random_values(random.Random(n), B.USER_PROGRAM + 1 if n > 5 else n)}))
    seen = depth(b, built[1])
    send(b, 0xB0, 104, 127, 0xB0, 109, 68, 0xB0, 108, 60, 0xB0, 115, 9, 0xB0, 116, 7)
    goto(b, 'Pr')
    b.run_ms(900)
    for _ in range(11):
        turn(b, 1)
    for _ in range(11):
        turn(b, -1)
    for m in range(11):
        send(b, 0xC0, n, ms=60)
        send(b, 0xC0, m, ms=60)
    send(b, 0xB0, 118, 3, ms=400)
    for note in (36, 38, 42, 46, 48):
        send(b, 0x90, note, 100, 0x99, note, 120, 0xB0, 30, 9, 0xB9, 30, 9)
    b.run_ms(1000)
    print(seen)
    assert seen[0] + 10 <= 32


# ---- sound ---------------------------------------------------------------------------------------------------------------------------

def one(kit8, note, n):
    """Program 1's kit alone, one hit."""
    c = {0x16: 0, 0x45: 0x7FFFFFFF, **S.settings_606(), **(S.settings() if kit8 else {})}
    s = sim.Sim(H.words(G.build()), c)
    for k, v in (S.hit(VOICES[note]) if kit8 else B.hits(VOICES[note])):
        s.poke(k, v)
    return np.array(list(s.run(n)), dtype=float)[:, 1] / 2 ** 23


@pytest.mark.parametrize('note', VOICES)
def test_each_side_sounds_as_in_program_1(image, note):
    """Through both chips' models: a hit on one side is that kit's of program 1, and the other side stays silent."""
    for status, side, kit8 in ((0x90, 0, True), (0x99, 1, False)):
        b = duo(image)
        send(b, status, note, 100)
        s = sim.Sim(b.dsp.loads[-1], {k: v for k, v in enumerate(b.dsp.coef) if k != 0xFF})
        y = np.array(list(s.run(3000)), dtype=float) / 2 ** 23
        ref = one(kit8, note, 3000)
        assert abs(y[:, 1 - side]).max() < 1e-3 < 0.05 < abs(y[:, side]).max()
        rms = [np.sqrt((x ** 2).mean()) for x in (y[:, side], ref)]
        assert rms[0] == pytest.approx(rms[1], rel=0.03 if note == 36 else 0.2)
        if note == 36:
            assert np.abs(y[:, side] - ref).max() < 2e-3


# ---- the two small corrections -----------------------------------------------------------------------------------------------------

def test_note_0_ends(image):
    b = rom(image)
    for off in ((0x80, 0, 0), (0x90, 0, 0)):
        send(b, 0x90, 0, 100)
        assert b.dsp.coef[0x11] == 0x7FFFFFFF or b.dsp.coef[0x11] >> 24 == 100
        send(b, *off)
        assert b.dsp.coef[0x11] == 0


def test_no_accent_stays_on_in_fx_mode(image):
    b = rom(image)
    send(b, 0x90, 40, 127)
    assert b.dsp.coef[0x1F] == 0x7FFFFFFF
    send(b, 0xB0, 88, 127)
    assert b.dsp.coef[0x1F] == 0
    send(b, 0xB0, 88, 0, 0x80, 40, 0, 0x90, 40, 127)
    assert b.dsp.coef[0x1F] == 0x7FFFFFFF
