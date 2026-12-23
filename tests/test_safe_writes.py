"""Coefficient writes by the chip's rule (emu51.Dsp): one to a slot that the running program does not read stays stuck and spoils the
next. So the firmware skips such slots: READS for the built-in programs, RMAP for one from outside, made from its instructions while it
is loaded. conftest.py checks in every test of the whole set that nothing was stuck; here are the rule itself, the map, and every path that
writes, in programs from the EEPROM (5), by SysEx, by op 05 and at power-on."""
import random

import pytest

import build_fw303 as B
import mon
import tms57002asm as A
import user_program as U
from emu51 import Dsp
from test_board import lost, traffic
from test_fw303 import PAGE, ask, boot, built, eeprom, image, power_on, writes  # noqa: F401
from test_sysex_load import load
from test_user_program import PRESETS, SAW, WORDS, stored, with_program
from test_ux import P, PROG, clocks, goto, key, random_values, rom, send, settle, turn, with_slots

LDIX, RMAP = 0x53, 0x5B
TAIL = 'bioz 00\nlacc c(ff)\nlcaa\nlpc c*\nidle\n'
WRITTEN = [*range(0x10, 0x40), *range(0x48, 0x50), 0x51]                    # what the 8051 can write in program 0, and more


def asm(body, tail=TAIL):
    w = A.assemble('st0 diri plri diro plro sel m=2\nst1 movm\n' + body.rstrip('\n') + '\n' + tail)
    return [x & ~0xFF | w[2:].index(0xFC4000) if x >> 8 == 0xFF80 else x for x in w]


def read_map(b):
    """The slots in RMAP."""
    m = b.iram[RMAP:RMAP + 7]
    at = {s: ((s >> 3) - 2 if s < 0x40 else 6, s & 7) for s in WRITTEN[:-1]}
    out = {s for s, (i, bit) in at.items() if m[i] >> bit & 1}
    return out - {0x30} | ({0x51} if 0x30 in out else set())


def expected(words):
    return A.reads(words[2:]) & set(WRITTEN) - {0x30}


def board(image, how, words=WORDS, coefs=None):
    """A board with that program running, brought in one of the ways."""
    if how == 'eeprom 5':
        b = rom(image, with_program(U.build('X', words[2:], coefs or {})))
        send(b, 0xC0, 5, ms=300)
        assert b.iram[PROG] == 5
    elif how == 'sysex':
        b = rom(image)
        load(b, words)
    else:
        data = b''.join(w.to_bytes(3, 'big') for w in words).ljust(774, b'\0')
        b = rom(image, eeprom(at={0: data}, marker=0xA3 if how == 'power-on' else 0xFF))
        if how == 'op 05':
            ask(b, mon.eeload(0, 258), ms=400)
    assert b.dsp.loads[-1][:len(words)] == words
    return b


WAYS = ['eeprom 5', 'sysex', 'op 05', 'power-on']


# ---- the rule ---------------------------------------------------------------------------------------------------------------------

def dsp(body, tail=TAIL):
    d = Dsp()
    d.may_stick = True
    d.runs(asm(body, tail) + [0] * 200)
    return d


def poke(d, slot, w):
    d.command(0xEA)
    for x in [slot, *w.to_bytes(4, 'big')]:
        d.data(x)
    d.command(0xEF)


def peek(d, slot):
    d.command(0xEA)
    for x in (0xFF, slot, 0, 0, 0):
        d.data(x)
    d.command(0xFE)
    busy = d.busy
    out = bytes(d.read() for _ in range(4))
    d.command(0xEF)
    return busy or int.from_bytes(out, 'big')


def test_the_rule():
    d = dsp('lacc c(20)\nlacc c(21)\n')
    poke(d, 0x20, 1)
    assert d.coef[0x20] == 1 and not d.stuck
    poke(d, 0x22, 2)                                                        # nothing reads it
    assert d.stuck == (0x22, 2) and d.coef[0x22] == 0 and not d.spoiled
    poke(d, 0x21, 3)                                                        # ... so this one is stored with its data
    assert d.coef[0x21] == 2 and d.spoiled == [(0x21, 3, (0x22, 2))] and not d.stuck
    poke(d, 0x21, 3)
    assert d.coef[0x21] == 3
    poke(d, 0x22, 4)
    assert peek(d, 0x22) == 4 and not d.stuck                               # a read back frees it
    poke(d, 0x21, 5)
    assert d.coef[0x21] == 5 and len(d.spoiled) == 1
    d = dsp('lacc c(20)\nlacc c(21)\n')
    poke(d, 0x22, 2)
    peek(d, 0x20)                                                           # of another slot: does not
    assert len(d.spoiled) == 1


