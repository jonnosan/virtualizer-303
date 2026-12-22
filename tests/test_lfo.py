"""The two LFOs: CC 106-109 (LFO 1) and 110-113 (LFO 2): shape, rate, depth, target."""
import pytest

import build_fw303
import mon
from test_fw303 import ask, boot, built, image, writes  # noqa: F401

CUTOFF, KICK_DECAY = 0x20, 0x18 + 0x40                      # the cutoff's raw slot (the value << 24)
SHAPE, RATE, DEPTH, TARGET = 106, 107, 108, 109


def cc(b, num, value, ms=30, channel=0):
    b.midi_in(bytes([0xB0 | channel, num, value]))
    b.run_ms(ms)


def target(t):
    return int((t + 0.5) * 256 / 28)


def shape(s):
    return int((s + 0.5) * 256 / 10)


def trace(b, slot, ms, chunk=4):
    """[(time ms, value)] of the slot's writes."""
    out = []
    for i in range(ms // chunk):
        b.port.clear()
        b.run_ms(chunk)
        out += [((i + 1) * chunk, v) for s, v in writes(b.port) if s == slot]
    return out


def period(tr):
    """The mean time between upward crossings of the middle."""
    values = [v for _, v in tr]
    mid = (max(values) + min(values)) / 2
    ups = [tr[i][0] for i in range(1, len(tr)) if tr[i - 1][1] <= mid < tr[i][1]]
    assert len(ups) > 2, len(ups)
    return (ups[-1] - ups[0]) / (len(ups) - 1)


@pytest.fixture
def b(image):
    board = boot(image, ms=800)
    cc(board, 70, 60)
    return board


def test_nothing_moves_until_a_depth(b):
    for num, v in ((SHAPE, shape(3)), (RATE, 90), (TARGET, target(1)), (TARGET, target(0))):
        cc(b, num, v)
    b.port.clear()
    b.run_ms(500)
    assert writes(b.port) == []


def test_square_swings_by_the_depth_and_stops_at_base(b):
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 80)
    cc(b, DEPTH, 40)
    values = {v >> 24 for _, v in trace(b, CUTOFF, 1200)}
    assert values == {60 - 40, 60 + 39}
    b.port.clear()
    cc(b, DEPTH, 0)
    assert [v >> 24 for s, v in writes(b.port) if s == CUTOFF][-1] == 60
    b.port.clear()
    b.run_ms(400)
    assert writes(b.port) == []


def test_it_clamps_and_the_base_follows_the_cc(b):
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 80)
    cc(b, DEPTH, 127)
    assert {v >> 24 for _, v in trace(b, CUTOFF, 800)} == {0, 127}
    cc(b, DEPTH, 10)
    cc(b, 70, 100)
    assert {v >> 24 for _, v in trace(b, CUTOFF, 800)[2:]} == {90, 109}


@pytest.mark.parametrize('s', [0, 1, 2, 4])
def test_shapes(b, s):
    cc(b, SHAPE, shape(s))
    cc(b, RATE, 60)
    cc(b, DEPTH, 50)
    v = [x >> 24 for _, x in trace(b, CUTOFF, 4000, 8)]
    steps = [y - x for x, y in zip(v, v[1:]) if y != x]
    up, down = sum(d > 0 for d in steps), sum(d < 0 for d in steps)
    assert min(v) >= 10 and max(v) <= 110
    if s == 0:
        assert max(v) > 100 and min(v) < 20 and 0.7 < up / down < 1.4
    elif s == 1:
        assert up > 10 * down > 0
    elif s == 2:
        assert down > 10 * up > 0
    else:
        assert len(set(v)) > 4


@pytest.mark.parametrize('value', [48, 70, 95])
def test_free_rate(b, value):
    cc(b, RATE, value)
    cc(b, DEPTH, 50)
    want = 1000 / build_fw303.lfo_hz(value)
    assert period(trace(b, CUTOFF, int(want * 5) // 8 * 8 + 8, 4)) == pytest.approx(want, rel=0.12)


def test_synced_to_the_internal_tempo(b):
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 112)                                                    # 8 16ths: 960 ms at 125 BPM
    cc(b, DEPTH, 40)
    assert period(trace(b, CUTOFF, 4800, 8)) == pytest.approx(960, rel=0.05)


@pytest.mark.parametrize('clock_ms', [20, 10])
def test_synced_to_midi_clock(b, clock_ms):
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 116)                                                    # 4 16ths = 24 clocks
    cc(b, DEPTH, 40)
    tr = []
    for i in range(200):
        b.port.clear()
        b.midi_in(bytes([0xF8]))
        b.run_ms(clock_ms)
        tr += [((i + 1) * clock_ms, v) for s, v in writes(b.port) if s == CUTOFF]
    assert period(tr[20:]) == pytest.approx(24 * clock_ms, rel=0.08)


def test_two_lfos_and_a_target_change(b):
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 80)
    cc(b, DEPTH, 20)
    cc(b, 71, 50)
    cc(b, 110, shape(3))
    cc(b, 111, 80)
    cc(b, 112, 20)
    cc(b, 113, target(1))
    b.port.clear()
    b.run_ms(1000)
    got = writes(b.port)
    assert {v >> 24 for s, v in got if s == 0x21} == {30, 69} and {v >> 24 for s, v in got if s == CUTOFF} == {40, 79}
    b.port.clear()
    cc(b, TARGET, target(3))                                            # LFO 1 leaves the cutoff
    assert [v >> 24 for s, v in writes(b.port) if s == CUTOFF] == [60]


