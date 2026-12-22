"""What the digits show when nobody touches the panel: " --" until the first key or wheel step, then the last page's value for good;
while the sequencer runs, after 10 s, its steps going round the two digits, with a middle bar for the notes on each output."""
import random

import pytest

import build_fw303 as B
from test_fw303 import BLANK, CH, IDLE3, KC, LABEL, PAGE, SEG, VALUE, boot, built, eeprom, frames, image, shown, traced  # noqa: F401
from test_ux import (  # noqa: F401
    BSEED, DSEED, GO, P, SEQSP, ST, STEPMS, UIMODE, goto, key, random_number, random_values, rom, send, slot, state, turn, values,
    with_slots)

UIT, SAVC = 0x1D, 0x67
# the segment of each step: (digit, letter), clockwise from the top left
ROUND = [(0, 'a'), (1, 'a'), (1, 'b'), (1, 'c'), (1, 'd'), (0, 'd'), (0, 'e'), (0, 'f')]


def saver(b):
    return bool(b.iram[0x23] & 1)


def ring(step, left=False, right=False):
    """The digits (without the beat's point) at step 0-15, with the middle bars."""
    d, s = ROUND[step & 7]
    segs = [s if d == n else '' for n in (0, 1)]
    return BLANK, SEG(segs[0] + 'g' * left), SEG(segs[1] + 'g' * right)


def dark_point(f):
    return f[0], f[1], f[2] | 0x80


def rest(b):
    """As if keys and wheel had rested for nearly 10 s."""
    while b.iram[UIMODE] not in (0, 4):                      # a label or a message still
        b.run_ms(50)
    b.iram[SAVC], b.iram[UIT] = 0, 1
    b.run_ms(20)


# ---- the value stays --------------------------------------------------------------------------------------------------------

def test_dashes_until_the_first_key_or_step(image):
    b = rom(image, ms=2000)
    for msg in ([0x90, 45, 100], [0x90, 60, 90], [0x80, 60, 0], [0xB0, 70, 3], [0xC0, 1], [0xC0, 0], [0xB0, 117, 3], [0xB0, 118, 3]):
        send(b, *msg, ms=500)
        assert shown(b) == IDLE3, msg
    b.run_ms(9000)
    assert shown(b) == IDLE3
    before = values(b)
    b.wheel(3)                                               # the first movement: the page, nothing changed
    assert shown(b) == LABEL(P['CU'])
    b.run_ms(900)
    assert values(b) == before and shown(b) == VALUE(3)
    b.wheel(1)
    assert shown(b) == VALUE(4)


@pytest.mark.parametrize('name,label', [('EDIT B', 'rE'), ('EQ HI', 'rE'), ('ENGINE L', 'Pr'), ('IN/OUT', 'CU'), ('EFFECT', 'CU'),
                                        ('VARIATION', 'CU'), (0x43, 'CU')])
def test_the_first_key_acts_and_the_value_comes_and_stays(image, name, label):
    b = rom(image, ms=2000)
    b.press(KC.get(name, name), ms=70, after_ms=1200)
    want = VALUE({'CU': 50, 'rE': 60, 'Pr': 0}[label])
    assert b.iram[PAGE] == P[label] and dark_point(shown(b)) == want
    send(b, 0xB0, 104, 0)
    b.run_ms(14000)
    assert shown(b) == want


def test_notes_never_show_and_the_wheel_acts_at_once(image):
    b = rom(image, ms=2000)
    key(b, 'EQ LO', 900)
    b.dlog.clear()
    b.midi_in(bytes([0x90, 45, 100]))
    b.run_ms(300)
    b.midi_in(bytes([0x80, 45, 0]))
    b.run_ms(12000)
    assert [f for _, f in frames(b.dlog)] == [VALUE(50)]
    b.wheel(1)
    assert shown(b) == VALUE(51) and b.iram[0x24] == 51
    send(b, 0xB0, 70, 99)
    assert shown(b) == VALUE(99)