def test_a_program_without_the_ending_does_not_answer_and_the_read_gets_stuck_itself():
    d = dsp('lacc c(20)\n', 'idle\n')
    assert peek(d, 0x20) is True and d.stuck == (0xFF, 0x20000000)
    poke(d, 0x20, 1)
    assert d.coef[0x20] == 0x20000000


@pytest.mark.parametrize('body,slots', [
    ('lacc c(12)\nadd c(13),a\nsacc c(14)', {0x12, 0x13}),
    ('mpy c(15),a\nsmhc c(16)\nlacc c(17) ; sacc c(17)', {0x15, 0x17}),
    ('lcak 15\nmac d(0c),c*\nsacc c*', {0x15}),
    ('lcak 20\nmac d*+,c*+\nmac d*+,c*+\nmac d*+,c*', {0x20, 0x21, 0x22}),
    ('lcak 20\nrptk 03\nmac d*+,c*+', {0x20, 0x21, 0x22, 0x23}),
    ('lacc c(20)\nlcaa\nlacc c*', {0x20}),
    ('lacc c(20)\nblz 05\nlacc c(21)\nlacc c(22)', {0x20}),
    ('lcak 30\nlcac 31\nlacc c*\nlacc c(33)', {0x33}),
    ('mpy d(20),c* ; sacd d(20)\nnop\nrde c(48)\nwre d(14),c*\nzacc\nabs\nneg', {0x00, 0x48})])
def test_what_a_program_reads(body, slots):
    """tms57002asm.reads, which the build's READS and the emulator use."""
    assert A.reads(asm(body)[2:]) - ({0} if 0 not in slots else set()) == slots


# ---- the map ----------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize('how', WAYS)
def test_the_map_is_what_the_program_reads(image, how):
    b = board(image, how)
    assert read_map(b) == expected(WORDS) and {0x10, 0x11, 0x14, 0x51} <= read_map(b) and not {0x1B, 0x1F, 0x20} & read_map(b)


@pytest.mark.parametrize('n', [0, 1, 2, 3, 4, 6])
def test_the_map_of_the_built_in_programs_sent_by_sysex(image, n):
    """All forms that occur in them, tb303's resonance through a pointer included."""
    w = B.program_words(n)
    b = board(image, 'sysex', w)
    assert read_map(b) == expected(w)
    assert n not in (0, 1) or 0x15 in read_map(b)


def test_slot_51_is_not_mistaken_for_its_stand_in(image):
    """Its bit in the map is that of 0x30, which programs read and the 8051 never writes."""
    for body, slots in (('lacc c(30)\nlacc c(33)', {0x33}), ('lacc c(51)\nlacc c(33)', {0x33, 0x51})):
        b = board(image, 'sysex', asm(body))
        assert read_map(b) == slots
        assert {s for s, _ in send(b, 0xB0, 95, 50, 0xB0, 83, 50)} == slots


@pytest.mark.parametrize('body', ['lcak 20\nmac d*+,c*+\nmac d*+,c*+\nmac d*+,c*\nlacc c(33)', 'lcak 3e\n' + 'mac d*+,c*+\n' * 20,
                                  'lcak 1f\nlacc c*\nlcaa\nlacc c*\nlcak 28\nlacc c* ; sacd d(03)', 'lacc c(20)\nbgz 07\nlacc c(21)'])
def test_the_map_with_pointers_and_branches(image, body):
    w = asm(body)
    assert read_map(board(image, 'sysex', w)) == expected(w)


def test_the_map_is_not_disturbed_by_what_goes_on_during_the_upload(image):
    """Pans, knobs and the kit use the same RAM in the built-in programs."""
    w = asm('lcak 1a\n' + 'nop\nmac d*+,c*+\n' * 6)
    for n in (1, 2, 4):
        b = rom(image, with_slots({0: random_values(random.Random(n), n)}))
        for i, m in enumerate(mon.load_program(w)):
            b.midi_in(m)
            b.run_ms(8)
            b.midi_in(bytes([[0xB0, 119, 127 * (i & 1)], [0xB9, 30, 0x20], [0xB9, 72, 0xFF & 127], [0xB9, 24, 127], [0x99, 41, 100]][i % 5]))
            b.run_ms(3)
        b.run_ms(20)
        assert b.iram[LDIX] == 0xFF and read_map(b) == expected(w) == {0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F}


