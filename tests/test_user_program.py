"""Program 5: a DSP program stored in the EEPROM (user_program.py makes the bytes). mono101.json is the test case: a program of 155
instructions with three presets."""
import json
import pathlib
import random
import re

import numpy as np
import pytest

import build_fw303 as B
import mon
import tms57002asm
import tms57002sim as sim
import user_program as U
from test_board import lost, traffic
from test_fw303 import LABEL, LOAD, PAGE, PAGES, VALUE, ask, boot, built, eeprom, image, power_on, shown, traced, visible, writes  # noqa: F401
from test_ux import KC, P, SEQF, SEQSP, clocks, goto, index, key, params, random_values, rom, send, settle, slot, turn, values, with_slots

M = json.loads((pathlib.Path(__file__).parent / 'mono101.json').read_text())
WORDS = [int(w, 16) for w in M['program']]
PRESETS = {n: {int(k, 16): int(v, 16) for k, v in c.items()} for n, c in M['presets'].items()}
LDIX, PROG = 0x53, 0x79
SAW = """st0 diri plri diro plro sel m=2
st1 movm
raom
lacc c(12)
add c(10),a
sacc c(12)
mpy c(11),a
nop
add c(16),m
mpy c(2c),a
nop
nop
domh so0_l
domh so0_r
bioz 10
lacc c(ff)
lcaa
lpc c*
idle
"""


def stored(name='bass'):
    return U.build('MONO101', WORDS[2:], PRESETS[name])


def with_program(data, slots=None, marker=0xFF):
    ee = bytearray(with_slots(slots or {}, marker=marker))
    ee[U.BASE:U.BASE + len(data)] = data
    return bytes(ee)


def largest():
    """616 bytes, of many coefficients: the longest there can be."""
    r = random.Random(1)
    return U.build('LARGEST', [r.randrange(1 << 24) for _ in range(5)], {k: r.randrange(1, 1 << 32) for k in range(0x20, 0x20 + 117)})


def longest():
    """200 instructions, no coefficient, nearly all of them the kind that rm_word takes longest over: c(xx) of a slot in the map."""
    return U.build('LONGEST', [0x480510] * 195 + WORDS[-5:], {})


def is_mono(b, name='bass'):
    """The DSP has the stored program and every slot its stored value or 0 (0xFF: the host read's)."""
    want = [PRESETS[name].get(k, 0) for k in range(0xFF)]
    return b.dsp.loads[-1] == WORDS + [0] * (258 - len(WORDS)) and b.dsp.coef[:0xFF] == want


def ok(b):
    return bool(b.iram[0x23] & 2)


@pytest.fixture
def b(image):
    return rom(image, with_program(stored()))


# ---- the stored form ----------------------------------------------------------------------------------------------------

def test_the_set_up_words_are_the_usual_ones():
    assert WORDS[:2] == U.SETUP_WORDS and len(WORDS) == 157
    assert all(B.program_words(n)[:2] == U.SETUP_WORDS for n in range(5))


@pytest.mark.parametrize('name', list(PRESETS))
def test_build_and_parse(name):
    data = stored(name)
    assert len(data) == 16 + 3 * 155 + 5 * sum(v != 0 for v in PRESETS[name].values()) <= U.SIZE
    assert U.parse(data.ljust(616, b'\xff')) == ('MONO101', WORDS[2:], {k: v for k, v in sorted(PRESETS[name].items()) if v})
    assert len(largest()) == U.SIZE - 0 and U.BASE + U.SIZE == U.END == 0x3E8
    with pytest.raises(ValueError):
        U.build('x', [0] * 201, {})


def test_the_manuals_example():
    """The worked example in MANUAL.md is what the helper makes, and it plays."""
    w = tms57002asm.assemble(SAW)
    assert w[:2] == U.SETUP_WORDS
    data = U.build('SAW', w[2:], {0x2C: 0x40000000})
    text = (pathlib.Path(__file__).parents[1] / 'MANUAL.md').read_text(encoding='utf-8')
    at = text.index('### A worked example')
    text = text[:text.index('\n## ', at)]
    rows = re.findall(r'^\| 0x([0-9A-F]{3})[^|]*\| `([0-9A-F ]+)` \|', text[at:], re.M)
    assert b''.join(bytes.fromhex(h) for _, h in rows) == data
    where = U.BASE
    for a, h in rows:
        assert int(a, 16) == where, a
        where += len(bytes.fromhex(h))
    frames = [bytes.fromhex(m) for m in re.findall(r'`(F0 00 20 32 7F 07 48 02 [0-9A-F ]+ F7)`', text[at:])]
    assert frames == [U.store(data)[i] for i in (0, 1, -1)]


