"""The panel and the setups: the delay level and accent pages, the messages, the wake-up wheel, the pages each program has,
the start on the beat, the beat light, and the eight saved setups (slot 0 = the power-on sound): round trip, power-on, power
loss in the middle of a save, garbage, dense MIDI and fuzz."""
import random

import pytest

import build_fw303 as B
from test_fw303 import (  # noqa: F401
    BLANK, CH, IDLE3, KC, LABEL, PAGE, PAGES, VALUE, boot, built, eeprom, frames, image, power_on, shown, traced, visible, writes)

P = {p.label: i for i, p in enumerate(PAGES)}
SEQSP, SEQF, STEPMS, UIMODE, PROG, BSEED, DSEED, DSYNC, JOB, JREQ, BEATT = \
    0x0A, 0x0B, 0x12, 0x3F, 0x79, 0xC4, 0xC5, 0xC6, 0x4D, 0x4E, 0x51
N = len(B.SOUND)
ROM = 0xFF                                                   # the EEPROM's 0x3F8: load the ROM voice


def word(text):
    return BLANK, CH(text[0]), CH(text[1])


GO, ST, SA, LD, NO = map(word, ('Go', 'St', 'SA', 'Ld', 'no'))


def random_number(n):
    """A random pattern's number: the left digit's point lit."""
    half, tens, units = VALUE(n)
    return half, tens & 0x7F, units


def rom(image, ee=None, ms=1000):
    b = traced(power_on(image, ee if ee is not None else eeprom(marker=ROM)))
    b.run_ms(ms)
    b.take_tx()
    b.port.clear()
    return b


def send(b, *msg, ms=40):
    b.port.clear()
    b.midi_in(bytes(msg))
    b.run_ms(ms)
    return writes(b.port)


def key(b, name, after=20):
    b.press(KC[name], ms=70, after_ms=after)


def goto(b, label):
    if not b.iram[UIMODE]:
        key(b, 'ENGINE L')
    for _ in range(len(PAGES)):
        if b.iram[PAGE] == P[label]:
            return
        key(b, 'EDIT B')
    assert b.iram[PAGE] == P[label], label


def turn(b, n, gap=150):
    for _ in range(abs(n)):
        b.run_ms(gap)
        b.wheel(1 if n > 0 else -1)
    b.run_ms(60)


def values(b):
    """The sound in RAM in SOUND's order, as a slot holds it."""
    out = []
    for a, top in B.SOUND:
        v = b.iram[a]
        out.append(v - 50 if a == STEPMS else v & 0x70 if top == 0x70 else v)
    return out


def slot(b, n):
    s = bytes(b.ee.mem[48 * n:48 * n + N + 2])
    return list(s[1:-1]) if s == B.slot_bytes(list(s[1:-1])) else None


def with_slots(slots, marker=ROM, base=None):
    ee = bytearray(base if base is not None else eeprom(marker=marker))
    for n, v in slots.items():
        ee[48 * n:48 * n + N + 2] = B.slot_bytes(v)
    return bytes(ee)


def random_values(r, program=None):
    v = [r.randrange(top + 1) for _, top in B.SOUND]
    for i, (a, _) in enumerate(B.SOUND):
        if a in (0xD1, 0xD8):
            v[i] = r.randrange(14) << 4 | r.randrange(5)
        if a in (SEQSP, SEQF):
            v[i] &= 0x70
        if a == PROG and program is not None:
            v[i] = program
    return v


def index(a):
    return [x for x, _ in B.SOUND].index(a)


class BusyEeprom:
    """The 24C08's write cycle on top of emu51's: after the STOP of a write it answers nothing for 5 ms. Any START in that
    time is recorded (the firmware does not look at acks, so it would lose the access)."""

    def __init__(self, b):
        self.b, self.ee, self.until, self.count, self.missed = b, b.ee, 0, b.ee.writes, 0
        self.pages = []
        self.pins, b.ee.pins = b.ee.pins, self.spy

    def spy(self, scl, sda):
        ee = self.ee
        start = ee.scl and scl and ee.sda and not sda
        stop = ee.scl and scl and not ee.sda and sda
        self.pins(scl, sda)
        if start and self.b.cycles < self.until:
            self.missed += 1
        if stop and ee.writes != self.count:
            self.pages.append(ee.writes - self.count)
            self.count = ee.writes
            self.until = self.b.cycles + 5000


# ---- the image ------------------------------------------------------------------------------------------------------

def test_the_switch_curve_is_computed_and_the_others_are_the_table(image):
    """Every curve, every value, as the coefficient that reaches the DSP."""
    b = rom(image)
    curves = B.voice_curves()
    assert curves[B.STEP] == [0] + [0x7FFFFFFF] * 127
    for i in range(17):
        slot_, c = B.VMAP.get(i, (0, 0))
        if not slot_:
            continue
        for v in range(128):
            assert dict(send(b, 0xB0, 70 + i, v, ms=4))[slot_] == curves[c][v], (i, v)


def test_programs_of_the_pages():
    have = [[PAGES[i].label for i in visible(n)] for n in range(5)]
    tail = ['tE', 'rc', 'Ch', 'dC']
    assert [x for x in [p.label for p in PAGES] if x not in have[0]] == ['dP']
    lite = ['CU', 'rE', 'En', 'dE', 'AC', 'SL', 'LE', 'dr', 'Pr', 'bP', 'dP', *tail]
    assert have[1] == have[3] == lite
    assert have[2] == have[4] == ['Pr', 'dP', *tail]
    for n in range(5):                                       # a coefficient page is there exactly when its CC does something
        for i, p in enumerate(PAGES):
            if not (p.virtual or p.eeprom):
                target = B.VMAP.get(p.slot - 0x20, (0, 0))[0] or p.slot
                assert (i in visible(n)) == (target in B.reads(B.source(n))), (n, p.label)


# ---- the pages ------------------------------------------------------------------------------------------------------

def test_delay_level_page(image):
    b = rom(image)
    curve = B.voice_curves()[2]
    goto(b, 'dL')
    assert shown(b) == LABEL(P['dL']) and P['dL'] == P['Fb'] + 1 == P['dt'] + 2
    b.run_ms(850)
    assert shown(b) == VALUE(0)
    b.port.clear()
    turn(b, 3)
    assert writes(b.port)[-1] == (0x4A, curve[3]) and shown(b) == VALUE(3)
    send(b, 0xB0, 86, 90)
    assert shown(b) == VALUE(90) and b.dsp.coef[0x4A] == curve[90]
    turn(b, 1)
    assert b.dsp.coef[0x4A] == curve[91]
    for n in (1, 2, 3, 4):
        send(b, 0xC0, n, ms=300)
        send(b, 0xC0, 0, ms=300)
        assert b.dsp.coef[0x4A] == curve[91], n
    goto(b, 'dL')
    b.run_ms(850)
    assert shown(b) == VALUE(91)
    send(b, 0xF0, 0, 0x20, 0x32, 0, 7, 0x48, 8, 0xF7, ms=300)      # romload: the defaults
    assert b.dsp.coef[0x4A] == 0 and b.iram[0x34] == 0