@pytest.mark.parametrize('body', ['lcak 20\nrptk 03\nmac d*+,c*+\nlacc c*\nlacc c(33)', 'lcak 20\nsacc c*+\nlacc c*\nlacc c(33)',
                                  'lcak 20\nlcac 31\nlacc c(33)'])
def test_the_map_leaves_out_what_it_cannot_follow(image, body):
    w = asm(body)
    got = read_map(board(image, 'sysex', w))
    assert got <= expected(w) and (0x33 in got) == ('lcac' not in body)


@pytest.mark.parametrize('seed', range(8))
def test_the_map_never_claims_too_much(image, seed):
    """Words of no meaning, few of them branches: what the map has, the program reads. (The fixture sees the writes land.)"""
    r = random.Random(seed)
    bits = [(r.randrange(63) << 18 | r.randrange(128) << 11 | r.randrange(2048)) for _ in range(250)]
    for i in range(0, 250, r.choice([3, 11])):
        bits[i] = 0xFCC000 | r.randrange(0x10, 0x52)                        # lcak
    w = asm('nop', '')[:2] + bits + asm('')[2:]
    b = board(image, 'sysex', w)
    assert read_map(b) <= expected(w) and read_map(b)
    send(b, 0x90, 45, 100, 0x90, 47, 90, 0x80, 47, 0, *(x for cc in range(70, 96) for x in (0xB0, cc, 77)), ms=100)


# ---- every path that writes -------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize('how', WAYS)
@pytest.mark.parametrize('program', ['mono101', 'saw'])
def test_each_message_writes_what_program_0_writes_of_what_is_read(image, how, program):
    words = {'mono101': WORDS, 'saw': A.assemble(SAW)}[program]
    b, ref = board(image, how, words), rom(image)
    read = A.reads(words[2:])
    seen = set()
    msgs = [[0x90, 45, 100], [0x90, 47, 90], [0x80, 47, 0], [0x90, 30, 127], [0x80, 30, 0], [0xB0, 88, 127], [0xB0, 88, 0], [0xB0, 114, 90],
            [0xB0, 105, 90], [0xB0, 114, 0], [0xB0, 123, 0], [0x99, 36, 100], [0xB9, 20, 5]]
    for msg in msgs + [[0xB0, cc, v] for cc in range(70, 103) for v in (99, 0)]:
        want = [(s, v) for s, v in send(ref, *msg) if s in read]
        assert send(b, *msg) == want, msg
        seen |= {s for s, _ in want}
        assert all(b.dsp.coef[s] == v for s, v in dict(want).items())
    assert seen == read & set(WRITTEN) - {0x12, 0x16, 0x45}


@pytest.mark.parametrize('how', WAYS)
def test_sequencer_lfos_pages_and_setups(image, how):
    """The fixture is the test: nothing is spoiled. And they do write."""
    b = board(image, how)
    send(b, 0xB0, 104, 127, 0xB0, 114, 90, 0xB0, 108, 60, 0xB0, 107, 90)
    for t1, t2 in ((0, 1), (2, 3), (4, 5), (6, 7), (8, 13)):
        ws = send(b, 0xB0, 109, int((t1 + .5) * 256 / 28), 0xB0, 113, int((t2 + .5) * 256 / 28), 0xB0, 112, 60, ms=400)
        assert {s for s, _ in ws} >= {0x10, 0x11}
    send(b, 0xB0, 104, 0, 0xB0, 108, 0, 0xB0, 112, 0)
    for label in ('CU', 'rE', 'En', 'dE', 'AC', 'dt', 'Fb', 'dL', 'UA', 'SL', 'LE', 'dr', 'SU', 'SE', 'Sd', 'So', 'SF', 'dS', 'In', 'Fh', 'tE'):
        goto(b, label)
        b.run_ms(500)
        turn(b, 2)
        turn(b, -1)
    key(b, 'ENGINE R')
    send(b, 0xB0, 117, 3)
    settle(b)
    send(b, 0xB0, 118, 3)
    settle(b)
    b.run_ms(300)
    assert b.iram[PROG] == (5 if how == 'eeprom 5' else 0)


@pytest.mark.parametrize('how', WAYS)
def test_dense_midi_with_everything_on(image, how):
    """Two seconds of a full line, the sequencer, both LFOs, the tied delay and the wheel: no byte lost, nothing spoiled."""
    r = random.Random(how)
    b = board(image, how)
    goto(b, 'CU')
    send(b, 0xB0, 104, 127, 0xB0, 114, 90, 0xB0, 108, 60, 0xB0, 112, 60, 0xB0, 113, 14)
    for _ in range(20):
        b.midi_in(traffic(r, 95))
        b.wheel(1)
        b.run_ms(95)
    b.run_ms(100)
    assert lost(b) == 0 and not b.rxq and b.max_sp <= 0xFC