# ---- the switch ---------------------------------------------------------------------------------------------------------

def test_program_change_5(b):
    assert ok(b) and b.iram[PROG] == 0
    n = len(b.dsp.loads)
    b.port.clear()
    b.midi_in(bytes([0xC0, 5]))
    b.run_ms(300)
    assert b.iram[PROG] == 5 and len(b.dsp.loads) == n + 2 and is_mono(b)
    helper = [*WORDS[:2], *(0x480500 | k for k in range(255)), 0xFC4000]    # reads every slot, so that what is written now lands
    first, prog = (LOAD(b''.join(w.to_bytes(3, 'big') for w in p).ljust(774, b'\0')) for p in (helper, WORDS))
    assert b.port[:776] == first and b.port[-776:] == prog
    listed = [(k, v) for k, v in sorted(PRESETS['bass'].items()) if v]
    assert writes(b.port[776:-776]) == [(k, 0) for k in range(0xFE, -1, -1)] + listed
    assert len(b.port) == 2 * 776 + 7 * (255 + len(listed))                 # nothing else, before, between or after
    b.port.clear()
    b.midi_in(bytes([0xC0, 5]))                                             # it runs already
    b.run_ms(300)
    assert b.port == []
    b.midi_in(bytes([0xC0, 0]))
    b.run_ms(100)
    ref = rom_like(b)
    assert b.iram[PROG] == 0 and b.dsp.loads[-1] == ref.dsp.loads[-1]
    assert {k: b.dsp.coef[k] for k in B.program_reads(0)} == {k: ref.dsp.coef[k] for k in B.program_reads(0)}


def rom_like(b):
    return rom(bytes(b.code[:0x8000]))


def test_it_plays_and_takes_notes_ccs_and_the_sequencer_as_program_0(image, b):
    """... as far as it reads the slots: the others are left out."""
    ref = rom(image)
    read = tms57002asm.reads(WORDS[2:])

    def same(ref):
        return [(s, v) for s, v in ref if s in read]
    for x in (b, ref):
        send(x, 0xB0, 86, 0)
    send(b, 0xC0, 5, ms=300)
    for msg in ([0x90, 45, 100], [0x90, 47, 90], [0x80, 47, 0], [0x99, 36, 100], [0xB9, 20, 5], [0xB0, 70, 9], [0xB0, 74, 40],
                [0xB0, 86, 77], [0xB0, 90, 70], [0xB0, 92, 50], [0xB0, 95, 11], [0xB0, 89, 0], [0xB0, 87, 5],
                [0xB0, 102, 3], [0xB0, 88, 127], [0xB0, 88, 0]):
        assert send(b, *msg) == same(send(ref, *msg)), msg
    for x in (b, ref):
        x.port.clear()
        x.midi_in(bytes([0xB0, 104, 127]))
        x.run_ms(2200)
        x.midi_in(bytes([0xB0, 104, 0]))
        x.run_ms(60)
    assert writes(b.port) == same(writes(ref.port)) and len(writes(b.port)) > 40


@pytest.mark.parametrize('name', list(PRESETS))
def test_the_sound_is_the_stored_one(image, name):
    """The DSP simulator with the coefficients the unit wrote, a note's included, against the preset itself."""
    b = rom(image, with_program(stored(name)))
    send(b, 0xC0, 5, ms=300)
    assert is_mono(b, name)
    ws = send(b, 0x90, 45, 100)
    coefs = {**PRESETS[name], **dict(ws)}
    assert {k: b.dsp.coef[k] for k in range(0xFF)} == {k: coefs.get(k, 0) for k in range(0xFF)}
    s = sim.Sim(WORDS + [0] * (258 - len(WORDS)), {**{k: 0 for k in range(256)}, **coefs, 0xFF: 0xFB000000})
    y = np.array(list(s.run(6000)), dtype=float) / 2 ** 23
    assert 0.02 < abs(y[:, 0]).max() <= 1 and (y[:, 0] == y[:, 1]).all()


