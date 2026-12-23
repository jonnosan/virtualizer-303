"""A DSP program loaded straight from SysEx (monitor ops 09 begin, 0A data, 0B end): the stream to the DSP, lost, repeated and
broken frames, a stream that stops, and what the unit does with a program it did not load itself."""
import random

import pytest

import build_fw303 as B
import mon
from test_board import lost, traffic
from test_fw303 import LOAD, PAGE, VALUE, ask, boot, built, eeprom, image, shown, traced, writes  # noqa: F401
from test_ux import P, goto, key, random_values, settle, with_slots

LDOPEN, LDIX, PROG = 0x40, 0x53, 0x79                               # LDOPEN: bit 6 of 0x20
BEGUN, ENDED = bytes([0x49]), bytes([0x4B])


def REFUSED(op):
    return bytes([0x7F, op])


def words(seed=1):
    r = random.Random(seed)
    return [r.randrange(1 << 24) for _ in range(258)]


def stream(w):
    return LOAD(b''.join(x.to_bytes(3, 'big') for x in w))


def load(b, w, upto=None):
    """The frames of w, one at a time, each answer checked; upto: only so many data frames."""
    f = mon.load_program(w)
    assert ask(b, f[0], ms=15) == BEGUN
    for i, x in enumerate(f[1:-1][:upto]):
        assert ask(b, x, ms=12) == bytes([0x4A, (i + 1) & 0x7F]), i
    if upto is None:
        assert ask(b, f[-1], ms=12) == ENDED


def is_open(b):
    return bool(b.iram[0x20] & LDOPEN)


@pytest.fixture
def b(image):
    return boot(image, eeprom(marker=0xFF), ms=1000)


@pytest.mark.parametrize('program', [0, 1, 2, 3, 4, 6])
def test_a_load_while_everything_else_goes_on(b, program):
    """Notes, CCs, drum hits, the sequencer, both LFOs, the wheel: the DSP gets the load and nothing in between."""
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(100)
    b.midi_in(bytes([0xB0, 104, 127, 0xB0, 108, 60, 0xB0, 109, 66, 0xB0, 112, 50, 0xB0, 114, 90]))
    b.run_ms(50)
    r, w = random.Random(program), words(program)
    b.port.clear()
    f = mon.load_program(w)
    for i, x in enumerate(f):
        b.midi_in(traffic(r, 3) + x)
        if i % 20 == 10:
            b.wheel(1)
        b.run_ms(14)
        if i == len(f) - 2:
            begin = b.port.index(('cmd', 0x66))
            assert b.port[begin:] == stream(w)[:-1] and is_open(b)
    b.run_ms(20)
    assert [x[0] for x in mon.replies(b.take_tx())] == [0x49] + [0x4A] * 129 + [0x4B]
    assert b.port[begin:begin + 776] == stream(w) and b.dsp.loads[-1] == w
    assert not is_open(b) and b.iram[PROG] == 0 and lost(b) == 0
    assert b.max_sp <= 0xFB, hex(b.max_sp)


def test_frames_at_the_full_midi_rate(b):
    """A host that does not wait for the answers."""
    w = words(2)
    b.midi_in(b''.join(mon.load_program(w)))
    b.run_ms(900)
    assert b.port[:776] == stream(w)
    assert [x[0] for x in mon.replies(b.take_tx())] == [0x49] + [0x4A] * 129 + [0x4B] and lost(b) == 0


def test_a_short_program_is_filled_up(b):
    w = B.program_words(2)
    load(b, w)
    assert b.dsp.loads[-1] == w + [0] * (258 - len(w))


def test_lost_repeated_and_broken_frames(b):
    w = words(3)
    f = mon.load_program(w)
    load(b, w, upto=40)
    b.port.clear()
    good = f[41]
    for bad in (f[42], f[40], f[1], f[60],                                  # one lost, the last one again, others
                good[:-2] + b'\xf7', good[:-1] + b'\x00\xf7',               # a byte short, a byte long
                mon.frame(0x0A)):
        assert ask(b, bad, ms=15) == REFUSED(0x0A)
    assert ask(b, mon.load_end(), ms=15) == REFUSED(0x0B)
    b.midi_in(good[:9] + bytes([0x90, 40, 100]))                            # cut off by a note: no answer
    b.run_ms(15)
    assert b.take_tx() == b'' and b.port == [] and is_open(b)
    for i, x in enumerate(f[41:-1], 41):                                    # and on with the right one
        assert ask(b, x, ms=12) == bytes([0x4A, i & 0x7F])
    assert ask(b, mon.load_data(1, bytes(6)), ms=15) == REFUSED(0x0A)       # all 129 are in: no more
    assert ask(b, f[-1], ms=15) == ENDED
    assert b.dsp.loads[-1] == w


