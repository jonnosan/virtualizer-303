"""Pattern 8 of CC 102 and 103: no notes. With it chosen a MIDI Start only runs the clock, and keys play as when the sequencer is stopped."""
import pytest

import build_fw303
from test_fw303 import boot, built, image, writes  # noqa: F401
from test_panel import goto, program, turn
from test_seq2 import GATE, INC, cc
from test_ux import BSEED, DSEED, PROG, SEQF, SEQSP, VALUE, rom, shown

RUN = 1


@pytest.fixture
def b(image):
    return boot(image, ms=800)


def start(b, clocks=0):
    b.midi_in(b'\xfa')
    b.run_ms(5)
    for _ in range(clocks):
        b.midi_in(b'\xf8')
        b.run_ms(20)


@pytest.mark.parametrize('n', [0, 1, 3, 6])
def test_a_start_plays_nothing(b, n):
    program(b, n)
    cc(b, 102, 8)
    cc(b, 103, 8)
    assert (b.iram[BSEED], b.iram[DSEED]) == (0x80, 0x80)
    b.port.clear()
    start(b, 100)
    assert b.iram[SEQF] & RUN and b.iram[SEQSP] & 15 == 0       # it runs: step 1 of the second bar
    assert writes(b.port) == []
    cc(b, 102, 0)
    cc(b, 103, 0)
    b.port.clear()
    start(b, 50)
    assert len(writes(b.port)) > 8


def test_one_part_can_be_empty(b):
    program(b, 1)
    kicks = {s for s, _ in build_fw303.hits('kick')}
    cc(b, 102, 8)
    b.port.clear()
    start(b, 100)
    sent = {s for s, _ in writes(b.port)}
    assert GATE not in sent and kicks & sent
    cc(b, 102, 0)
    cc(b, 103, 8)
    b.port.clear()
    start(b, 100)
    sent = {s for s, _ in writes(b.port)}
    assert GATE in sent and not kicks & sent


def test_keys_play_while_it_runs(b):
    def played(b):
        b.port.clear()
        for m in (b'\x90\x30\x50', b'\x90\x37\x7f', b'\x80\x30\x00', b'\x80\x37\x00'):
            b.midi_in(m)
            b.run_ms(300)                                       # over two steps each
        return [(s, v) for s, v in writes(b.port) if s in (INC, GATE)]
    stopped = played(b)
    cc(b, 102, 8)
    cc(b, 104, 127)
    assert played(b) == stopped and len(stopped) >= 4


def test_a_key_held_over_the_change_to_it(b):
    cc(b, 104, 127)
    b.run_ms(300)
    b.midi_in(b'\x90\x30\x50')                                  # transposes
    b.run_ms(300)
    cc(b, 102, 8)
    b.midi_in(b'\x90\x3c\x50')                                  # plays, and the next steps leave it alone
    b.run_ms(30)
    b.port.clear()
    b.run_ms(1500)
    assert [v for s, v in writes(b.port) if s == GATE] == []
    b.midi_in(b'\x80\x3c\x00')
    b.run_ms(50)
    assert [v for s, v in writes(b.port) if s == GATE][-1] == 0
    b.midi_in(b'\x80\x30\x00')
    b.run_ms(50)
    b.port.clear()
    b.run_ms(1000)
    assert writes(b.port) == []


@pytest.mark.parametrize('page,seed', [('bP', BSEED), ('dP', DSEED)])
def test_from_the_panel(image, page, seed):
    b = rom(image)
    program(b, 1)
    goto(b, page)
    turn(b, 7)
    assert (b.iram[seed], shown(b)) == (0, VALUE(7))
    turn(b, 1)
    assert (b.iram[seed], shown(b)) == (0x80, VALUE(8))
    turn(b, 3)
    assert (b.iram[seed], shown(b)) == (0x80, VALUE(8))
    turn(b, -1)
    assert (b.iram[seed], shown(b)) == (0, VALUE(7))


def test_a_setup_keeps_it_and_slot_0_is_the_power_on_sound(image):
    b = rom(image)
    program(b, 1)
    cc(b, 102, 8)
    cc(b, 103, 8)
    cc(b, 117, 0, 500)
    again = rom(image, ee=bytearray(b.ee.mem), ms=1500)
    assert (again.iram[PROG], again.iram[BSEED], again.iram[DSEED]) == (1, 0x80, 0x80)
    again.port.clear()
    start(again, 50)
    assert again.iram[SEQF] & RUN and writes(again.port) == []


def test_other_values_are_the_built_in_ones(b):
    for v in (*range(8), *range(9, 128)):
        cc(b, 102, v, 5)
        assert (b.iram[BSEED], b.iram[SEQSP] >> 4 & 7) == (0, v & 7)


def test_page_range():
    assert [p.max for p in build_fw303.PAGES if p.label in ('bP', 'dP')] == [8, 8]


def test_controllers_sent_again_in_the_order_of_their_numbers_leave_it(b):
    program(b, 1)
    for num, v in ((102, 8), (103, 8), (115, 0), (116, 0)):
        cc(b, num, v)
    assert (b.iram[BSEED], b.iram[DSEED]) == (0x80, 0x80)
    cc(b, 115, 9)
    cc(b, 116, 9)
    assert (b.iram[BSEED], b.iram[DSEED]) == (9, 9)
    cc(b, 115, 0)
    cc(b, 116, 0)
    assert (b.iram[BSEED], b.iram[DSEED]) == (0, 0)


def test_the_first_key_is_a_note_of_its_own(b):
    """The sequencer's note still sounds when the empty pattern is chosen and a key pressed: a new note, not a slide out of the old one."""
    cc(b, 102, 5)                                               # 16 notes
    b.port.clear()
    b.midi_in(b'\x90\x3c\x50')
    b.run_ms(20)
    alone = {s for s, _ in writes(b.port)}
    b.midi_in(b'\x80\x3c\x00')
    b.run_ms(20)
    cc(b, 104, 127)
    while not [v for s, v in writes(b.port) if s == GATE and v]:
        b.port.clear()
        b.run_ms(5)
    cc(b, 102, 8, 5)
    b.port.clear()
    b.midi_in(b'\x90\x3c\x50')
    b.run_ms(20)
    assert alone <= {s for s, _ in writes(b.port)}


def test_a_key_pressed_twice_and_released_once(b):
    cc(b, 104, 127)
    b.run_ms(300)
    b.midi_in(b'\x90\x3c\x50')                                  # transposes
    b.run_ms(100)
    cc(b, 102, 8, 300)
    b.midi_in(b'\x90\x3c\x50')
    b.run_ms(100)
    b.port.clear()
    b.midi_in(b'\x80\x3c\x00')
    b.run_ms(100)
    assert [v for s, v in writes(b.port) if s == GATE][-1:] == [0]