def test_panel_pages(b):
    b.run_ms(1000)
    goto(b, 'Pr')
    b.run_ms(900)
    turn(b, 5)
    b.run_ms(300)
    assert b.iram[PROG] == 5 and shown(b) == VALUE(5) and is_mono(b)
    assert visible(5) == visible(0) and [PAGES[i].label for i in range(len(PAGES)) if i not in visible(5)] == ['dP', 'bo']
    for i in visible(5):
        key(b, 'EDIT B')
        assert b.iram[PAGE] in visible(5)
    key(b, 'EQ LO')
    b.port.clear()
    turn(b, 1)
    v = b.iram[0x24]
    assert writes(b.port) == [(0x14, B.voice_curves()[0][v])]               # (it does not read the raw value, c(20))
    key(b, 'ENGINE R')
    assert b.dsp.coef[0x36] == 0x7FFFFFFF
    key(b, 'VARIATION')                                                     # no drums
    assert b.iram[0xC5] == 0
    goto(b, 'Pr')
    b.run_ms(900)
    turn(b, 1)
    assert b.iram[PROG] == 6
    turn(b, -1)
    assert b.iram[PROG] == 5
    turn(b, -1)
    assert b.iram[PROG] == 4


def test_nothing_stored_nothing_to_choose(image):
    b = rom(image, ms=2000)
    assert not ok(b)
    n = len(b.dsp.loads)
    send(b, 0xC0, 5, ms=300)
    assert b.iram[PROG] == 0 and len(b.dsp.loads) == n
    goto(b, 'Pr')
    b.run_ms(900)
    turn(b, 4)
    assert b.iram[PROG] == 4 and shown(b) == VALUE(4)
    turn(b, 1)                                                              # passed over
    assert b.iram[PROG] == 6 and shown(b) == VALUE(6)
    turn(b, -1)
    assert b.iram[PROG] == 4 and shown(b) == VALUE(4)
    n = len(b.dsp.loads)
    send(b, 0xC0, 5, ms=300)
    send(b, 0xC0, 11, ms=300)
    assert b.iram[PROG] == 4 and len(b.dsp.loads) == n


def test_how_long_it_blocks(image, built):
    """The time the main loop is away, and what the receive ring does meanwhile. SOURCE.md and MANUAL.md name these."""
    took = {}
    for name, data in (('mono101', stored('lead')), ('largest', largest()), ('longest', longest())):
        b = rom(image, with_program(data))
        assert ok(b)
        log = []
        main = built[1]['main']
        b.hooks[main] = lambda b: log.append(b.cycles)
        b.midi_in(bytes([0xC0, 5]))
        b.run_ms(400)
        took[name] = max(y - x for x, y in zip(log, log[1:])) / 1000
        assert b.iram[PROG] == 5
    print(took)
    assert took['mono101'] < 185 and max(took.values()) < 191, took                       # SOURCE.md's 190


def test_what_arrives_meanwhile_is_played_after_it(b):
    """Up to 63 bytes wait in the ring."""
    msg = bytes(x for i in range(20) for x in (0xB0, 70, i)) + bytes([0x90, 45, 100])
    b.midi_in(bytes([0xC0, 5]) + msg)
    b.run_ms(400)
    assert lost(b) == 0 and b.dsp.coef[0x14] == B.voice_curves()[0][19] and b.dsp.coef[0x11] == 100 << 24 | 0xFFFFFF


@pytest.mark.parametrize('ms', [10, 20])
def test_the_sequencer_keeps_its_place(b, ms):
    """The block is longer than a 16th: with MIDI clock the steps in it are passed over, on the internal clock they are late."""
    b.midi_in(b'\xfa')
    seen = clocks(b, 13, ms)
    assert seen[-1][1] == 2
    clocks(b, 60, ms, at={1: [0xC0, 5]})
    assert b.iram[PROG] == 5 and is_mono_program(b)
    assert b.iram[SEQSP] & 15 == (13 + 60 - 1) // 6 % 16
    b.midi_in(b'\xfc')                                                      # started behind the block: from step 1, on the clock
    b.run_ms(50)
    clocks(b, 5, ms)
    b.midi_in(bytes([0xC0, 0]))
    b.run_ms(30)
    n = sum(clocks(b, 30, ms, at={1: [0xC0, 5, 0xB0, 104, 127]})[:1], ())
    assert n[1] == 0 and n[0] % 6 == 1 and n[0] > 6, n                       # (78 clocks came before: the next is a 16th)
    b.midi_in(b'\xfc')
    b.run_ms(1000)
    b.midi_in(bytes([0xC0, 0, 0xB0, 104, 127]))
    b.run_ms(1000)
    at = []
    b.watch[SEQSP] = at
    b.midi_in(bytes([0xC0, 5]))
    b.run_ms(3000)
    steps = [v & 15 for _, v in at]
    steps = [y for x, y in zip([None, *steps], steps) if x != y and y]
    assert all((y - x) % 16 in (1, 2) for x, y in zip(steps, steps[1:]))    # (0 is also what seq_step clears it to)
    assert b.max_sp <= 0xFB