def test_the_lfo_moves_the_delay_level_around_the_pages_value(image):
    b = rom(image)
    curve = B.voice_curves()[2]
    send(b, 0xB0, 86, 60)
    send(b, 0xB0, 113, 55, 0xB0, 111, 90, 0xB0, 112, 40)
    ws = [v for s, v in send(b, 0xF8, ms=600) if s == 0x4A]
    assert min(ws) < curve[55] and max(ws) > curve[65]
    send(b, 0xB0, 112, 0)
    assert b.dsp.coef[0x4A] == curve[60] and b.iram[0x34] == 60


@pytest.mark.parametrize('n', [0, 1, 3])
def test_accent_page(image, n):
    b = rom(image)
    send(b, 0xC0, n, ms=300)
    goto(b, 'AC')
    b.run_ms(850)
    assert shown(b) == VALUE(40)
    b.port.clear()
    turn(b, 2)
    assert dict(writes(b.port))[0x33] == B.voice_curves()[2][42]


@pytest.mark.parametrize('n', range(5))
def test_edit_keys_go_round_the_programs_own_pages(image, n):
    b = rom(image)
    send(b, 0xC0, n, ms=300)
    pages = visible(n)
    key(b, 'ENGINE L')
    at = pages.index(P['Pr'])
    for k, step in (('EDIT B', 1), ('EDIT A', -1)):
        for i in range(len(pages)):
            key(b, k)
            assert b.iram[PAGE] == pages[(at + step * (i + 1)) % len(pages)] and shown(b) == LABEL(b.iram[PAGE])


def test_quick_keys_without_a_page_show_no_and_do_nothing(image):
    b = rom(image)
    missing = {0: ['VARIATION'], 1: ['ENGINE R'], 2: ['ENGINE R', 'EQ LO', 'EQ HI', 'EFFECT'], 3: ['ENGINE R'],
               4: ['ENGINE R', 'EQ LO', 'EQ HI', 'EFFECT']}
    for n, keys in missing.items():
        send(b, 0xC0, n, ms=300)
        goto(b, 'tE')
        b.run_ms(3000)
        before = values(b)
        for k in keys:
            b.port.clear()
            b.dlog.clear()
            key(b, k, 4000)
            assert [f for _, f in frames(b.dlog)] == [IDLE3, NO, IDLE3], (n, k)
            assert writes(b.port) == [] and values(b) == before and b.iram[PAGE] == P['tE']


def test_a_program_change_under_a_page_it_does_not_have(image):
    b = rom(image)
    goto(b, 'dt')
    b.run_ms(900)
    send(b, 0xC0, 2, ms=100)
    assert b.iram[PAGE] == P['Pr'] and shown(b) == LABEL(P['Pr'])
    b.run_ms(850)
    assert shown(b) == VALUE(2)
    send(b, 0xC0, 0, ms=300)
    goto(b, 'CU')
    b.run_ms(3500)                                           # the display idle
    send(b, 0xC0, 4, ms=100)
    assert b.iram[PAGE] == P['Pr'] and shown(b) == IDLE3 and b.iram[PROG] == 4


def test_a_settings_page_waiting_to_be_written_survives_a_program_change(image):
    b = rom(image)
    goto(b, 'Ch')
    turn(b, 2)
    send(b, 0xC0, 2, ms=1500)
    assert b.iram[PAGE] == P['Ch'] and b.ee.mem[0x3E8] == 3 and b.iram[0x39] == 3


# ---- wake, messages ---------------------------------------------------------------------------------------------------

def test_the_wheel_wakes_the_display_without_a_change(image):
    b = rom(image, ms=2000)
    for label in ('CU', 'Pr', 'tE', 'Ch', 'rc'):
        goto(b, label)
        b.run_ms(9500 if label == 'rc' else 3500)
        assert shown(b) == IDLE3
        before, ee = values(b), bytes(b.ee.mem)
        b.port.clear()
        b.wheel(3)                                           # one movement of a few steps
        assert shown(b) == LABEL(P[label])
        b.run_ms(1200)
        assert values(b) == before and writes(b.port) == [] and bytes(b.ee.mem) == ee and len(b.dsp.loads) == 2
        if label == 'CU':
            b.wheel(1)
            assert values(b)[index(0x24)] == before[index(0x24)] + 1     # awake now


def test_run_and_stop_say_so(image):
    b = rom(image, ms=2000)
    goto(b, 'CU')
    key(b, 'IN/OUT')
    assert b.iram[SEQF] & 1 and shown(b)[:2] == GO[:2] and shown(b)[2] | 0x80 == GO[2] | 0x80
    b.run_ms(1050)
    assert shown(b)[:2] == LABEL(P['CU'])[:2]
    key(b, 'IN/OUT')
    b.run_ms(20)
    assert not b.iram[SEQF] & 1 and shown(b) == ST
    b.wheel(1)                                               # the wheel stays on the page through a message
    assert b.iram[0x24] == B.UI_DEFAULTS[0] + 1


@pytest.mark.parametrize('n,k,seed,page,cc', [(0, 'EFFECT', BSEED, 'bP', 115), (1, 'EFFECT', BSEED, 'bP', 115),
                                              (1, 'VARIATION', DSEED, 'dP', 116), (4, 'VARIATION', DSEED, 'dP', 116)])
def test_random_patterns_show_their_number(image, n, k, seed, page, cc):
    b = rom(image, ms=2000)
    send(b, 0xC0, n, ms=300)
    goto(b, page)
    turn(b, 5)
    at = b.iram[PAGE]
    seen = set()
    for _ in range(12):
        old = b.iram[seed]
        key(b, k, 5)
        new = b.iram[seed]
        assert 1 <= new <= 127 and new != old and shown(b) == random_number(new) and b.iram[PAGE] == at
        seen.add(new)
        b.run_ms(37)
    assert len(seen) > 6
    b.run_ms(2000)
    assert shown(b) == random_number(new)                    # the page: still that number, not the built-in one
    turn(b, 1)
    assert b.iram[seed] == 0 and shown(b) == VALUE(1)        # a step: a built-in pattern
    send(b, 0xB0, cc, new)                                   # the same one again by its number
    assert b.iram[seed] == new and shown(b) == random_number(new)
    turn(b, -1)
    assert b.iram[seed] == 0 and shown(b) == VALUE(0)


def test_setups_page_shows_used_and_empty_and_confirms(image):
    b = rom(image, with_slots({2: random_values(random.Random(1), 0)}), ms=2000)
    key(b, 'STORE', 900)
    assert b.iram[PAGE] == P['rc'] and shown(b) == (BLANK, CH('-'), CH('0'))
    turn(b, 2)
    assert shown(b) == (BLANK, CH('P'), CH('2'))
    turn(b, 1)
    assert shown(b) == (BLANK, CH('-'), CH('3'))
    before = values(b)
    b.dlog.clear()
    key(b, 'ENGINE R', 2400)                                # an empty one: nothing done, and it says so
    assert [f for _, f in frames(b.dlog)] == [(BLANK, CH('-'), CH('3')), NO, LABEL(P['rc']), (BLANK, CH('-'), CH('3'))]
    assert values(b) == before
    b.dlog.clear()
    key(b, 'STORE', 2400)
    assert [f for _, f in frames(b.dlog)] == [(BLANK, CH('-'), CH('3')), SA, LABEL(P['rc']), (BLANK, CH('P'), CH('3'))]
    assert slot(b, 3) == before == values(b)
    b.dlog.clear()
    key(b, 'ENGINE R', 2400)
    assert [f for _, f in frames(b.dlog)] == [(BLANK, CH('P'), CH('3')), LD, LABEL(P['rc']), (BLANK, CH('P'), CH('3'))]
    turn(b, 20, 20)
    assert b.iram[0x56] & 7 == 7 and shown(b) == (BLANK, CH('-'), CH('7'))
    turn(b, -30, 20)
    assert shown(b) == (BLANK, CH('-'), CH('0'))