def test_what_a_write_costs(image, built):
    """The figures in SOURCE.md: one write (vwr) in machine cycles = microseconds, taken and skipped."""
    def cost(b, slot):
        b.iram[0x40:0x44] = b'\x01\x02\x03\x04'
        b.sfr[0xA8] = 0                                                     # no interrupts
        b.sfr[0xF0], b.sfr[0x81] = slot, 0xE8
        b.iram[0xE8], b.iram[0xE7] = 0x7F, 0x00                             # returns to an empty place
        b.pc, t = built[1]['vwr'], b.cycles
        b.run_until(0x7F00, 5)
        return b.cycles - t
    five, one = (lambda: board(image, 'eeprom 5')), (lambda: rom(image, with_slots({0: random_values(random.Random(1), 1)})))
    got = {'0': cost(rom(image), 0x14), '1': cost(one(), 0x14), '1 skipped': cost(one(), 0x20), '5': cost(five(), 0x14),
           '5 skipped': cost(five(), 0x20)}
    print(got)
    assert got['0'] < 65 and got['1'] < 120 and got['5'] < 110 and got['5 skipped'] < 55 and got['1 skipped'] < 65


# ---- programs without the ending, no program at all ----------------------------------------------------------------------------------

@pytest.mark.parametrize('how', WAYS)
@pytest.mark.parametrize('tail', ['idle\n', 'bioz 00\nlacc c(ff)\nidle\n', 'bioz 00\nlcaa\nlpc c*\nidle\n'])
def test_a_program_that_does_not_answer_host_reads(image, how, tail):
    """Everything else works; ops 01 and 02 on the DSP are refused, since the read would leave a write stuck."""
    w = asm('lacc c(10)\nlacc c(11)\nlacc c(14)\nlacc c(40)\n', tail)
    b = board(image, how, w, {0x40: 0x1234567, 0x14: 5})
    if how == 'eeprom 5':
        assert b.dsp.coef[0x40] == 0x1234567 and b.dsp.coef[0x14] == 5
    b.port.clear()
    for m in (mon.peek(mon.DSP, 4 * 0x14, 4), mon.poke(mon.DSP, 4 * 0x14, bytes(4)), mon.poke(mon.DSP, 4 * 0x60, bytes(4))):
        assert ask(b, m) == bytes([0x7F, m[7]])
    assert b.port == []
    assert ask(b, mon.peek(mon.IRAM, 0, 4))[0] == 0x41 and ask(b, mon.note(0x10, 45, True))[0] == 0x46
    assert {s for s, _ in send(b, 0x90, 45, 100, 0xB0, 70, 9)} == {0x10, 0x11, 0x14}
    send(b, 0xC0, 1, ms=200)
    assert ask(b, mon.poke(mon.DSP, 4 * 0x14, bytes([1, 2, 3, 4])))[0] == 0x42 and b.dsp.coef[0x14] == 0x01020304


def test_pokes_to_any_slot_of_a_program_from_outside(image):
    """Op 02 reads back, which frees a slot that nothing reads: the next note and CC are right."""
    b = board(image, 'sysex')
    for slot in range(0xFF):
        v = 0x01010101 * (slot % 100 + 1)
        assert ask(b, mon.poke(mon.DSP, 4 * slot, v.to_bytes(4, 'big')), ms=30)[-1] == sum(v.to_bytes(4, 'big')) & 0x7F
        if slot % 16 == 0:
            assert dict(send(b, 0xB0, 70, 9))[0x14] == b.dsp.coef[0x14]


@pytest.mark.parametrize('n', [0, 1, 2, 3, 4, 6])
def test_pokes_to_any_slot_of_the_built_in_programs(image, n):
    b = rom(image, with_slots({0: random_values(random.Random(n), n)}))
    for slot in range(0, 0xFF, 5):
        ask(b, mon.poke(mon.DSP, 4 * slot, bytes([1, 2, 3, 4])), ms=30)
        send(b, 0x90, 45, 100, 0x99, 36, 100, 0xB0, 70, 9, ms=10)


def test_op_06_writes_only_the_note(image):
    b = rom(image)
    for k in (0x0F, 0x11, 0x60, 0x7E):
        assert ask(b, mon.note(k, 45, True)) == bytes([0x7F, 0x06])
    assert ask(b, mon.note(0x10, 45, True))[0] == 0x46