def test_continue_and_stop_in_the_block(b):
    """The master's 16ths before a Continue do not count, those before a Stop do; both within the switch, as outside of it."""
    def place(msg, before, event, after):
        b.midi_in(b'\xfa')
        b.run_ms(5)
        clocks(b, 25)
        b.midi_in(b'\xfc')
        b.run_ms(5)
        clocks(b, 2)
        send(b, 0xC0, 0)
        assert b.iram[SEQSP] & 15 == 4
        if event == 0xFC:
            b.midi_in(b'\xfa')
            b.run_ms(5)
            clocks(b, 13)
            assert b.iram[SEQSP] & 15 == 2
        b.midi_in(bytes(msg))
        for i in range(before):
            b.midi_in(b'\xf8')
            b.run_ms(20)
        b.midi_in(bytes([event]))
        for i in range(after):
            b.midi_in(b'\xf8')
            b.run_ms(20)
        b.run_ms(30 if event == 0xFB else 300)
        return b.iram[SEQSP] & 15
    assert [place([0xC0, n], 7, 0xFB, 6) for n in (1, 5)] == [5, 5]
    assert [place([0xC0, n], 7, 0xFC, 0) for n in (1, 5)] == [3, 3]
    assert [place([0xC0, n], 7, 0xFC, 13) for n in (1, 5)] == [3, 3]        # clocks after the Stop do not


def test_a_stop_and_a_start_in_the_block(b):
    send(b, 0xFA, ms=5)
    clocks(b, 30)
    b.midi_in(bytes([0xC0, 5]))
    b.run_ms(20)
    b.midi_in(b'\xfc\xfa')
    clocks(b, 13, 10)
    b.run_ms(100)
    assert b.iram[PROG] == 5 and b.iram[SEQSP] & 15 == 2 and b.iram[SEQF] & 1


@pytest.mark.parametrize('msg', [[0xC0, 5], [0xC0, 5, 0, 5], [0xC0, 5, 1, 5, 1]])
def test_switches_one_after_the_other_keep_the_internal_tempo(image, msg):
    """seq_poll counts the milliseconds in a byte: no two long loads without it in between."""
    b = rom(image, with_program(largest()))
    send(b, 0xB0, 105, 46, 0xB0, 104, 127, ms=1000)
    ms, step = b.iram[0x12], b.iram[SEQSP] & 15
    b.midi_in(bytes(msg))
    b.run_ms(25 * ms)
    assert (b.iram[SEQSP] - step) % 16 == 25 % 16


@pytest.mark.parametrize('every', [1, 2, 3, 0.7])
@pytest.mark.parametrize('extra', [0, 1])
def test_an_overflow_never_makes_other_messages(image, every, extra):
    """A knob in running status over the switch: bytes are lost, an odd number of them too. What was sent is CC 74 and nothing else: no
    setup saved, no sequencer started, the program stays; and after the next status byte all is well."""
    ee = with_program(stored(), {k: random_values(random.Random(k), 0) for k in range(8)})
    b = rom(image, ee)
    before = {a: b.iram[a] for a in [*range(0x24, 0x35), SEQF, SEQSP] if a != 0x24 + 4}
    b.midi_in(bytes([0xC0, 5, *[0xB0] * (1 + extra)]))                      # (one more: another number of bytes is lost)
    sweep = [*range(127, 0, -1), *range(128)]
    for v in sweep:
        b.midi_in(bytes([74, v]))
        b.run_ms(every)
    b.run_ms(1500)
    assert lost(b) > 0 and bytes(b.ee.mem) == ee and b.iram[PROG] == 5
    assert {a: b.iram[a] for a in before} == before
    send(b, 0xB0, 74, 33)
    assert b.iram[0x24 + 4] == 33