def test_delay_mix_keeps_its_own_base(b):
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 80)
    cc(b, TARGET, target(6))
    cc(b, 86, 64)
    cc(b, DEPTH, 20)
    mix = trace(b, 0x4A, 800)
    assert len({v for _, v in mix}) == 2


def test_drum_decay_in_program_1(b):
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(1500)
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 80)
    cc(b, TARGET, target(7))
    cc(b, DEPTH, 30)
    law = build_fw303.drum_table('decay', [c for c in build_fw303.drum_ccs() if c[0] == 1 and c[1] == 22][0][4])
    assert {v for _, v in trace(b, KICK_DECAY, 800)} == {law[(64 - 30) // 2], law[(64 + 29) // 2]}
    cc(b, 22, 90, channel=9)
    assert {v for _, v in trace(b, KICK_DECAY, 800)[2:]} == {law[(90 - 30) // 2], law[(90 + 29) // 2]}
    cc(b, DEPTH, 0)
    assert trace(b, KICK_DECAY, 200) == []


@pytest.mark.parametrize('program,t,slot', [(1, 7, KICK_DECAY), (3, 7, KICK_DECAY), (1, 0, 0x14)])
def test_an_lfo_runs_with_the_reception_of_ccs_switched_off(b, program, t, slot):
    """EEPROM 0x3EB bit 0 is about MIDI only: a drum decay moves as a target of the 303 does, and a CC that is not received does not move
    its base."""
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(300)
    cc(b, SHAPE, shape(3))
    cc(b, RATE, 80)
    cc(b, TARGET, target(t))
    cc(b, DEPTH, 30)
    on = {v for _, v in trace(b, slot, 800)}
    ask(b, mon.poke(mon.EEPROM, 0x3EB, bytes([2])))
    cc(b, 22, 90, channel=9)                                            # not received
    cc(b, 70, 100)
    assert {v for _, v in trace(b, slot, 800)} == on and len(on) == 2


def test_drum_decay_lfo_does_not_break_a_message(b):
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(1500)
    cc(b, TARGET, target(7))
    cc(b, DEPTH, 30)
    b.midi_in(bytes([0x99, 36]))                                        # half a drum note, LFO ticks between
    b.run_ms(50)
    b.port.clear()
    b.midi_in(bytes([100]))
    b.run_ms(30)
    assert any(s == build_fw303.hits('kick')[0][0] for s, _ in writes(b.port))


def test_tom_decay_moves_the_next_hits(b):
    import gen_808
    b.midi_in(bytes([0xC0, 2]))
    b.run_ms(1500)
    cc(b, RATE, 80)
    cc(b, TARGET, target(13))
    cc(b, DEPTH, 40)
    seen = set()
    for i in range(12):
        b.run_ms(37)
        b.port.clear()
        b.midi_in(bytes([0x99, 41, 100]))
        b.run_ms(20)
        seen.add([v for s, v in writes(b.port) if s == gen_808.SLOTS['TAD']][-1])
    assert len(seen) > 4


def test_in_the_808_the_303_targets_write_nothing(b):
    b.midi_in(bytes([0xC0, 2]))
    b.run_ms(1500)
    cc(b, DEPTH, 60)
    b.port.clear()
    b.run_ms(600)
    assert writes(b.port) == []


def test_a_program_change_resets_a_drum_decay_that_an_lfo_moves(b):
    """Like every other drum control; a setup brings back the decay it was saved with. Both LFOs, and into another kit."""
    law = {p: {c: build_fw303.drum_table('decay', mid) for k, c, _, x, mid in build_fw303.drum_ccs()
               if k == build_fw303.KIT_OF[p] and x == 'decay'} for p in (1, 2)}

    def swings(cc_, slot, p):
        got = {v for _, v in trace(b, slot, 800)[2:]}
        return got, [law[p][cc_][(v - 30) // 2] for v in (64, 90)]
    import gen_808
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(300)
    for first, slot, cc_, t in ((SHAPE, KICK_DECAY, 22, 7), (SHAPE + 4, gen_808.SLOTS['HCD'], 29, 9)):
        cc(b, first, shape(3))
        cc(b, first + 1, 80)
        cc(b, first + 3, target(t))
        cc(b, first + 2, 30)
        cc(b, cc_, 90, channel=9)
    got, (at_64, at_90) = swings(22, KICK_DECAY, 1)
    assert at_90 in got and at_64 not in got
    cc(b, 117, 3, ms=600)
    b.midi_in(bytes([0xC0, 2]))
    b.run_ms(300)
    got, (at_64, at_90) = swings(29, gen_808.SLOTS['HCD'], 2)
    assert at_64 in got and at_90 not in got
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(300)
    got, (at_64, at_90) = swings(22, KICK_DECAY, 1)
    assert at_64 in got and at_90 not in got
    b.midi_in(bytes([0xC0, 0]))
    b.run_ms(300)
    cc(b, 118, 3, ms=300)
    got, (at_64, at_90) = swings(22, KICK_DECAY, 1)
    assert at_90 in got and at_64 not in got and b.iram[0xD7] == b.iram[0xDE] == 90