def test_refused_without_a_begin_and_other_ops_meanwhile(b):
    b.port.clear()
    assert ask(b, mon.load_data(0, bytes(6))) == REFUSED(0x0A)
    assert ask(b, mon.load_end()) == REFUSED(0x0B)
    assert b.port == []
    load(b, words(), upto=3)
    b.port.clear()
    for m in (mon.peek(mon.DSP, 0, 4), mon.poke(mon.DSP, 0, bytes(4)), mon.peek(mon.IRAM, 0, 4), mon.call(0x30), mon.eeload(0, 2),
              mon.note(0x10, 60, True)):
        assert ask(b, m, ms=30) == REFUSED(m[7])
    assert ask(b, mon.ping(), ms=30)[0] == 0x40
    assert b.port == [] and is_open(b)


def test_begin_again(b):
    load(b, words(1), upto=20)
    b.port.clear()
    load(b, words(2))
    assert b.port == [('cmd', 0x6F)] + stream(words(2))                     # the open one is ended first


def normal(image, program):
    """A board where `program` came by a program change."""
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    b.midi_in(bytes([0xC0, (program + 1) % 5, 0xC0, program]))
    b.run_ms(300)
    return b


@pytest.mark.parametrize('program', [0, 2, 3])
@pytest.mark.parametrize('upto', [0, 1, 77, 129])
def test_a_stream_that_stops(image, program, upto):
    """2 s after the last good frame the program that ran before is loaded again and plays."""
    b, ref = normal(image, program), normal(image, program)
    load(b, words(), upto=upto)
    b.run_ms(1900)
    assert is_open(b)
    b.run_ms(200)
    assert not is_open(b) and b.iram[LDIX] == 0 and b.iram[PROG] == program
    assert b.dsp.loads[-1] == ref.dsp.loads[-1] and b.dsp.coef[:0xFF] == ref.dsp.coef[:0xFF]
    for x in (b, ref):
        x.port.clear()
        x.midi_in(bytes([0x90, 45, 100, 0x99, 36, 100]))
        x.run_ms(50)
    assert writes(b.port) == writes(ref.port) != []
    b.run_ms(3000)
    assert len(b.dsp.loads) == len(ref.dsp.loads) + 2


@pytest.mark.parametrize('ran,to', [(0, 0), (2, 2), (2, 3), (0, 4)])
@pytest.mark.parametrize('ended', [False, True])
def test_a_program_change_brings_the_normal_program_back(image, ran, to, ended):
    """Also to the number already shown, in the middle of a load and after one."""
    b, ref = normal(image, ran), normal(image, to)
    load(b, words(), upto=None if ended else 50)
    assert b.iram[PROG] == (0 if ended else ran)
    n = len(b.dsp.loads)
    b.midi_in(bytes([0xC0, to]))
    b.run_ms(100)
    assert len(b.dsp.loads) == n + 1 and b.dsp.loads[-1] == ref.dsp.loads[-1]
    assert not is_open(b) and b.iram[LDIX] == 0 and b.iram[PROG] == to
    read = B.program_reads(to)
    assert {k: b.dsp.coef[k] for k in read} == {k: ref.dsp.coef[k] for k in read}
    b.midi_in(bytes([0xC0, to]))                                            # and now it is an ordinary one again
    b.run_ms(2200)
    assert len(b.dsp.loads) == n + 1
    assert ask(b, mon.load_data(50, bytes(6))) == REFUSED(0x0A)