def test_a_save_that_did_not_take_says_no(image):
    b = rom(image, ms=2000)
    key(b, 'STORE', 900)
    pins = b.ee.pins

    def worn(scl, sda):                                      # a byte of the slot that no longer takes a write
        pins(scl, sda)
        b.ee.mem[5] = 0xFF
    b.ee.pins = worn
    key(b, 'STORE', 450)
    assert shown(b) == NO
    b.run_ms(2300)
    assert shown(b) == (BLANK, CH('-'), CH('0'))


# ---- start on the beat ------------------------------------------------------------------------------------------------

def clocks(b, n, ms=20, at=None):
    """n MIDI clocks; the index (from 1) of the clock after which each step was taken. at: {clock: message sent halfway}"""
    steps, last = [], b.iram[SEQSP] & 15
    for i in range(1, n + 1):
        b.midi_in(b'\xf8')
        for part in range(2):
            b.run_ms(ms / 2)
            now = b.iram[SEQSP] & 15
            if now != last and b.iram[SEQF] & 1 and now != 15:
                steps.append((i, now, part))
            last = now
            if part == 0 and at and i in at:
                b.midi_in(bytes(at[i]))
    return steps


@pytest.mark.parametrize('after', range(1, 8))
@pytest.mark.parametrize('start', ['fa', 'clocks'])
def test_starts_on_the_clocks_next_16th(image, after, start):
    """Stopped while the clock runs, then CC 104 at any clock: step 1 falls on a 16th of the clock: clocks 1, 7, 13 ... as
    counted from the last Start, or from the first clock."""
    b = rom(image)
    if start == 'fa':
        b.midi_in(b'\xf8' * 3 + b'\xfa')
        b.run_ms(20)
        assert clocks(b, 9) == [(1, 0, 0), (7, 1, 0)]
        b.midi_in(b'\xfc')
        b.run_ms(5)
        first = 9                                            # clocks so far
    else:
        first = 0
    got = clocks(b, 30, at={after: [0xB0, 104, 127]})
    want = [i for i in range(after + 1, 31) if (first + i) % 6 == 1]
    assert [i for i, _, _ in got] == want and [s for _, s, _ in got] == list(range(len(want)))
    assert all(part == 0 for _, _, part in got)


def test_the_key_starts_on_the_16th_too_and_a_restart_stays_on_it(image):
    b = rom(image)
    clocks(b, 8)
    b.key = KC['IN/OUT']
    got = clocks(b, 4)                                       # the press counts after ~50 ms: in clock 11
    b.key = 0
    assert got == [] and b.iram[SEQF] & 1
    assert [(i, s) for i, s, _ in clocks(b, 14)] == [(1, 0), (7, 1), (13, 2)]       # clocks 13, 19, 25
    assert [(i, s) for i, s, _ in clocks(b, 12, at={2: [0xB0, 104, 127]})] == [(5, 0), (11, 1)]     # 31, 37: from step 1


def test_without_a_clock_it_starts_at_once(image):
    b = rom(image)
    b.midi_in(bytes([0xB0, 104, 127]))
    b.run_ms(5)
    assert b.iram[SEQSP] & 15 == 0
    send(b, 0xB0, 104, 0)
    clocks(b, 9)
    b.run_ms(400)                                            # a clock that has stopped does not count
    b.midi_in(bytes([0xB0, 104, 127]))
    b.run_ms(5)
    assert b.iram[SEQSP] & 15 == 0


def test_continue_keeps_the_place_in_the_16th(image):
    """FB after a stop with the clock silent for a second: the count goes on from where it was."""
    b = rom(image)
    b.midi_in(b'\xfa')
    assert [i for i, _, _ in clocks(b, 9)] == [1, 7]
    b.midi_in(b'\xfc')
    b.run_ms(1000)
    b.midi_in(b'\xfb')
    b.run_ms(5)
    assert [i for i, _, _ in clocks(b, 12)] == [4, 10]


# ---- the beat light ----------------------------------------------------------------------------------------------------

def point_log(b, ms):
    """(ms, on) at each change of the right digit's point as lit, and every byte the digits showed without the point."""
    b.dlog.clear()
    c0 = b.cycles
    b.run_ms(ms)
    seg = {}
    out, texts, strobe_seg = [], set(), None
    for c, port, v in b.dlog:
        if port == 0x31:
            strobe_seg = v
        elif v in (1, 2, 4) and strobe_seg is not None:      # (the log can start in the middle of a tick)
            seg[v] = strobe_seg
            if v == 4:
                on = not strobe_seg & 0x80
                if not out or out[-1][1] != on:
                    out.append(((c - c0) / 1000, on))
                if len(seg) == 3:
                    texts.add((seg[1], seg[2], seg[4] | 0x80))
    return out, texts


def test_beat_light(image):
    b = rom(image, ms=2500)
    goto(b, 'tE')
    b.run_ms(900)
    send(b, 0xB0, 104, 127, ms=1)
    b.iram[0x1D] = 250                                       # the value stays on show
    log, texts = point_log(b, 1900)
    on = [t for t, x in log if x]
    off = [t for t, x in log if not x and t > on[0]]
    assert len(on) == 4 and all(abs(y - x - 480) <= 10 for x, y in zip(on, on[1:]))         # 125 BPM
    assert all(50 <= y - x <= 80 for x, y in zip(on, off))
    assert texts == {VALUE(125)}                             # the value under it is untouched
    send(b, 0xB0, 104, 0, ms=20)
    log, _ = point_log(b, 1000)
    assert [x for _, x in log] == [False]
    b.midi_in(b'\xfa')                                       # armed by a Start, no clock yet: dark
    log, _ = point_log(b, 200)
    assert [x for _, x in log] == [False]


@pytest.mark.parametrize('n', [0, 2])
def test_beat_light_on_midi_clock_and_labels(image, n):
    b = rom(image, ms=2500)
    send(b, 0xC0, n, ms=300)
    goto(b, 'Pr')
    b.midi_in(b'\xfa')
    b.dlog.clear()
    beats = 0
    for i in range(48):
        b.midi_in(b'\xf8')
        b.iram[0x1D] = 90                                    # hold the label
        log, texts = point_log(b, 20)
        assert texts <= {LABEL(P['Pr'])}
        beats += sum(x for _, x in log[1:]) + (log[0][1] and i % 24 == 0)
        assert i % 24 == 3 or any(x for _, x in log) == (i % 24 < 3), i      # ~64 ms: into the 4th clock or not
    assert beats == 2


# ---- the setups ----------------------------------------------------------------------------------------------------------