def test_an_overflow_inside_sysex_drops_the_frame(b):
    """The frame that lost bytes is not answered and does nothing; the next one is."""
    ee = bytes(b.ee.mem)
    b.midi_in(bytes([0xC0, 5]) + bytes([0xB0, 70, 9]) * 19 + mon.poke(mon.EEPROM, 0x10, b'\1\2\3\4') * 2)
    b.run_ms(600)
    assert lost(b) > 0 and mon.replies(b.take_tx()) == [] and bytes(b.ee.mem) == ee and b.iram[0x24] == 9
    assert ask(b, mon.ping())[0] == 0x40


def test_a_removed_program_that_runs_stays_until_another_one(b):
    send(b, 0xC0, 5, ms=300)
    goto(b, 'Pr')
    b.run_ms(900)
    ask(b, U.remove(), ms=100)
    assert not ok(b) and b.iram[PROG] == 5 and shown(b) == VALUE(5)
    turn(b, -1)
    assert b.iram[PROG] == 4
    turn(b, 1)
    assert b.iram[PROG] == 6


def test_what_the_check_does_not_look_at(image):
    """MANUAL.md: byte 5, the name, a slot FF (the host read's own: set anew at each read), the instructions themselves."""
    d = bytearray(stored()[:-2])
    d[5:14] = bytes(range(0xF0, 0xF9))
    d[14 + 3 * 155] = 0xFF
    data = bytes(d) + U.sums(d)
    b = rom(image, with_program(data))
    assert ok(b)
    send(b, 0xC0, 5, ms=300)
    assert b.iram[PROG] == 5 and is_mono_program(b)
    assert mon.parse(ask(b, mon.peek(mon.DSP, 4 * 0x2C, 4)))['data'] == PRESETS['bass'].get(0x2C, 0).to_bytes(4, 'big')


def is_mono_program(b):
    return b.dsp.loads[-1] == WORDS + [0] * (258 - len(WORDS))


def test_no_stray_panel_value_after_it(image):
    """A delay tied to the tempo and FX mode from program 0 do not change the stored sound; an LFO goes on, as in program 0."""
    b = rom(image, with_program(stored()))
    send(b, 0xB0, 114, 90, 0xB0, 87, 100, 0xB0, 88, 127, 0x90, 45, 100, ms=100)
    b.midi_in(bytes([0xC0, 5]))
    b.run_ms(1000)
    assert is_mono(b) and not b.iram[SEQSP] & 0x80 and b.iram[0x7F] == 0 and not b.iram[0x20] & 2
    send(b, 0xB0, 105, 100, ms=100)                                         # another tempo: now it is written
    assert b.dsp.coef[0x48] != PRESETS['bass'][0x48]
    send(b, 0xB0, 108, 40, 0xB0, 107, 90)
    assert {s for s, _ in send(b, 0xFE, ms=200)} == {0x14}
    send(b, 0xB0, 109, 66, ms=100)                                          # a drum decay: no drums here
    assert send(b, 0xFE, ms=200) == []


# ---- damaged ----------------------------------------------------------------------------------------------------------------

def test_any_wrong_byte_makes_it_none(image, built):
    """Through the firmware's own check, one flipped bit or another byte at every place; and wrong counts with right sums."""
    good = stored()
    b = rom(image, with_program(good))
    r = random.Random(2)

    def good_after(data):
        b.ee.mem[U.BASE:U.BASE + len(data)] = data
        ask(b, mon.poke(mon.EEPROM, U.BASE, data[:1]), ms=250)
        return ok(b)
    assert good_after(good)
    for i in [*range(14), *r.sample(range(14, len(good) - 2), 12), len(good) - 2, len(good) - 1]:
        bad = bytearray(good)
        bad[i] ^= 1 << r.randrange(8)
        assert not good_after(bytes(bad)), i
    for n, m, size in ((201, 0, 603), (0, 5, 25), (155, 28, 605), (255, 255, 2040)):       # too long, or no instruction
        head = b'P5' + bytes([1, n, m, 0]) + bytes(8)
        body = bytes(size)
        b.ee.mem[0x3E8:0x3EC] = bytes([1, 0, 3, 3])
        data = (head + body + U.sums(head + body))[:616]
        assert not good_after(data), (n, m)
    assert good_after(good)
    assert U.parse(bytes(b.ee.mem[U.BASE:U.END])) is not None