@pytest.mark.parametrize('ran', [0, 2, 4])
def test_notes_and_ccs_write_as_program_0_after_it(image, ran):
    """(With one that reads what program 0 reads; test_safe_writes.py has others.)"""
    b, ref = normal(image, ran), normal(image, 0)
    b.midi_in(bytes([0x90, 50, 100]))                                       # held through the load: forgotten
    load(b, B.program_words(0))
    b.run_ms(20)
    n = len(b.dsp.loads)
    b.port.clear()
    b.run_ms(300)
    assert writes(b.port) == []                                             # nothing by itself
    for msg in ([0x90, 45, 100], [0x90, 47, 90], [0x80, 47, 0], [0xB0, 70, 9], [0xB0, 86, 77], [0xB0, 92, 50], [0xB0, 87, 5],
                [0xB0, 88, 127], [0xB0, 88, 0], [0x99, 36, 100], [0xB9, 20, 3]):
        for x in (b, ref):
            x.port.clear()
            x.midi_in(bytes(msg))
            x.run_ms(20)
        assert writes(b.port) == writes(ref.port), msg
    assert ask(b, mon.poke(mon.DSP, 4 * 0x90, bytes([1, 2, 3, 4])))[0] == 0x42 and b.dsp.coef[0x90] == 0x01020304
    assert len(b.dsp.loads) == n


def test_the_panel_after_it(image):
    b = traced(normal(image, 2))
    load(b, words())
    goto(b, 'Pr')
    b.run_ms(900)
    assert shown(b) == VALUE(0)
    n = len(b.dsp.loads)
    b.wheel(-1)                                                             # at 0 already: program 0 itself
    b.run_ms(60)
    assert len(b.dsp.loads) == n + 1 and b.iram[PROG] == 0 and b.iram[LDIX] == 0
    load(b, words())
    b.run_ms(3000)
    goto(b, 'Pr')
    b.run_ms(900)
    b.wheel(1)
    b.run_ms(60)
    assert b.iram[PROG] == 1 and b.iram[LDIX] == 0


@pytest.mark.parametrize('ended', [False, True])
def test_a_setup_of_program_0_loads_its_program_after_it(image, ended):
    v = random_values(random.Random(4), 0)
    b = boot(image, with_slots({3: v}), ms=1000)
    load(b, words(), upto=None if ended else 9)
    n = len(b.dsp.loads)
    b.midi_in(bytes([0xB0, 118, 3]))
    settle(b)
    assert len(b.dsp.loads) == n + 1 and b.dsp.loads[-1][:237] == B.program_words(0)[:237] and b.iram[LDIX] == 0


def test_op_08_after_it(b):
    load(b, words())
    assert ask(b, mon.frame(0x08), ms=200) == bytes([0x48])
    assert b.dsp.loads[-1][:200] == B.program_words(0)[:200] and b.iram[LDIX] == 0


def test_before_the_automatic_load(image):
    """Begun within 256 ms of power-on: the automatic load does not come in between, and the time-out makes up for it."""
    ref = boot(image, eeprom(marker=0xFF), ms=1000)
    b = boot(image, eeprom(marker=0xFF), ms=100)
    w = words(6)
    load(b, w, upto=30)
    b.run_ms(1500)
    assert len(b.dsp.loads) == 2
    b.run_ms(700)
    assert b.dsp.loads[-1] == ref.dsp.loads[-1] and b.dsp.coef[:0xFF] == ref.dsp.coef[:0xFF]


def test_a_real_program_plays(b):
    """The square 303 (program 3's) loaded this way, its start values by op 02: the simulator plays a note from what was written."""
    import numpy as np
    import tms57002sim as sim
    w = B.program_words(3)
    load(b, w)
    for slot, v in B.vinit(3).items():
        ask(b, mon.poke(mon.DSP, 4 * slot, (v & 0xFFFFFFFF).to_bytes(4, 'big')), ms=20)
    b.midi_in(bytes(x for i, v in enumerate(B.UI_DEFAULTS[:16]) for x in (0xB0, 70 + i, v)) + bytes([0x90, 45, 100]))
    b.run_ms(100)
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    y = np.array(list(sim.Sim(w + [0] * (258 - len(w)), coefs).run(6000)), dtype=float) / 2 ** 23
    assert abs(y[:, 0]).max() > 0.02