def settle(b):
    for _ in range(200):
        b.run_ms(5)
        if not b.iram[JOB] and not b.iram[JREQ]:
            b.run_ms(20)
            return
    raise AssertionError('the job never ended')


def params(b):
    """The coefficients the panel and the CCs set (not the envelopes' and oscillators' states)."""
    n = b.iram[PROG]
    mine = {t for t, _ in B.VMAP.values() if t} | set(range(0x20, 0x30)) | {0x4B, 0x4D, 0x4E, 0x4F, 0x51}
    return {k: b.dsp.coef[k] for k in mine & B.program_reads(n)} if n not in (2, 4) else {}


def scramble(b, r):
    for cc in (*range(70, 87), 89, 90, 92, 94, 95, 87, 102, 103, 105, 114):
        b.midi_in(bytes([0xB0, cc, r.randrange(128)]))
    b.midi_in(bytes([0xB0, 115, r.randrange(128), 0xB0, 116, r.randrange(128)]))
    b.run_ms(150)


@pytest.mark.parametrize('n', range(5))
def test_round_trip_through_a_slot(image, n):
    r = random.Random(n)
    b = rom(image)
    busy = BusyEeprom(b)
    send(b, 0xC0, n, ms=300)
    scramble(b, r)
    b.run_ms(50)
    mine, coefs = values(b), params(b)
    settings = bytes(b.ee.mem[0x180:])
    send(b, 0xB0, 117, 5, ms=1)
    settle(b)
    assert slot(b, 5) == mine and busy.pages == [1] * (N + 3) and busy.missed == 0
    for other in (n, (n + 1) % 5, (n + 3) % 5):
        send(b, 0xC0, other, ms=300)
        scramble(b, r)
        assert values(b) != mine
        loads = len(b.dsp.loads)
        ws = send(b, 0xB0, 118, 5, ms=1)
        settle(b)
        assert values(b) == mine and params(b) == coefs, other
        assert len(b.dsp.loads) == loads + (other != n)      # the program that runs is not loaded again
        assert {s for s, _ in ws} <= B.program_reads(other) | B.program_reads(n)
    assert bytes(b.ee.mem[0x180:]) == settings and busy.missed == 0
    assert all(slot(b, k) is None for k in range(8) if k != 5)
    assert b.max_sp <= 0xFB, hex(b.max_sp)


def test_lfos_are_saved_and_parked(image):
    b = rom(image)
    send(b, 0xB0, 117, 1, ms=400)                            # without LFOs
    send(b, 0xB0, 106, 30, 0xB0, 107, 90, 0xB0, 109, 0, 0xB0, 108, 50)
    send(b, 0xB0, 117, 2, ms=400)
    plain = B.voice_curves()[0][B.UI_DEFAULTS[0]]
    send(b, 0xB0, 118, 1, ms=200)
    assert b.dsp.coef[0x14] == plain and send(b, 0xFE, ms=300) == []
    send(b, 0xB0, 118, 2, ms=200)
    assert len({v for s, v in send(b, 0xFE, ms=300) if s == 0x14}) > 5


def test_fx_mode_running_and_held_notes_are_not_saved(image):
    b = rom(image)
    send(b, 0xB0, 87, 77, 0xB0, 88, 127, 0xB0, 104, 127, 0x90, 45, 100, ms=300)
    assert b.iram[SEQSP] & 0x80 and b.iram[SEQF] & 1
    send(b, 0xB0, 117, 0, ms=400)
    ee = bytes(b.ee.mem)
    b = rom(image, ee)
    assert not b.iram[SEQSP] & 0x80 and not b.iram[SEQF] & 0x0F and b.iram[0xC7] == 0 and not b.iram[0x20] & 2
    assert b.iram[0x7F] == 77 and b.dsp.coef[0x4B] == 77 << 24 and b.dsp.coef[0x4C] == 0x7FFFFFFF
    assert send(b, 0xFE, ms=500) == []                       # silent until played
    send(b, 0xB0, 88, 127)
    send(b, 0xB0, 118, 0, ms=200)                            # a load ends FX mode, and leaves a playable voice
    assert not b.iram[SEQSP] & 0x80 and b.dsp.coef[0x4C] == 0x7FFFFFFF and b.dsp.coef[0x11] == 0


def test_the_sequencer_runs_on_through_saves_and_loads(image):
    b = rom(image)
    r = random.Random(3)
    send(b, 0xB0, 104, 127)
    b.iram[STEPMS] = 120
    seen = []
    b.watch[SEQSP] = []
    for i in range(12):
        send(b, 0xB0, 117 + i % 2, 4, ms=400 + r.randrange(20))
    steps = [v & 15 for _, v in b.watch[SEQSP] if v & 15]
    seen = [x for x, y in zip(steps, [None, *steps]) if x != y]
    assert b.iram[SEQF] & 1 and all((y - x) % 16 in (1, 2) for x, y in zip(seen, seen[1:])) and len(seen) > 20


def defaults(b):
    return (b.iram[PROG], bytes(b.iram[0x24:0x34]), b.iram[0x34], bytes(b.iram[0x7A:0x80]), b.iram[STEPMS],
            b.iram[SEQSP] & 0x70, b.iram[SEQF], bytes(b.iram[BSEED:DSYNC + 1])) == \
        (0, bytes(B.UI_DEFAULTS[:16]), 0, bytes([1, 12, 50, 0, 0, 0]), 120, 0, 0, bytes(3))


def test_power_on_with_an_eeprom_this_firmware_never_wrote(image):
    """Never-written bytes read 0x66 on a real unit; the original firmware's settings are at 0x3E8."""
    ee = bytearray(b'\x66' * 1024)
    ee[0x3E8:0x3EC] = bytes([1, 1, 3, 3])
    ee = bytes(ee)
    b = rom(image, ee, ms=2000)
    assert defaults(b) and b.iram[0x39] == 1 and b.iram[0x3A] == 10 and len(b.dsp.loads) == 2
    assert b.dsp.coef[0x13] == B.voice_curves()[5][100] and b.dsp.coef[0x4A] == 0
    assert any(s == 0x11 and v for s, v in send(b, 0x90, 45, 100))
    send(b, 0x80, 45, 0)
    assert all(slot(b, n) is None for n in range(8))
    for n in range(8):
        before = values(b)
        send(b, 0xB0, 118, n, ms=100)
        assert values(b) == before and len(b.dsp.loads) == 2
    assert bytes(b.ee.mem) == ee                             # nothing written by itself
    send(b, 0xC0, 2, ms=300)
    assert send(b, 0x99, 36, 100) and not send(b, 0x91, 45, 100)
    key(b, 'STORE', 900)
    key(b, 'STORE', 450)                                     # and it can be saved, with the settings untouched
    b2 = rom(image, bytes(b.ee.mem), ms=1000)
    assert b2.iram[PROG] == 2 and b2.iram[0x39] == 1 and b2.iram[0x3A] == 10 and bytes(b2.ee.mem[0x180:]) == ee[0x180:]