def test_garbage_is_never_a_program(image):
    r = random.Random(3)
    for ee in (b'\xff' * 616, b'\x66' * 616, bytes(616), b'P5\x01' + bytes(r.randrange(256) for _ in range(613)),
               b'P5\x01\xc8\x00' + bytes(611)[:-2] + b'\x01\x01'):
        b = rom(image, with_program(ee))
        assert not ok(b) and U.parse(ee) is None and b.iram[PROG] == 0 and len(b.dsp.loads) == 2


@pytest.mark.parametrize('how', ['before', 'instruction', 'coefficient'])
def test_damaged_since_it_was_checked(b, how):
    """It was good at power-on and is not when it is wanted: program 0 with its own values, and 5 is gone from the choice."""
    b.ee.mem[U.BASE + {'before': 3, 'instruction': 100, 'coefficient': 14 + 3 * 155 + 7}[how]] ^= 0x11
    send(b, 0xB0, 70, 33)
    b.midi_in(bytes([0xC0, 5]))
    b.run_ms(400)
    assert not ok(b) and b.iram[PROG] == 0 and b.dsp.loads[-1][:237] == B.program_words(0)[:237]
    assert b.dsp.coef[0x14] == B.voice_curves()[0][33] and b.dsp.coef[0x40] == B.V303_CONST(0x40) & 0xFFFFFFFF
    n = len(b.dsp.loads)
    send(b, 0xC0, 5, ms=300)
    assert len(b.dsp.loads) == n and any(s == 0x11 and v for s, v in send(b, 0x90, 45, 100))


# ---- storing it ----------------------------------------------------------------------------------------------------------------

def test_stored_by_sysex(image):
    """The host's messages one after the other, on a unit that has another one and runs it; broken off at any point there is none."""
    b = rom(image, with_program(stored('lead')))
    send(b, 0xC0, 5, ms=300)
    data = stored('squelch')
    frames = U.store(data)
    for i, m in enumerate(frames):
        r = ask(b, m, ms=250 if i == len(frames) - 1 else 50)
        assert r[0] == 0x42
        assert ok(b) == (i == len(frames) - 1), i
    assert bytes(b.ee.mem[U.BASE:U.BASE + len(data)]) == data and bytes(b.ee.mem[0x3E8:0x3EC]) == bytes([1, 0, 3, 3])
    assert is_mono(b, 'lead') and b.iram[PROG] == 5                          # what runs, runs on
    send(b, 0xC0, 5, ms=300)                                                # and the same number now loads the new one
    assert is_mono(b, 'squelch')
    ask(b, U.remove(), ms=100)
    assert not ok(b)
    send(b, 0xC0, 0, ms=100)
    send(b, 0xC0, 5, ms=300)
    assert b.iram[PROG] == 0


def test_a_poke_elsewhere_costs_no_check(b, built):
    calls = []
    b.hooks[built[1]['p5_check']] = lambda b: calls.append(1)
    for a, want in ((0x000, 0), (0x0FF, 0), (0x180, 1), (0x3E7, 1), (0x3E8, 0), (0x3F9, 0)):
        calls.clear()
        ask(b, mon.poke(mon.EEPROM, a, bytes(b.ee.mem[a:a + 1])), ms=250)
        assert len(calls) == want and ok(b), hex(a)


# ---- setups, power-on, the other ways a program is loaded ------------------------------------------------------------------

def test_in_a_setup(image):
    b = rom(image, with_program(stored()))
    send(b, 0xC0, 5, ms=300)
    send(b, 0xB0, 102, 4, 0xB0, 92, 99, 0xB0, 70, 100)
    send(b, 0xB0, 117, 2, ms=1)
    settle(b)
    assert slot(b, 2)[0] == 5 and bytes(b.ee.mem[U.BASE:U.BASE + 16]) == stored()[:16]
    mine = values(b)
    n = len(b.dsp.loads)
    send(b, 0xB0, 118, 2, ms=1)                                             # the program that runs: as it is stored again
    settle(b)
    b.run_ms(200)
    assert len(b.dsp.loads) == n + 2 and is_mono(b) and values(b) == mine
    send(b, 0xC0, 1, ms=300)
    send(b, 0xB0, 118, 2, ms=1)
    settle(b)
    b.run_ms(200)
    assert b.iram[PROG] == 5 and is_mono(b) and b.iram[SEQSP] >> 4 == 4
    b.ee.mem[U.BASE] = 0                                                    # gone: program 0 with the setup's values
    send(b, 0xC0, 1, ms=300)
    send(b, 0xB0, 118, 2, ms=1)
    settle(b)
    b.run_ms(200)
    assert b.iram[PROG] == 0 and values(b)[1:] == mine[1:] and b.dsp.coef[0x14] == B.voice_curves()[0][100]