def test_no_program_loaded_at_power_on(image):
    """EEPROM 0x3F8 = 0: the boot program goes on. It reads less than program 0, and nothing is written to it; a program change loads."""
    b = power_on(image, eeprom(marker=0))
    b.run_ms(1000)
    b.port.clear()
    b.midi_in(bytes([0x90, 45, 100, 0xB0, 70, 9, 0xB0, 104, 127, 0xB0, 108, 60]))
    b.run_ms(1000)
    assert b.port == [] and b.iram[LDIX] == 0xFF
    assert ask(b, mon.poke(mon.DSP, 4 * 0x33, bytes([1, 2, 3, 4])))[0] == 0x42 and b.dsp.coef[0x33] == 0x01020304
    b.midi_in(bytes([0xB0, 104, 0, 0xC0, 0]))
    b.run_ms(200)
    assert b.dsp.loads[-1][:len(B.program_words(0))] == B.program_words(0) and b.iram[LDIX] == 0


def test_an_autoloaded_program_has_every_value_before_it_starts(image):
    """EEPROM 0x3F8 = 0xA3 with tb303: the constants and the panel's defaults, as program 0 has them; also in slots it may not read."""
    b, ref = board(image, 'power-on', B.program_words(0)), rom(image)
    assert [hex(k) for k in range(0xFF) if b.dsp.coef[k] != ref.dsp.coef[k]] == []


@pytest.mark.parametrize('n', range(4))
def test_slot_f0_is_left_alone_by_program_changes(image, n):
    """The check in SOURCE.md that coefficients stay through a program load rests on this. (The emulator keeps them; the chip has to show it.)"""
    b = rom(image)
    send(b, 0xC0, 4, ms=300)
    ask(b, mon.poke(mon.DSP, 4 * 0xF0, bytes([0x12, 0x34, 0x56, 0x78])))
    b.port.clear()
    send(b, 0xC0, n, ms=300)
    assert b.iram[PROG] == n and 0xF0 not in {s for s, _ in writes(b.port)}
    assert mon.parse(ask(b, mon.peek(mon.DSP, 4 * 0xF0, 4)))['data'] == bytes([0x12, 0x34, 0x56, 0x78])


def test_how_long_op_05_takes(image):
    """MANUAL.md's 220 ms, from the first byte of the request to the last of the answer."""
    b = rom(image, eeprom(at={0: b''.join(w.to_bytes(3, 'big') for w in B.program_words(0)).ljust(774, b'\0')}, marker=0xFF))
    b.take_tx()
    b.midi_in(mon.eeload(0, 258))
    t, out = 0, b''
    while not mon.replies(out):
        b.run_ms(1)
        t, out = t + 1, out + b.take_tx()
        assert t < 400
    print(t)
    assert mon.replies(out)[0][0] == 0x45 and 205 <= t <= 220


# ---- program 5 ----------------------------------------------------------------------------------------------------------------------

def test_coefficients_that_the_program_does_not_read(image):
    """In a stored program: they are written all the same, and the ones after them are right."""
    coefs = {k: 0x01010101 * (k & 0x7F) for k in range(0x20, 0x89) if k & 0x7F}
    b = board(image, 'eeprom 5', A.assemble(SAW), coefs)
    assert {k: v for k, v in enumerate(b.dsp.coef[:0xFF]) if v} == coefs


def test_switching_among_all_kinds_at_random(image):
    """Programs 0-5, uploads whole and broken off, setups, with MIDI in between: never a write spoiled, never a wrong start value."""
    r = random.Random(5)
    b = rom(image, with_program(stored(), {k: random_values(r, k % 6) for k in range(8)}))
    frames = mon.load_program(WORDS)
    for i in range(60):
        k = r.random()
        if k < 0.5:
            b.midi_in(bytes([0xC0, r.randrange(12)]))
        elif k < 0.75:
            b.midi_in(bytes([0xB0, 118, r.randrange(8)]))
        elif k < 0.85:
            for m in frames[:r.randrange(1, len(frames))]:
                b.midi_in(m)
                b.run_ms(7)
        elif k < 0.95:
            b.midi_in(b''.join(frames))
            b.run_ms(760)
        b.run_ms(r.choice([5, 60, 300]))
        b.midi_in(traffic(r, 30) + bytes([0xB0, 119, r.randrange(128), 0xB9, 72, 3, 24, 5]))
        b.run_ms(r.choice([20, 60]))
        b.take_tx()
    b.run_ms(3000)
    send(b, 0xC0, 0, 0xC0, 5, ms=400)
    b.run_ms(300)
    assert b.dsp.coef[0x45] == PRESETS['bass'][0x45] and b.max_sp <= 0xFC