@pytest.mark.parametrize('n', range(5))
def test_power_on_with_slot_0(image, n):
    v = random_values(random.Random(50 + n), n)
    v[index(0xD3)] = v[index(0xDA)] = 0                      # the LFOs' depths: still coefficients to compare
    b = rom(image, with_slots({0: v}))
    assert values(b) == v and len(b.dsp.loads) == 2 and b.dsp.loads[-1][:3] == B.program_words(n)[:3]
    ref = rom(image)
    send(ref, 0xC0, n, ms=300)
    ref.ee.mem[:] = with_slots({7: v})
    send(ref, 0xB0, 118, 7, ms=200)
    assert params(b) == params(ref) and values(ref) == v
    if n in (0, 1, 3):
        assert b.dsp.coef[0x13] == B.voice_curves()[5][v[index(0x2C)]] and send(b, 0x90, 45, 100)
    b2 = rom(image, with_slots({0: v}), ms=1)                # a key held at power-on: the defaults
    b2 = traced(power_on(image, with_slots({0: v})))
    b2.key = KC['EDIT A']
    b2.run_ms(500)
    b2.key = 0
    b2.run_ms(500)
    assert defaults(b2)


@pytest.mark.parametrize('ms', [60, 150])
def test_a_program_change_right_after_power_on_keeps_slot_0s_values(image, ms):
    v = random_values(random.Random(9), 1)
    b = rom(image, with_slots({0: v}), ms=ms)
    send(b, 0xC0, 3, ms=1000)
    want = list(v)
    want[0], want[index(0x7F)] = 3, 0                        # the program, and no live input after a program change
    want[index(0xD7)] = want[index(0xDE)] = 64               # nor a set drum decay under an LFO
    assert values(b) == want


def test_the_developer_settings_leave_slot_0_alone(image):
    v = random_values(random.Random(4), 1)
    b = rom(image, with_slots({0: v}, marker=0))
    assert len(b.dsp.loads) == 1 and b.iram[PROG] == 0
    b = rom(image, with_slots({0: v}, marker=0xA3), ms=1500)
    assert defaults(b) and len(b.dsp.loads) == 2


def test_power_loss_in_the_middle_of_a_save(image):
    """The power cut at every byte of a save over a used slot 0, with the byte being written then old, new or anything:
    the next power-on finds the old setup, the new one, or none."""
    r = random.Random(12)
    old, new = random_values(r, 1), random_values(r, 3)
    fresh = with_slots({0: old, 1: new})
    b = rom(image, fresh)
    send(b, 0xB0, 118, 1, ms=200)
    assert values(b) == new
    before = bytes(b.ee.mem)
    b.midi_in(bytes([0xB0, 117, 0]))
    states = []
    for _ in range(900):
        b.run_ms(0.4)
        now = bytes(b.ee.mem)
        if not states or now != states[-1]:
            states.append(now)
    assert states[-1][:48] == before[48:96] and slot(b, 0) == new
    assert len(states) > 30
    found = set()
    for i, s in enumerate(states):
        prev = states[max(0, i - 1)]
        for torn in (False, True) if i < 3 or i > len(states) - 5 else (i % 2 == 1,):
            e = bytearray(s)
            if torn:                                         # the byte that just changed: anything
                for a in range(48):
                    if s[a] != prev[a]:
                        e[a] = r.choice([r.randrange(256), 0xFF])
            b2 = rom(image, bytes(e), ms=600)
            v = values(b2)
            found.add('old' if v == old else 'new' if v == new else 'default' if defaults(b2) else str(v))
            assert send(b2, 0xC0, 0, ms=200) is not None and any(s == 0x11 and x for s, x in send(b2, 0x90, 45, 100))
    assert found <= {'old', 'new', 'default'} and 'default' in found and 'new' in found


def test_every_single_bad_byte_or_value_makes_a_slot_empty(image):
    r = random.Random(77)
    good = random_values(r, 3)
    b = rom(image)
    before = values(b)

    def refused(data):
        b.ee.mem[48:48 + len(data)] = data
        send(b, 0xB0, 118, 1, ms=60)
        return values(b) == before and len(b.dsp.loads) == 2
    raw = B.slot_bytes(good)
    for i in range(len(raw)):
        for flip in (1 << r.randrange(8), r.randrange(1, 256)):
            bad = bytearray(raw)
            bad[i] ^= flip
            assert refused(bytes(bad)), (i, flip)
    for i, (a, top) in enumerate(B.SOUND):                   # a right checksum over a value out of its range
        for v in {top + 1, 0xFF, min(255, top + 60)}:
            bad = list(good)
            bad[i] = v
            assert refused(B.slot_bytes(bad)), (hex(a), v)
    assert refused(bytes([raw[0]]) + bytes([0x66] * 39)) and refused(bytes(40)) and refused(b'\xff' * 40)
    b.ee.mem[48:88] = raw
    send(b, 0xB0, 118, 1, ms=200)
    assert values(b) == good


@pytest.mark.parametrize('seed', range(6))
def test_garbage_in_the_slots(image, seed):
    """Random EEPROM, half of it with a good marker and checksum over random bytes: always a unit that plays."""
    r = random.Random(seed)
    ee = bytearray(eeprom(marker=ROM))
    for n in range(8):
        data = [r.randrange(256) if r.random() < 0.5 else r.randrange(top + 1) for _, top in B.SOUND]
        if r.random() < 0.3:
            data = [r.randrange(top + 1) for _, top in B.SOUND]
        ee[48 * n:48 * n + N + 2] = B.slot_bytes(data) if r.random() < 0.7 else bytes(r.randrange(256) for _ in range(N + 2))
    b = rom(image, bytes(ee))
    for _ in range(12):
        send(b, 0xB0, 118, r.randrange(8), ms=120)
        for v, (a, top) in zip(values(b), B.SOUND):
            assert 0 <= v <= top, hex(a)
        b.midi_in(bytes([0xB0, 104, r.choice([0, 127]), 0xF8, 0xF8]))
        b.run_ms(150)
    goto(b, 'Pr')                                            # the way back from the panel
    turn(b, -6)
    assert b.iram[PROG] == 0
    send(b, 0xB0, 104, 0)
    goto(b, 'LE')
    turn(b, 40, 20)
    assert b.dsp.coef[0x13] == B.voice_curves()[5][127]
    assert any(s == 0x11 and v for s, v in send(b, 0x90, 45, 100)) and b.max_sp <= 0xFB


def dense(b, ms, r, before=b'', mix=False):
    """Notes and CCs back to back at the full MIDI rate for ms, `before` sent first."""
    data = bytearray(before)
    while len(data) * 0.32 < ms:
        k = r.random() if mix else 0
        data += bytes([0x90, r.randrange(30, 70), r.choice([0, 100])]) if k < 0.6 else \
            bytes([0xB0, r.choice([70, 71, 75, 81]), r.randrange(128)])
    b.midi_in(bytes(data))
    b.run_ms(ms + 60)