def test_messages_go_back_to_the_value(image):
    b = rom(image, ms=2000)
    key(b, 'EQ HI', 900)
    b.dlog.clear()
    key(b, 'IN/OUT', 1200)
    key(b, 'IN/OUT', 1200)
    key(b, 'EFFECT', 1200)
    n = b.iram[BSEED]
    fr = [(c, dark_point(f)) for c, f in frames(b.dlog)]
    fr = [x for i, x in enumerate(fr) if not i or fr[i - 1][1] != x[1]]
    v = VALUE(60)
    assert [f for _, f in fr] == [v, GO, v, ST, v, random_number(n), v]
    for i in (1, 3, 5):
        assert abs(fr[i + 1][0] - fr[i][0] - 1000000) < 25000


@pytest.mark.parametrize('ms', [5000, 12000])
def test_store_saves_to_the_slot_on_show_however_late(image, ms):
    b = rom(image, ms=2000)
    key(b, 'STORE', 60)
    turn(b, 3)
    b.run_ms(ms)
    assert shown(b) == state(3, False)
    key(b, 'STORE', 450)
    assert slot(b, 3) == values(b)
    b.run_ms(1000)
    assert shown(b) == state(3, True)


def test_the_page_shows_what_the_host_changes(image):
    """The value stays on show, so it must stay true: a channel, a setup slot and the tempo written by somebody else."""
    import mon
    from test_fw303 import ask
    b = rom(image, ms=2000)
    goto(b, 'Ch')
    b.run_ms(900)
    ask(b, mon.poke(mon.EEPROM, 0x3E8, bytes([7])))
    assert shown(b) == VALUE(7)
    ask(b, mon.poke(mon.EEPROM, 0x3E8, bytes([0xF0])))
    assert shown(b) == VALUE(16)
    turn(b, -1)
    b.run_ms(1100)
    assert shown(b) == VALUE(15) and b.ee.mem[0x3E8] == 15
    ask(b, mon.poke(mon.EEPROM, 0x3E8, bytes([1])))
    key(b, 'STORE', 60)
    assert shown(b) == state(0, False)
    good = with_slots({0: random_values(random.Random(1), 0)})[:48]
    b.ee.mem[:48] = good
    ask(b, mon.poke(mon.EEPROM, 0, good[:1]))
    b.run_ms(30)
    assert shown(b) == state(0, True)
    goto(b, 'tE')
    b.run_ms(900)
    for ms in range(50, 251, 20):
        b.iram[STEPMS] = ms
        b.run_ms(20)
        assert shown(b) == VALUE(B.ms_bpm(ms))


# ---- the steps ------------------------------------------------------------------------------------------------------------------

def test_the_steps_come_after_10_s_and_only_while_it_runs(image):
    b = rom(image, ms=2000)
    key(b, 'EQ LO', 900)
    b.run_ms(12000)
    assert not saver(b) and shown(b) == VALUE(50)
    b.iram[SAVC], b.iram[UIT] = 4, 250
    key(b, 'IN/OUT', 0)
    t0 = b.cycles
    while not saver(b):
        b.run_ms(5)
        assert b.cycles - t0 < 13e6
    assert 10.5e6 < b.cycles - t0 < 11.5e6                   # the message's second, then 10
    send(b, 0xB0, 104, 0, ms=30)
    assert not saver(b) and shown(b) == VALUE(50)            # stopped: the value
    b.run_ms(2000)
    assert shown(b) == VALUE(50)
    send(b, 0xFA, ms=30)                                     # started again, still nobody there
    assert saver(b) and shown(b) == (BLANK,) * 3             # no step yet


def test_the_steps_from_the_dashes_too(image):
    b = rom(image, ms=2000)
    send(b, 0xB0, 104, 127)
    b.run_ms(9500)
    assert saver(b)
    send(b, 0xB0, 104, 0, ms=30)
    assert shown(b) == IDLE3
    send(b, 0xB0, 104, 127, ms=30)
    assert saver(b)
    before = values(b)
    b.wheel(2)
    assert dark_point(shown(b)) == LABEL(P['CU']) and values(b) == before