@pytest.mark.parametrize('good', [True, False])
def test_at_power_on(image, good):
    v = random_values(random.Random(8), 5)
    v[index(0xD3)] = v[index(0xDA)] = v[index(0xC6)] = 0
    b = rom(image, with_program(stored() if good else b'\0', {0: v}), ms=1000)
    if good:
        assert b.iram[PROG] == 5 and is_mono(b) and values(b) == v and len(b.dsp.loads) == 3
    else:
        ref = rom(image, with_slots({0: [0, *v[1:]]}))
        assert b.iram[PROG] == 0 and values(b) == [0, *v[1:]] and params(b) == params(ref) and len(b.dsp.loads) == 2
    assert any(s == 0x11 and x for s, x in send(b, 0x90, 45, 100))


def test_the_power_on_time(image):
    """The check of the largest one is over before the first program is due (256 ms), and MIDI from 60 ms on is not lost."""
    b = power_on(image, with_program(largest(), {0: random_values(random.Random(1), 0)}))
    b.run_ms(60)
    b.midi_in(bytes([0xC0, 1, 0xB0, 70, 5]))
    b.run_ms(150)
    assert ok(b) and b.iram[PROG] == 1
    b.run_ms(300)
    assert b.iram[0x24] == 5 and lost(b) == 0 and len(b.dsp.loads) == 2


def test_op_08_and_a_broken_upload(b):
    send(b, 0xC0, 5, ms=300)
    send(b, 0xB0, 70, 3, 0xB0, 102, 5)
    assert ask(b, mon.frame(0x08), ms=300) == bytes([0x48])
    assert is_mono(b) and b.iram[PROG] == 5 and b.iram[0x24] == B.UI_DEFAULTS[0] and b.iram[SEQSP] >> 4 == 0
    assert ask(b, mon.load_begin(), ms=20) == bytes([0x49])
    b.run_ms(2400)
    assert is_mono(b) and b.iram[PROG] == 5 and b.iram[LDIX] == 0


@pytest.mark.parametrize('seed', range(4))
def test_fuzz_with_a_stored_program(image, seed):
    """Keys, wheel, dense MIDI, program changes, setups and pokes of it: nothing hangs, no byte of it changes, the stack in bounds."""
    r = random.Random(seed)
    data = stored(r.choice(list(PRESETS)))
    b = rom(image, with_program(data, {k: random_values(r, r.choice([0, 1, 5])) for k in range(8)}))
    for _ in range(120):
        k = r.random()
        if k < 0.3:
            b.press(r.choice([c for n, c in KC.items() if n != 'STORE']), ms=70, after_ms=r.choice([0, 200]))
        elif k < 0.5:
            b.wheel(r.choice([-4, -1, 1, 5]))
            b.run_ms(r.choice([5, 330]))
        elif k < 0.8:
            b.midi_in(bytes(r.choice([[0xC0, 5], [0xC0, r.randrange(7)], [0xB0, 118, r.randrange(8)], [0xB0, 117, r.randrange(8)],
                                      [0xB0, 104, r.choice([0, 127])], [0xB0, r.randrange(70, 117), r.randrange(128)]])))
            b.run_ms(r.choice([1, 30, 200]))
        elif k < 0.95:
            b.midi_in(traffic(r, 15))
            b.run_ms(30)
        else:
            b.midi_in(U.store(data)[-1])
            b.run_ms(300)
            b.take_tx()
    b.run_ms(1500)
    b.midi_in(bytes([0xB0, 104, 0]))
    b.run_ms(500)
    assert bytes(b.ee.mem[U.BASE:U.BASE + len(data)]) == data and ok(b)
    assert b.iram[PROG] <= 5 and b.max_sp <= 0xFB, hex(b.max_sp)
    b.iram[0x39] = 1
    send(b, 0xC0, 0, ms=300)
    send(b, 0xC0, 5, ms=300)
    assert is_mono_program(b) and ask(b, mon.ping())[0] == 0x40
    assert b.iram[SEQF] & 1 == 0