@pytest.mark.parametrize('n', [0, 1, 2])
@pytest.mark.parametrize('running', [False, True])
def test_no_midi_byte_is_lost_in_a_save_or_a_load_of_the_same_program(image, n, running):
    r = random.Random(n)
    b = rom(image)
    busy = BusyEeprom(b)
    send(b, 0xC0, n, ms=300)
    if running:
        send(b, 0xB0, 104, 127)
    dense(b, 600, r, bytes([0xB0, 117, 3]))
    assert slot(b, 3) and b.iram[0x35] == 0
    dense(b, 200, r, bytes([0xB0, 118, 3]))
    settle(b)
    assert b.iram[0x35] == 0 and busy.missed == 0
    key(b, 'STORE')                                          # and with the page on show, turned through the slots
    b.midi_in(bytes(x for _ in range(120) for x in (0x90, 40 + r.randrange(20), r.choice([0, 100]))))
    for _ in range(12):
        b.wheel(r.choice([-1, 1]))
        b.run_ms(4)
    b.run_ms(60)
    assert b.iram[0x35] == 0 and b.max_sp <= 0xFB


@pytest.mark.parametrize('n,other', [(0, 1), (2, 0), (1, 4)])
def test_a_load_with_another_program_loses_no_more_than_a_program_change(image, n, other):
    r = random.Random(5)
    lost = []
    for msg in (bytes([0xC0, other]), bytes([0xB0, 118, 6])):
        v = random_values(r, other)
        v[index(0xD3)] = v[index(0xDA)] = 0                  # no LFOs: they cost time afterwards, whatever starts them
        b = rom(image, with_slots({6: v}))
        send(b, 0xC0, n, ms=300)
        dense(b, 250, random.Random(8), msg)
        b.run_ms(300)
        assert b.iram[PROG] == other
        lost.append(b.iram[0x35])
    assert lost[1] <= lost[0] + 2, lost


def test_requests_while_a_job_runs(image):
    b = rom(image)
    busy = BusyEeprom(b)
    a = values(b)
    b.midi_in(bytes([0xB0, 117, 1, 0xB0, 70, 9, 0xB0, 118, 1]))      # save, change, load: the load waits for the save
    settle(b)
    assert slot(b, 1) and values(b) == slot(b, 1) and busy.missed == 0
    goto(b, 'Ch')
    turn(b, 3)
    b.midi_in(bytes([0xB0, 117, 2]))                         # a setting written in the middle of a save
    b.run_ms(8)
    key(b, 'STORE', 0)
    settle(b)
    assert slot(b, 2) and b.ee.mem[0x3E8] == 4 and b.iram[0x39] == 4 and busy.missed == 0
    assert a[1:7] == values(b)[1:7]


@pytest.mark.parametrize('seed', range(10))
def test_fuzz(image, seed):
    """Random keys, wheel and MIDI with saves and loads among them, on a random EEPROM: nothing hangs, no value leaves its
    range, no stray DSP write, the stack in bounds, no page the program does not have, the settings untouched."""
    r = random.Random(1000 + seed)
    b = rom(image, with_slots({k: random_values(r) for k in range(8) if r.random() < 0.5}), ms=600)
    busy = BusyEeprom(b)
    codes = list(KC.values()) + [KC['STORE'], KC['ENGINE R'], KC['STORE'], 0x43, 0x13]
    for _ in range(260):
        k = r.random()
        n, loads = b.iram[PROG], len(b.dsp.loads)
        b.port.clear()
        if k < 0.3:
            b.press(r.choice(codes), ms=70, after_ms=r.choice([0, 30, 200]))
        elif k < 0.5:
            b.wheel(r.choice([-4, -1, 1, 2, 5]))
            b.run_ms(r.choice([5, 40, 330]))
        elif k < 0.6:
            b.midi_in(bytes([0xB0, r.choice([117, 118, 118]), r.randrange(8)]))
            b.run_ms(r.choice([1, 10, 60]))
        else:
            for _ in range(r.choice([1, 3])):
                b.midi_in(bytes(r.choice([
                    [0x90, r.randrange(128), r.choice([0, 90, 127])], [0x99, r.choice([36, 38, 42, 46, 49]), 120],
                    [0xB0, r.randrange(70, 117), r.randrange(128)], [0xB9, r.randrange(20, 81), r.randrange(128)],
                    [0xF8], [0xF8, 0xF8], [0xFA], [0xFB], [0xFC], [0xC0, r.randrange(6)],
                    [0xB0, 104, r.choice([0, 127])], [0xF0, 0, 0x20, 0x32, 0x20, 7, 0x48, 0, 0xF7]])))
            b.run_ms(r.choice([2, 20, 90]))
        if len(b.dsp.loads) == loads:
            bad = {s for s, _ in writes(b.port)} - B.program_reads(n)
            assert not bad, [hex(x) for x in bad]
        for v, (a, top) in zip(values(b), B.SOUND):
            assert 0 <= v <= top, (hex(a), v)
        assert b.iram[PAGE] < len(PAGES)
        b.take_tx()
    assert b.max_sp <= 0xFB, hex(b.max_sp)
    assert busy.missed == 0 and b.iram[0x35] == 0            # no EEPROM access lost, no MIDI byte
    settle(b)
    b.run_ms(1100)                                           # (a channel set by the wheel still to be written)
    assert b.iram[PAGE] in visible(b.iram[PROG])
    b.iram[0x39] = 1
    b.midi_in(bytes([0xFC, 0xB0, 104, 0, 0xB0, 123, 0, 0xC0, 0]))
    b.run_ms(400)
    assert any(s == 0x11 and v for s, v in send(b, 0x90, 45, 100))


# ---- what is on show decides -------------------------------------------------------------------

RC = P['rc']
A, Z = 0x24, 0x2A                                            # VALS: cutoff, waveform


def state(n, used):
    return BLANK, CH('P' if used else '-'), CH(str(n))


def on_slot(b, n):
    """The setups page with slot n on show, from wherever the panel is."""
    key(b, 'STORE', 60)
    turn(b, n)
    assert b.iram[PAGE] == RC and shown(b)[2] == CH(str(n))


def idle(b):
    b.run_ms(9500)
    assert shown(b) == IDLE3


@pytest.fixture
def rc3(image):
    """Slot 3 used and loaded, slot 0 used too, the display idle with rc as the last page."""
    r = random.Random(33)
    v = random_values(r, 0)
    v[index(0xD3)] = v[index(0xDA)] = 0
    v[index(A)], v[index(Z)], v[index(STEPMS)] = 20, 0, 70
    b = rom(image, with_slots({0: random_values(r, 0), 3: v}), ms=2000)
    on_slot(b, 3)
    key(b, 'ENGINE R', 400)
    assert values(b) == v
    idle(b)
    return b


@pytest.mark.parametrize('first', ['EFFECT', 'IN/OUT', 'VARIATION', None])
@pytest.mark.parametrize('wait', [20, 500, 900])
def test_store_never_saves_to_a_slot_that_is_not_on_show(rc3, first, wait):
    """Also during a message that came while the display was idle, with rc the last page: the first STORE shows slot 0."""
    b = rc3
    send(b, 0xB0, 70, 11)
    ee = bytes(b.ee.mem)
    if first:
        key(b, first, wait)
    key(b, 'STORE', 20)
    half, one, two = shown(b)                                # at once: the slot, and that it is used
    assert (half, one, two | 0x80) == state(0, True)         # (the beat may light the point)
    b.run_ms(500)
    assert bytes(b.ee.mem) == ee and b.iram[PAGE] == RC
    key(b, 'STORE', 450)
    assert shown(b) == SA and slot(b, 0) == values(b) and bytes(b.ee.mem[48:]) == ee[48:]