@pytest.mark.parametrize('n', [0, 1, 2, 5])
def test_round_the_digits_on_midi_clock(image, n):
    """Two laps a bar, one segment a step, top left on step 1; it stays when the clock does."""
    from test_user_program import stored, with_program
    b = rom(image, with_program(stored()), ms=2000)
    send(b, 0xC0, n, ms=300)
    send(b, 0xB0, 92, 0, 0xFA, ms=30)
    rest(b)
    assert saver(b)
    for i in range(20 * 6):
        b.midi_in(b'\xf8')
        b.run_ms(11)
        if i % 6 in (1, 4):
            f = shown(b)
            want = ring(i // 6 % 16)
            bars = [f[k] | 0x40 for k in (1, 2)]
            assert f[0] == BLANK and (bars[0], bars[1] | 0x80) == want[1:], i
            assert (f[2] & 0x80 == 0) == (i % 24 == 1), i     # the beat's point, as always
        else:
            b.run_ms(9)
    f = shown(b)
    b.run_ms(200)
    assert dark_point(shown(b)) == dark_point(f)


def bars(b, steps):
    """Per step on MIDI clock: the (left, right) middle bars in its first half and its second half."""
    out = []
    for _ in range(steps):
        half = []
        for part in range(2):
            for i in range(3):
                b.midi_in(b'\xf8')
                b.run_ms(20)
            f = shown(b)
            half.append((not f[1] & 0x40, not f[2] & 0x40))
        out.append(tuple(half))
    return out


def bass(i):
    """(plays, slides) per step of bass pattern i."""
    return [(note != 0, bool(flags & 2)) for note, flags in B.parse_pattern(B.PATTERNS[i])]


def running(image, program, bass_=0, drums=0, level=None):
    from test_user_program import stored, with_program
    b = rom(image, with_program(stored()), ms=2000)
    send(b, 0xC0, program, ms=300)
    send(b, 0xB0, 102, bass_, 0xB0, 103, drums)
    if level is not None:
        send(b, 0xB0, 92, level)
    send(b, 0xFA, ms=20)
    rest(b)
    assert saver(b)
    return b


@pytest.mark.parametrize('pattern', [0, 3])
@pytest.mark.parametrize('program,level', [(0, None), (0, 0), (0, 1), (5, None), (5, 0)])
def test_the_middle_bars_of_the_voice(image, program, level, pattern):
    """The left one while the note sounds: half a step, or through it when it slides. The right one the same if the second oscillator
    is up (program 5: always)."""
    b = running(image, program, bass_=pattern, level=level)
    right = program == 5 or level != 0
    want = [((on, on and right), (on and slide, on and slide and right)) for on, slide in bass(pattern)]
    assert bars(b, 16) == want


@pytest.mark.parametrize('program,pattern', [(1, 0), (3, 4), (1, 7), (2, 0), (2, 3), (4, 5), (4, 7)])
def test_the_middle_bars_of_the_drums(image, program, pattern):
    b = running(image, program, bass_=2, drums=pattern)
    want = []
    for (on, slide), mask in zip(bass(2), B.DRUMS[pattern]):
        if program in (1, 3):
            want.append(((on, mask != 0), (on and slide, False)))
        else:
            want.append(((bool(mask & 1), bool(mask & 0x0E)), (False, False)))
    assert bars(b, 16) == want


def test_a_random_drum_pattern_and_the_internal_clock(image):
    """At the fastest tempo, by the trace: every step's segment is seen, in order, and nothing but ring frames."""
    b = rom(image, ms=2000)
    send(b, 0xC0, 1, ms=300)
    send(b, 0xB0, 116, 9, 0xB0, 105, 127, 0xB0, 104, 127, ms=20)
    rest(b)
    b.dlog.clear()
    b.run_ms(3000)
    rings = {ring(s, x, y): s for s in range(8) for x in (0, 1) for y in (0, 1)}
    seen = []
    for _, f in frames(b.dlog):
        s = rings.get(dark_point(f))
        if s is not None and (not seen or seen[-1] != s):
            seen.append(s)
    assert len(seen) > 40 and all((y - x) % 8 in (1, 2) for x, y in zip(seen, seen[1:]))


@pytest.mark.parametrize('name', list(KC))
def test_a_key_brings_the_page_back_and_does_its_work(image, name):
    b = rom(image, ms=2000)
    send(b, 0xC0, 1, ms=300)
    goto(b, 'tE')
    send(b, 0xB0, 104, 127)
    rest(b)
    assert saver(b)
    before = b.iram[BSEED], b.iram[DSEED]
    key(b, name)
    assert not saver(b)
    page = {'EDIT A': P['bo'], 'EDIT B': P['rc'], 'EQ LO': P['CU'], 'EQ HI': P['rE'], 'ENGINE L': P['Pr'], 'STORE': P['rc']}.get(
        name, P['tE'])
    assert b.iram[PAGE] == page
    assert (b.iram[BSEED] != before[0]) == (name == 'EFFECT') and (b.iram[DSEED] != before[1]) == (name == 'VARIATION')
    assert (b.iram[0x0B] & 1 == 0) == (name == 'IN/OUT')
    b.run_ms(1100)
    assert b.iram[UIMODE] == 4 and not saver(b)
    if page == P['tE']:
        assert dark_point(shown(b)) == VALUE(125)


@pytest.mark.parametrize('label', ['tE', 'Pr', 'rc', 'Ch'])
def test_the_wheel_only_brings_the_page_back(image, label):
    b = rom(image, ms=2000)
    goto(b, label)
    b.run_ms(900)
    send(b, 0xB0, 104, 127)
    rest(b)
    before, ee, loads = values(b), bytes(b.ee.mem), len(b.dsp.loads)
    for _ in range(4):
        b.wheel(1)
        b.run_ms(20)
    assert not saver(b) and dark_point(shown(b)) == LABEL(P[label])
    b.run_ms(1000)
    assert values(b) == before and bytes(b.ee.mem) == ee and len(b.dsp.loads) == loads and b.iram[0x56] & 7 == 0
    b.wheel(1)                                               # and now it works
    b.run_ms(1100)
    assert values(b) != before or b.iram[0x56] & 7 == 1 or b.ee.mem[0x3E8] == 2


@pytest.mark.parametrize('name', ['STORE', 'ENGINE R'])
def test_no_slot_is_on_show_under_the_steps(image, name):
    """rc is the last page, with slot 3: STORE shows slot 0, the load key slot 3; nothing is saved or loaded."""
    v = random_values(random.Random(2), 0)
    b = rom(image, with_slots({3: v}), ms=2000)
    key(b, 'STORE', 60)
    turn(b, 3)
    send(b, 0xB0, 104, 127)
    rest(b)
    before, ee = values(b), bytes(b.ee.mem)
    key(b, name, 60)
    b.run_ms(30)
    assert dark_point(shown(b)) == dark_point(state(0, False) if name == 'STORE' else state(3, True))
    b.run_ms(500)
    assert values(b) == before and bytes(b.ee.mem) == ee


def test_a_page_the_program_does_not_have_goes_under_the_steps(image):
    b = rom(image, ms=2000)
    goto(b, 'dt')
    send(b, 0xB0, 104, 127)
    rest(b)
    send(b, 0xC0, 2, ms=200)
    assert saver(b) and b.iram[PAGE] == P['Pr']
    for _ in range(8):
        b.wheel(1)                                           # one long movement must not change the program
        b.run_ms(100)
    assert dark_point(shown(b)) == LABEL(P['Pr']) and b.iram[0x79] == 2


def test_a_setup_loaded_by_midi_leaves_the_steps(image):
    b = rom(image, with_slots({3: random_values(random.Random(2), 0)}), ms=2000)
    key(b, 'STORE', 60)
    send(b, 0xB0, 104, 127)
    rest(b)
    b.dlog.clear()
    send(b, 0xB0, 118, 3, 0xB0, 117, 4, ms=700)
    assert saver(b) and slot(b, 4)
    rings = {ring(s, x, y) for s in range(8) for x in (0, 1) for y in (0, 1)}
    assert all(dark_point(f) in rings for _, f in frames(b.dlog))


# ---- the program page when nobody chose it ----------------------------------------------------------------------------------------

@pytest.mark.parametrize('name', ['IN/OUT', 'EFFECT'])
@pytest.mark.parametrize('steps', [False, True])
@pytest.mark.parametrize('wait', [200, 900, 1300])
def test_a_message_from_nothing_does_not_open_the_program_page(image, name, steps, wait):
    """Program 2 from setup 0: Pr is the page. A message from " --" or the steps, then the wheel, during it or after it: the page only,
    until the wheel has rested."""
    b = rom(image, with_slots({0: random_values(random.Random(4), 2)}), ms=2000)
    if steps:
        key(b, 'IN/OUT', 1200)
        rest(b)
        assert saver(b)
    assert b.iram[0x79] == 2 and b.iram[PAGE] == P['Pr']
    loads = len(b.dsp.loads)
    key(b, name, wait)
    for _ in range(5):
        b.wheel(1)
        b.run_ms(100)
    assert b.iram[0x79] == 2 and len(b.dsp.loads) == loads and dark_point(shown(b)) == LABEL(P['Pr'])
    b.run_ms(1000)
    assert dark_point(shown(b)) == VALUE(2)
    b.wheel(1)
    b.run_ms(60)
    assert b.iram[0x79] == 3


def test_a_message_from_the_steps_on_another_page(image):
    """The first movement during it shows the page; after it the value is on show and the wheel acts, as after a message from the page."""
    b = rom(image, ms=2000)
    key(b, 'IN/OUT', 1200)
    rest(b)
    assert saver(b)
    key(b, 'IN/OUT', 200)
    assert shown(b) == ST
    b.wheel(1)
    b.run_ms(20)
    assert b.iram[0x24] == 50 and shown(b) == LABEL(P['CU'])
    b.run_ms(1000)
    key(b, 'IN/OUT', 200)                                    # the value was on show: the wheel acts in the message
    b.wheel(1)
    assert b.iram[0x24] == 51


def test_a_message_from_nothing_twice(image):
    b = rom(image, with_slots({0: random_values(random.Random(4), 4)}), ms=2000)
    key(b, 'IN/OUT', 300)
    key(b, 'IN/OUT', 300)
    b.wheel(-1)
    b.run_ms(100)
    assert b.iram[0x79] == 4 and shown(b) == LABEL(P['Pr'])


@pytest.mark.parametrize('page', ['dt', 'Pr'])
def test_the_program_page_after_the_steps_have_ended(image, page):
    """Stopped by MIDI: Pr comes by itself, whether a program change put it there or it was the page before."""
    b = rom(image, ms=2000)
    goto(b, page)
    b.run_ms(900)
    b.midi_in(b'\xfa')
    rest(b)
    send(b, 0xC0, 2, ms=200)
    assert saver(b)
    send(b, 0xFC, ms=60)
    assert not saver(b) and shown(b) == LABEL(P['Pr'])
    for _ in range(4):
        b.wheel(1)
        b.run_ms(100)
    assert b.iram[0x79] == 2
    b.run_ms(1000)
    b.wheel(1)
    b.run_ms(60)
    assert b.iram[0x79] == 3


@pytest.mark.parametrize('program', [1, 2, 3, 4])
def test_no_middle_bar_is_left_by_a_stop(image, program):
    b = running(image, program, drums=0)
    b.midi_in(b'\xf8')
    b.run_ms(20)
    assert b.iram[0x23] & 0x18
    send(b, 0xFC, ms=30)
    assert not b.iram[0x23] & 0x18
    send(b, 0xFA, ms=30)
    b.iram[SAVC], b.iram[UIT] = 0, 0
    rest(b)
    assert saver(b) and b.iram[0x52] == 0xFF and shown(b) == (BLANK,) * 3


# ---- the curves that are computed ---------------------------------------------------------------------------------------------------

def test_tempo_and_lfo_divisions_for_every_value(image, built):
    """Against the tables they replaced: every tempo there can be (50-250 ms a 16th, 60-199 BPM on the page)."""
    from emu51 import Board
    from test_fw303 import S, run_sub
    sym = built[1]
    b = Board(image)
    for ms in range(50, 251):
        b.iram[STEPMS] = ms
        assert run_sub(b, S(sym, 'bpm')).a == B.ms_bpm(ms), ms
        c = b.cycles
        run_sub(b, S(sym, 'udiv'), regs={0: 16, 2: 8, 3: 0, 4: ms >> 1}, breg=ms)
        assert b.iram[3] << 8 | b.iram[4] == B.lfo_sync(ms), ms
        assert b.cycles - c < 400
    for bpm in range(60, 200):
        assert run_sub(b, S(sym, 'd15000'), a=bpm).a == B.bpm_ms(bpm), bpm