@pytest.mark.parametrize('gap', [20, 60, 200, 700, 1500, 6000])
def test_store_store_from_idle_is_slot_0(rc3, gap):
    b = rc3
    send(b, 0xB0, 70, 11)
    ee = bytes(b.ee.mem)
    key(b, 'STORE', gap)
    key(b, 'STORE', 450)
    assert slot(b, 0) == values(b) and values(b)[index(A)] == 11 and bytes(b.ee.mem[48:]) == ee[48:]


def test_store_during_the_label_or_a_message_shows_slot_0(rc3):
    b = rc3
    ee = bytes(b.ee.mem)
    b.wheel(1)                                               # rc woken by the wheel: its label
    assert shown(b) == LABEL(RC)
    key(b, 'STORE', 20)
    assert shown(b) == state(0, True)
    turn(b, 3)
    key(b, 'ENGINE R', 200)
    assert shown(b) == LD
    key(b, 'STORE', 20)
    assert shown(b) == state(0, True) and bytes(b.ee.mem) == ee
    key(b, 'EDIT B', 20)
    key(b, 'EDIT A', 20)
    assert shown(b) == LABEL(RC)
    key(b, 'STORE', 20)
    assert shown(b) == state(0, True) and bytes(b.ee.mem) == ee


@pytest.mark.parametrize('first', ['EFFECT', 'IN/OUT', None])
def test_the_load_key_loads_only_a_slot_on_show(rc3, first):
    """From the idle display (or a message on it) it is the waveform key, though rc was the last page."""
    b = rc3
    send(b, 0xB0, 70, 11)
    if first:
        key(b, first, 200)
    seed, loads = b.iram[BSEED], len(b.dsp.loads)
    assert b.iram[PAGE] == RC
    key(b, 'ENGINE R', 300)
    assert b.iram[Z] == 1 and b.iram[PAGE] == P['UA'] and shown(b)[:2] == VALUE(1)[:2]
    assert b.iram[A] == 11 and b.iram[BSEED] == seed and len(b.dsp.loads) == loads


def test_the_load_key_under_the_rc_label_or_a_message_shows_the_slot(rc3):
    b = rc3
    send(b, 0xB0, 70, 11)
    b.wheel(1)
    before = values(b)
    key(b, 'ENGINE R', 20)                                   # under the label
    assert shown(b) == state(3, True) and values(b) == before
    key(b, 'IN/OUT', 200)
    key(b, 'ENGINE R', 20)                                   # under " Go", over the page
    assert b.iram[PAGE] == RC and values(b) == before and shown(b)[1] == CH('P')
    key(b, 'ENGINE R', 200)
    assert b.iram[A] == 20                                   # loaded


def test_a_slot_stays_on_show_for_8_s(rc3):
    b = rc3
    on_slot(b, 3)
    send(b, 0xB0, 70, 11)
    b.run_ms(7600)
    assert shown(b) == state(3, True)
    b.run_ms(500)
    assert shown(b) == IDLE3
    on_slot(b, 3)
    b.run_ms(5000)
    key(b, 'ENGINE R', 300)                                  # hesitated: still a load
    assert b.iram[A] == 20 and b.iram[Z] == 0


@pytest.mark.parametrize('at', [*range(7500, 8101, 50)])
@pytest.mark.parametrize('k,n,word_', [('STORE', 3, SA), ('ENGINE R', 3, LD), ('ENGINE R', 5, NO)])
def test_the_result_is_always_shown(rc3, at, k, n, word_):
    """However late in the slot's time on show the key comes: the job is done and says so, or the press only wakes."""
    b = rc3
    on_slot(b, n)
    ee, w = bytes(b.ee.mem), b.ee.writes
    b.dlog.clear()
    b.run_ms(at - 60 - 70)
    b.press(KC[k], ms=70, after_ms=450)
    seen = [f for _, f in frames(b.dlog)]
    if b.iram[PAGE] == RC and not (k == 'STORE' and shown(b)[2] == CH('0')):
        assert word_ in seen, (at, seen)
        b.run_ms(1900)
        assert shown(b) == state(n, n == 3)                  # and the slot again after it
    else:
        assert b.ee.writes == w and bytes(b.ee.mem) == ee and at > 7900


def test_a_failed_save_says_so_from_another_page(rc3):
    """STORE, then another page before the save is over."""
    b = rc3
    for broken, want in ((False, SA), (True, NO)):
        on_slot(b, 1)
        pins = b.ee.pins
        if broken:
            def worn(scl, sda):
                pins(scl, sda)
                b.ee.mem[48 + 5] = 0xFF
            b.ee.pins = worn
        key(b, 'STORE', 20)
        b.dlog.clear()
        key(b, 'EDIT B', 400)
        assert want in [f for _, f in frames(b.dlog)] and b.iram[PAGE] == RC + 1
        b.ee.pins = pins
        idle(b)


@pytest.mark.parametrize('page', ['Pr', 'CU', 'rc', 'tE', 'Ch'])
@pytest.mark.parametrize('k', ['IN/OUT', 'EFFECT', 'VARIATION'])
def test_the_wheel_only_wakes_after_a_message_from_idle(image, page, k):
    b = rom(image, ms=2000)
    goto(b, page)
    idle(b)
    b.dlog.clear()
    key(b, k, 300)
    before, ee, loads = values(b), bytes(b.ee.mem), len(b.dsp.loads)
    for _ in range(5 if page != 'Pr' else 20):               # one movement (on Pr: however long)
        b.wheel(1)
        b.run_ms(50)
    assert values(b) == before and len(b.dsp.loads) == loads and shown(b)[:2] == LABEL(P[page])[:2]
    b.run_ms(1100)
    assert values(b) == before and bytes(b.ee.mem) == ee
    if page in ('Pr', 'CU'):
        b.wheel(1)
        b.run_ms(60)
        assert values(b) != before                           # awake now


def test_a_message_from_idle_goes_back_to_idle(image):
    b = rom(image, ms=2000)
    goto(b, 'CU')
    idle(b)
    b.dlog.clear()
    key(b, 'EFFECT', 300)
    n = b.iram[BSEED]
    key(b, 'EFFECT', 2500)
    assert [f for _, f in frames(b.dlog)] == [IDLE3, random_number(n), random_number(b.iram[BSEED]), IDLE3]


@pytest.mark.parametrize('gap', [15, 60, 120, 400])
def test_a_movement_under_way_does_not_change_the_program_after_a_forced_jump(image, gap):
    b = rom(image, ms=2000)
    goto(b, 'CU')
    for i in range(30):
        if i == 6:
            b.midi_in(bytes([0xC0, 2]))
        b.wheel(1)
        b.run_ms(gap)
    assert b.iram[PROG] == 2 and b.iram[PAGE] == P['Pr'] and len(b.dsp.loads) == 3
    b.run_ms(900)
    b.wheel(1)
    b.run_ms(100)
    assert b.iram[PROG] == 3                                 # rested: the wheel works


# ---- Continue, a key at power-on, a load with LFOs --------------------------------------------------------------------------

@pytest.mark.parametrize('silence', [100, 300, 1000, 5000])
@pytest.mark.parametrize('before', [6, 7, 9, 12, 13])
def test_continue_waits_for_the_masters_clock(image, silence, before):
    """The step played next is the next one, on the clock it is due, and the tempo is not measured across the silence."""
    b = rom(image)
    send(b, 0xFA, ms=5)
    steps = clocks(b, before)
    b.midi_in(b'\xfc')
    b.run_ms(silence)
    tempo = b.iram[STEPMS]
    b.midi_in(b'\xfb')
    b.run_ms(100)
    assert b.iram[SEQSP] & 15 == steps[-1][1]
    due = [i for i in range(1, 19) if (before + i) % 6 == 1]
    assert [(i, s) for i, s, _ in clocks(b, 18)] == [(i, steps[-1][1] + 1 + k) for k, i in enumerate(due)]
    assert abs(b.iram[STEPMS] - 120) <= 3 and abs(tempo - 120) <= 3


def test_continue_without_any_clock_runs_on_the_internal_one(image):
    b = rom(image)
    send(b, 0xFB, ms=200)
    assert b.iram[SEQSP] & 15 == 15
    b.run_ms(100)
    assert b.iram[SEQSP] & 15 == 0


@pytest.mark.parametrize('name', list(KC))
@pytest.mark.parametrize('held', [70, 1000, 2600])
def test_a_key_held_at_power_on_gives_the_defaults_and_nothing_else(image, name, held):
    r = random.Random(5)
    v = random_values(r, 3)
    ee = with_slots({0: v})
    b = traced(power_on(image, ee))
    b.key = KC[name]
    b.run_ms(held)
    b.key = 0
    b.run_ms(2800 - held)
    ref = rom(image, ms=2800)
    assert defaults(b) and b.iram[UIMODE] == 0 and b.iram[PAGE] == 0 and shown(b) == IDLE3
    assert all(b.iram[a] == ref.iram[a] for a, _ in B.SOUND) and b.dsp.coef[:0x60] == ref.dsp.coef[:0x60]
    assert bytes(b.ee.mem) == ee and len(b.dsp.loads) == 2
    key(b, 'IN/OUT')                                         # the keys work after it
    assert b.iram[SEQF] & 1


@pytest.mark.parametrize('n', range(5))
@pytest.mark.parametrize('t1,t2', [(75, 37), (75, 100), (100, 75), (0, 75)])
def test_no_midi_byte_is_lost_in_a_load_with_both_lfos_on(image, n, t1, t2):
    b = rom(image)
    send(b, 0xC0, n, ms=300)
    send(b, *(x for cc, v in ((106, 30), (107, 90), (108, 50), (109, t1), (111, 90), (112, 60), (113, t2), (114, 60))
              for x in (0xB0, cc, v)), ms=60)
    send(b, 0xB0, 117, 3, ms=600)
    send(b, 0xB0, 104, 127)
    worst = 0
    r = random.Random(n)
    data = bytearray([0xB0, 118, 3])
    while len(data) * 0.32 < 500:
        data += bytes([0x90, r.randrange(30, 70), r.choice([0, 100])])
    b.midi_in(bytes(data))
    for _ in range(5600):
        b.run_ms(0.1)
        worst = max(worst, (b.iram[0x19] - b.iram[0x1A]) & 0x3F)
    settle(b)
    assert b.iram[0x35] == 0 and worst <= 58, worst
    assert values(b) == slot(b, 3) and b.max_sp <= 0xFB


# ---- the tempo page at its ends; the monitor's ops 06 and 08 -------------------------------------------------------------------

@pytest.mark.parametrize('ms', [50, 55, 62, 70, 74, 75])
def test_a_clockwise_step_above_199_bpm_never_slows(image, ms):
    """From CC 105 or a MIDI clock the tempo can lie above what the page shows (199): clockwise leaves it."""
    b = rom(image, ms=2000)
    goto(b, 'tE')
    b.run_ms(900)
    b.iram[STEPMS] = ms
    b.run_ms(20)
    assert shown(b) == VALUE(199)
    turn(b, 3)
    turn(b, 5, 20)
    assert b.iram[STEPMS] == ms and shown(b) == VALUE(199)
    turn(b, -1)
    assert b.iram[STEPMS] == 76 and shown(b) == VALUE(round(15000 / 76))


def test_every_tempo_step_goes_its_way(image, built):
    """virt_set for every STEPMS and every value the wheel can bring: up never slower, down never faster, and always a change
    short of the ends."""
    from test_fw303 import S, run_sub
    b = power_on(image, eeprom())
    page = [p.label for p in PAGES].index('tE')
    bpm = lambda m: min(199, max(60, round(15000 / m)))
    for m in range(50, 251):
        now = bpm(m)
        for n in (-150, -40, -4, -2, -1, 0, 1, 2, 4, 40, 150):
            new = min(199, max(0, now + n))
            b.iram[PAGE], b.iram[STEPMS] = page, m
            run_sub(b, S(built[1], 'virt_set'), regs={6: new})
            got = b.iram[STEPMS]
            assert 50 <= got <= 250 and (got <= m if n > 0 else got >= m if n < 0 else got == m), (m, n, got)
            if n > 0 and now < 199 or n < 0 and now > 60:
                assert got != m, (m, n)
            if abs(n) > 1 and 60 <= new <= 199 and new != now:
                assert abs(got - 15000 / new) <= 1.5, (m, n, got)


@pytest.mark.parametrize('n', range(5))
def test_op_08_gives_the_whole_default_sound(image, n):
    """All a setup holds but the program, which stays; the sequencer runs on, nothing hangs."""
    b = rom(image, with_slots({2: random_values(random.Random(70 + n), n)}))
    ref = rom(image)
    send(b, 0xB0, 118, 2, ms=300)
    send(b, 0xB0, 104, 127, 0x90, 45, 100, ms=50)
    assert values(b) != values(ref)
    send(b, 0xF0, 0, 0x20, 0x32, 0, 7, 0x48, 8, 0xF7, ms=200)
    assert values(b) == [n, *values(ref)[1:]] and b.iram[SEQF] & 1
    b.midi_in(bytes([0xB0, 104, 0, 0x80, 45, 0]))
    b.run_ms(50)
    b.port.clear()
    b.run_ms(600)
    assert writes(b.port) == []                              # the LFOs are off
    send(ref, 0xC0, (n + 1) % 5, 0xC0, n, ms=200)
    assert params(b) == params(ref)
    assert send(b, 0x90, 45, 100, 0x99, 38, 100) == send(ref, 0x90, 45, 100, 0x99, 38, 100)


@pytest.mark.parametrize('n', range(5))
def test_op_06_is_refused_without_a_303_voice(image, n):
    b = rom(image)
    send(b, 0xC0, n, ms=100)
    b.take_tx()
    ws = send(b, 0xF0, 0, 0x20, 0x32, 0, 7, 0x48, 6, 0x10, 60, 1, 0xF7)
    reply = b.take_tx()
    if n in (2, 4):
        assert ws == [] and reply[7:] == bytes([0x7F, 6, 0xF7])
    else:
        assert {s for s, _ in ws} == {0x10, 0x11} and reply[7:] == bytes([0x46, 0x10, 60, 1, 0xF7])
